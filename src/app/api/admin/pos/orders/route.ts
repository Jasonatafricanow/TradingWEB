import { NextRequest, NextResponse } from "next/server";

import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { listPosOrders, parsePosOrderQuery } from "@/services/admin/pos-order-query-service";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../_pos-account-auth";

async function operator(request: NextRequest) {
  const user = await requirePosAccountUser(request);
  return requirePosOperatorSession(request, user.id);
}

export async function GET(request: NextRequest) {
  try {
    const activeOperator = await operator(request);
    const query = parsePosOrderQuery(new URL(request.url));
    return NextResponse.json({ data: await listPosOrders({ operator: activeOperator, query }) });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
