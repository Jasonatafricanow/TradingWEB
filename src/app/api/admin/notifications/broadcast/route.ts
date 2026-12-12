import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { db } from "@/lib/db";
import { notifications } from "@/storage/database/shared/schema";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";

const ALLOWED_TYPES = new Set(["info", "promotion", "alert"]);
const ALLOWED_AUDIENCES = new Set(["all_users", "staff"]);

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const title = typeof body?.title === "string" ? body.title.trim().slice(0, 255) : "";
    const messageBody = typeof body?.body === "string" ? body.body.trim().slice(0, 2000) : null;
    const type = typeof body?.type === "string" && ALLOWED_TYPES.has(body.type) ? body.type : "info";
    const audience = typeof body?.audience === "string" && ALLOWED_AUDIENCES.has(body.audience)
      ? body.audience
      : "all_users";

    if (!title) {
      return NextResponse.json({ error: API_MESSAGES.broadcastTitleRequired }, { status: 400 });
    }

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: { sent: 1, audience } }, { status: 201 });
    }

    let userIds: string[] = [];
    if (audience === "staff") {
      const [rows] = await db.$client.execute(
        "SELECT DISTINCT user_id AS id FROM staff WHERE is_active = 1 AND user_id IS NOT NULL AND user_id != '' LIMIT 5000",
      );
      userIds = ((rows as Array<{ id?: string }>) || []).map((r) => String(r.id)).filter(Boolean);
    } else {
      const [rows] = await db.$client.execute(
        "SELECT id FROM users WHERE is_active = 1 ORDER BY created_at DESC LIMIT 5000",
      );
      userIds = ((rows as Array<{ id?: string }>) || []).map((r) => String(r.id)).filter(Boolean);
    }

    const batchId = randomUUID();
    const chunkSize = 200;
    for (let i = 0; i < userIds.length; i += chunkSize) {
      const slice = userIds.slice(i, i + chunkSize);
      await db.insert(notifications).values(
        slice.map((uid) => ({
          id: randomUUID(),
          user_id: uid,
          type,
          title,
          body: messageBody,
          reference_type: "broadcast",
          reference_id: batchId,
          channel: "in_app",
          dedupe_key: `broadcast:${batchId}:${uid}`,
          is_read: false,
        })),
      );
    }

    await logActionSafely({
      userId: actor.id,
      action: "notification.broadcast",
      entityType: "notification",
      entityId: batchId,
      details: { title, type, audience, sent: userIds.length },
    });

    return NextResponse.json({ data: { sent: userIds.length, audience, batch_id: batchId } }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
