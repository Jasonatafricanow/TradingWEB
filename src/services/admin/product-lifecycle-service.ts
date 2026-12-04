import { db } from "@/lib/db";
import {
  productImages,
  productVariants,
  products,
} from "@/storage/database/shared/schema";
import { and, eq, lte, sql } from "drizzle-orm";
import { API_MESSAGES } from "@/lib/api-messages";
import { AppError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import { upsertUrlRedirect } from "@/services/admin/redirect-service";

export type ProductPublishStatus =
  | "draft"
  | "in_review"
  | "scheduled"
  | "published"
  | "archived";

export const VALID_PUBLISH_STATUSES = new Set<ProductPublishStatus>([
  "draft",
  "in_review",
  "scheduled",
  "published",
  "archived",
]);

export function parsePublishStatus(value: unknown): ProductPublishStatus {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!VALID_PUBLISH_STATUSES.has(normalized as ProductPublishStatus)) {
    throw new ValidationError("Invalid product publish_status");
  }
  return normalized as ProductPublishStatus;
}

export function statusForPublishState(publishStatus: ProductPublishStatus): "active" | "inactive" {
  return publishStatus === "published" ? "active" : "inactive";
}

export interface ProductReadinessReport {
  ready: boolean;
  missing: string[];
}

export function evaluateProductPublishReadiness(input: {
  product: {
    title?: unknown;
    title_pt?: unknown;
    description_pt?: unknown;
    price?: unknown;
    cost_price?: unknown;
    category_id?: unknown;
    image_key?: unknown;
    meta_title?: unknown;
    meta_description?: unknown;
  };
  variants?: Array<{ cost?: unknown; price?: unknown }>;
  galleryCount?: number;
}): ProductReadinessReport {
  const missing: string[] = [];
  const { product, variants = [], galleryCount = 0 } = input;

  if (!String(product.title ?? "").trim()) missing.push("title");
  if (!String(product.category_id ?? "").trim()) missing.push("category");

  const headerPrice = Number(product.price ?? 0);
  if (!Number.isFinite(headerPrice) || headerPrice <= 0) {
    missing.push("price");
  }

  if (!String(product.title_pt ?? "").trim()) missing.push("title_pt");
  if (!String(product.description_pt ?? "").trim()) missing.push("description_pt");
  if (!String(product.meta_title ?? "").trim()) missing.push("meta_title");
  if (!String(product.meta_description ?? "").trim()) missing.push("meta_description");

  const headerCost = Number(product.cost_price ?? 0);
  const hasHeaderCost = Number.isFinite(headerCost) && headerCost > 0;
  if (variants.length > 0) {
    const anyMissingCost = variants.some((variant) => {
      const vCost = Number(variant.cost ?? 0);
      return !(Number.isFinite(vCost) && vCost > 0) && !hasHeaderCost;
    });
    if (anyMissingCost) missing.push("cost");
  } else if (!hasHeaderCost) {
    missing.push("cost");
  }

  if (!String(product.image_key ?? "").trim() && galleryCount <= 0) {
    missing.push("media");
  }

  return {
    ready: missing.length === 0,
    missing,
  };
}

export interface LifecycleActor {
  userId?: string | null;
  ipAddress?: string | null;
}

export async function transitionProductLifecycle(input: {
  productId: string;
  targetStatus: ProductPublishStatus;
  scheduledPublishAt?: string | Date | null;
  archiveRedirectTo?: string | null;
  actor?: LifecycleActor;
}) {
  const targetStatus = parsePublishStatus(input.targetStatus);
  let parsedScheduledAt: Date | null = null;
  if (targetStatus === "scheduled") {
    if (!input.scheduledPublishAt) {
      throw new ValidationError(API_MESSAGES.productScheduleTimeRequired);
    }
    const candidate =
      input.scheduledPublishAt instanceof Date
        ? input.scheduledPublishAt
        : new Date(String(input.scheduledPublishAt));
    if (Number.isNaN(candidate.getTime())) {
      throw new ValidationError("Invalid scheduled_publish_at timestamp");
    }
    parsedScheduledAt = candidate;
  }

  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(products)
      .where(eq(products.id, input.productId))
      .for("update")
      .limit(1);
    if (!current) {
      throw new NotFoundError(API_MESSAGES.productNotFound);
    }

    const variants = await tx
      .select({ cost: productVariants.cost, price: productVariants.price })
      .from(productVariants)
      .where(eq(productVariants.product_id, input.productId));

    const [galleryRow] = await tx
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(productImages)
      .where(eq(productImages.product_id, input.productId));
    const galleryCount = Number(galleryRow?.cnt || 0);

    const readiness = evaluateProductPublishReadiness({
      product: current,
      variants,
      galleryCount,
    });

    if (
      (targetStatus === "published" || targetStatus === "scheduled") &&
      !readiness.ready
    ) {
      throw new AppError(
        `${API_MESSAGES.productNotReadyToPublish}: ${readiness.missing.join(", ")}`,
        400,
        "PUBLISH_READINESS_FAILED",
        { details: { missing: readiness.missing } },
      );
    }

    const now = new Date();
    const nextStoreStatus = statusForPublishState(targetStatus);
    const updateValues: Partial<typeof products.$inferInsert> = {
      publish_status: targetStatus,
      status: nextStoreStatus,
      updated_at: now,
    };

    if (targetStatus === "published") {
      updateValues.published_at = now;
      updateValues.scheduled_publish_at = null;
      updateValues.archived_at = null;
    } else if (targetStatus === "scheduled") {
      updateValues.scheduled_publish_at = parsedScheduledAt;
      updateValues.archived_at = null;
    } else if (targetStatus === "archived") {
      updateValues.archived_at = now;
      updateValues.scheduled_publish_at = null;
    } else {
      updateValues.scheduled_publish_at = null;
    }

    await tx
      .update(products)
      .set(updateValues)
      .where(eq(products.id, input.productId));

    let redirectCreated = null;
    if (targetStatus === "archived" && input.archiveRedirectTo?.trim()) {
      const legacySlugOrId = current.slug?.trim() || current.id;
      redirectCreated = await upsertUrlRedirect(
        {
          old_path: `/products/${legacySlugOrId}`,
          new_path: input.archiveRedirectTo.trim(),
          status_code: 301,
          source: "product_archived",
          source_id: current.id,
        },
        tx,
      );
    }

    await logAction(
      {
        userId: input.actor?.userId ?? null,
        action: "product_lifecycle_transition",
        entityType: "product",
        entityId: current.id,
        ipAddress: input.actor?.ipAddress ?? null,
        details: {
          before_publish_status: current.publish_status,
          after_publish_status: targetStatus,
          before_status: current.status,
          after_status: nextStoreStatus,
          scheduled_publish_at: parsedScheduledAt?.toISOString() ?? null,
          redirect_to: redirectCreated?.new_path ?? null,
        },
      },
      tx,
    );

    const [updated] = await tx
      .select()
      .from(products)
      .where(eq(products.id, input.productId))
      .limit(1);

    return {
      product: updated,
      readiness,
      redirect: redirectCreated,
    };
  });
}

