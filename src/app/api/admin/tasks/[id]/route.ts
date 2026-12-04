import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { resolveStaffStoreScope } from "@/services/admin/staff-store-scope";
import {
  createDraftPoFromLowStockTask,
  updateAdminTask,
} from "@/services/admin/task-service";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request);
    const allowedStoreId = await resolveStaffStoreScope(user);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;
    const ipAddress =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      null;

    if (body.action === "create_po_draft") {
      const created = await createDraftPoFromLowStockTask(id, {
        userId: user.id,
        staffId: user.staffId ?? null,
        allowedStoreId,
      });
      return NextResponse.json({ success: true, data: created });
    }

    const updated = await updateAdminTask(
      id,
      {
        assignee_staff_id: "assignee_staff_id" in body ? (body.assignee_staff_id as string | null) : undefined,
        due_at: "due_at" in body ? (body.due_at as string | null) : undefined,
        priority: typeof body.priority === "string" ? body.priority : undefined,
        status: typeof body.status === "string" ? body.status : undefined,
        resolution_note: "resolution_note" in body ? (body.resolution_note as string | null) : undefined,
      },
      {
        userId: user.id,
        staffId: user.staffId ?? null,
        ipAddress,
        allowedStoreId,
      },
    );

    return NextResponse.json({ success: true, data: updated });
  } catch (error) {
    return errorResponse(error);
  }
}
