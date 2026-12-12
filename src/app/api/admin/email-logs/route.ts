import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { listEmailLogs } from "@/services/notifications/email-service";

// GET /api/admin/email-logs?page=&pageSize=&status=&search=
export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const params = request.nextUrl.searchParams;
    const result = await listEmailLogs({
      page: Number(params.get("page")) || 1,
      pageSize: Number(params.get("pageSize")) || 30,
      status: params.get("status") || undefined,
      search: params.get("search") || undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
