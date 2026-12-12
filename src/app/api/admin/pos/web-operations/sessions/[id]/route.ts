import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { logActionSafely } from "@/services/admin/audit-service";
import { db } from "@/lib/db";
import { posOperatorSessions } from "@/storage/database/shared/schema";
import { API_MESSAGES } from "@/lib/api-messages";

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(actor);
    const { id } = await context.params;

    const [session] = await db
      .select({
        id: posOperatorSessions.id,
        store_id: posOperatorSessions.store_id,
        staff_id: posOperatorSessions.staff_id,
        device_id: posOperatorSessions.device_id,
      })
      .from(posOperatorSessions)
      .where(and(eq(posOperatorSessions.id, id), isNull(posOperatorSessions.revoked_at)))
      .limit(1);

    if (!session) {
      return NextResponse.json({ error: API_MESSAGES.posSessionNotFound }, { status: 404 });
    }
    if (allowedStoreId && session.store_id !== allowedStoreId) {
      throw new AuthError(API_MESSAGES.posStoreForbidden, 403);
    }

    await db
      .update(posOperatorSessions)
      .set({ revoked_at: new Date() })
      .where(eq(posOperatorSessions.id, id));

    await logActionSafely({
      userId: actor.id,
      action: "pos.session_force_revoke",
      entityType: "pos_operator_session",
      entityId: id,
      details: {
        staff_id: session.staff_id,
        store_id: session.store_id,
        device_id: session.device_id,
      },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
