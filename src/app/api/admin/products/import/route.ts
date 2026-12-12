import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { db } from "@/lib/db";
import { products, productVariants, categories } from "@/storage/database/shared/schema";
import { randomUUID } from "node:crypto";
import { normalizeProductPayload } from "@/services/admin/product-payload";
import { evaluateProductPublishReadiness } from "@/services/admin/product-lifecycle-service";
import { listProductTypes } from "@/services/admin/product-type-service";
import { eq, inArray } from "drizzle-orm";
import { API_MESSAGES, IMPORT_MESSAGES } from "@/lib/api-messages";
import { logActionSafely } from "@/services/admin/audit-service";

const PRODUCT_STATUSES = new Set(["active", "inactive", "sold"]);
// Plain decimal only: "1.234,56" would otherwise parse as 1.234 and silently misprice.
const DECIMAL_PATTERN = /^\d+(\.\d{1,4})?$/;

interface ImportProduct {
  product_id?: string;
  title: string;
  title_en?: string;
  title_pt?: string;
  description?: string;
  description_en?: string;
  description_pt?: string;
  price: string | number;
  compare_at_price?: string | number;
  cost_price?: string | number;
  category?: string;
  status?: string;
  type?: string;
  delivery_method?: string;
  duration?: string;
  barcode?: string;
  vendor?: string;
  collection?: string;
  tags?: string;
  meta_title?: string;
  meta_title_pt?: string;
  meta_description?: string;
  meta_description_pt?: string;
  variants?: string;
}

interface ParsedVariant {
  id?: string | null;
  title?: string | null;
  sku?: string | null;
  barcode?: string | null;
  price?: string | number | null;
  compare_at_price?: string | number | null;
  cost?: string | number | null;
  weight?: string | number | null;
  weight_unit?: string | null;
  stock?: string | number | null;
  option1?: string | null;
  option2?: string | null;
  option3?: string | null;
  image?: string | null;
  is_default?: boolean | string | number | null;
}

interface ImportPreviewRow {
  row: number;
  action: "create" | "update" | "error";
  product_id: string | null;
  title: string;
  matched_by: "product_id" | "barcode" | "variant_sku" | null;
  changes: string[];
  variant_count: number;
  error?: string;
}

function pickString(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null) return String(value).trim();
  }
  return "";
}

function optionalDecimal(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new Error(`${field} must be a non-negative number`);
  }
  return numeric.toFixed(2);
}

function stockOrZero(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    throw new Error("Variant stock must be a non-negative integer");
  }
  return numeric;
}

function boolValue(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  if (typeof value === "string") return ["1", "true", "yes", "y"].includes(value.trim().toLowerCase());
  return false;
}

function scalarValue(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number") return value;
  return String(value);
}

function boolLikeValue(value: unknown): boolean | string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean" || typeof value === "string" || typeof value === "number") return value;
  return String(value);
}

function parseVariants(raw: string, fallbackPrice: number): ParsedVariant[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) throw new Error("Variants JSON must be an array");
    return parsed.map((item) => {
      if (!item || typeof item !== "object") throw new Error("Each variant must be an object");
      const obj = item as Record<string, unknown>;
      return {
        id: obj.id ? String(obj.id).trim() : null,
        title: obj.title ? String(obj.title) : null,
        sku: obj.sku ? String(obj.sku) : null,
        barcode: obj.barcode ? String(obj.barcode) : null,
        price: scalarValue(obj.price) ?? fallbackPrice,
        compare_at_price: scalarValue(obj.compare_at_price),
        cost: scalarValue(obj.cost),
        weight: scalarValue(obj.weight),
        weight_unit: obj.weight_unit ? String(obj.weight_unit) : null,
        stock: scalarValue(obj.stock) ?? scalarValue(obj.inventory_quantity) ?? 0,
        option1: obj.option1 ? String(obj.option1) : null,
        option2: obj.option2 ? String(obj.option2) : null,
        option3: obj.option3 ? String(obj.option3) : null,
        image: obj.image ? String(obj.image) : null,
        is_default: boolLikeValue(obj.is_default),
      };
    });
  }

  return trimmed.split(";").filter(Boolean).map((item) => {
    const parts = item.split(":").map((s) => s.trim());
    return {
      title: parts[0] || null,
      price: parts[1] || fallbackPrice,
      stock: parts[2] || 0,
      sku: parts[3] || null,
      barcode: parts[4] || null,
      compare_at_price: parts[5] || null,
      cost: parts[6] || null,
      weight: parts[7] || null,
      weight_unit: parts[8] || null,
      image: parts[9] || null,
      is_default: parts[10] || null,
      option1: parts[11] || null,
      option2: parts[12] || null,
      option3: parts[13] || null,
    };
  });
}

