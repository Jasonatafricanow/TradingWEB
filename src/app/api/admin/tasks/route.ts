import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import { listAdminTasks, syncOpenAdminTasks } from "@/services/admin/task-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const sp =
      "nextUrl" in request && request.nextUrl
        ? request.nextUrl.searchParams
        : new URL(request.url).searchParams;

    const status = sp.get("status") || undefined;
    const taskType = sp.get("task_type") || undefined;
    const assigneeStaffId = sp.get("assignee_staff_id") || undefined;
    const syncParam = sp.get("sync");
    const page = Number(sp.get("page"));
    const pageSize = Number(sp.get("pageSize"));

    const result = await listAdminTasks({
      status,
      task_type: taskType,
      assignee_staff_id: assigneeStaffId,
      sync: syncParam === "0" ? false : true,
      page: Number.isFinite(page) ? page : undefined,
      pageSize: Number.isFinite(pageSize) ? pageSize : undefined,
      allowedStoreId,
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    await syncOpenAdminTasks();
    const result = await listAdminTasks({ sync: false, allowedStoreId });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
