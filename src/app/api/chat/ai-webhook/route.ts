import { createHash, timingSafeEqual } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { API_MESSAGES } from "@/lib/api-messages"

function sameSecret(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest()
  const rightDigest = createHash("sha256").update(right, "utf8").digest()
  return timingSafeEqual(leftDigest, rightDigest)
}

export async function POST(request: NextRequest) {
  try {
    const aiKey = process.env.AI_API_KEY
    if (!aiKey) {
      return NextResponse.json({ error: "AI webhook is not configured" }, { status: 503 })
    }

    const authHeader = request.headers.get("authorization") || ""
    if (!sameSecret(authHeader, `Bearer ${aiKey}`)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const body = await request.json().catch(() => null)
    const conversation_id = body && typeof body === "object" ? (body as { conversation_id?: unknown }).conversation_id : undefined
    const content = body && typeof body === "object" ? (body as { content?: unknown }).content : undefined
    const metadata = body && typeof body === "object" ? (body as { metadata?: unknown }).metadata : undefined

    if (
      typeof conversation_id !== "string" ||
      !conversation_id.trim() ||
      typeof content !== "string" ||
      !content.trim()
    ) {
      return NextResponse.json({ error: "conversation_id and content are required" }, { status: 400 })
    }

    const { aiReply } = await import("@/services/chat/chat-service")
    const result = await aiReply({
      conversation_id: conversation_id.trim(),
      content: content.trim().slice(0, 10000),
      metadata: metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>) : undefined,
    })
    return NextResponse.json({ data: result })
  } catch (err) {
    const { isDemoModeReadOnlyError } = await import("@/lib/errors")
    if (isDemoModeReadOnlyError(err)) {
      const { errorResponse } = await import("@/services/auth/auth-middleware")
      return errorResponse(err)
    }
    console.error("[chat/ai-webhook] unhandled error:", err)
    return NextResponse.json({ error: API_MESSAGES.internalServerError }, { status: 500 })
  }
}
