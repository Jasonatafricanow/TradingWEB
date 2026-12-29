import { NextRequest, NextResponse } from "next/server"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { markAsRead } from "@/services/notification-service"

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser(request)
    const { id } = await params
    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce")
      const target = demoStore().notifications.find((n) => n.id === id)
      if (target) target.is_read = true
      return NextResponse.json({ success: true })
    }
    await markAsRead(id, user.id)
    return NextResponse.json({ success: true })
  } catch (err) {
    return errorResponse(err)
  }
}
