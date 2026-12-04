import { NextRequest, NextResponse } from "next/server";

import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { parsePosCheckoutRequest } from "@/services/admin/pos-contracts";
import { PosApiError } from "@/services/admin/pos-errors";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { posCheckout } from "@/services/admin/pos-service";
import { requirePosAccountUser } from "../_pos-account-auth";

export async function POST(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = parsePosCheckoutRequest(await parsePosJson(request));
    if (body.store_id !== operator.storeId || body.staff_id !== operator.staffId) {
      throw new PosApiError("OPERATOR_MISMATCH", "Operator session does not match checkout request", 403);
    }
    const data = await posCheckout({
      ...body,
      account_user_id: user.id,
      operator,
    });
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
