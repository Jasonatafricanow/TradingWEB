import { NextRequest, NextResponse } from "next/server";

import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { PosApiError } from "@/services/admin/pos-errors";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { openShift } from "@/services/admin/pos-shift-service";
import { requirePosAccountUser } from "../_pos-account-auth";

export async function POST(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = await parsePosJson(request);
    if (typeof body.opening_float !== "string") {
      throw new PosApiError("SHIFT_REQUEST_INVALID", "opening_float is required", 400);
    }
    const data = await openShift({ opening_float: body.opening_float, operator });
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
