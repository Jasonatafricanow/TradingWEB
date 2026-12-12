import { NextRequest, NextResponse } from "next/server";
import { errorResponse, requireUser } from "@/services/auth/auth-middleware";
import { validateCoupon } from "@/services/admin/coupon-service";

// GET /api/coupons/validate?code=XXX&amount=YYY
export async function GET(request: NextRequest) {
  try {
    const user = await requireUser(request);

    const code = request.nextUrl.searchParams.get("code")?.trim();
    const amount = Number(request.nextUrl.searchParams.get("amount") || "0");

    if (!code) {
      return NextResponse.json({ error: "code is required" }, { status: 400 });
    }
    if (!Number.isFinite(amount) || amount < 0) {
      return NextResponse.json({ error: "valid amount is required" }, { status: 400 });
    }

    const { IS_DEMO_MODE } = await import("@/config/constants");
    if (IS_DEMO_MODE) {
      const { demoValidateCoupon } = await import("@/lib/demo/commerce");
      return NextResponse.json(demoValidateCoupon(code.slice(0, 100), amount));
    }
    const result = await validateCoupon(code.slice(0, 100), amount, { userId: user.id });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
