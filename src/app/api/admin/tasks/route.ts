import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { listAdminTasks, syncOpenAdminTasks } from "@/services/admin/task-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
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
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    await requireUser(request);
    await syncOpenAdminTasks();
    const result = await listAdminTasks({ sync: false });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return errorResponse(error);
  }
}
