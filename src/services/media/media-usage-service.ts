import { db } from "@/lib/db";
import {
  mediaLibrary,
  productImages,
  productVariants,
  products,
} from "@/storage/database/shared/schema";
import { eq, inArray, or } from "drizzle-orm";
import { API_MESSAGES } from "@/lib/api-messages";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { isAllowedImageUrl } from "@/lib/image-url";
import { logAction } from "@/services/admin/audit-service";
import { deleteMediaStorageObject } from "@/services/media/media-storage";

type DbLike = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface MediaReferenceItem {
  entity_type: "product_cover" | "product_gallery" | "product_variant";
  record_id: string;
  product_id: string;
  product_title: string;
  variant_title?: string | null;
  matched_value: string;
}

function normalizeMatchCandidates(url: string, filename?: string | null): string[] {
  const candidates = new Set<string>();
  const cleanUrl = String(url || "").trim();
  if (cleanUrl) {
    candidates.add(cleanUrl);
    try {
      if (/^https?:\/\//i.test(cleanUrl)) {
        const parsed = new URL(cleanUrl);
        if (parsed.pathname) candidates.add(parsed.pathname);
      }
    } catch {
      // Ignore malformed URL fallback
    }
  }
  const cleanFile = String(filename || "").trim();
  if (cleanFile) {
    candidates.add(cleanFile);
    candidates.add(`/uploads/${cleanFile}`);
  }
  return Array.from(candidates).filter(Boolean);
}

export async function findMediaReferences(
  input: {
    url: string;
    filename?: string | null;
  },
  dbLike: DbLike = db,
): Promise<MediaReferenceItem[]> {
  const candidates = normalizeMatchCandidates(input.url, input.filename);
  if (candidates.length === 0) return [];
  const candidateSet = new Set(candidates);
  const refs: MediaReferenceItem[] = [];

  const [productRows, galleryRows, variantRows] = await Promise.all([
    dbLike
      .select({ id: products.id, title: products.title, image_key: products.image_key })
      .from(products)
      .where(or(...candidates.map((c) => eq(products.image_key, c)))),
    dbLike
      .select({
        id: productImages.id,
        product_id: productImages.product_id,
        src: productImages.src,
        original_url: productImages.original_url,
        product_title: products.title,
      })
      .from(productImages)
      .leftJoin(products, eq(productImages.product_id, products.id))
      .where(
        or(
          ...candidates.flatMap((c) => [
            eq(productImages.src, c),
            eq(productImages.original_url, c),
          ]),
        ),
      ),
    dbLike
      .select({
        id: productVariants.id,
        product_id: productVariants.product_id,
        title: productVariants.title,
        image: productVariants.image,
        product_title: products.title,
      })
      .from(productVariants)
      .leftJoin(products, eq(productVariants.product_id, products.id))
      .where(or(...candidates.map((c) => eq(productVariants.image, c)))),
  ]);

  for (const row of productRows) {
    if (row.image_key && candidateSet.has(row.image_key)) {
      refs.push({
        entity_type: "product_cover",
        record_id: row.id,
        product_id: row.id,
        product_title: row.title,
        matched_value: row.image_key,
      });
    }
  }

  for (const row of galleryRows) {
    refs.push({
      entity_type: "product_gallery",
      record_id: row.id,
      product_id: row.product_id,
      product_title: row.product_title || row.product_id,
      matched_value: row.src,
    });
  }

  for (const row of variantRows) {
    if (row.image && candidateSet.has(row.image)) {
      refs.push({
        entity_type: "product_variant",
        record_id: row.id,
        product_id: row.product_id,
        product_title: row.product_title || row.product_id,
        variant_title: row.title,
        matched_value: row.image,
      });
    }
  }

  return refs;
}

export async function attachMediaUsageCounts<
  T extends { id: string; url: string; filename: string },