/**
 * Transitions scheduled products whose publish timestamp is due.
 */
export async function runDueScheduledProductPublishes(now = new Date()) {
  const dueRows = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.publish_status, "scheduled"),
        lte(products.scheduled_publish_at, now),
      ),
    );

  const publishedIds: string[] = [];
  const skipped: Array<{ id: string; missing: string[] }> = [];

  for (const row of dueRows) {
    const result = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(products)
        .where(eq(products.id, row.id))
        .for("update")
        .limit(1);
      if (!current || current.publish_status !== "scheduled") return null;
      if (!current.scheduled_publish_at || current.scheduled_publish_at > now) {
        return null;
      }

      const variants = await tx
        .select({ cost: productVariants.cost, price: productVariants.price })
        .from(productVariants)
        .where(eq(productVariants.product_id, current.id));
      const [galleryRow] = await tx
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(productImages)
        .where(eq(productImages.product_id, current.id));

      const readiness = evaluateProductPublishReadiness({
        product: current,
        variants,
        galleryCount: Number(galleryRow?.cnt || 0),
      });

      if (!readiness.ready) {
        return { skipped: true as const, id: current.id, missing: readiness.missing };
      }

      await tx
        .update(products)
        .set({
          publish_status: "published",
          status: "active",
          published_at: now,
          scheduled_publish_at: null,
          archived_at: null,
          updated_at: now,
        })
        .where(eq(products.id, current.id));

      await logAction(
        {
          action: "product_scheduled_publish",
          entityType: "product",
          entityId: current.id,
          details: {
            source: "scheduled_publish_runner",
            scheduled_publish_at: current.scheduled_publish_at.toISOString(),
            published_at: now.toISOString(),
          },
        },
        tx,
      );

      return { skipped: false as const, id: current.id };
    });

    if (!result) continue;
    if (result.skipped) {
      skipped.push({ id: result.id, missing: result.missing });
    } else {
      publishedIds.push(result.id);
    }
  }

  return {
    published_count: publishedIds.length,
    published_ids: publishedIds,
    skipped,
  };
}

/**
 * Storefront reads call this lazily. Due products that fail readiness stay "scheduled", so
 * without a throttle every page view would rerun the publish loop (one locking transaction per
 * stuck product). Run at most once per interval per process; /api/cron/publish-scheduled is
 * unthrottled.
 */
const LAZY_PUBLISH_INTERVAL_MS = 60_000;
let lastLazyPublishAt = 0;
let lazyPublishInFlight: Promise<Awaited<ReturnType<typeof runDueScheduledProductPublishes>> | null> | null = null;

export async function maybePublishDueProducts() {
  if (lazyPublishInFlight) return lazyPublishInFlight;
  const nowMs = Date.now();
  if (nowMs - lastLazyPublishAt < LAZY_PUBLISH_INTERVAL_MS) return null;
  lastLazyPublishAt = nowMs;
  lazyPublishInFlight = publishDueProductsIfAny().finally(() => {
    lazyPublishInFlight = null;
  });
  return lazyPublishInFlight;
}

async function publishDueProductsIfAny() {
  const [due] = await db
    .select({ id: products.id })
    .from(products)
    .where(
      and(
        eq(products.publish_status, "scheduled"),
        lte(products.scheduled_publish_at, new Date()),
      ),
    )
    .limit(1);

  if (!due) return null;
  return runDueScheduledProductPublishes();
}
