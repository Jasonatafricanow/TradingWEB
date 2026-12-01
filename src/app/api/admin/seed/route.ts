import { NextRequest, NextResponse } from "next/server"
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { seedDemoData } from "@/services/admin/seed-service"

// POST /api/admin/seed — 生成演示数据
export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const result = await seedDemoData()
    return NextResponse.json({ data: result })
  } catch (err) { return errorResponse(err) }
}
