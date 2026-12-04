import { NextRequest, NextResponse } from "next/server";

import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { PosApiError } from "@/services/admin/pos-errors";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { closeShift } from "@/services/admin/pos-shift-service";
import { requirePosAccountUser } from "../../../_pos-account-auth";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = await parsePosJson(request);
    if (typeof body.counted_cash !== "string" || typeof body.idempotency_key !== "string") {
      throw new PosApiError("SHIFT_CLOSE_REQUEST_INVALID", "counted_cash and idempotency_key are required", 400);
    }
    const { id } = await context.params;
    const data = await closeShift({
      shift_id: id,
      counted_cash: body.counted_cash,
      idempotency_key: body.idempotency_key,
      operator,
    });
    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
