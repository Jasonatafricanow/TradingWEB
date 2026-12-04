import { NextRequest, NextResponse } from "next/server"
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { seedDemoData } from "@/services/admin/seed-service"

// POST /api/admin/seed — 生成演示数据
export async function POST(request: NextRequest) {
  try {
    if (process.env.NODE_ENV === "production") {
      throw new AuthError("Demo seeding is disabled in production", 403)
    }
    await requireStaffRole(request, ["admin"]);
    const user = await requireUser(request);
    if (user.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }
    const result = await seedDemoData()
    return NextResponse.json({ data: result })
  } catch (err) { return errorResponse(err) }
}
