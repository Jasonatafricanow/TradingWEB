import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { AppError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logAction } from "@/services/admin/audit-service";
import {
  evaluateProductPublishReadiness,
  parsePublishStatus,
  statusForPublishState,
} from "@/services/admin/product-lifecycle-service";
import { upsertUrlRedirect } from "@/services/admin/redirect-service";
import {
  mutateLocationInventoryWithTx,
  type LocationInventoryMutationResult,
} from "@/services/admin/location-inventory-service";
import { normalizeProductPayload } from "@/services/admin/product-payload";
import {
  bulkSaveVariantsWithTx,
  deleteVariantsSafelyWithTx,
  type VariantInput,
} from "@/services/products/variant-service";
import { categories, productImages, products, productVariants } from "@/storage/database/shared/schema";

const PRODUCT_DECIMAL_FIELDS = new Set(["price", "compare_at_price", "cost_price"]);
const VARIANT_DECIMAL_FIELDS = new Set(["price", "compare_at_price", "cost", "weight"]);
const PRODUCT_PRICE_AUDIT_FIELDS = new Set(["price", "compare_at_price", "cost_price"]);
const VARIANT_PRICE_AUDIT_FIELDS = new Set(["price", "compare_at_price", "cost"]);

const NON_UPDATABLE_PRODUCT_FIELDS = new Set([
  "id",
  "variants",
  "expected_fields",
  "expected_variants",
  "force_overwrite",
  "stock_adjustments",
  "created_at",
  "updated_at",
  "categories",
]);

export interface ProductStockAdjustmentInput {
  variant_id?: string | null;
  warehouse_id?: string | null;
  store_id?: string | null;
  target_stock: number;
  /** Stock shown in the editor when the adjustment was entered. */
  expected_stock?: number | null;
  note?: string | null;
  idempotency_key?: string | null;
}

export interface ProductEditActor {
  id?: string | null;
  staffId?: string | null;
  email?: string | null;
  name?: string | null;
}

export interface ProductFieldConflict {
  scope: "product" | "variant";
  field: string;
  variant_id?: string;
  variant_label?: string | null;
  expected: string | null;
  current: string | null;
  proposed: string | null;
}

export interface ProductFieldChange {
  scope: "product" | "variant";
  field: string;
  before: string | null;
  after: string | null;
  variant_id?: string;
  variant_title?: string | null;
  sku?: string | null;
}

export interface ExpectedVariantSnapshot {
  id: string;
  title?: string | null;
  sku?: string | null;
  barcode?: string | null;
  price?: string | number | null;
  compare_at_price?: string | number | null;
  cost?: string | number | null;
  weight?: string | number | null;
  weight_unit?: string | null;
  option1?: string | null;
  option2?: string | null;
  option3?: string | null;
  is_default?: boolean | null;
  image?: string | null;
}

function isDuplicateEntryError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (e.code === "ER_DUP_ENTRY" || e.errno === 1062) return true;
  if (e.cause && typeof e.cause === "object") {
    const c = e.cause as { code?: unknown; errno?: unknown };
    if (c.code === "ER_DUP_ENTRY" || c.errno === 1062) return true;
  }
  return false;
}

function mapDuplicateProductError(err: unknown): ConflictError {
  const e = err as {
    sqlMessage?: string;
    message?: string;
    cause?: { sqlMessage?: string; message?: string };
  };
  const msg = String(e?.cause?.sqlMessage || e?.sqlMessage || e?.message || "").toLowerCase();
  if (msg.includes("slug")) {
    return new ConflictError("Product slug already exists", "DUPLICATE_SLUG");
  }
  if (msg.includes("barcode")) {
    return new ConflictError("Product barcode already exists", "DUPLICATE_BARCODE");
  }
  return new ConflictError("Duplicate product entry", "DUPLICATE_ENTRY");
}

