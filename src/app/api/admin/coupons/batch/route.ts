import { NextRequest, NextResponse } from "next/server";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import {
  batchCreateCoupons,
  MAX_BATCH_COUPON_COUNT,
  validateCouponFields,
} from "@/services/admin/coupon-service";
import { ValidationError } from "@/lib/errors";

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    const body = await request.json();

    const prefix = typeof body?.prefix === "string" ? body.prefix.trim() : "";
    if (!prefix || prefix.length > 30) {
      throw new ValidationError("prefix is required (max 30 chars)");
    }
    const count = Number(body?.count);
    if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH_COUPON_COUNT) {
      throw new ValidationError(`count must be an integer between 1 and ${MAX_BATCH_COUPON_COUNT}`);
    }
    if (!body?.type || body?.value === undefined || body?.value === null || body?.value === "") {
      throw new ValidationError("type and value are required");
    }
    validateCouponFields(body, { requireCore: true });

    const result = await batchCreateCoupons({
      prefix,
      count,
      type: body.type,
      value: body.value,
      min_order_amount: body.min_order_amount,
      max_discount: body.max_discount,
      usage_limit: body.usage_limit,
      starts_at: body.starts_at,
      expires_at: body.expires_at,
      campaign_source: body.campaign_source,
      campaign_name: body.campaign_name,
      customer_segment: body.customer_segment,
      description: body.description,
    });
    await logActionSafely({
      userId: actor.id,
      action: "coupon.batch_create",
      entityType: "coupon",
      details: { prefix, count, type: body.type, value: body.value },
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
