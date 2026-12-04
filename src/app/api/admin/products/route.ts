import { NextResponse } from "next/server";
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import {
  bulkDeleteProducts,
  bulkUpdateProductsCatalog,
  bulkUpdateProductsStatus,
  listAdminProducts,
} from "@/services/admin/products-service";
import {
  applyBulkSkuEdit,
  previewBulkSkuEdit,
  resolveTargetProductIds,
  type BulkSelectionScope,
  type BulkSkuEditRules,
} from "@/services/admin/product-bulk-service";
import { logActionSafely, logAction } from "@/services/admin/audit-service";
import {
  evaluateProductPublishReadiness,
  parsePublishStatus,
  statusForPublishState,
} from "@/services/admin/product-lifecycle-service";
import { db } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { categories, productImages, products, productVariants } from "@/storage/database/shared/schema";
import { asc, eq } from "drizzle-orm";
import { AppError, ConflictError, ValidationError } from "@/lib/errors";
import { normalizeProductPayload } from "@/services/admin/product-payload";
import { isAllowedImageUrl } from "@/lib/image-url";
import { API_MESSAGES } from "@/lib/api-messages";
import { mutateLocationInventoryWithTx } from "@/services/admin/location-inventory-service";

const PRODUCT_STATUSES = new Set(["active", "inactive", "sold"]);
const TAG_MODES = new Set(["add", "remove", "replace"]);

function extractSelectionScope(body: Record<string, unknown>): BulkSelectionScope {
  const selectionMode = body.selection_mode === "matching" ? "matching" : "explicit";
  const granularity = body.granularity === "sku" ? "sku" : "product";
  const rawIds = Array.isArray(body.ids)
    ? body.ids.map((id) => String(id || "").trim()).filter(Boolean)
    : undefined;
  const rawExcluded = Array.isArray(body.excluded_ids)
    ? body.excluded_ids.map((id) => String(id || "").trim()).filter(Boolean)
    : undefined;
  const filters =
    body.filters && typeof body.filters === "object"
      ? (body.filters as Record<string, unknown>)
      : undefined;

  return {
    ids: rawIds,
    selection_mode: selectionMode,
    granularity,
    filters: filters
      ? {
          search: typeof filters.search === "string" ? filters.search : undefined,
          type: typeof filters.type === "string" ? filters.type : undefined,
          status: typeof filters.status === "string" ? filters.status : undefined,
          view: typeof filters.view === "string" ? filters.view : undefined,
          categoryId:
            typeof filters.category_id === "string"
              ? filters.category_id
              : typeof filters.categoryId === "string"
                ? filters.categoryId
                : undefined,
          supplierId:
            typeof filters.supplier_id === "string"
              ? filters.supplier_id
              : typeof filters.supplierId === "string"
                ? filters.supplierId
                : undefined,
          granularity: filters.granularity === "sku" ? "sku" : "product",
        }
      : undefined,
    excluded_ids: rawExcluded,
  };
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

function hasOwn(input: Record<string, unknown>, key: string) {
  return Object.prototype.hasOwnProperty.call(input, key);
}

function cleanOptionalText(value: unknown, maxLength: number, label: string): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.length > maxLength) {
    throw new ValidationError(`${label} must be ${maxLength} characters or less`);
  }
  return text;
}

function cleanTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return Array.from(new Set(value.map((item) => String(item || "").trim()).filter(Boolean)));
  }
  return Array.from(new Set(String(value || "").split(/[,，\n]/).map((item) => item.trim()).filter(Boolean)));
}

