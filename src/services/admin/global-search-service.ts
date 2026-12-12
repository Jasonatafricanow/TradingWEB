import { db } from "@/lib/db";
import { managerMayUse, type AdminSection } from "@/lib/admin-sections";
import { loadManagerGrant } from "@/services/admin/role-permissions-service";

export interface GlobalSearchResultItem {
  kind: "product" | "sku" | "purchase_order" | "supplier" | "order" | "customer";
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  href: string;
}

async function resolveAllowedKinds(role: string | undefined): Promise<Set<GlobalSearchResultItem["kind"]>> {
  if (role === "admin" || role === "operator") {
    return new Set(["product", "sku", "purchase_order", "supplier", "order", "customer"]);
  }
  if (role === "support") {
    return new Set(["order", "customer"]);
  }
  if (role === "manager") {
    const grant = await loadManagerGrant();
    const mapSection: Array<[GlobalSearchResultItem["kind"], AdminSection]> = [
      ["product", "products"],
      ["sku", "products"],
      ["purchase_order", "purchase-orders"],
      ["supplier", "suppliers"],
      ["order", "orders"],
      ["customer", "customers"],
    ];
    const allowed = new Set<GlobalSearchResultItem["kind"]>();
    for (const [kind, sec] of mapSection) {
      if (grant.all || grant.sections.includes(sec) || managerMayUse(grant, `/api/admin/${sec}`)) {
        allowed.add(kind);
      }
    }
    return allowed;
  }
  return new Set();
}

