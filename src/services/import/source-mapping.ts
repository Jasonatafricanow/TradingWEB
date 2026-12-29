/**
 * external_source_mappings 通用 CRUD
 *
 * 用于追踪外部源（Shopify/Woo/Magento）原始 ID 和 tradingWEB 本地 record 的对应关系。
 * 所有 receiver（products/customers/orders）在写入本地表后必须调 upsertMapping 留下交叉引用。
 * 二次同源导入靠 unique key (source, source_store, source_type, source_id) 自然 UPSERT。
 */
import { db } from "@/lib/db";
import { externalSourceMappings, products, productVariants } from "@/storage/database/shared/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { ImportSource } from "@/types/import-contract";

/** db.transaction 的 tx 也能用，故声明宽类型 */
export type DbLike = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

interface MappingKey {
  source: ImportSource;
  source_store: string;
  source_type: string;
  source_id: string;
}

interface MappingLookup {
  local_table: string;
  local_id: string;
}

/** 单条查询；找不到返回 null */
export async function findMapping(
  key: MappingKey,
  dbLike: DbLike = db
): Promise<MappingLookup | null> {
  const rows = await dbLike
    .select({
      local_table: externalSourceMappings.local_table,
      local_id: externalSourceMappings.local_id,
    })
    .from(externalSourceMappings)
    .where(
      and(
        eq(externalSourceMappings.source, key.source),
        eq(externalSourceMappings.source_store, key.source_store),
        eq(externalSourceMappings.source_type, key.source_type),
        eq(externalSourceMappings.source_id, key.source_id),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** 批量查询，按 source_id 索引；找不到的 key 不会出现在返回 Map 里 */
export async function bulkFindMappings(
  source: ImportSource,
  source_store: string,
  source_type: string,
  source_ids: string[],
  dbLike: DbLike = db,
): Promise<Map<string, MappingLookup>> {
  const result = new Map<string, MappingLookup>();
  if (source_ids.length === 0) return result;

  const rows = await dbLike
    .select({
      source_id: externalSourceMappings.source_id,
      local_table: externalSourceMappings.local_table,
      local_id: externalSourceMappings.local_id,
    })
    .from(externalSourceMappings)
    .where(
      and(
        eq(externalSourceMappings.source, source),
        eq(externalSourceMappings.source_store, source_store),
        eq(externalSourceMappings.source_type, source_type),
        inArray(externalSourceMappings.source_id, source_ids),
      ),
    );

  for (const r of rows) {
    result.set(r.source_id, { local_table: r.local_table, local_id: r.local_id });
  }
  return result;
}

/**
 * 幂等 UPSERT 映射。
 * 走 unique key (source, source_store, source_type, source_id)：存在则更新 local_table / local_id / raw_snapshot；不存在则插入。
 * raw_snapshot 传 null 时会覆盖旧快照——receiver 推送时应总是带上当前 envelope。
 */
export async function upsertMapping(
  key: MappingKey,
  local: { table: string; id: string },
  raw_snapshot: unknown = null,
  dbLike: DbLike = db,
): Promise<void> {
  await dbLike
    .insert(externalSourceMappings)
    .values({
      id: randomUUID(),
      source: key.source,
      source_store: key.source_store,
      source_type: key.source_type,
      source_id: key.source_id,
      local_table: local.table,
      local_id: local.id,
      raw_snapshot: raw_snapshot as never,
    })
    .onDuplicateKeyUpdate({
      set: {
        local_table: local.table,
        local_id: local.id,
        raw_snapshot: raw_snapshot as never,
        updated_at: new Date(),
      },
    });
}

interface OrderCatalogVariantEntry {
  id: string;
  productId: string;
  productType: string;
  sku?: string | null;
}

/** Resolve live catalog rows for both the validation endpoint and the order writer. */
export async function loadOrderCatalog(
  source: ImportSource,
  store: string,
  productIds: string[],
  variantIds: string[],
  skus: string[] = [],
) {
  const m = externalSourceMappings;
  const scope = and(eq(m.source, source), eq(m.source_store, store));
  // Migration 0012 fixes the mapping collation; catalog tables inherit the database default.
  const localId = sql`${m.local_id} COLLATE utf8mb4_unicode_ci`;
  const [productRows, variantRows, skuRows] = await Promise.all([
    productIds.length
      ? db
          .select({ sourceId: m.source_id, id: products.id, type: products.type })
          .from(m)
          .innerJoin(products, eq(localId, products.id))
          .where(and(scope, eq(m.source_type, "product"), eq(m.local_table, "products"), inArray(m.source_id, productIds)))
      : [],
    variantIds.length
      ? db
          .select({
            sourceId: m.source_id,
            id: productVariants.id,
            productId: productVariants.product_id,
            productType: products.type,
            sku: productVariants.sku,
          })
          .from(m)
          .innerJoin(productVariants, eq(localId, productVariants.id))
          .innerJoin(products, eq(productVariants.product_id, products.id))
          .where(and(scope, eq(m.source_type, "variant"), eq(m.local_table, "product_variants"), inArray(m.source_id, variantIds)))
      : [],
    skus.length
      ? db
          .select({
            id: productVariants.id,
            productId: productVariants.product_id,
            productType: products.type,
            sku: productVariants.sku,
          })
          .from(m)
          .innerJoin(productVariants, eq(localId, productVariants.id))
          .innerJoin(products, eq(productVariants.product_id, products.id))
          .where(and(scope, eq(m.source_type, "variant"), eq(m.local_table, "product_variants"), inArray(productVariants.sku, skus)))
      : [],
  ]);

  const variantsBySku = new Map<string, OrderCatalogVariantEntry[]>();
  for (const row of skuRows) {
    const cleanSku = typeof row.sku === "string" ? row.sku.trim() : "";
    if (!cleanSku) continue;
    const bucket = variantsBySku.get(cleanSku) ?? [];
    if (!bucket.some((existing) => existing.id === row.id)) {
      bucket.push({
        id: row.id,
        productId: row.productId,
        productType: row.productType,
        sku: cleanSku,
      });
    }
    variantsBySku.set(cleanSku, bucket);
  }

  return {
    products: new Map(productRows.map((p) => [p.sourceId, p])),
    variants: new Map(variantRows.map((v) => [v.sourceId, v])),
    variantsBySku,
  };
}

export type LoadedOrderCatalog = Awaited<ReturnType<typeof loadOrderCatalog>>;

type ResolvedOrderLineItem =
  | {
      ok: true;
      productId: string;
      productType: string;
      variantId: string | null;
    }
  | {
      ok: false;
      field: "product_source_id" | "variant_source_id" | "sku";
      message: string;
    };

export function resolveImportedOrderLineItem(
  item: {
    product_source_id?: string | null;
    variant_source_id?: string | null;
    sku?: string | null;
  },
  catalog: LoadedOrderCatalog,
): ResolvedOrderLineItem {
  const prodSrc = typeof item.product_source_id === "string" ? item.product_source_id.trim() : "";
  const varSrc = typeof item.variant_source_id === "string" ? item.variant_source_id.trim() : "";
  const sku = typeof item.sku === "string" ? item.sku.trim() : "";

  if (prodSrc) {
    const product = catalog.products.get(prodSrc);
    if (!product) {
      return {
        ok: false,
        field: "product_source_id",
        message: `商品 ${prodSrc} 尚未导入`,
      };
    }
    if (varSrc) {
      const variant = catalog.variants.get(varSrc);
      if (!variant || variant.productId !== product.id) {
        return {
          ok: false,
          field: "variant_source_id",
          message: `商品缺少匹配的变体 ${varSrc}`,
        };
      }
      return {
        ok: true,
        productId: product.id,
        productType: product.type,
        variantId: variant.id,
      };
    }
    if (sku) {
      const skuMatches = (catalog.variantsBySku?.get(sku) ?? []).filter((v) => v.productId === product.id);
      if (skuMatches.length === 1) {
        return {
          ok: true,
          productId: product.id,
          productType: product.type,
          variantId: skuMatches[0].id,
        };
      }
    }
    return {
      ok: true,
      productId: product.id,
      productType: product.type,
      variantId: null,
    };
  }

  if (varSrc) {
    const variant = catalog.variants.get(varSrc);
    if (!variant) {
      return {
        ok: false,
        field: "variant_source_id",
        message: `变体 ${varSrc} 尚未导入`,
      };
    }
    return {
      ok: true,
      productId: variant.productId,
      productType: variant.productType ?? "physical",
      variantId: variant.id,
    };
  }

  if (sku) {
    const matches = catalog.variantsBySku?.get(sku) ?? [];
    if (matches.length === 0) {
      return {
        ok: false,
        field: "sku",
        message: `未找到已导入的 SKU "${sku}"，请先导入对应商品变体`,
      };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        field: "sku",
        message: `SKU "${sku}" 匹配到多个已导入变体（${matches.length} 个），无法唯一定位`,
      };
    }
    return {
      ok: true,
      productId: matches[0].productId,
      productType: matches[0].productType,
      variantId: matches[0].id,
    };
  }

  return {
    ok: false,
    field: "sku",
    message: "明细项缺少 product_source_id 与 sku，无法关联商品",
  };
}
