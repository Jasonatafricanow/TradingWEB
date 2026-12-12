import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { importSessionImages, productImages, products } from "@/storage/database/shared/schema";
import { ALLOWED_MEDIA_TYPES, createMediaUpload, MAX_MEDIA_FILE_SIZE } from "@/services/media/media-storage";

const FETCH_TIMEOUT_MS = 10_000;

function isSafeExternalImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost"
      || host === "127.0.0.1"
      || host === "::1"
      || host === "0.0.0.0"
      || host.endsWith(".local")
      || host.endsWith(".internal")
      || /^10\./.test(host)
      || /^192\.168\./.test(host)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      || /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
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
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const response = await fetch(sourceUrl, {
        signal: controller.signal,
        redirect: "follow",
      }).finally(() => clearTimeout(timer));

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_MEDIA_FILE_SIZE) {
        throw new Error("Image size out of bounds");
      }
      const buffer = Buffer.from(arrayBuf);
      const mime = detectMimeType(response.headers.get("content-type"), buffer);
      if (!mime) {
        throw new Error("Unsupported image format");
      }
      const ext = ALLOWED_MEDIA_TYPES[mime] || ".jpg";
      const file = new File([buffer], `import-${row.id}${ext}`, { type: mime });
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
