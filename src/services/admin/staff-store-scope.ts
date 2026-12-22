import type { AuthenticatedUser } from "@/services/auth/auth-service";
import type { ManagerGrant } from "@/lib/admin-sections";
import { AuthError } from "@/services/auth/auth-middleware";

export interface StaffStoreLookup {
  findStaffStoreId(staffId: string): Promise<string | null | undefined>;
  loadManagerGrant?: () => Promise<ManagerGrant>;
}

const databaseLookup: StaffStoreLookup = {
  async findStaffStoreId(staffId) {
    const { db } = await import("@/lib/db");
    const [rows] = await db.$client.execute("SELECT store_id FROM staff WHERE id = ? AND is_active = TRUE LIMIT 1", [staffId]);
    const row = (rows as Array<{ store_id: string | null }>)[0];
    return row ? row.store_id : undefined;
  },
};

export const STAFF_ORDER_READ_ROLES = new Set(["admin", "manager", "operator", "support"]);

/**
 * Returns the store a staff member is confined to, or null when unrestricted.
 * Admins and unassigned (head-office) operators are unrestricted; managers must be store-bound.
 */
export async function resolveStaffStoreScope(
  user: AuthenticatedUser,
  lookup: StaffStoreLookup = databaseLookup,
): Promise<string | null> {
  if (user.role === "admin") return null;
  if (!user.staffId) throw new AuthError("Staff authorization required", 403);
  const storeId = await lookup.findStaffStoreId(user.staffId);
  if (storeId === undefined) throw new AuthError("Staff authorization required", 403);
  if (!storeId && user.role === "manager") throw new AuthError("Manager is not assigned to a store", 403);
  return storeId || null;
}

/**
 * Verifies that a user owns an order OR is an active staff member allowed to access its store.
 * For managers accessing non-self orders, also enforces the dynamic `orders` section grant.
 */
export async function assertCanAccessOrder(
  user: AuthenticatedUser,
  order: { user_id?: string | null; store_id?: string | null },
  lookup: StaffStoreLookup = databaseLookup,
): Promise<void> {
  if (order.user_id && order.user_id === user.id) {
    return;
  }
  if (!user.staffId || !STAFF_ORDER_READ_ROLES.has(user.role || "")) {
    throw new AuthError("Unauthorized", 403);
  }
  if (user.role === "manager") {
    const { managerMayUse } = await import("@/lib/admin-sections");
    const grant = lookup.loadManagerGrant
      ? await lookup.loadManagerGrant()
      : await (await import("@/services/admin/role-permissions-service")).loadManagerGrant();
    if (!managerMayUse(grant, "/api/admin/orders")) {
      throw new AuthError("Unauthorized", 403);
    }
  }
  const allowedStoreId = await resolveStaffStoreScope(user, lookup);
  if (allowedStoreId !== null && String(order.store_id || "") !== allowedStoreId) {
    throw new AuthError("Unauthorized", 403);
  }
}
