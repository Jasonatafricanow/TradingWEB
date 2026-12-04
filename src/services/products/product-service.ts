/**
 * 商品服务 — 统一使用 Drizzle ORM（MySQL）
 * 演示模式下读取 src/lib/demo/catalog 的统一目录，与后台共用同一数据源。
 */
import { IS_DEMO_MODE } from '@/config/constants';
import { DEMO_PRODUCTS as CATALOG_PRODUCTS, demoProduct } from '@/lib/demo/catalog';
import { maybePublishDueProducts } from '@/services/admin/product-lifecycle-service';
import { resolveUrlRedirect } from '@/services/admin/redirect-service';

const PUBLIC_PRODUCT_SELECT_COLUMNS = [
  'p.id',
  'p.title',
  'p.title_en',
  'p.title_ja',
  'p.title_es',
  'p.title_pt',
  'p.description',
  'p.description_en',
  'p.description_ja',
  'p.description_es',
  'p.description_pt',
  'p.slug',
  'p.price',
  'p.compare_at_price',
  'p.category_id',
  'p.type',
  'p.image_key',
  'p.status',
  'p.barcode',
  'p.vendor',
  'p.collection',
  'p.tags',
  'p.duration',
  'p.delivery_method',
  'p.attribute_unit',
  'p.meta_title',
  'p.meta_title_pt',
  'p.meta_description',
  'p.meta_description_pt',
  'p.publish_status',
  'p.scheduled_publish_at',
  'p.published_at',
  'p.archived_at',
  'p.created_at',
  'p.updated_at',
].join(', ');

/** Strips internal cost and seller identifiers before sending product data to public callers. */
export function sanitizePublicProduct<T extends Record<string, unknown>>(
  row: T,
): Omit<T, 'cost_price' | 'seller_id'> {
  const copy = { ...row };
  delete copy.cost_price;
  delete copy.seller_id;
  return copy as Omit<T, 'cost_price' | 'seller_id'>;
}

export async function listActiveProducts(options?: { type?: string; category?: string; limit?: number; sort?: string }) {
  const limit = options?.limit && Number.isFinite(options.limit)
    ? Math.min(100, Math.max(1, Math.floor(options.limit)))
    : undefined;
  // ═══════ DEMO MODE ═══════
  if (IS_DEMO_MODE) {
    let data: typeof CATALOG_PRODUCTS = [...CATALOG_PRODUCTS];
    if (options?.type) data = data.filter((p) => p.type === options.type);
    if (options?.category) data = data.filter((p) => p.category_id === options.category);
    const score = (p: (typeof data)[number]) => p.rating * Math.log10(p.sold_count + 10);
    if (options?.sort === 'popular') {
      data = [...data].sort((a, b) => b.sold_count - a.sold_count);
    } else if (options?.sort === 'featured') {
      data = interleaveFeatured([...data].sort((a, b) => score(b) - score(a)));
    }
    const total = data.length;
    if (limit) data = data.slice(0, limit);
    return {
      data: data.map((p) => sanitizePublicProduct(p as unknown as Record<string, unknown>)),
      total,
    };
  }

  // ═══════ PRODUCTION MODE ═══════
  await maybePublishDueProducts().catch(() => {});
  const { db } = await import('@/lib/db');

  const whereSql =
    'WHERE p.status = ? AND COALESCE(p.publish_status, \'published\') = \'published\'' +
    (options?.type ? ' AND p.type = ?' : '') +
    (options?.category ? ' AND p.category_id = ?' : '');
  const whereParams: Array<string | number> = [
    'active',
    ...(options?.type ? [options.type] : []),
    ...(options?.category ? [options.category] : []),
  ];

  // featured / popular 按已付款订单的实际销量排序；featured 再在内存里做实物与服务交错
  const sorted = options?.sort === 'featured' || options?.sort === 'popular';
  const orderSql = sorted
    ? 'ORDER BY COALESCE(s.sold, 0) DESC, p.created_at DESC'
    : 'ORDER BY p.created_at DESC';
  // featured 需要先取足够多的候选再交错，最后再截断
  const sqlLimit = options?.sort === 'featured' ? FEATURED_POOL : limit;
  // LIMIT 参数必须以字符串绑定:mysql2 把 JS number 编码为 DOUBLE,部分 MySQL 版本拒收
  const params = [...whereParams, ...(sqlLimit ? [String(sqlLimit)] : [])];

  const [rows] = await db.$client.execute(
    `SELECT ${PUBLIC_PRODUCT_SELECT_COLUMNS}, c.name as category_name, c.name_en as category_name_en,
            c.name_es as category_name_es, c.name_ja as category_name_ja,
            COALESCE(pv.min_price, p.price) as price_min,
            COALESCE(pv.max_price, p.price) as price_max,
            COALESCE(pv.variant_count, 0) as variant_count
     FROM products p
     LEFT JOIN categories c ON p.category_id = c.id
     LEFT JOIN (
       SELECT product_id,
         MIN(price) as min_price,
         MAX(price) as max_price,
         COUNT(*) as variant_count
       FROM product_variants
       GROUP BY product_id
     ) pv ON p.id = pv.product_id
     ${sorted ? `LEFT JOIN (
       SELECT oi.product_id, SUM(oi.quantity) as sold
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.payment_status = 'paid'
       GROUP BY oi.product_id
     ) s ON p.id = s.product_id` : ''}
     ${whereSql}
     ${orderSql}
     ${sqlLimit ? 'LIMIT ?' : ''}`,
    params
  );

  let data = (rows || []) as Array<{ type?: string }>;
  if (options?.sort === 'featured') {
    data = interleaveFeatured(data);
    if (limit) data = data.slice(0, limit);
  }

  const [countRows] = await db.$client.execute(
    `SELECT COUNT(*) as total FROM products p ${whereSql}`,
    whereParams
  );
  const total = Number((countRows as Array<{ total: number | string }>)[0]?.total ?? data.length);

  return {
    data: data.map((row) => sanitizePublicProduct(row as Record<string, unknown>)) as unknown[],
    total,
  };
}