const IMPORT_FIELD_ALIASES = {
  product_id: ["product_id", "Product_ID", "Product ID", "id"],
  title: ["title", "Title"],
  title_en: ["title_en", "Title_EN", "Title EN"],
  title_pt: ["title_pt", "Title_PT", "Title PT"],
  description: ["description", "Description"],
  description_en: ["description_en", "Description_EN", "Description EN"],
  description_pt: ["description_pt", "Description_PT", "Description PT"],
  price: ["price", "Price"],
  compare_at_price: ["compare_at_price", "Compare_At_Price", "Compare At Price", "Compare-at Price"],
  cost_price: ["cost_price", "Cost_Price", "Cost Price"],
  category: ["category", "Category"],
  status: ["status", "Status"],
  type: ["type", "Type"],
  delivery_method: ["delivery_method", "Delivery_Method", "Delivery Method"],
  duration: ["duration", "Duration"],
  barcode: ["barcode", "Barcode", "Variant Barcode"],
  vendor: ["vendor", "Vendor"],
  collection: ["collection", "Collection"],
  tags: ["tags", "Tags"],
  meta_title: ["meta_title", "Meta_Title", "Meta Title"],
  meta_title_pt: ["meta_title_pt", "Meta_Title_PT", "Meta Title PT"],
  meta_description: ["meta_description", "Meta_Description", "Meta Description"],
  meta_description_pt: ["meta_description_pt", "Meta_Description_PT", "Meta Description PT"],
  variants: ["variants", "Variants"],
} as const;

type ImportFieldKey = keyof typeof IMPORT_FIELD_ALIASES;

function hasImportColumn(rawRow: Record<string, unknown>, field: ImportFieldKey): boolean {
  return IMPORT_FIELD_ALIASES[field].some(
    (key) => Object.prototype.hasOwnProperty.call(rawRow, key) && rawRow[key] !== undefined,
  );
}

function mapRawImportRow(rawRow: Record<string, unknown>): {
  row: ImportProduct;
  presentColumns: Set<ImportFieldKey>;
} {
  const presentColumns = new Set<ImportFieldKey>();
  for (const field of Object.keys(IMPORT_FIELD_ALIASES) as ImportFieldKey[]) {
    if (hasImportColumn(rawRow, field)) {
      presentColumns.add(field);
    }
  }
  return {
    presentColumns,
    row: {
      product_id: pickString(rawRow, ...IMPORT_FIELD_ALIASES.product_id) || undefined,
      title: pickString(rawRow, ...IMPORT_FIELD_ALIASES.title),
      title_en: pickString(rawRow, ...IMPORT_FIELD_ALIASES.title_en),
      title_pt: pickString(rawRow, ...IMPORT_FIELD_ALIASES.title_pt),
      description: pickString(rawRow, ...IMPORT_FIELD_ALIASES.description),
      description_en: pickString(rawRow, ...IMPORT_FIELD_ALIASES.description_en),
      description_pt: pickString(rawRow, ...IMPORT_FIELD_ALIASES.description_pt),
      price: pickString(rawRow, ...IMPORT_FIELD_ALIASES.price),
      compare_at_price: pickString(rawRow, ...IMPORT_FIELD_ALIASES.compare_at_price),
      cost_price: pickString(rawRow, ...IMPORT_FIELD_ALIASES.cost_price),
      category: pickString(rawRow, ...IMPORT_FIELD_ALIASES.category),
      status: pickString(rawRow, ...IMPORT_FIELD_ALIASES.status).toLowerCase(),
      type: pickString(rawRow, ...IMPORT_FIELD_ALIASES.type).toLowerCase(),
      delivery_method: pickString(rawRow, ...IMPORT_FIELD_ALIASES.delivery_method),
      duration: pickString(rawRow, ...IMPORT_FIELD_ALIASES.duration),
      barcode: pickString(rawRow, ...IMPORT_FIELD_ALIASES.barcode),
      vendor: pickString(rawRow, ...IMPORT_FIELD_ALIASES.vendor),
      collection: pickString(rawRow, ...IMPORT_FIELD_ALIASES.collection),
      tags: pickString(rawRow, ...IMPORT_FIELD_ALIASES.tags),
      meta_title: pickString(rawRow, ...IMPORT_FIELD_ALIASES.meta_title),
      meta_title_pt: pickString(rawRow, ...IMPORT_FIELD_ALIASES.meta_title_pt),
      meta_description: pickString(rawRow, ...IMPORT_FIELD_ALIASES.meta_description),
      meta_description_pt: pickString(rawRow, ...IMPORT_FIELD_ALIASES.meta_description_pt),
      variants: pickString(rawRow, ...IMPORT_FIELD_ALIASES.variants),
    },
  };
}

