import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import {
  getAdminConversationDetail,
  updateAdminConversation,
} from "@/services/admin/chat-admin-service";
import { logActionSafely } from "@/services/admin/audit-service";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const { id } = await context.params;
    const data = await getAdminConversationDetail(id);
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const actor = await requireUser(request);
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as {
      status?: string;
      assigned_to?: string | null;
      assign_self?: boolean;
    };

    const assignedTo = body.assign_self
      ? (actor.staffId || actor.id)
      : body.assigned_to;

    const data = await updateAdminConversation(id, {
      status: body.status,
      assigned_to: assignedTo,
    });

    await logActionSafely({
      userId: actor.id,
      action: "chat.conversation_update",
      entityType: "conversation",
      entityId: id,
      details: { status: body.status ?? null, assigned_to: assignedTo ?? null },
    });

    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