function normalizeComparableValue(field: string, value: unknown, decimalFields: Set<string>): string | null {
  if (value === undefined || value === null) return null;
  if (field === "is_default") {
    return Boolean(value) ? "true" : "false";
  }
  if (field === "position") {
    const n = Number(value);
    return Number.isFinite(n) ? String(n) : null;
  }
  const text = String(value).trim();
  if (!text) return null;
  if (decimalFields.has(field)) {
    const numeric = Number(text);
    if (Number.isFinite(numeric)) return numeric.toFixed(2);
  }
  return text;
}

function normalizeProductUpdates(body: Record<string, unknown>): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (NON_UPDATABLE_PRODUCT_FIELDS.has(key) || value === undefined) continue;
    raw[key] = value;
  }
  return normalizeProductPayload(raw);
}

export async function getAdminProductDetail(productId: string) {
  const [row] = await db
    .select({
      product: products,
      category: {
        id: categories.id,
        name: categories.name,
        name_en: categories.name_en,
        type: categories.type,
      },
    })
    .from(products)
    .leftJoin(categories, eq(products.category_id, categories.id))
    .where(eq(products.id, productId))
    .limit(1);

  if (!row) return null;
  return {
    ...row.product,
    categories: row.category?.id ? row.category : null,
  };
}

