import { IS_DEMO_MODE } from "@/config/constants";
import { DemoModeReadOnlyError } from "@/lib/errors";
import { requireUser, type AuthenticatedUser } from "@/services/auth/auth-middleware";
import { PosApiError } from "@/services/admin/pos-errors";

const POS_ACCOUNT_ROLES: ReadonlySet<string> = new Set(["admin", "manager", "operator"]);

/**
 * Authenticates the outer staff account for POS API routes.
 * For `manager` accounts, enforces the live role-permissions grant (via
 * `managerMayUse` + `loadManagerGrant`) so revoking `pos` blocks all POS routes.
 */
export async function requirePosAccountUser(
  request: Request,
  allowedRoles: ReadonlySet<string> = POS_ACCOUNT_ROLES,
): Promise<AuthenticatedUser & { staffId: string; role: string }> {
  const user = await requireUser(request);
  if (IS_DEMO_MODE && user.id === "demo-admin-001" && user.role && allowedRoles.has(user.role)) {
    throw new DemoModeReadOnlyError(
      "POS terminal operations require a live MySQL database and are disabled in Demo Mode.",
    );
  }
  if (!user.staffId || !user.role || !allowedRoles.has(user.role)) {
    throw new PosApiError("FORBIDDEN", "Insufficient permissions", 403);
  }
  if (user.role === "manager") {
    const { managerMayUse } = await import("@/lib/admin-sections");
    const { loadManagerGrant } = await import("@/services/admin/role-permissions-service");
    const pathname = new URL(request.url).pathname;
    if (!managerMayUse(await loadManagerGrant(), pathname)) {
      throw new PosApiError("FORBIDDEN", "Insufficient permissions", 403);
    }
  }
  return { ...user, staffId: user.staffId, role: user.role };
}
