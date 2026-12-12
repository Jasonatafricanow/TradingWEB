import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { listAdminConversations } from "@/services/admin/chat-admin-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const params = request.nextUrl.searchParams;
    const result = await listAdminConversations({
      status: params.get("status") || undefined,
      search: params.get("search") || undefined,
      page: Number(params.get("page")) || 1,
      pageSize: Number(params.get("pageSize")) || 30,
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
