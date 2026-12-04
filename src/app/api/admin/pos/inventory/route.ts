import { NextRequest, NextResponse } from "next/server";

import { listPosInventory } from "@/services/admin/inventory-service";
import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../_pos-account-auth";

export async function GET(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    return NextResponse.json({ data: await listPosInventory({ operator }) });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
