import { NextRequest, NextResponse } from "next/server";

import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { parsePosPurchaseOrderReceiveRequest } from "@/services/admin/pos-contracts";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { receivePosPurchaseOrder } from "@/services/admin/pos-purchase-service";
import { requirePosAccountUser } from "../../../_pos-account-auth";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = parsePosPurchaseOrderReceiveRequest(await parsePosJson(request));
    const { id } = await context.params;
    const data = await receivePosPurchaseOrder({ ...body, purchase_order_id: id, operator });
    return NextResponse.json({ data });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
