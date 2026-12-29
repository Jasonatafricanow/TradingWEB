import { NextRequest, NextResponse } from "next/server"
import { requireUser, errorResponse } from "@/services/auth/auth-middleware"
import { sendUserMessage, getConversationHistory, getUserConversations } from "@/services/chat/chat-service"

// POST /api/chat/send — 用户发消息
export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const { content, title } = await request.json()
    const normalizedContent = typeof content === "string" ? content.trim().slice(0, 10000) : ""
    const normalizedTitle = typeof title === "string" ? title.trim().slice(0, 200) : undefined
    if (!normalizedContent) return NextResponse.json({ error: "content is required" }, { status: 400 })

    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce")
      const store = demoStore()
      const now = new Date().toISOString()
      let conv = store.chatConversations.find((c) => c.user_id === user.id)
      if (!conv) {
        conv = {
          id: `conv-${store.seq++}`,
          user_id: user.id,
          title: normalizedTitle || normalizedContent.slice(0, 40),
          status: "open",
          created_at: now,
          updated_at: now,
        }
        store.chatConversations.unshift(conv)
      } else {
        conv.updated_at = now
      }
      const msg = {
        id: `msg-${store.seq++}`,
        conversation_id: conv.id,
        user_id: user.id,
        sender_type: "user" as const,
        content: normalizedContent,
        created_at: now,
      }
      store.chatMessages.push(msg)
      return NextResponse.json({ data: msg, conversation: conv })
    }

    const result = await sendUserMessage({ userId: user.id, content: normalizedContent, title: normalizedTitle })
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}

// GET /api/chat?conversation_id=xxx — 获取历史消息
export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request)
    const conversationId = request.nextUrl.searchParams.get("conversation_id")

    const { IS_DEMO_MODE } = await import("@/config/constants")
    if (IS_DEMO_MODE) {
      const { demoStore } = await import("@/lib/demo/commerce")
      const store = demoStore()
      if (conversationId) {
        const conv = store.chatConversations.find((c) => c.id === conversationId && c.user_id === user.id)
        if (!conv) return NextResponse.json({ data: [] })
        return NextResponse.json({
          data: store.chatMessages.filter((m) => m.conversation_id === conversationId),
        })
      }
      return NextResponse.json({
        data: store.chatConversations.filter((c) => c.user_id === user.id),
      })
    }

    if (conversationId) {
      const result = await getConversationHistory(conversationId, user.id)
      return NextResponse.json(result)
    }

    // 无 conversation_id 返回用户对话列表
    const result = await getUserConversations(user.id)
    return NextResponse.json(result)
  } catch (err) { return errorResponse(err) }
}