async function resolveExistingProductForUpsert(
  row: ImportProduct,
  variantItems: ParsedVariant[],
): Promise<{
  existing: typeof products.$inferSelect | null;
  matchedBy: "product_id" | "barcode" | "variant_sku" | null;
  conflictError?: string;
}> {
  const pid = row.product_id?.trim();
  if (pid) {
    const [byId] = await db.select().from(products).where(eq(products.id, pid)).limit(1);
    if (byId) {
      return { existing: byId, matchedBy: "product_id" };
    }
  }

  const barcode = row.barcode?.trim();
  if (barcode) {
    const [byBarcode] = await db.select().from(products).where(eq(products.barcode, barcode)).limit(1);
    if (byBarcode) {
      return { existing: byBarcode, matchedBy: "barcode" };
    }
  }

  const variantSkus = Array.from(
    new Set(variantItems.map((item) => item.sku?.trim() || "").filter(Boolean)),
  );
  if (variantSkus.length > 0) {
    const matchedVariants = await db
      .select({ product_id: productVariants.product_id })
      .from(productVariants)
      .where(inArray(productVariants.sku, variantSkus));
    const distinctProductIds = Array.from(new Set(matchedVariants.map((item) => item.product_id)));
    if (distinctProductIds.length > 1) {
      return {
        existing: null,
        matchedBy: null,
        conflictError: "Variant SKUs in this row match multiple existing products; provide Product_ID",
      };
    }
    if (distinctProductIds.length === 1) {
      const [byVariant] = await db
        .select()
        .from(products)
        .where(eq(products.id, distinctProductIds[0]))
        .limit(1);
      if (byVariant) {
        return { existing: byVariant, matchedBy: "variant_sku" };
      }
    }
  }

  return { existing: null, matchedBy: null };
}

