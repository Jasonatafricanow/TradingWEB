import { randomUUID } from "node:crypto";
import { and, asc, eq, ne, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { suppliers, warehouses } from "@/storage/database/shared/schema";
import {
  mutateLocationInventoryWithTx,
  type LocationInventoryMutationHooks,
} from "@/services/admin/location-inventory-service";

export async function listWarehouses(filter?: { type?: string }) {
  try {
    const query = filter?.type === "warehouse"
      ? db.select().from(warehouses).where(ne(warehouses.type, "supplier"))
      : filter?.type === "supplier"
        ? db.select().from(warehouses).where(eq(warehouses.type, "supplier"))
        : db.select().from(warehouses);
    const data = await query.orderBy(asc(warehouses.name));
    return { data: data || [], error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function listActiveWarehouseLocations() {
  return db
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.is_active, true), ne(warehouses.type, "supplier")))
    .orderBy(asc(warehouses.name));
}

export async function createWarehouse(input: { name: string; location?: string; type?: string }) {
  const name = String(input.name || "").trim();
  if (!name) throw new ValidationError("name is required");
  const whType = input.type === "supplier" ? "supplier" : "warehouse";
  const location = input.location?.trim() || null;
  const id = randomUUID();

  return db.transaction(async (tx) => {
    await tx.insert(warehouses).values({
      id,
      name,
      location,
      type: whType,
      is_active: true,
    });

    if (whType === "supplier") {
      const code = `SUP-WH-${id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
      await tx.insert(suppliers).values({
        id: randomUUID(),
        code,
        name,
        address: location,
        is_active: true,
        source_warehouse_id: id,
      });
    }

    const [data] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).limit(1);
    return data;
  });
}

export async function updateWarehouse(
  id: string,
  input: { name?: string; location?: string; is_active?: boolean; type?: string },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).for("update").limit(1);
    if (!existing) throw new NotFoundError(API_MESSAGES.warehouseNotFound);

    const updates: Partial<typeof warehouses.$inferInsert> = {};
    if (input.name !== undefined) updates.name = input.name.trim();
    if (input.location !== undefined) updates.location = input.location?.trim() || null;
    if (input.is_active !== undefined) updates.is_active = Boolean(input.is_active);
    if (input.type !== undefined) updates.type = input.type === "supplier" ? "supplier" : "warehouse";

    if (Object.keys(updates).length > 0) {
      await tx.update(warehouses).set(updates).where(eq(warehouses.id, id));
    }

    const nextType = updates.type ?? existing.type;
    if (nextType === "supplier") {
      const [linked] = await tx
        .select()
        .from(suppliers)
        .where(eq(suppliers.source_warehouse_id, id))
        .limit(1);
      if (!linked) {
        const code = `SUP-WH-${id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;
        await tx.insert(suppliers).values({
          id: randomUUID(),
          code,
          name: updates.name ?? existing.name,
          address: updates.location !== undefined ? updates.location : existing.location,
          is_active: updates.is_active ?? existing.is_active,
          source_warehouse_id: id,
        });
      } else if (updates.is_active !== undefined) {
        await tx
          .update(suppliers)
          .set({ is_active: updates.is_active, updated_at: new Date() })
          .where(eq(suppliers.id, linked.id));
      }
    }

    const [data] = await tx.select().from(warehouses).where(eq(warehouses.id, id)).limit(1);
    return data;
  });
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; errno?: number; cause?: { code?: string; errno?: number } };
  return candidate.code === "ER_DUP_ENTRY"
    || candidate.errno === 1062
    || candidate.cause?.code === "ER_DUP_ENTRY"
    || candidate.cause?.errno === 1062;
}

export async function restock(params: {
  supplierId: string;
  productId: string;
  variantId?: string | null;
  warehouseId?: string | null;
  storeId?: string | null;
  quantity: number;
  note?: string;
  operatorId?: string;
  idempotencyKey?: string | null;
  hooks?: LocationInventoryMutationHooks;
}) {
  if (!Number.isInteger(params.quantity) || params.quantity <= 0) {
    throw new ValidationError("quantity must be a positive integer");
  }

  const run = async () =>
    db.transaction(async (tx) => {
      const [supplier] = await tx
        .select()
        .from(suppliers)
        .where(or(eq(suppliers.id, params.supplierId), eq(suppliers.source_warehouse_id, params.supplierId)))
        .limit(1);

      if (!supplier) {
        throw new NotFoundError(API_MESSAGES.supplierNotFound);
      }
      if (!supplier.is_active) {
        throw new ValidationError(API_MESSAGES.supplierInactive);
      }

      const mutation = await mutateLocationInventoryWithTx(tx, {
        productId: params.productId,
        variantId: params.variantId ?? null,
        storeId: params.storeId ?? null,
        warehouseId: params.warehouseId ?? null,
        mode: "restock",
        quantity: params.quantity,
        note: params.note || `Restock from ${supplier.name} (${supplier.code})`,
        operatorId: params.operatorId ?? null,
        referenceType: "supplier",
        referenceId: supplier.id,
        idempotencyKey: params.idempotencyKey ?? null,
        requireExplicitLocation: true,
        requireVariantIfMulti: true,
      }, params.hooks);

      return {
        success: true,
        ...mutation,
      };
    });

  const cleanKey = params.idempotencyKey?.trim();
  try {
    return await run();
  } catch (error) {
    if (cleanKey && isDuplicateKeyError(error)) {
      return run();
    }
    throw error;
  }
}