export async function updateAdminProduct(
  productId: string,
  body: Record<string, unknown>,
  actor: ProductEditActor = {},
) {
  const variantsKeyPresent = "variants" in body && body.variants !== undefined;
  const incomingVariants = variantsKeyPresent && Array.isArray(body.variants)
    ? (body.variants as Array<VariantInput & { id?: string | null }>)
    : null;
  const explicitEmptyArray = incomingVariants !== null && incomingVariants.length === 0;
  const variants = incomingVariants !== null && incomingVariants.length > 0 ? incomingVariants : null;

  const expectedFields =
    body.expected_fields && typeof body.expected_fields === "object" && !Array.isArray(body.expected_fields)
      ? (body.expected_fields as Record<string, unknown>)
      : null;
  const expectedVariants = Array.isArray(body.expected_variants)
    ? (body.expected_variants as ExpectedVariantSnapshot[])
    : null;
  const forceOverwrite = body.force_overwrite === true;

  return db.transaction(async (tx) => {
    const [currentProduct] = await tx
      .select()
      .from(products)
      .where(eq(products.id, productId))
      .for("update")
      .limit(1);

    if (!currentProduct) {
      throw new NotFoundError(API_MESSAGES.productNotFound);
    }

    const currentVariants = await tx
      .select()
      .from(productVariants)
      .where(eq(productVariants.product_id, productId))
      .orderBy(asc(productVariants.position))
      .for("update");

    const updatePayload = normalizeProductUpdates(body);

    if ("publish_status" in updatePayload && updatePayload.publish_status !== undefined) {
      const nextPub = parsePublishStatus(updatePayload.publish_status);
      updatePayload.publish_status = nextPub;
      updatePayload.status = statusForPublishState(nextPub);
      const now = new Date();
      if (nextPub === "scheduled") {
        const rawSched = updatePayload.scheduled_publish_at ?? currentProduct.scheduled_publish_at;
        if (!rawSched) {
          throw new ValidationError(API_MESSAGES.productScheduleTimeRequired);
        }
        const dt = rawSched instanceof Date ? rawSched : new Date(String(rawSched));
        if (Number.isNaN(dt.getTime())) {
          throw new ValidationError("Invalid scheduled_publish_at timestamp");
        }
        updatePayload.scheduled_publish_at = dt;
        updatePayload.archived_at = null;
      } else if (nextPub === "published") {
        updatePayload.published_at = currentProduct.published_at ?? now;
        updatePayload.scheduled_publish_at = null;
        updatePayload.archived_at = null;
      } else if (nextPub === "archived") {
        updatePayload.archived_at = now;
        updatePayload.scheduled_publish_at = null;
      } else {
        updatePayload.scheduled_publish_at = null;
      }
    } else {
      if (typeof updatePayload.status === "string") {
        const nextStatus = updatePayload.status.trim();
        const now = new Date();
        if (nextStatus === "active" && currentProduct.publish_status !== "published") {
          updatePayload.publish_status = "published";
          updatePayload.published_at = currentProduct.published_at ?? now;
          updatePayload.scheduled_publish_at = null;
          updatePayload.archived_at = null;
        } else if (
          (nextStatus === "inactive" || nextStatus === "sold") &&
          currentProduct.publish_status === "published"
        ) {
          updatePayload.publish_status = "draft";
          updatePayload.scheduled_publish_at = null;
        }
      }
      if ("scheduled_publish_at" in updatePayload && updatePayload.scheduled_publish_at) {
        const dt = updatePayload.scheduled_publish_at instanceof Date
          ? updatePayload.scheduled_publish_at
          : new Date(String(updatePayload.scheduled_publish_at));
        if (Number.isNaN(dt.getTime())) {
          throw new ValidationError("Invalid scheduled_publish_at timestamp");
        }
        updatePayload.scheduled_publish_at = dt;
      }
    }

    if ("slug" in updatePayload && typeof updatePayload.slug === "string") {
      updatePayload.slug = updatePayload.slug.trim().replace(/^\/+|\/+$/g, "") || null;
    }

    if (variants && variants.length > 0) {
      const variantPrices = variants
        .map((v) => Number(v.price))
        .filter((n) => Number.isFinite(n) && n >= 0);
      if (variantPrices.length > 0) {
        updatePayload.price = Math.min(...variantPrices).toFixed(2);
      }
    }

    const nextPublishStatus = String(updatePayload.publish_status ?? currentProduct.publish_status);
    if (
      "publish_status" in updatePayload &&
      (nextPublishStatus === "published" || nextPublishStatus === "scheduled") &&
      currentProduct.publish_status !== nextPublishStatus
    ) {
      const [galleryRow] = await tx
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(productImages)
        .where(eq(productImages.product_id, productId));
      const readiness = evaluateProductPublishReadiness({
        product: { ...currentProduct, ...updatePayload },
        variants: variants ?? (explicitEmptyArray ? [] : currentVariants),
        galleryCount: Number(galleryRow?.cnt || 0),
      });
      if (!readiness.ready) {
        throw new AppError(
          `${API_MESSAGES.productNotReadyToPublish}: ${readiness.missing.join(", ")}`,
          400,
          "PUBLISH_READINESS_FAILED",
          { details: { missing: readiness.missing } },
        );
      }
    }

    // Field-level optimistic concurrency check
    if (!forceOverwrite) {
      const conflicts: ProductFieldConflict[] = [];
      const currentProductRecord = currentProduct as unknown as Record<string, unknown>;

      if (expectedFields) {
        for (const [field, expectedRaw] of Object.entries(expectedFields)) {
          if (!(field in updatePayload)) continue;
          const expectedVal = normalizeComparableValue(field, expectedRaw, PRODUCT_DECIMAL_FIELDS);
          const currentVal = normalizeComparableValue(field, currentProductRecord[field], PRODUCT_DECIMAL_FIELDS);
          const proposedVal = normalizeComparableValue(field, updatePayload[field], PRODUCT_DECIMAL_FIELDS);
          if (expectedVal !== currentVal && proposedVal !== currentVal) {
            conflicts.push({
              scope: "product",
              field,
              expected: expectedVal,
              current: currentVal,
              proposed: proposedVal,
            });
          }
        }
      }

      if (variantsKeyPresent && expectedVariants !== null) {
        const currentById = new Map(currentVariants.map((v) => [v.id, v]));
        const incomingById = new Map(
          (incomingVariants ?? [])
            .filter((v): v is VariantInput & { id: string } => Boolean(v.id))
            .map((v) => [v.id, v]),
        );
        const expectedIds = new Set<string>();

        for (const ev of expectedVariants) {
          if (!ev?.id) continue;
          expectedIds.add(ev.id);
          const currentVariant = currentById.get(ev.id);
          const incomingVariant = incomingById.get(ev.id);

          if (!currentVariant) {
            conflicts.push({
              scope: "variant",
              variant_id: ev.id,
              variant_label: ev.title ?? ev.sku ?? ev.id,
              field: "existence",
              expected: "present",
              current: "deleted",
              proposed: incomingVariant ? "updated" : "deleted",
            });
            continue;
          }

          const currentVariantRecord = currentVariant as unknown as Record<string, unknown>;
          const incomingVariantRecord = (incomingVariant ?? {}) as unknown as Record<string, unknown>;
          for (const [field, expectedRaw] of Object.entries(ev)) {
            if (field === "id") continue;
            const expectedVal = normalizeComparableValue(field, expectedRaw, VARIANT_DECIMAL_FIELDS);
            const currentVal = normalizeComparableValue(field, currentVariantRecord[field], VARIANT_DECIMAL_FIELDS);
            const proposedVal = incomingVariant
              ? normalizeComparableValue(field, incomingVariantRecord[field], VARIANT_DECIMAL_FIELDS)
              : null;
            if (expectedVal !== currentVal && proposedVal !== currentVal) {
              conflicts.push({
                scope: "variant",
                variant_id: ev.id,
                variant_label: currentVariant.title ?? currentVariant.sku ?? ev.id,
                field,
                expected: expectedVal,
                current: currentVal,
                proposed: proposedVal,
              });
            }
          }
        }

        // Detect newly added variants in DB that are absent from the client's snapshot
        for (const currentVariant of currentVariants) {
          if (!expectedIds.has(currentVariant.id) && !incomingById.has(currentVariant.id)) {
            conflicts.push({
              scope: "variant",
              variant_id: currentVariant.id,
              variant_label: currentVariant.title ?? currentVariant.sku ?? currentVariant.id,
              field: "existence",
              expected: "absent",
              current: "present",
              proposed: "deleted",
            });
          }
        }
      }

      if (conflicts.length > 0) {
        throw new ConflictError(API_MESSAGES.productConflict, "PRODUCT_CONFLICT", {
          conflicts,
          latestProduct: currentProduct,
          latestVariants: currentVariants,
        });
      }
    }

    const hasProductChanges = Object.keys(updatePayload).length > 0;
    if (hasProductChanges || variantsKeyPresent) {
      updatePayload.updated_at = new Date();
      try {
        await tx
          .update(products)
          .set(updatePayload as Partial<typeof products.$inferInsert>)
          .where(eq(products.id, productId));
      } catch (err) {
        if (isDuplicateEntryError(err)) {
          throw mapDuplicateProductError(err);
        }
        throw err;
      }
    }

    if (
      "slug" in updatePayload &&
      typeof updatePayload.slug === "string" &&
      updatePayload.slug.trim() &&
      currentProduct.slug &&
      currentProduct.slug !== updatePayload.slug.trim()
    ) {
      await upsertUrlRedirect(
        {
          old_path: `/products/${currentProduct.slug}`,
          new_path: `/products/${updatePayload.slug.trim()}`,
          status_code: 301,
          source: "product_slug_change",
          source_id: productId,
        },
        tx,
      );
    }

    if (explicitEmptyArray) {
      const allIds = currentVariants.map((v) => v.id);
      if (allIds.length > 0) {
        await deleteVariantsSafelyWithTx(productId, allIds, tx);
      }
    } else if (variants !== null) {
      await bulkSaveVariantsWithTx(productId, variants, tx);
    }

    const [updatedProduct] = await tx
      .select()
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);

    const updatedVariants = await tx
      .select()
      .from(productVariants)
      .where(eq(productVariants.product_id, productId))
      .orderBy(asc(productVariants.position));

    // Audit field and price changes atomically in the same transaction
    const changes: ProductFieldChange[] = [];
    const oldProductRecord = currentProduct as unknown as Record<string, unknown>;
    const newProductRecord = updatedProduct as unknown as Record<string, unknown>;

    for (const key of Object.keys(updatePayload)) {
      if (key === "updated_at") continue;
      const beforeVal = normalizeComparableValue(key, oldProductRecord[key], PRODUCT_DECIMAL_FIELDS);
      const afterVal = normalizeComparableValue(key, newProductRecord[key], PRODUCT_DECIMAL_FIELDS);
      if (beforeVal !== afterVal) {
        changes.push({
          scope: "product",
          field: key,
          before: beforeVal,
          after: afterVal,
        });
      }
    }

    if (variantsKeyPresent) {
      const oldById = new Map(currentVariants.map((v) => [v.id, v]));
      const newById = new Map(updatedVariants.map((v) => [v.id, v]));
      const auditedVariantFields = ["title", "sku", "barcode", "price", "compare_at_price", "cost"] as const;

      for (const oldVariant of currentVariants) {
        const nextVariant = newById.get(oldVariant.id);
        if (!nextVariant) {
          changes.push({
            scope: "variant",
            variant_id: oldVariant.id,
            variant_title: oldVariant.title,
            sku: oldVariant.sku,
            field: "deleted",
            before: oldVariant.price,
            after: null,
          });
          continue;
        }
        const oldRec = oldVariant as unknown as Record<string, unknown>;
        const nextRec = nextVariant as unknown as Record<string, unknown>;
        for (const field of auditedVariantFields) {
          const beforeVal = normalizeComparableValue(field, oldRec[field], VARIANT_DECIMAL_FIELDS);
          const afterVal = normalizeComparableValue(field, nextRec[field], VARIANT_DECIMAL_FIELDS);
          if (beforeVal !== afterVal) {
            changes.push({
              scope: "variant",
              variant_id: nextVariant.id,
              variant_title: nextVariant.title,
              sku: nextVariant.sku,
              field,
              before: beforeVal,
              after: afterVal,
            });
          }
        }
      }

      for (const nextVariant of updatedVariants) {
        if (!oldById.has(nextVariant.id)) {
          changes.push({
            scope: "variant",
            variant_id: nextVariant.id,
            variant_title: nextVariant.title,
            sku: nextVariant.sku,
            field: "created",
            before: null,
            after: nextVariant.price,
          });
        }
      }
    }

    const incomingAdjustments = Array.isArray(body.stock_adjustments)
      ? (body.stock_adjustments as ProductStockAdjustmentInput[])
      : [];
    const inventoryAdjustments: LocationInventoryMutationResult[] = [];
    const actorId = actor.staffId || actor.id || null;
    for (const adj of incomingAdjustments) {
      const targetStock = Number(adj?.target_stock);
      if (!Number.isInteger(targetStock) || targetStock < 0) {
        throw new ValidationError("target_stock must be a non-negative integer");
      }
      const res = await mutateLocationInventoryWithTx(tx, {
        productId,
        variantId: adj.variant_id ?? null,
        warehouseId: adj.warehouse_id ?? null,
        storeId: adj.store_id ?? null,
        mode: "adjust",
        quantity: targetStock,
        note: adj.note?.trim() || `Product edit adjustment (${updatedProduct.title})`,
        operatorId: actorId,
        referenceType: "product_edit",
        referenceId: productId,
        idempotencyKey: adj.idempotency_key ?? null,
        requireExplicitLocation: true,
        requireVariantIfMulti: updatedVariants.length > 0,
        // Absolute target: refuse if sales/receipts changed the stock since the editor loaded it.
        expectedStock: forceOverwrite ? null : (adj.expected_stock ?? null),
      });
      inventoryAdjustments.push(res);
    }

    if (changes.length > 0 || inventoryAdjustments.length > 0) {
      const priceChanged = changes.some(
        (c) =>
          (c.scope === "product" && PRODUCT_PRICE_AUDIT_FIELDS.has(c.field)) ||
          (c.scope === "variant" && VARIANT_PRICE_AUDIT_FIELDS.has(c.field)),
      );
      await logAction(
        {
          userId: actorId,
          action: priceChanged ? "product.price_update" : "product.update",
          entityType: "product",
          entityId: productId,
          details: {
            actor_id: actorId,
            actor_user_id: actor.id ?? null,
            actor_email: actor.email ?? null,
            actor_name: actor.name ?? null,
            product_title: updatedProduct.title,
            price_changed: priceChanged,
            forced_overwrite: forceOverwrite,
            changes,
            inventory_adjustments: inventoryAdjustments,
            source: "admin_product_edit",
          },
        },
        tx,
      );
    }

    return { data: updatedProduct, variants: updatedVariants, changes, inventory_adjustments: inventoryAdjustments };
  });
}
