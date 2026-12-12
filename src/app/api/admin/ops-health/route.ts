import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);

    const emailOutbox = { pending: 0, sent: 0, failed: 0 };
    const posOutbox = { pending: 0, processed: 0, failed: 0 };
    const registeredCrons = 7;

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: { emailOutbox, posOutbox, registeredCrons } });
    }

    try {
      const [rows] = await db.$client.execute(
        "SELECT status, COUNT(*) AS cnt FROM email_outbox GROUP BY status",
      );
      for (const r of (rows as Array<{ status: string; cnt: number }>) || []) {
        if (r.status === "pending" || r.status === "retry") emailOutbox.pending += Number(r.cnt || 0);
        else if (r.status === "sent") emailOutbox.sent += Number(r.cnt || 0);
        else if (r.status === "failed") emailOutbox.failed += Number(r.cnt || 0);
      }
    } catch {
      // email_outbox may not exist yet
    }

    try {
      const [rows] = await db.$client.execute(
        "SELECT status, COUNT(*) AS cnt FROM pos_audit_outbox GROUP BY status",
      );
      for (const r of (rows as Array<{ status: string; cnt: number }>) || []) {
        if (r.status === "pending") posOutbox.pending += Number(r.cnt || 0);
        else if (r.status === "processed") posOutbox.processed += Number(r.cnt || 0);
        else if (r.status === "failed") posOutbox.failed += Number(r.cnt || 0);
      }
    } catch {
      // pos_audit_outbox may not exist yet
    }

    return NextResponse.json({ data: { emailOutbox, posOutbox, registeredCrons } });
  } catch (err) {
    return errorResponse(err);
  }
}
