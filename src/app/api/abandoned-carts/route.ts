import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireUser } from "@/services/auth/auth-middleware";
import { recordAbandonedCart, markRecovered } from "@/services/notifications/abandoned-cart-service";
import { ValidationError } from "@/lib/errors";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser(request);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") throw new ValidationError("Invalid cart snapshot");
    const result = await recordAbandonedCart({ user_id: user.id, items: body.items, total: body.total });
    return NextResponse.json({ data: result });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await requireUser(request);
    await markRecovered(user.id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