export async function searchAdminEntities(input: {
  q: string;
  role?: string;
  storeId?: string | null;
  limitPerGroup?: number;
}): Promise<GlobalSearchResultItem[]> {
  const clean = input.q.trim();
  if (!clean) return [];
  const limit = Math.min(10, Math.max(1, input.limitPerGroup ?? 5));
  const allowed = await resolveAllowedKinds(input.role);
  if (allowed.size === 0) return [];

  const likePattern = `%${clean}%`;
  const results: GlobalSearchResultItem[] = [];
  const queries: Promise<void>[] = [];

  if (allowed.has("sku")) {
    queries.push(
      db.$client
        .execute(
          `SELECT pv.id, pv.sku, pv.barcode, pv.title AS variant_title, pv.price,
                  p.id AS product_id, p.title AS product_title
           FROM product_variants pv
           INNER JOIN products p ON p.id = pv.product_id
           WHERE pv.sku LIKE ? OR pv.barcode LIKE ? OR pv.title LIKE ?
           ORDER BY pv.created_at DESC
           LIMIT ?`,
          [likePattern, likePattern, likePattern, String(limit)],
        )
        .then(([rows]) => {
          for (const r of (rows as Array<Record<string, unknown>>) || []) {
            const sku = r.sku ? String(r.sku) : null;
            const title = `${String(r.product_title || "")}${r.variant_title ? ` · ${String(r.variant_title)}` : ""}`;
            results.push({
              kind: "sku",
              id: String(r.id),
              title,
              subtitle: [sku ? `SKU: ${sku}` : null, r.barcode ? `Barcode: ${String(r.barcode)}` : null]
                .filter(Boolean)
                .join(" · ") || String(r.product_id),
              badge: "SKU",
              href: `/admin/products?granularity=sku&search=${encodeURIComponent(sku || clean)}`,
            });
          }
        }),
    );
  }

  if (allowed.has("product")) {
    queries.push(
      db.$client
        .execute(
          `SELECT p.id, p.title, p.title_en, p.title_pt, p.barcode, p.slug, p.publish_status
           FROM products p
           WHERE p.title LIKE ? OR p.title_en LIKE ? OR p.title_pt LIKE ? OR p.barcode LIKE ? OR p.slug LIKE ?
           ORDER BY p.created_at DESC
           LIMIT ?`,
          [likePattern, likePattern, likePattern, likePattern, likePattern, String(limit)],
        )
        .then(([rows]) => {
          for (const r of (rows as Array<Record<string, unknown>>) || []) {
            results.push({
              kind: "product",
              id: String(r.id),
              title: String(r.title || r.title_en || ""),
              subtitle: [r.barcode ? String(r.barcode) : null, r.slug ? `/${String(r.slug)}` : null]
                .filter(Boolean)
                .join(" · ") || String(r.id),
              badge: String(r.publish_status || "product"),
              href: `/admin/products?search=${encodeURIComponent(String(r.title || clean))}`,
            });
          }
        }),
    );
  }

  if (allowed.has("purchase_order")) {
    const poStoreSql = input.storeId ? " AND po.store_id = ?" : "";
    const poParams = [
      likePattern,
      likePattern,
      likePattern,
      likePattern,
      ...(input.storeId ? [input.storeId] : []),
      String(limit),
    ];
    queries.push(
      db.$client
        .execute(
          `SELECT po.id, po.number, po.supplier, po.status, sup.name AS supplier_name
           FROM pos_purchase_orders po
           LEFT JOIN suppliers sup ON sup.id = po.supplier_id
           WHERE (po.number LIKE ? OR po.supplier LIKE ? OR sup.name LIKE ? OR sup.code LIKE ?)${poStoreSql}
           ORDER BY po.created_at DESC
           LIMIT ?`,
          poParams,
        )
        .then(([rows]) => {
          for (const r of (rows as Array<Record<string, unknown>>) || []) {
            results.push({
              kind: "purchase_order",
              id: String(r.id),
              title: String(r.number || r.id),
              subtitle: String(r.supplier_name || r.supplier || "—"),
              badge: String(r.status || "po"),
              href: `/admin/purchase-orders/${String(r.id)}`,
            });
          }
        }),
    );
  }

  if (allowed.has("supplier")) {
    queries.push(
      db.$client
        .execute(
          `SELECT id, code, name, contact_name, contact_email, is_active
           FROM suppliers
           WHERE code LIKE ? OR name LIKE ? OR contact_name LIKE ? OR contact_email LIKE ?
           ORDER BY created_at DESC
           LIMIT ?`,
          [likePattern, likePattern, likePattern, likePattern, String(limit)],
        )
        .then(([rows]) => {
          for (const r of (rows as Array<Record<string, unknown>>) || []) {
            results.push({
              kind: "supplier",
              id: String(r.id),
              title: `${String(r.code || "")} · ${String(r.name || "")}`,
              subtitle: [r.contact_name, r.contact_email].filter(Boolean).join(" · ") || String(r.id),
              badge: r.is_active ? "active" : "inactive",
              href: `/admin/suppliers/${String(r.id)}`,
            });
          }
        }),
    );
  }

  if (allowed.has("order")) {
    const orderStoreSql = input.storeId ? " AND store_id = ?" : "";
    const orderParams = [
      likePattern,
      likePattern,
      ...(input.storeId ? [input.storeId] : []),
      String(limit),
    ];
    queries.push(
      db.$client
        .execute(
          `SELECT id, order_no, buyer_email, status, total_amount
           FROM orders
           WHERE (order_no LIKE ? OR buyer_email LIKE ?)${orderStoreSql}
           ORDER BY created_at DESC
           LIMIT ?`,
          orderParams,
        )
        .then(([rows]) => {
          for (const r of (rows as Array<Record<string, unknown>>) || []) {
            results.push({
              kind: "order",
              id: String(r.id),
              title: String(r.order_no || r.id),
              subtitle: [r.buyer_email, r.total_amount].filter(Boolean).join(" · ") || String(r.id),
              badge: String(r.status || "order"),
              href: `/admin/orders/${String(r.id)}`,
            });
          }
        }),
    );
  }

  if (allowed.has("customer")) {
    queries.push(
      db.$client
        .execute(
          `SELECT id, name, email, phone
           FROM users
           WHERE name LIKE ? OR email LIKE ? OR phone LIKE ?
           ORDER BY created_at DESC
           LIMIT ?`,
          [likePattern, likePattern, likePattern, String(limit)],
        )
        .then(([rows]) => {
          for (const r of (rows as Array<Record<string, unknown>>) || []) {
            results.push({
              kind: "customer",
              id: String(r.id),
              title: String(r.name || r.email || r.id),
              subtitle: [r.email, r.phone].filter(Boolean).join(" · ") || String(r.id),
              badge: "customer",
              href: `/admin/customers/${String(r.id)}`,
            });
          }
        }),
    );
  }

  await Promise.all(queries);
  return results;
}
