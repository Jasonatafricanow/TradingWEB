import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { mirrorPendingSessionImages } from "@/services/import/image-mirror-service";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const actor = await requireUser(request);
    const { id } = await params;
    const body = await request.json().catch(() => ({})) as { limit?: unknown };
    const limit = typeof body.limit === "number" ? body.limit : 20;

    const result = await mirrorPendingSessionImages(id, {
      limit,
      uploadedBy: actor.id,
    });

    await logActionSafely({
      userId: actor.id,
      action: "import.mirror_images",
      entityType: "import_session",
      entityId: id,
      details: { ...result },
    });

    return NextResponse.json({ data: result });
  } catch (err) {
    return errorResponse(err);
  }
}
