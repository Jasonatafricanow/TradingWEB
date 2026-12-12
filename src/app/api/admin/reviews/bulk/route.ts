import { NextRequest, NextResponse } from "next/server"
import { requireUser, requireStaffRole, errorResponse } from "@/services/auth/auth-middleware"
import { logActionSafely } from "@/services/admin/audit-service"
import { approveReview } from "@/services/review-service"
import { AppError } from "@/lib/errors";

const BULK_ID_LIMIT = 200

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator", "support"]);
    const actor = await requireUser(request);
    const body = await request.json() as {
      ids?: unknown;
      approved?: unknown;
    };

    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];

    if (ids.length === 0) {
      throw new AppError("At least 1 review ID is required", 400, "BULK_EMPTY_IDS");
    }
    if (ids.length > BULK_ID_LIMIT) {
      throw new AppError(`Single call supports at most ${BULK_ID_LIMIT} ids`, 400, "BULK_TOO_MANY");
    }
    if (typeof body.approved !== "boolean") {
      throw new AppError("approved must be boolean", 400, "BULK_BAD_APPROVED");
    }

    let ok = 0;
    let fail = 0;
    const errors: Array<{ id: string; message: string }> = [];

    for (const id of ids) {
      try {
        await approveReview(id, body.approved);
        ok += 1;
      } catch (error) {
        fail += 1;
        errors.push({ id, message: error instanceof Error ? error.message : "Unknown error" });
      }
    }

    await logActionSafely({
      userId: actor.id,
      action: "review.bulk_moderate",
      entityType: "review",
      details: { count: ids.length, ok, fail, approved: body.approved },
    });

    return NextResponse.json({ data: { ok, fail, errors } });
  } catch (err) {
    return errorResponse(err);
  }
}
