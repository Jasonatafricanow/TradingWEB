import { NextRequest, NextResponse } from "next/server";

import { posApiErrorResponse } from "@/services/admin/pos-api-response";
import { getPosRangeReport, parsePosReportQuery } from "@/services/admin/pos-report-service";
import { requirePosOperatorSession } from "@/services/admin/pos-operator-session-service";
import { requirePosAccountUser } from "../_pos-account-auth";

export async function GET(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const query = parsePosReportQuery(new URL(request.url));
    return NextResponse.json({ data: await getPosRangeReport({ operator, query }) });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
