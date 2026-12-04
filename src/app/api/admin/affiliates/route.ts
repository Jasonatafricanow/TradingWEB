// GET /api/admin/affiliates — 推广者列表
// POST /api/admin/affiliates — 手动创建推广者
import { NextRequest, NextResponse } from "next/server"
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { listAffiliates, adminCreateAffiliate } from "@/services/affiliate/affiliate-service"
import { ValidationError } from "@/lib/errors"

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const result = await listAffiliates()
    return NextResponse.json(result)
  } catch (err) {
    return errorResponse(err)
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"])
    const body = await request.json()
    const email = String(body.email || "").trim().toLowerCase()
    const nickname = String(body.nickname || "").trim()
    if (!email || !nickname) {
      return NextResponse.json({ error: "email 和 nickname 是必填项" }, { status: 400 })
    }
    let rate = 5
    if (body.rate !== undefined && body.rate !== null && body.rate !== "") {
      rate = Number(body.rate)
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        throw new ValidationError("Commission rate must be between 0 and 100")
      }
    }
    const data = await adminCreateAffiliate({
      email,
      nickname,
      rate,
      status: body.status === "pending" ? "pending" : "active",
    })
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
