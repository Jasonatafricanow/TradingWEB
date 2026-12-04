import { NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { getStaffById } from "@/services/admin/staff-service"
import { grantedSections } from "@/lib/admin-sections"
import { loadManagerGrant } from "@/services/admin/role-permissions-service"

/**
 * GET /api/admin/staff/me
 * 返回当前登录员工的信息（角色、姓名等）
 */
export async function GET(request: Request) {
  try {
    await requireStaffRole(request, ['admin', 'manager', 'operator', 'support']);
    const user = await requireUser(request);
    const me = user.staffId ? await getStaffById(user.staffId) : null;
    // Managers see exactly the sections an admin granted (role-permissions).
    const sections = user.role === 'manager' ? grantedSections(await loadManagerGrant()) : undefined;
    return NextResponse.json({
      data: { ...(me || { id: user.staffId, email: user.email, role: user.role, name: user.email.split('@')[0] }), sections },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
