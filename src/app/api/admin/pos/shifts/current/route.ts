import { NextRequest, NextResponse } from "next/server";

import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { getCurrentShift } from "@/services/admin/pos-shift-service";
import { requirePosAccountUser } from "../../_pos-account-auth";

export async function GET(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const data = await getCurrentShift({ operator });
    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
