import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { listAffiliateLedger } from "@/services/affiliate/affiliate-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const params = request.nextUrl.searchParams;
    const result = await listAffiliateLedger({
      affiliateId: params.get("affiliate_id") || undefined,
      status: params.get("status") || undefined,
      limit: Number(params.get("limit")) || 100,
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
