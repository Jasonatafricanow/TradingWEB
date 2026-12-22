import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { importSessionImages, productImages, products } from "@/storage/database/shared/schema";
import { ALLOWED_MEDIA_TYPES, createMediaUpload, MAX_MEDIA_FILE_SIZE } from "@/services/media/media-storage";
import { isAllowedImageUrl } from "@/lib/image-url";
import { isPublicIpAddress, stripIpv6Brackets } from "@/lib/net-ip";

const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type DnsLookupFn = (hostname: string, options: { all: true }) => Promise<Array<{ address: string; family?: number }>>;

export function isSafeExternalImageUrl(rawUrl: string): boolean {
  if (!isAllowedImageUrl(rawUrl, false)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = stripIpv6Brackets(parsed.hostname.toLowerCase());
    if (
      !host
      || host === "localhost"
      || host.endsWith(".localhost")
      || host.endsWith(".local")
      || host.endsWith(".internal")
    ) {
      return false;
    }
    if (isIP(host) !== 0 && !isPublicIpAddress(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function resolveAndValidateExternalHost(
  hostname: string,
  lookupFn: DnsLookupFn = dnsLookup as unknown as DnsLookupFn,
): Promise<void> {
  const host = stripIpv6Brackets(hostname.toLowerCase());
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Blocked internal hostname");
  }
  if (isIP(host) !== 0) {
    if (!isPublicIpAddress(host)) {
      throw new Error("Blocked non-public IP address");
    }
    return;
  }
  const addresses = await lookupFn(host, { all: true });
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error("DNS resolution failed");
  }
  for (const entry of addresses) {
    if (!isPublicIpAddress(entry.address)) {
      throw new Error("Resolved address is non-public");
    }
  }
}

async function readBoundedResponseBuffer(
  response: Response,
  controller: AbortController,
  maxBytes: number,
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      controller.abort();
      await response.body?.cancel().catch(() => {});
      throw new Error("Image size out of bounds");
    }
  }

  if (!response.body) {
    throw new Error("Empty image response");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new Error("Image size out of bounds");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    throw new Error("Image size out of bounds");
  }
  return Buffer.concat(chunks, totalBytes);
}

export async function fetchSafeExternalImage(
  initialUrl: string,
  options: {
    fetcher?: typeof fetch;
    lookupFn?: DnsLookupFn;
    maxBytes?: number;
    timeoutMs?: number;
  } = {},
): Promise<{ buffer: Buffer; contentType: string | null }> {
  const fetcher = options.fetcher ?? fetch;
  const lookupFn = options.lookupFn ?? (dnsLookup as unknown as DnsLookupFn);
  const maxBytes = options.maxBytes ?? MAX_MEDIA_FILE_SIZE;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;

  let currentUrl = initialUrl;
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    if (!isSafeExternalImageUrl(currentUrl)) {
      throw new Error("Blocked external image URL");
    }
    const parsed = new URL(currentUrl);
    await resolveAndValidateExternalHost(parsed.hostname, lookupFn);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(currentUrl, {
        signal: controller.signal,
        redirect: "manual",
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        if (redirectCount >= MAX_REDIRECTS) {
          throw new Error("Too many redirects");
        }
        const location = response.headers.get("location");
        if (!location) {
          throw new Error("Redirect missing Location header");
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${response.status}`);
      }

      const buffer = await readBoundedResponseBuffer(response, controller, maxBytes);
      return { buffer, contentType: response.headers.get("content-type") };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error("Too many redirects");
}

function detectMimeType(contentTypeHeader: string | null, buffer: Buffer): string | null {
  const headerMime = contentTypeHeader?.split(";")[0]?.trim().toLowerCase() || "";
  if (headerMime in ALLOWED_MEDIA_TYPES) return headerMime;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (["GIF87a", "GIF89a"].includes(buffer.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return null;
}

export interface MirrorSessionResult {
  processed: number;
  mirrored: number;
  failed: number;
  remaining: number;
}

export async function mirrorPendingSessionImages(
  sessionId: string,
  options: { limit?: number; uploadedBy?: string | null } = {},
): Promise<MirrorSessionResult> {
  const limit = Math.min(50, Math.max(1, Math.trunc(options.limit ?? 20)));
  const sessionLinks = await db
    .select({ image_id: importSessionImages.image_id })
    .from(importSessionImages)
    .where(eq(importSessionImages.session_id, sessionId));

  const imageIds = sessionLinks.map((row) => row.image_id);
  if (imageIds.length === 0) {
    return { processed: 0, mirrored: 0, failed: 0, remaining: 0 };
  }

  const pendingRows = await db
    .select({
      id: productImages.id,
      product_id: productImages.product_id,
      src: productImages.src,
      original_url: productImages.original_url,
      alt: productImages.alt,
    })
    .from(productImages)
    .where(and(inArray(productImages.id, imageIds), eq(productImages.mirror_status, "pending")))
    .limit(limit);

  let mirrored = 0;
  let failed = 0;

  for (const row of pendingRows) {
    const sourceUrl = (row.original_url || row.src || "").trim();
    if (!sourceUrl || !isSafeExternalImageUrl(sourceUrl)) {
      await db
        .update(productImages)
        .set({ mirror_status: "failed" })
        .where(eq(productImages.id, row.id));
      failed += 1;
      continue;
    }

    try {
      const { buffer, contentType } = await fetchSafeExternalImage(sourceUrl);
      const mime = detectMimeType(contentType, buffer);
      if (!mime) {
        throw new Error("Unsupported image format");
      }
      const ext = ALLOWED_MEDIA_TYPES[mime] || ".jpg";
      const file = new File([new Uint8Array(buffer)], `import-${row.id}${ext}`, { type: mime });
      const uploaded = await createMediaUpload({
        file,
        folder: "imports",
        altText: row.alt,
        uploadedBy: options.uploadedBy ?? null,
      });

      await db.transaction(async (tx) => {
        await tx
          .update(productImages)
          .set({
            src: uploaded.url,
            original_url: row.original_url || sourceUrl,
            mirror_status: "mirrored",
            mirrored_at: new Date(),
          })
          .where(eq(productImages.id, row.id));
        await tx
          .update(products)
          .set({ image_key: uploaded.url, updated_at: new Date() })
          .where(and(eq(products.id, row.product_id), eq(products.image_key, sourceUrl)));
      });
      mirrored += 1;
    } catch {
      await db
        .update(productImages)
        .set({ mirror_status: "failed" })
        .where(eq(productImages.id, row.id));
      failed += 1;
    }
  }

  const remainingRows = await db
    .select({ id: productImages.id })
    .from(productImages)
    .where(and(inArray(productImages.id, imageIds), eq(productImages.mirror_status, "pending")));

  return {
    processed: pendingRows.length,
    mirrored,
    failed,
    remaining: remainingRows.length,
  };
}