const FEATURED_POOL = 200;

/** 精选排序：保持传入顺序，实物优先并与服务/数字商品交错，保证首屏同时看到硬件与专业服务 */
function interleaveFeatured<T extends { type?: string }>(list: T[]): T[] {
  const physical = list.filter((p) => p.type === 'physical');
  const others = list.filter((p) => p.type !== 'physical');
  const mixed: T[] = [];
  for (let i = 0; i < Math.max(physical.length, others.length); i++) {
    if (i < 4 && physical[i]) mixed.push(physical[i]);
    if (others[i]) mixed.push(others[i]);
    if (i >= 4 && physical[i]) mixed.push(physical[i]);
  }
  return mixed;
}

export type StorefrontProductResolution =
  | { kind: "ok"; product: Record<string, unknown>; canonicalPath: string }
  | { kind: "redirect"; location: string; statusCode: number }
  | { kind: "archived"; categoryId: string | null; categoryName: string | null }
  | { kind: "not_found" };

export async function resolveStorefrontProduct(idOrSlug: string): Promise<StorefrontProductResolution> {
  const lookup = String(idOrSlug || "").trim();
  if (!lookup) return { kind: "not_found" };

  if (IS_DEMO_MODE) {
    const demo = demoProduct(lookup);
    if (!demo) return { kind: "not_found" };
    return {
      kind: "ok",
      product: sanitizePublicProduct(demo as unknown as Record<string, unknown>),
      canonicalPath: `/products/${lookup}`,
    };
  }

  await maybePublishDueProducts().catch(() => {});
  const { db } = await import('@/lib/db');

  const [rows] = await db.$client.execute(
    `SELECT ${PUBLIC_PRODUCT_SELECT_COLUMNS}, c.name as category_name, c.name_en as category_name_en,
            c.name_es as category_name_es, c.name_ja as category_name_ja
     FROM products p
     LEFT JOIN categories c ON p.category_id = c.id
     WHERE p.id = ? OR p.slug = ? LIMIT 1`,
    [lookup, lookup]
  );
  const row = (rows as Array<Record<string, unknown>>)[0];

  if (row) {
    const status = String(row.status || "");
    const publishStatus = String(row.publish_status || (status === "active" ? "published" : "draft"));

    if (status === "active" && publishStatus === "published") {
      const slug = row.slug ? String(row.slug) : String(row.id);
      return {
        kind: "ok",
        product: sanitizePublicProduct(row),
        canonicalPath: `/products/${slug}`,
      };
    }

    if (publishStatus === "archived") {
      const candidates = [`/products/${lookup}`];
      if (row.slug) candidates.push(`/products/${String(row.slug)}`);
      for (const candidate of candidates) {
        const redirectRow = await resolveUrlRedirect(candidate).catch(() => null);
        if (redirectRow) {
          return {
            kind: "redirect",
            location: redirectRow.new_path,
            statusCode: redirectRow.status_code,
          };
        }
      }
      return {
        kind: "archived",
        categoryId: row.category_id ? String(row.category_id) : null,
        categoryName: row.category_name ? String(row.category_name) : null,
      };
    }

    return { kind: "not_found" };
  }

  const redirectRow = await resolveUrlRedirect(`/products/${lookup}`).catch(() => null);
  if (redirectRow) {
    return {
      kind: "redirect",
      location: redirectRow.new_path,
      statusCode: redirectRow.status_code,
    };
  }

  return { kind: "not_found" };
}

export async function getProductById(idOrSlug: string) {
  const resolved = await resolveStorefrontProduct(idOrSlug);
  return resolved.kind === "ok" ? resolved.product : null;
}