export async function GET(request: Request) {
  try {
    await requireStaffRole(request, ['admin', 'operator']);
    const { searchParams } = new URL(request.url);
    const page = Number(searchParams.get("page"));
    const pageSize = Number(searchParams.get("pageSize"));
    const granularityParam = searchParams.get("granularity");
    const granularity = granularityParam === "sku" ? "sku" : "product";
    const result = await listAdminProducts({
      search: searchParams.get("search") || undefined,
      type: searchParams.get("type") || undefined,
      status: searchParams.get("status") || undefined,
      view: searchParams.get("view") || undefined,
      categoryId: searchParams.get("category_id") || searchParams.get("category") || undefined,
      supplierId: searchParams.get("supplier_id") || searchParams.get("supplier") || undefined,
      granularity,
      page: Number.isFinite(page) ? page : undefined,
      pageSize: Number.isFinite(pageSize) ? pageSize : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireStaffRole(request, ['admin', 'operator']);
    const user = await requireUser(request);
    const body = await request.json();

    // 客户端校验：变体存在时 price 可省略（后端自动推导）
    const hasVariants = Array.isArray(body.variants) && body.variants.length > 0;
    const priceMissing = body.price === undefined || body.price === null || body.price === "";

    if (!body.title || !body.category_id || !body.type) {
      return NextResponse.json({ error: "title, category_id, and type are required" }, { status: 400 });
    }
    if (priceMissing && !hasVariants) {
      return NextResponse.json({ error: "price is required when no variants are provided" }, { status: 400 });
    }

    const sellerId = body.seller_id || user.staffId || user.id;
    const variants = hasVariants ? body.variants : null;
    const rawImages = Array.isArray(body.images) ? (body.images as Array<Record<string, unknown>>) : [];
    const validImages = rawImages
      .map((img, index) => ({
        src: typeof img.src === "string" ? img.src.trim() : "",
        original_url: typeof img.original_url === "string" ? img.original_url.trim() : "",
        alt: typeof img.alt === "string" ? img.alt.trim() : "",
        variant_id: typeof img.variant_id === "string" ? img.variant_id.trim() : "",
        position: Number.isFinite(Number(img.position)) ? Number(img.position) : index + 1,
        mirror_status:
          typeof img.mirror_status === "string" && ["pending", "mirrored", "failed", "skipped"].includes(img.mirror_status.trim())
            ? img.mirror_status.trim()
            : "skipped",
      }))
      .filter((img) => Boolean(img.src));

    if (validImages.some((img) => !isAllowedImageUrl(img.src, true) || (img.original_url && !isAllowedImageUrl(img.original_url, true)))) {
      return NextResponse.json({ error: API_MESSAGES.invalidImageUrl }, { status: 400 });
    }

    const rawStockAdjustments = Array.isArray(body.initial_stock_adjustments)
      ? (body.initial_stock_adjustments as Array<Record<string, unknown>>)
      : [];

    // 事务化：商品 + 变体 + 初始库存 + 图库原子写入，失败整单回滚
    const result = await db.transaction(async (tx) => {
      const productId = randomUUID();

      // 兜底价：有变体时取最低变体价，否则严格校验非负有限数字
      let effectivePrice = "0.00";
      if (variants && variants.length > 0) {
        const variantPrices = variants
          .map((v: { price?: string | number }) => Number(v.price))
          .filter((n: number) => Number.isFinite(n) && n >= 0);
        if (variantPrices.length === 0) {
          throw new ValidationError("所有变体均无合法价格（价格不能为空、非数字或负数）");
        }
        effectivePrice = Math.min(...variantPrices).toFixed(2);
      } else {
        const rawPrice = typeof body.price === "string" ? body.price.trim() : body.price;
        const parsedPrice =
          rawPrice === null || rawPrice === undefined || rawPrice === "" || typeof rawPrice === "boolean"
            ? NaN
            : Number(rawPrice);
        if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
          throw new ValidationError("price must be a non-negative number");
        }
        effectivePrice = parsedPrice.toFixed(2);
      }

      const rawPublishStatus = body.publish_status !== undefined && body.publish_status !== null && String(body.publish_status).trim() !== ""
        ? parsePublishStatus(body.publish_status)
        : null;
      const effectiveStatus = rawPublishStatus
        ? statusForPublishState(rawPublishStatus)
        : String(body.status || "active");
      const publishStatus = rawPublishStatus ?? (effectiveStatus === "inactive" ? "draft" : "published");
      const now = new Date();
      let scheduledAt: Date | null = null;

      if (publishStatus === "scheduled") {
        if (!body.scheduled_publish_at) {
          throw new ValidationError("Scheduled publish date and time is required");
        }
        scheduledAt = new Date(String(body.scheduled_publish_at));
        if (Number.isNaN(scheduledAt.getTime())) {
          throw new ValidationError("Invalid scheduled_publish_at timestamp");
        }
      }

      if (publishStatus === "published" || publishStatus === "scheduled") {
        const readiness = evaluateProductPublishReadiness({
          product: { ...body, price: effectivePrice },
          variants: (variants ?? []) as Array<{ cost?: unknown; price?: unknown }>,
          galleryCount: validImages.length,
        });
        if (!readiness.ready) {
          throw new AppError(
            `Product is missing required fields before publishing: ${readiness.missing.join(", ")}`,
            400,
            "PUBLISH_READINESS_FAILED",
            { details: { missing: readiness.missing } },
          );
        }
      }

      // 构建商品 payload（去掉非列字段，slug 去首尾斜杠）
      const normalizedSlug =
        typeof body.slug === "string"
          ? body.slug.trim().replace(/^\/+|\/+$/g, "") || null
          : body.slug;
      const productPayload: Record<string, unknown> = {
        ...body,
        ...(body.slug !== undefined ? { slug: normalizedSlug } : {}),
        id: productId,
        price: effectivePrice,
        status: effectiveStatus,
        publish_status: publishStatus,
        scheduled_publish_at: scheduledAt,
        published_at: publishStatus === "published" ? now : null,
        archived_at: publishStatus === "archived" ? now : null,
        seller_id: sellerId,
      };
      delete productPayload.variants;
      delete productPayload.images;
      delete productPayload.initial_stock_adjustments;

      try {
        await tx.insert(products).values(normalizeProductPayload(productPayload) as typeof products.$inferInsert);
      } catch (err) {
        if (isDuplicateEntryError(err)) {
          throw mapDuplicateProductError(err);
        }
        throw err;
      }

      // 写入变体（如果有）
      let createdVariantIds: string[] = [];
      if (variants && variants.length > 0) {
        const { bulkSaveVariantsWithTx } = await import("@/services/products/variant-service");
        const savedVariants = await bulkSaveVariantsWithTx(productId, variants, tx);
        createdVariantIds = savedVariants.ids;
      }

      // 写入初始图库（如果有）
      const createdImages: Array<typeof productImages.$inferInsert> = [];
      for (const img of validImages) {
        const row: typeof productImages.$inferInsert = {
          id: randomUUID(),
          product_id: productId,
          variant_id: img.variant_id || null,
          src: img.src,
          original_url: img.original_url || img.src,
          mirror_status: img.mirror_status,
          alt: img.alt || null,
          position: img.position,
        };
        await tx.insert(productImages).values(row);
        createdImages.push(row);
      }

      // 写入初始分地点库存（如果创建时指定了仓库/门店和初始库存）
      for (const adj of rawStockAdjustments) {
        const targetStock = Number(adj.target_stock);
        if (!Number.isInteger(targetStock) || targetStock < 0) {
          throw new ValidationError("Initial stock must be a non-negative integer");
        }
        const varIdx = adj.variant_index !== undefined && adj.variant_index !== null
          ? Number(adj.variant_index)
          : null;
        const resolvedVariantId =
          typeof adj.variant_id === "string" && adj.variant_id.trim()
            ? adj.variant_id.trim()
            : varIdx !== null && Number.isInteger(varIdx) && varIdx >= 0
              ? (createdVariantIds[varIdx] ?? null)
              : null;

        await mutateLocationInventoryWithTx(tx, {
          productId,
          variantId: resolvedVariantId,
          warehouseId: typeof adj.warehouse_id === "string" && adj.warehouse_id.trim() ? adj.warehouse_id.trim() : null,
          storeId: typeof adj.store_id === "string" && adj.store_id.trim() ? adj.store_id.trim() : null,
          mode: "adjust",
          quantity: targetStock,
          note: typeof adj.note === "string" && adj.note.trim() ? adj.note.trim() : "Initial stock on product creation",
          operatorId: user.staffId || user.id,
          referenceType: "product_create",
          referenceId: productId,
          idempotencyKey: typeof adj.idempotency_key === "string" && adj.idempotency_key.trim() ? adj.idempotency_key.trim() : null,
          requireExplicitLocation: true,
          requireVariantIfMulti: true,
        });
      }

      await logAction(
        {
          userId: user.staffId || user.id,
          action: "product.create",
          entityType: "product",
          entityId: productId,
          details: {
            source: "admin_product_create",
            title: String(body.title),
            publish_status: publishStatus,
            status: effectiveStatus,
          },
        },
        tx,
      );

      const [created] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      const createdVariants = variants && variants.length > 0
        ? await tx
            .select()
            .from(productVariants)
            .where(eq(productVariants.product_id, productId))
            .orderBy(asc(productVariants.position))
        : [];
      return { data: created, variants: createdVariants, images: createdImages };
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("[POST /api/admin/products] 创建商品失败:", err);
    if (isDuplicateEntryError(err)) {
      return errorResponse(mapDuplicateProductError(err));
    }
    return errorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action || "").trim();
    const scope = extractSelectionScope(body);
    const ipAddress =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      null;

    if (action === "preview_sku_edit") {
      const rules = (body.rules && typeof body.rules === "object" ? body.rules : {}) as BulkSkuEditRules;
      const result = await previewBulkSkuEdit(scope, rules);
      return NextResponse.json({ success: true, data: result });
    }

    if (action === "bulk_sku_edit") {
      const rules = (body.rules && typeof body.rules === "object" ? body.rules : {}) as BulkSkuEditRules;
      const result = await applyBulkSkuEdit(scope, rules, {
        userId: user.id,
        ipAddress,
      });
      return NextResponse.json({ success: true, data: result });
    }

    const ids = await resolveTargetProductIds(scope);

    if (action === "set_status") {
      const status = String(body.status || "").trim();
      if (!PRODUCT_STATUSES.has(status)) {
        throw new ValidationError("Invalid product status");
      }
      const result = await bulkUpdateProductsStatus(ids, status);
      await logActionSafely({
        userId: user.id,
        action: "bulk_product_status",
        entityType: "product",
        entityId: ids[0],
        ipAddress,
        details: {
          source: scope.selection_mode === "matching" ? "bulk_matching_filter" : "bulk_selected",
          status,
          count: ids.length,
          product_ids: ids.slice(0, 50),
        },
      });
      return NextResponse.json({ success: true, data: result });
    }

    if (action === "update_catalog") {
      const rawFields = body.fields && typeof body.fields === "object"
        ? (body.fields as Record<string, unknown>)
        : {};
      const fields: {
        category_id?: string;
        vendor?: string | null;
        collection?: string | null;
      } = {};

      if (hasOwn(rawFields, "category_id")) {
        const categoryId = cleanOptionalText(rawFields.category_id, 36, "category_id");
        if (!categoryId) throw new ValidationError("category_id cannot be empty");
        const [category] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, categoryId)).limit(1);
        if (!category) throw new ValidationError("Category does not exist");
        fields.category_id = categoryId;
      }
      if (hasOwn(rawFields, "vendor")) {
        fields.vendor = cleanOptionalText(rawFields.vendor, 150, "vendor");
      }
      if (hasOwn(rawFields, "collection")) {
        fields.collection = cleanOptionalText(rawFields.collection, 150, "collection");
      }

      let tags: { mode: "add" | "remove" | "replace"; values: string[] } | undefined;
      if (body.tags && typeof body.tags === "object") {
        const rawTags = body.tags as Record<string, unknown>;
        const mode = String(rawTags.mode || "").trim();
        if (!TAG_MODES.has(mode)) throw new ValidationError("Invalid tag update mode");
        const values = cleanTags(rawTags.values);
        if (values.length === 0) throw new ValidationError("Enter at least one tag");
        if (values.some((tag) => tag.length > 80)) throw new ValidationError("Each tag must be 80 characters or less");
        tags = { mode: mode as "add" | "remove" | "replace", values };
      }

      if (Object.keys(fields).length === 0 && !tags) {
        throw new ValidationError("Choose at least one catalog field to update");
      }

      const result = await bulkUpdateProductsCatalog(ids, { ...fields, tags });
      await logActionSafely({
        userId: user.id,
        action: "bulk_product_catalog",
        entityType: "product",
        entityId: ids[0],
        ipAddress,
        details: {
          source: scope.selection_mode === "matching" ? "bulk_matching_filter" : "bulk_selected",
          fields,
          tags: tags || null,
          count: ids.length,
          product_ids: ids.slice(0, 50),
        },
      });
      return NextResponse.json({ success: true, data: result });
    }

    if (action === "delete") {
      const result = await bulkDeleteProducts(ids);
      await logActionSafely({
        userId: user.id,
        action: "bulk_product_delete",
        entityType: "product",
        entityId: ids[0],
        ipAddress,
        details: {
          source: scope.selection_mode === "matching" ? "bulk_matching_filter" : "bulk_selected",
          count: ids.length,
          product_ids: ids.slice(0, 50),
        },
      });
      return NextResponse.json({ success: true, data: result });
    }

    throw new ValidationError("Unsupported bulk product action");
  } catch (err) {
    return errorResponse(err);
  }
}
