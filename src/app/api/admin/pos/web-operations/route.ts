import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const requestedStoreId = request.nextUrl.searchParams.get("store_id")?.trim() || null;

    if (allowedStoreId && requestedStoreId && requestedStoreId !== allowedStoreId) {
      throw new AuthError(API_MESSAGES.posStoreForbidden, 403);
    }
    const effectiveStoreId = allowedStoreId || requestedStoreId;

    if (IS_DEMO_MODE) {
      return NextResponse.json({
        data: {
          shifts: [],
          exchanges: [],
          sessions: [],
          outbox: [],
          outboxCounts: { pending: 0, failed: 0, processed: 0 },
        },
      });
    }

    const storeWhere = (alias: string) => (effectiveStoreId ? `WHERE ${alias}.store_id = ?` : "");
    const storeParams = effectiveStoreId ? [effectiveStoreId] : [];

    // 1. Shifts + cash movements totals
    let shifts: Record<string, unknown>[] = [];
    try {
      const [rows] = await db.$client.execute(
        `SELECT
          sh.id, sh.store_id, st.name AS store_name, sh.status,
          sh.opening_float, sh.expected_cash, sh.counted_cash, sh.difference_cash,
          sh.opened_at, sh.closed_at,
          op.name AS opened_by_name, cl.name AS closed_by_name,
          COALESCE(cm.cash_in, 0) AS cash_in,
          COALESCE(cm.cash_out, 0) AS cash_out
         FROM pos_shifts sh
         LEFT JOIN stores st ON st.id = sh.store_id
         LEFT JOIN staff op ON op.id = sh.opened_by
         LEFT JOIN staff cl ON cl.id = sh.closed_by
         LEFT JOIN (
           SELECT shift_id,
             SUM(CASE WHEN kind = 'in' THEN amount ELSE 0 END) AS cash_in,
             SUM(CASE WHEN kind = 'out' THEN amount ELSE 0 END) AS cash_out
           FROM pos_cash_movements
           GROUP BY shift_id
         ) cm ON cm.shift_id = sh.id
         ${storeWhere("sh")}
         ORDER BY sh.opened_at DESC
         LIMIT 50`,
        storeParams,
      );
      shifts = (rows as Record<string, unknown>[]) || [];
    } catch {
      shifts = [];
    }

    // 2. Exchanges
    let exchanges: Record<string, unknown>[] = [];
    try {
      const [rows] = await db.$client.execute(
        `SELECT
          ex.id, ex.store_id, st.name AS store_name,
          ex.original_order_id, o1.order_no AS original_order_no,
          ex.replacement_order_id, o2.order_no AS replacement_order_no,
          ex.refund_amount, ex.new_order_amount, ex.difference_amount,
          ex.created_at, op.name AS operator_name
         FROM pos_exchanges ex
         LEFT JOIN stores st ON st.id = ex.store_id
         LEFT JOIN orders o1 ON o1.id = ex.original_order_id
         LEFT JOIN orders o2 ON o2.id = ex.replacement_order_id
         LEFT JOIN staff op ON op.id = ex.operator_id
         ${storeWhere("ex")}
         ORDER BY ex.created_at DESC
         LIMIT 50`,
        storeParams,
      );
      exchanges = (rows as Record<string, unknown>[]) || [];
    } catch {
      exchanges = [];
    }

    // 3. Active operator sessions
    let sessions: Record<string, unknown>[] = [];
    try {
      const sessionClause = effectiveStoreId
        ? "WHERE s.revoked_at IS NULL AND s.expires_at > NOW() AND s.store_id = ?"
        : "WHERE s.revoked_at IS NULL AND s.expires_at > NOW()";
      const [rows] = await db.$client.execute(
        `SELECT
          s.id, s.store_id, st.name AS store_name,
          s.staff_id, sf.name AS staff_name, sf.role AS staff_role,
          s.device_id, s.permissions, s.expires_at, s.created_at
         FROM pos_operator_sessions s
         LEFT JOIN stores st ON st.id = s.store_id
         LEFT JOIN staff sf ON sf.id = s.staff_id
         ${sessionClause}
         ORDER BY s.created_at DESC
         LIMIT 100`,
        storeParams,
      );
      sessions = (rows as Record<string, unknown>[]) || [];
    } catch {
      sessions = [];
    }

    // 4. Audit outbox
    let outbox: Record<string, unknown>[] = [];
    const outboxCounts = { pending: 0, failed: 0, processed: 0 };
    try {
      const [rows] = await db.$client.execute(
        `SELECT
          o.id, o.event_type, o.entity_type, o.entity_id,
          o.store_id, st.name AS store_name,
          o.status, o.attempts, o.processed_at, o.created_at
         FROM pos_audit_outbox o
         LEFT JOIN stores st ON st.id = o.store_id
         ${storeWhere("o")}
         ORDER BY o.created_at DESC
         LIMIT 50`,
        storeParams,
      );
      outbox = (rows as Record<string, unknown>[]) || [];

      const [countRows] = await db.$client.execute(
        `SELECT status, COUNT(*) AS cnt FROM pos_audit_outbox ${effectiveStoreId ? "WHERE store_id = ?" : ""} GROUP BY status`,
        storeParams,
      );
      for (const r of (countRows as Array<{ status: string; cnt: number }>) || []) {
        if (r.status === "pending") outboxCounts.pending = Number(r.cnt || 0);
        else if (r.status === "failed") outboxCounts.failed = Number(r.cnt || 0);
        else if (r.status === "processed") outboxCounts.processed = Number(r.cnt || 0);
      }
    } catch {
      outbox = [];
    }

    return NextResponse.json({
      data: { shifts, exchanges, sessions, outbox, outboxCounts },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
