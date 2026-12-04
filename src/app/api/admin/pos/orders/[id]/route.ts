import { NextRequest, NextResponse } from "next/server";

import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { getPosOrder } from "@/services/admin/pos-order-query-service";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../../_pos-account-auth";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const { id } = await context.params;
    return NextResponse.json({ data: await getPosOrder({ operator, orderId: id }) });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
