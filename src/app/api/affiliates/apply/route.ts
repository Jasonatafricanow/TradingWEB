// POST /api/affiliates/apply — 提交推广申请
import { NextRequest, NextResponse } from "next/server"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { applyAffiliate } from "@/services/affiliate/affiliate-service"

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const { nickname } = await request.json()
    const normalizedNickname = typeof nickname === "string" ? nickname.trim().slice(0, 100) : ""
    if (!normalizedNickname) return NextResponse.json({ error: "nickname is required" }, { status: 400 })
    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce")
      const aff = demoStore().affiliate
      aff.nickname = normalizedNickname
      return NextResponse.json({ data: aff })
    }
    const data = await applyAffiliate(user.id, normalizedNickname)
    return NextResponse.json({ data })
  } catch (err) {
    return errorResponse(err)
  }
}
