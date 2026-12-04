import { NextRequest, NextResponse } from "next/server";

import { createPosInventoryTransfer } from "@/services/admin/inventory-service";
import { parsePosJson, posApiErrorResponse } from "@/services/admin/pos-api-response";
import { parsePosTransferCreateRequest } from "@/services/admin/pos-contracts";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../../_pos-account-auth";

export async function POST(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = parsePosTransferCreateRequest(await parsePosJson(request));
    const data = await createPosInventoryTransfer({ ...body, operator });
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
