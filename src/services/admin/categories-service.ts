/**
 * 管理后台 — 商品分类服务
 */
import { db } from "@/lib/db";
import { categories, products } from "@/storage/database/shared/schema";
import { eq, asc, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";

export interface CategoryInput {
  name: string;
  name_en?: string | null;
  name_ja?: string | null;
  name_es?: string | null;
  type: string;
  icon?: string | null;
  sort_order?: number;
  is_active?: boolean;
}

export interface CategoryUpdate {
  name?: string | null;
  name_en?: string | null;
  name_ja?: string | null;
  name_es?: string | null;
  type?: string | null;
  icon?: string | null;
  sort_order?: number;
  is_active?: boolean;
}

function cleanOptionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

function cleanRequiredText(value: unknown, field: string): string {
  if (value === null || value === undefined) {
    throw new ValidationError(`${field} cannot be empty`);
  }
  const trimmed = String(value).trim();
  if (!trimmed) {
    throw new ValidationError(`${field} cannot be empty`);
  }
  return trimmed;
}

export async function listCategories() {
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    const { DEMO_CATEGORIES, DEMO_PRODUCTS } = await import('@/lib/demo/catalog');
    const counts = new Map<string, number>();
    for (const p of DEMO_PRODUCTS) {
      const cid = String((p as { category_id?: string }).category_id || "");
      if (cid) counts.set(cid, (counts.get(cid) || 0) + 1);
    }
    return {
      data: DEMO_CATEGORIES.map((c) => ({
        ...c,
        is_active: (c as { is_active?: boolean }).is_active !== false,
        product_count: counts.get(c.id) ?? 0,
      })),
      error: null,
    } as never;
  }
  try {
    const data = await db.select().from(categories).orderBy(asc(categories.sort_order));
    const counts = await db
      .select({
        category_id: products.category_id,
        count: sql<number>`COUNT(*)`,
      })
      .from(products)
      .groupBy(products.category_id);
    const countMap = new Map(counts.map((c) => [c.category_id, Number(c.count || 0)]));
    return {
      data: (data || []).map((cat) => ({
        ...cat,
        product_count: countMap.get(cat.id) ?? 0,
      })),
      error: null,
    };
  } catch (error) {
    return { data: [], error };
  }
}

export async function createCategory(input: CategoryInput) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new ValidationError("Invalid category payload");
    }
    const name = cleanRequiredText(input.name, "name");
    const type = cleanRequiredText(input.type, "type");
    const id = randomUUID();
    await db.insert(categories).values({
      id,
      name,
      name_en: cleanOptionalText(input.name_en),
      name_ja: cleanOptionalText(input.name_ja),
      name_es: cleanOptionalText(input.name_es),
      type,
      icon: cleanOptionalText(input.icon),
      is_active: input.is_active !== undefined ? Boolean(input.is_active) : true,
      sort_order: input.sort_order !== undefined ? parseInt(String(input.sort_order), 10) || 0 : 0,
    });
    const [data] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    return data;
  } catch (error) {
    throw error;
  }
}

export async function updateCategory(id: string, input: CategoryUpdate) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new ValidationError("Invalid category update payload");
    }

    const updateData: Record<string, unknown> = {};
    if ("name" in input && input.name !== undefined) {
      updateData.name = cleanRequiredText(input.name, "name");
    }
    if ("type" in input && input.type !== undefined) {
      updateData.type = cleanRequiredText(input.type, "type");
    }
    const optionalFields = ["name_en", "name_ja", "name_es", "icon"] as const;
    for (const field of optionalFields) {
      if (field in input && input[field] !== undefined) {
        updateData[field] = cleanOptionalText(input[field]);
      }
    }
    if (input.sort_order !== undefined) updateData.sort_order = parseInt(String(input.sort_order), 10) || 0;
    if (input.is_active !== undefined) updateData.is_active = Boolean(input.is_active);

    if (Object.keys(updateData).length === 0) {
      throw new ValidationError("At least one field to update is required");
    }

    const [existing] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, id)).limit(1);
    if (!existing) {
      throw new NotFoundError("Category not found");
    }

    await db.update(categories).set(updateData).where(eq(categories.id, id));
    const [data] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    return data;
  } catch (error) {
    throw error;
  }
}

export async function deleteCategory(id: string) {
  try {
    const [existing] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, id)).limit(1);
    if (!existing) {
      throw new NotFoundError("Category not found");
    }

    // 检查分类下是否有商品
    const [result] = await db.select({ count: sql<number>`COUNT(*) as count` }).from(products).where(eq(products.category_id, id));
    const itemCount = Number(result?.count || 0);
    if (itemCount > 0) {
      throw new ConflictError("Cannot delete category with existing products. Reassign or remove them first.");
    }

    await db.delete(categories).where(eq(categories.id, id));
  } catch (error) {
    throw error;
  }
}
