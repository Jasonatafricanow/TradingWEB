import { NextRequest } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { IS_DEMO_MODE } from "@/config/constants";
import { db } from "@/lib/db";
import { productVariants, categories, inventory } from "@/storage/database/shared/schema";
import { asc, inArray, sql } from "drizzle-orm";
import { createCsvResponse } from "@/lib/csv";
import { buildAdminCatalogWhere, PRODUCT_VIEW_CONDITIONS } from "@/services/admin/products-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);

    const url = new URL(request.url);
    const categoryFilter = url.searchParams.get("category_id") || url.searchParams.get("category");
    const supplierFilter = url.searchParams.get("supplier_id") || url.searchParams.get("supplier");
    const statusFilter = url.searchParams.get("status");
    const typeFilter = url.searchParams.get("type");
    const viewFilter = url.searchParams.get("view");
    const searchFilter = url.searchParams.get("search");
    const idsParam = url.searchParams.get("ids");
    const explicitIds = idsParam
      ? Array.from(new Set(idsParam.split(",").map((id) => id.trim()).filter(Boolean)))
      : [];

    const { whereSql: catalogWhereSql, params: catalogParams } = buildAdminCatalogWhere(
      {
        search: searchFilter || undefined,
        type: typeFilter || undefined,
        status: statusFilter || undefined,
        view: viewFilter || undefined,
        categoryId: categoryFilter || undefined,
        supplierId: supplierFilter || undefined,
      },
      true,
      PRODUCT_VIEW_CONDITIONS,
    );

    const extraClauses: string[] = [];
    const extraParams: Array<string | number> = [];
    if (catalogWhereSql) {
      extraClauses.push(catalogWhereSql.replace(/^ WHERE /, ""));
      extraParams.push(...catalogParams);
    }
    if (explicitIds.length > 0) {
      extraClauses.push(`p.id IN (${explicitIds.map(() => "?").join(", ")})`);
      extraParams.push(...explicitIds);
    }
    const finalWhereSql = extraClauses.length ? ` WHERE ${extraClauses.join(" AND ")}` : "";

    const headers = [
      "Product_ID",
      "Title",
      "Title_EN",
      "Title_PT",
      "Description",
      "Description_EN",
      "Description_PT",
      "Price",
      "Compare_At_Price",
      "Cost_Price",
      "Category",
      "Status",
      "Type",
      "Delivery_Method",
      "Duration",
      "Barcode",
      "Vendor",
      "Collection",
      "Tags",
      "Meta_Title",
      "Meta_Title_PT",
      "Meta_Description",
      "Meta_Description_PT",
      "Variants",
    ];

    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce");
      const store = demoStore();
      let demoProducts = [...store.products];
      if (categoryFilter && categoryFilter !== "all") {
        demoProducts = demoProducts.filter((p) => p.category_id === categoryFilter);
      }
      if (statusFilter && statusFilter !== "all") {
        demoProducts = demoProducts.filter((p) => p.status === statusFilter);
      }
      if (typeFilter && typeFilter !== "all") {
        demoProducts = demoProducts.filter((p) => p.type === typeFilter);
      }
      if (searchFilter) {
        const q = searchFilter.trim().toLowerCase();
        demoProducts = demoProducts.filter((p) =>
          [p.title, p.title_en, p.title_pt, p.barcode, p.vendor].some((f) => String(f || "").toLowerCase().includes(q)),
        );
      }
      if (explicitIds.length > 0) {
        const idSet = new Set(explicitIds);
        demoProducts = demoProducts.filter((p) => idSet.has(p.id));
      }
      const fetchDemoPage = async (offset: number, limit: number) =>
        demoProducts.slice(offset, offset + limit).map((product) => {
          const vRecords = store.variants.filter((v) => v.product_id === product.id);
          const variantsStr =
            vRecords.length === 0
              ? ""
              : JSON.stringify(
                  vRecords.map((v) => ({
                    id: v.id,
                    title: v.title || "",
                    sku: v.sku || "",
                    barcode: "",
                    price: v.price,
                    compare_at_price: "",
                    cost: "",
                    stock: Number(v.stock ?? 0),
                    weight: "",
                    weight_unit: "kg",
                    option1: "",
                    option2: "",
                    option3: "",
                    image: "",
                    is_default: false,
                  })),
                );
          return [
            product.id,
            product.title || "",
            product.title_en || "",
            product.title_pt || "",
            product.description || "",
            product.description_en || "",
            product.description_pt || "",
            product.price ?? "",
            product.compare_at_price || "",
            product.cost_price || "",
            product.category_name || "",
            product.status || "",
            product.type || "",
            product.delivery_method || "",
            product.duration || "",
            product.barcode || "",
            product.vendor || "",
            product.collection || "",
            product.tags || "",
            product.meta_title || "",
            "",
            product.meta_description || "",
            "",
            variantsStr,
          ];
        });
      return await createCsvResponse(headers, fetchDemoPage, {
        filename: "products-export.csv",
        bom: true,
      });
    }

    const allCategories = await db.select().from(categories);
    const catMap = new Map(allCategories.map((c) => [c.id, c.name || ""]));

    // Filters run in SQL and variants/stock load once per page, not per product.
    const fetchPage = async (offset: number, limit: number) => {
      const [pageRows] = await db.$client.execute(
        `SELECT p.* FROM products p${finalWhereSql} ORDER BY p.created_at ASC, p.id ASC LIMIT ? OFFSET ?`,
        [...extraParams, String(limit), String(offset)],
      );
      const page = (pageRows as Array<Record<string, unknown>>) || [];
      if (page.length === 0) return [];
      const ids = page.map((product) => String(product.id || "")).filter(Boolean);
      const variantRows = await db.select().from(productVariants)
        .where(inArray(productVariants.product_id, ids))
        .orderBy(asc(productVariants.product_id), asc(productVariants.position));
      const stockRows = await db.select({
        variantId: inventory.variant_id,
        stock: sql<number>`COALESCE(SUM(${inventory.stock}), 0)`,
      }).from(inventory).where(inArray(inventory.product_id, ids)).groupBy(inventory.variant_id);
      const stockByVariant = new Map(stockRows.map((row) => [row.variantId, Number(row.stock)]));
      const variantsByProduct = new Map<string, typeof variantRows>();
      for (const variant of variantRows) {
        const list = variantsByProduct.get(variant.product_id) ?? [];
        list.push(variant);
        variantsByProduct.set(variant.product_id, list);
      }

      return page.map((product) => {
        const productId = String(product.id || "");
        const vRecords = variantsByProduct.get(productId) ?? [];
        const variantsStr = vRecords.length === 0 ? "" : JSON.stringify(vRecords.map((v) => ({
          id: v.id,
          title: v.title || "",
          sku: v.sku || "",
          barcode: v.barcode || "",
          price: v.price,
          compare_at_price: v.compare_at_price || "",
          cost: v.cost || "",
          stock: stockByVariant.get(v.id) ?? 0,
          weight: v.weight || "",
          weight_unit: v.weight_unit || "kg",
          option1: v.option1 || "",
          option2: v.option2 || "",
          option3: v.option3 || "",
          image: v.image || "",
          is_default: Boolean(v.is_default),
        })));
        return [
          productId,
          product.title || "",
          product.title_en || "",
          product.title_pt || "",
          product.description || "",
          product.description_en || "",
          product.description_pt || "",
          product.price ?? "",
          product.compare_at_price || "",
          product.cost_price || "",
          catMap.get(String(product.category_id || "")) || "",
          product.status || "",
          product.type || "",
          product.delivery_method || "",
          product.duration || "",
          product.barcode || "",
          product.vendor || "",
          product.collection || "",
          product.tags || "",
          product.meta_title || "",
          product.meta_title_pt || "",
          product.meta_description || "",
          product.meta_description_pt || "",
          variantsStr,
        ];
      });
    };

    return await createCsvResponse(headers, fetchPage, {
      filename: "products-export.csv",
      bom: true,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
