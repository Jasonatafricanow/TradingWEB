import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { getStaffById } from "@/services/admin/staff-service";
import { logActionSafely } from "@/services/admin/audit-service";
import { db } from "@/lib/db";
import { posOperatorSessions } from "@/storage/database/shared/schema";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }

    const { id } = await context.params;
    const target = await getStaffById(id);
    if (!target) {
      return NextResponse.json({ error: API_MESSAGES.staffNotFound }, { status: 404 });
    }

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: { revoked_pos_sessions: 0 } });
    }

    const active = await db
      .select({ id: posOperatorSessions.id })
      .from(posOperatorSessions)
      .where(and(eq(posOperatorSessions.staff_id, id), isNull(posOperatorSessions.revoked_at)));

    if (active.length > 0) {
      await db
        .update(posOperatorSessions)
        .set({ revoked_at: new Date() })
        .where(and(eq(posOperatorSessions.staff_id, id), isNull(posOperatorSessions.revoked_at)));
    }

    await logActionSafely({
      userId: actor.id,
      action: "staff.sessions_revoked",
      entityType: "staff",
      entityId: id,
      details: { revoked_pos_sessions: active.length },
    });

    return NextResponse.json({ data: { revoked_pos_sessions: active.length } });
  } catch (err) {
    return errorResponse(err);
  }
}