function summarizeProductDiff(
  existing: typeof products.$inferSelect,
  nextPayload: Record<string, unknown>,
  variantCount: number,
): string[] {
  const changes: string[] = [];
  const compareFields = [
    "title",
    "title_en",
    "title_pt",
    "price",
    "compare_at_price",
    "cost_price",
    "category_id",
    "status",
    "type",
    "barcode",
    "vendor",
    "collection",
    "tags",
    "meta_title",
    "meta_description",
  ] as const;

  for (const field of compareFields) {
    if (!(field in nextPayload)) continue;
    const prevRaw = existing[field];
    const nextRaw = nextPayload[field];
    const prevStr = prevRaw === null || prevRaw === undefined ? "" : String(prevRaw);
    const nextStr = nextRaw === null || nextRaw === undefined ? "" : String(nextRaw);
    if (field === "price" || field === "compare_at_price" || field === "cost_price") {
      if (prevStr === "" && nextStr === "") continue;
      if (Number(prevStr || 0) !== Number(nextStr || 0) || Boolean(prevStr) !== Boolean(nextStr)) {
        changes.push(`${field}: ${prevStr || "—"} -> ${nextStr || "—"}`);
      }
    } else if (prevStr !== nextStr) {
      changes.push(field);
    }
  }
  if (variantCount > 0) {
    changes.push(`variants (${variantCount})`);
  }
  return changes;
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    let actorUserId: string | null = null;
    try {
      const actor = await requireUser(request);
      actorUserId = actor.id;
    } catch {
      actorUserId = null;
    }
    const body = await request.json();
    const {
      products: importProducts,
      mode: rawMode,
      dry_run: rawDryRun,
    }: { products: ImportProduct[]; mode?: string; dry_run?: boolean } = body;
    const mode: "create" | "upsert" = rawMode === "upsert" ? "upsert" : "create";
    const dryRun = Boolean(rawDryRun);

    if (!importProducts || !Array.isArray(importProducts) || importProducts.length === 0) {
      return NextResponse.json({ error: "No products provided" }, { status: 400 });
    }

    // Fetch all categories for lookup
    const allCategories = await db.select().from(categories);
    const categoryMap = new Map<string, string>();
    for (const cat of allCategories) {
      if (cat.name) categoryMap.set(cat.name.toLowerCase(), cat.id);
      if (cat.name_en) categoryMap.set(cat.name_en.toLowerCase(), cat.id);
    }

    const { data: typeRows } = await listProductTypes({ active: true });
    const allowedTypes = new Set(typeRows.map((type) => type.code));
    const seenBarcodes = new Set<string>();
    const seenTargetProductIds = new Set<string>();

    let imported = 0;
    let created = 0;
    let updated = 0;
    let failed = 0;
    const errors: { row: number; error: string }[] = [];
    const warnings: { row: number; warning: string }[] = [];
    const previewRows: ImportPreviewRow[] = [];

    for (let i = 0; i < importProducts.length; i++) {
      const rawRow = importProducts[i] as unknown as Record<string, unknown>;
      const { row, presentColumns } = mapRawImportRow(rawRow);
      try {
        if (!row.title || !row.title.trim()) {
          throw new Error("Title is required");
        }
        if (row.price === undefined || row.price === null || row.price === "") {
          throw new Error("Price is required");
        }
        const parsedPrice = parseFloat(String(row.price));
        if (!DECIMAL_PATTERN.test(String(row.price).trim()) || !Number.isFinite(parsedPrice)) {
          throw new Error("Price must be a valid number");
        }

        let categoryId: string | null = null;
        if (row.category && row.category.trim()) {
          const found = categoryMap.get(row.category.trim().toLowerCase());
          if (found) categoryId = found;
        }
        if (!categoryId) {
          throw new Error("Category is required and must match an existing category");
        }

        if (row.type && !allowedTypes.has(row.type)) {
          throw new Error(IMPORT_MESSAGES.unknownProductType(row.type));
        }
        if (row.status && !PRODUCT_STATUSES.has(row.status)) {
          throw new Error(IMPORT_MESSAGES.invalidProductStatus(row.status));
        }

        const barcode = row.barcode?.trim();
        if (barcode && seenBarcodes.has(barcode)) {
          throw new Error(IMPORT_MESSAGES.duplicateBarcode(barcode));
        }

        const variantItems = row.variants && row.variants.trim()
          ? parseVariants(row.variants, parsedPrice)
          : [];
        if (variantItems.some((variant) => stockOrZero(variant.stock) !== 0)) {
          // Exported files carry stock; it is not imported here (stock is location-aware).
          warnings.push({ row: i + 1, warning: IMPORT_MESSAGES.variantStockIgnored });
        }

        const now = new Date();
        let resolvedCreateStatus = row.status || "active";
        let createPublishStatus: "published" | "draft" = resolvedCreateStatus === "active" ? "published" : "draft";
        if (createPublishStatus === "published") {
          const createReadiness = evaluateProductPublishReadiness({
            product: {
              title: row.title.trim(),
              category_id: categoryId || "",
              price: parsedPrice.toFixed(2),
              cost_price: row.cost_price,
              image_key: null,
              title_pt: row.title_pt?.trim() || null,
              description_pt: row.description_pt || null,
              meta_title: row.meta_title?.trim() || null,
              meta_description: row.meta_description?.trim() || null,
            },
            variants: variantItems.map((v) => ({ cost: v.cost, price: v.price })),
            galleryCount: 0,
          });
          if (!createReadiness.ready) {
            resolvedCreateStatus = "inactive";
            createPublishStatus = "draft";
            warnings.push({ row: i + 1, warning: IMPORT_MESSAGES.keptDraftNotReady(createReadiness.missing) });
          }
        }

        const fullCreateFields = normalizeProductPayload({
          title: row.title.trim(),
          title_en: row.title_en?.trim() || null,
          title_pt: row.title_pt?.trim() || null,
          description: row.description || null,
          description_en: row.description_en || null,
          description_pt: row.description_pt || null,
          price: parsedPrice.toFixed(2),
          compare_at_price: row.compare_at_price,
          cost_price: row.cost_price,
          category_id: categoryId || "",
          type: row.type || "service",
          status: resolvedCreateStatus,
          publish_status: createPublishStatus,
          published_at: createPublishStatus === "published" ? now : null,
          delivery_method: row.delivery_method || null,
          duration: row.duration || null,
          barcode: row.barcode,
          vendor: row.vendor,
          collection: row.collection,
          tags: row.tags,
          meta_title: row.meta_title?.trim() || null,
          meta_title_pt: row.meta_title_pt?.trim() || null,
          meta_description: row.meta_description?.trim() || null,
          meta_description_pt: row.meta_description_pt?.trim() || null,
        });

        let existingProduct: typeof products.$inferSelect | null = null;
        let matchedBy: "product_id" | "barcode" | "variant_sku" | null = null;

        if (mode === "create") {
          if (barcode) {
            const [existing] = await db
              .select({ id: products.id })
              .from(products)
              .where(eq(products.barcode, barcode))
              .limit(1);
            if (existing) {
              throw new Error(IMPORT_MESSAGES.duplicateBarcode(barcode));
            }
          }
        } else {
          const resolution = await resolveExistingProductForUpsert(row, variantItems);
          if (resolution.conflictError) {
            throw new Error(resolution.conflictError);
          }
          existingProduct = resolution.existing;
          matchedBy = resolution.matchedBy;
          if (existingProduct) {
            if (seenTargetProductIds.has(existingProduct.id)) {
              throw new Error(`Product ${existingProduct.title} (${existingProduct.id}) appears more than once in this file`);
            }
            seenTargetProductIds.add(existingProduct.id);
          }
          // Enforce barcode uniqueness on upsert too (excluding the matched product itself)
          if (barcode) {
            const [barcodeOwner] = await db
              .select({ id: products.id })
              .from(products)
              .where(eq(products.barcode, barcode))
              .limit(1);
            if (barcodeOwner && (!existingProduct || barcodeOwner.id !== existingProduct.id)) {
              throw new Error(IMPORT_MESSAGES.duplicateBarcode(barcode));
            }
          }
        }

        // In upsert mode, only update columns actually present in the CSV headers
        // so omitted optional / PT columns are NEVER wiped to NULL.
        let upsertUpdateFields: Record<string, unknown> = fullCreateFields;
        if (existingProduct) {
          const rawUpdate: Record<string, unknown> = {
            title: row.title.trim(),
            price: parsedPrice.toFixed(2),
            category_id: categoryId || "",
          };
          const optionalUpsertMap: Array<[ImportFieldKey, string, unknown]> = [
            ["title_en", "title_en", row.title_en?.trim() || null],
            ["title_pt", "title_pt", row.title_pt?.trim() || null],
            ["description", "description", row.description || null],
            ["description_en", "description_en", row.description_en || null],
            ["description_pt", "description_pt", row.description_pt || null],
            ["compare_at_price", "compare_at_price", row.compare_at_price],
            ["cost_price", "cost_price", row.cost_price],
            ["delivery_method", "delivery_method", row.delivery_method || null],
            ["duration", "duration", row.duration || null],
            ["barcode", "barcode", row.barcode],
            ["vendor", "vendor", row.vendor],
            ["collection", "collection", row.collection],
            ["tags", "tags", row.tags],
            ["meta_title", "meta_title", row.meta_title?.trim() || null],
            ["meta_title_pt", "meta_title_pt", row.meta_title_pt?.trim() || null],
            ["meta_description", "meta_description", row.meta_description?.trim() || null],
            ["meta_description_pt", "meta_description_pt", row.meta_description_pt?.trim() || null],
          ];
          for (const [csvKey, dbKey, value] of optionalUpsertMap) {
            if (presentColumns.has(csvKey)) {
              rawUpdate[dbKey] = value;
            }
          }
          if (presentColumns.has("type") && row.type) {
            rawUpdate.type = row.type;
          }
          if (presentColumns.has("status") && row.status) {
            if (row.status === "active") {
              const mergedProduct = { ...existingProduct, ...rawUpdate };
              const upsertReadiness = evaluateProductPublishReadiness({
                product: mergedProduct,
                variants: variantItems.map((v) => ({ cost: v.cost, price: v.price })),
                galleryCount: existingProduct.image_key ? 1 : 0,
              });
              if (upsertReadiness.ready) {
                rawUpdate.status = "active";
                rawUpdate.publish_status = "published";
                rawUpdate.published_at = existingProduct.published_at ?? now;
                rawUpdate.scheduled_publish_at = null;
                rawUpdate.archived_at = null;
              } else {
                rawUpdate.status = "inactive";
                rawUpdate.publish_status =
                  existingProduct.publish_status === "archived" ? "archived" : "draft";
                rawUpdate.scheduled_publish_at = null;
                warnings.push({ row: i + 1, warning: IMPORT_MESSAGES.keptDraftNotReady(upsertReadiness.missing) });
              }
            } else {
              rawUpdate.status = row.status;
              rawUpdate.publish_status =
                existingProduct.publish_status === "archived" ? "archived" : "draft";
              rawUpdate.scheduled_publish_at = null;
            }
          }
          upsertUpdateFields = normalizeProductPayload(rawUpdate);
        }

        if (barcode) {
          seenBarcodes.add(barcode);
        }

        if (dryRun) {
          // Validate numeric variant values in dry-run without mutating DB.
          for (let j = 0; j < variantItems.length; j++) {
            const v = variantItems[j];
            optionalDecimal(v.price ?? parsedPrice, `Variant #${j + 1} price`);
            optionalDecimal(v.compare_at_price, `Variant #${j + 1} compare_at_price`);
            optionalDecimal(v.cost, `Variant #${j + 1} cost`);
            optionalDecimal(v.weight, `Variant #${j + 1} weight`);
          }
          if (existingProduct) {
            updated++;
            imported++;
            previewRows.push({
              row: i + 1,
              action: "update",
              product_id: existingProduct.id,
              title: row.title.trim(),
              matched_by: matchedBy,
              changes: summarizeProductDiff(existingProduct, upsertUpdateFields, variantItems.length),
              variant_count: variantItems.length,
            });
          } else {
            created++;
            imported++;
            previewRows.push({
              row: i + 1,
              action: "create",
              product_id: row.product_id?.trim() || null,
              title: row.title.trim(),
              matched_by: null,
              changes: ["create"],
              variant_count: variantItems.length,
            });
          }
          continue;
        }

        if (existingProduct) {
          const targetProductId = existingProduct.id;
          // Preserve image_key, product_images gallery rows, and location inventory when upserting CSV metadata.
          await db.transaction(async (tx) => {
            await tx
              .update(products)
              .set({
                ...(upsertUpdateFields as Partial<typeof products.$inferInsert>),
                updated_at: new Date(),
              })
              .where(eq(products.id, targetProductId));

            if (variantItems.length > 0) {
              const existingVariants = await tx
                .select()
                .from(productVariants)
                .where(eq(productVariants.product_id, targetProductId));
              const byVariantId = new Map(existingVariants.map((v) => [v.id, v]));
              const byVariantSku = new Map(
                existingVariants.filter((v) => Boolean(v.sku)).map((v) => [String(v.sku), v]),
              );
              const byVariantBarcode = new Map(
                existingVariants.filter((v) => Boolean(v.barcode)).map((v) => [String(v.barcode), v]),
              );
              const explicitDefaultIndex = variantItems.findIndex((v) => boolValue(v.is_default));
              let nextPosition =
                existingVariants.reduce((maxPos, v) => Math.max(maxPos, Number(v.position || 0)), 0) + 1;

              for (let j = 0; j < variantItems.length; j++) {
                const variant = variantItems[j];
                const match =
                  (variant.id ? byVariantId.get(variant.id) : undefined) ||
                  (variant.sku ? byVariantSku.get(variant.sku.trim()) : undefined) ||
                  (variant.barcode ? byVariantBarcode.get(variant.barcode.trim()) : undefined);

                const priceStr =
                  optionalDecimal(variant.price ?? parsedPrice, `Variant #${j + 1} price`) ||
                  parsedPrice.toFixed(2);
                const compareAtStr = optionalDecimal(variant.compare_at_price, `Variant #${j + 1} compare_at_price`);
                const costStr = optionalDecimal(variant.cost, `Variant #${j + 1} cost`);
                const weightStr = optionalDecimal(variant.weight, `Variant #${j + 1} weight`);

                if (match) {
                  await tx
                    .update(productVariants)
                    .set({
                      title: variant.title || match.title || null,
                      sku: variant.sku || null,
                      barcode: variant.barcode || null,
                      price: priceStr,
                      compare_at_price: compareAtStr,
                      cost: costStr,
                      weight: weightStr,
                      weight_unit: variant.weight_unit || match.weight_unit || "kg",
                      option1: variant.option1 || null,
                      option2: variant.option2 || null,
                      option3: variant.option3 || null,
                      image: variant.image || match.image || null,
                      is_default:
                        explicitDefaultIndex >= 0 ? j === explicitDefaultIndex : match.is_default,
                    } as Partial<typeof productVariants.$inferInsert>)
                    .where(eq(productVariants.id, match.id));
                } else {
                  await tx.insert(productVariants).values({
                    id: variant.id && !byVariantId.has(variant.id) ? variant.id : randomUUID(),
                    product_id: targetProductId,
                    title: variant.title || null,
                    sku: variant.sku || null,
                    barcode: variant.barcode || null,
                    price: priceStr,
                    compare_at_price: compareAtStr,
                    cost: costStr,
                    weight: weightStr,
                    weight_unit: variant.weight_unit || "kg",
                    option1: variant.option1 || null,
                    option2: variant.option2 || null,
                    option3: variant.option3 || null,
                    image: variant.image || null,
                    is_default: explicitDefaultIndex >= 0 ? j === explicitDefaultIndex : false,
                    position: nextPosition++,
                  } as typeof productVariants.$inferInsert);
                }
              }
            }
          });
          updated++;
          imported++;
        } else {
          const productId = mode === "upsert" && row.product_id?.trim() ? row.product_id.trim() : randomUUID();
          // Product and variants commit together so a bad variant cannot leave a half-imported product.
          await db.transaction(async (tx) => {
            await tx.insert(products).values({
              ...fullCreateFields,
              id: productId,
              price: parsedPrice.toFixed(2),
              seller_id: actorUserId || "admin",
              created_at: new Date(),
              updated_at: new Date(),
            } as typeof products.$inferInsert);

            if (variantItems.length > 0) {
              const explicitDefaultIndex = variantItems.findIndex((v) => boolValue(v.is_default));
              for (let j = 0; j < variantItems.length; j++) {
                const variant = variantItems[j];
                await tx.insert(productVariants).values({
                  id: randomUUID(),
                  product_id: productId,
                  title: variant.title || null,
                  sku: variant.sku || null,
                  barcode: variant.barcode || null,
                  price: optionalDecimal(variant.price ?? parsedPrice, `Variant #${j + 1} price`) || parsedPrice.toFixed(2),
                  compare_at_price: optionalDecimal(variant.compare_at_price, `Variant #${j + 1} compare_at_price`),
                  cost: optionalDecimal(variant.cost, `Variant #${j + 1} cost`),
                  weight: optionalDecimal(variant.weight, `Variant #${j + 1} weight`),
                  weight_unit: variant.weight_unit || "kg",
                  option1: variant.option1 || null,
                  option2: variant.option2 || null,
                  option3: variant.option3 || null,
                  image: variant.image || null,
                  is_default: explicitDefaultIndex >= 0 ? j === explicitDefaultIndex : j === 0,
                  position: j + 1,
                } as typeof productVariants.$inferInsert);
              }
            }
          });
          created++;
          imported++;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : API_MESSAGES.unknownError;
        errors.push({ row: i + 1, error: msg });
        failed++;
        if (dryRun) {
          previewRows.push({
            row: i + 1,
            action: "error",
            product_id: row.product_id?.trim() || null,
            title: row.title || `#${i + 1}`,
            matched_by: null,
            changes: [],
            variant_count: 0,
            error: msg,
          });
        }
      }
    }

    if (!dryRun && imported > 0 && "insert" in db) {
      await logActionSafely({
        userId: actorUserId,
        action: mode === "upsert" ? "csv_upsert_import" : "csv_create_import",
        entityType: "product",
        details: {
          source: "csv_import",
          mode,
          total: importProducts.length,
          imported,
          created,
          updated,
          failed,
        },
      });
    }

    return NextResponse.json({
      dry_run: dryRun,
      mode,
      imported,
      created,
      updated,
      failed,
      total: importProducts.length,
      preview_rows: dryRun ? previewRows.slice(0, 100) : undefined,
      errors: errors.length > 0 ? errors : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