>(rows: T[]): Promise<Array<T & { usage_count: number }>> {
  if (rows.length === 0) return [];

  const allUrls = new Set<string>();
  const urlGroups = rows.map((row) => {
    const keys = normalizeMatchCandidates(row.url, row.filename);
    keys.forEach((k) => allUrls.add(k));
    return keys;
  });

  if (allUrls.size === 0) {
    return rows.map((row) => ({ ...row, usage_count: 0 }));
  }

  const allUrlList = Array.from(allUrls);
  const [coverRows, galleryRows, variantRows] = await Promise.all([
    db
      .select({ id: products.id, image_key: products.image_key })
      .from(products)
      .where(inArray(products.image_key, allUrlList)),
    db
      .select({
        id: productImages.id,
        src: productImages.src,
        original_url: productImages.original_url,
      })
      .from(productImages)
      .where(
        or(
          inArray(productImages.src, allUrlList),
          inArray(productImages.original_url, allUrlList),
        ),
      ),
    db
      .select({ id: productVariants.id, image: productVariants.image })
      .from(productVariants)
      .where(inArray(productVariants.image, allUrlList)),
  ]);

  return rows.map((row, idx) => {
    const candidateSet = new Set(urlGroups[idx]);
    let usage = 0;
    for (const cover of coverRows) {
      if (cover.image_key && candidateSet.has(cover.image_key)) usage += 1;
    }
    for (const gallery of galleryRows) {
      if (
        (gallery.src && candidateSet.has(gallery.src)) ||
        (gallery.original_url && candidateSet.has(gallery.original_url))
      ) {
        usage += 1;
      }
    }
    for (const variant of variantRows) {
      if (variant.image && candidateSet.has(variant.image)) usage += 1;
    }
    return { ...row, usage_count: usage };
  });
}

export async function replaceAndOptionalDeleteMedia(input: {
  sourceMediaId: string;
  replaceWithMediaId?: string | null;
  replaceWithUrl?: string | null;
  deleteSource: boolean;
  userId?: string | null;
}) {
  const [source] = await db
    .select()
    .from(mediaLibrary)
    .where(eq(mediaLibrary.id, input.sourceMediaId))
    .limit(1);

  if (!source) {
    throw new NotFoundError("Media not found");
  }

  let nextUrl = input.replaceWithUrl?.trim() || "";
  if (input.replaceWithMediaId?.trim()) {
    const [replacement] = await db
      .select()
      .from(mediaLibrary)
      .where(eq(mediaLibrary.id, input.replaceWithMediaId.trim()))
      .limit(1);
    if (!replacement || replacement.id === source.id) {
      throw new ValidationError(API_MESSAGES.mediaReplacementNotFound);
    }
    nextUrl = replacement.url;
  }

  if (!nextUrl) {
    throw new ValidationError(API_MESSAGES.mediaReplacementNotFound);
  }
  if (!isAllowedImageUrl(nextUrl, true)) {
    throw new ValidationError(API_MESSAGES.invalidImageUrl);
  }

  const candidates = normalizeMatchCandidates(source.url, source.filename);

  const result = await db.transaction(async (tx) => {
    let updatedCover = 0;
    let updatedGallery = 0;
    let updatedVariants = 0;

    for (const candidate of candidates) {
      const [c1] = await tx
        .update(products)
        .set({ image_key: nextUrl, updated_at: new Date() })
        .where(eq(products.image_key, candidate));
      updatedCover += Number((c1 as { affectedRows?: number })?.affectedRows || 0);

      const [c2] = await tx
        .update(productImages)
        .set({ src: nextUrl, original_url: nextUrl })
        .where(or(eq(productImages.src, candidate), eq(productImages.original_url, candidate)));
      updatedGallery += Number((c2 as { affectedRows?: number })?.affectedRows || 0);

      const [c3] = await tx
        .update(productVariants)
        .set({ image: nextUrl })
        .where(eq(productVariants.image, candidate));
      updatedVariants += Number((c3 as { affectedRows?: number })?.affectedRows || 0);
    }

    const replacedCount = updatedCover + updatedGallery + updatedVariants;

    if (input.deleteSource) {
      await tx.delete(mediaLibrary).where(eq(mediaLibrary.id, source.id));
    }

    await logAction(
      {
        userId: input.userId ?? null,
        action: input.deleteSource ? "media_replace_and_delete" : "media_replace",
        entityType: "media",
        entityId: source.id,
        details: {
          source_url: source.url,
          replacement_url: nextUrl,
          replaced_count: replacedCount,
          updated_cover: updatedCover,
          updated_gallery: updatedGallery,
          updated_variants: updatedVariants,
          deleted_source: input.deleteSource,
        },
      },
      tx,
    );

    return {
      replaced_count: replacedCount,
      replacement_url: nextUrl,
      deleted: input.deleteSource,
    };
  });

  if (input.deleteSource) {
    await deleteMediaStorageObject({ filename: source.filename, url: source.url }).catch(() => {});
  }

  return result;
}
