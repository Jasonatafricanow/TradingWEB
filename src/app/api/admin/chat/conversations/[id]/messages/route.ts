import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { sendAdminStaffReply } from "@/services/admin/chat-admin-service";
import { logActionSafely } from "@/services/admin/audit-service";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const actor = await requireUser(request);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as { content?: unknown };
    const content = typeof body.content === "string" ? body.content : "";

    const data = await sendAdminStaffReply({
      conversationId: id,
      content,
      staffId: actor.staffId || actor.id,
      staffName: actor.name || actor.email || null,
    });

    await logActionSafely({
      userId: actor.id,
      action: "chat.reply",
      entityType: "conversation",
      entityId: id,
      details: { message_id: data.id, length: content.trim().length },
    });

    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
