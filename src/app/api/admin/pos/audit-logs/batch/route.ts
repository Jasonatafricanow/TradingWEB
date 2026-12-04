import { NextRequest, NextResponse } from "next/server";

import { uploadAuditBatch } from "@/services/admin/pos-audit-outbox-service";
import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { PosApiError } from "@/services/admin/pos-errors";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../../_pos-account-auth";

export async function POST(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = await parsePosJson(request);
    if (!Array.isArray(body.records)) {
      throw new PosApiError("AUDIT_BATCH_REQUEST_INVALID", "records must be an array", 400);
    }
    const data = await uploadAuditBatch({ records: body.records, operator });
    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
