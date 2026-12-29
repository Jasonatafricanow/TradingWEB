/**
 * POST /api/admin/import/customers?session_id=...
 *
 * Body: ImportCustomersEnvelope（标准合约 §4.3）
 * 守门：requireStaffRole(['admin','operator'])
 */
import { NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import { demoReceiveImportCustomers } from "@/lib/demo/admin-runtime";
import {
  requireStaffRole,
  requireUser,
  errorResponse,
} from "@/services/auth/auth-middleware";
import { db } from "@/lib/db";
import { importSessions } from "@/storage/database/shared/schema";
import { eq } from "drizzle-orm";
import { ValidationError } from "@/lib/errors";
import { receiveCustomers } from "@/services/import/customer-receiver";
import type {
  ImportCustomersEnvelope,
  ImportSource,
} from "@/types/import-contract";

export async function POST(request: Request) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);

    const url = new URL(request.url);
    const sessionId = url.searchParams.get("session_id");
    if (!sessionId) {
      throw new ValidationError("缺少 session_id query 参数");
    }
    const append = url.searchParams.get("append") === "1" || url.searchParams.get("append") === "true";
    const rawOffset = Number(url.searchParams.get("offset") || "0");
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.trunc(rawOffset) : 0;

    const body = (await request.json()) as ImportCustomersEnvelope;
    if (IS_DEMO_MODE) {
      return NextResponse.json(demoReceiveImportCustomers(sessionId, body, { append, offset }));
    }

    const sessions = await db
      .select()
      .from(importSessions)
      .where(eq(importSessions.id, sessionId))
      .limit(1);
    const session = sessions[0];
    if (!session) {
      throw new ValidationError(`import session not found: ${sessionId}`);
    }
    const result = await receiveCustomers(
      {
        session_id: session.id,
        source: session.source as ImportSource,
        source_store: session.source_store,
        seller_id: user.staffId ?? user.id,
      },
      body,
      { append, offset },
    );
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
