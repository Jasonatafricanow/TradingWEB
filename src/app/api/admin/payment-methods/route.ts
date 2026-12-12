import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import {
  listPaymentMethods,
  createPaymentMethod,
  validatePaymentMethodCode,
} from "@/services/admin/payment-method-service";

export async function GET(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { searchParams } = new URL(request.url);
    const enabledOnly = searchParams.get("enabled") === "true" ? true : undefined;
    const result = await listPaymentMethods(enabledOnly !== undefined ? { enabled: enabledOnly } : undefined);
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    await requireStaffRole(request, ["admin"]);
    const user = await requireUser(request);
    if (user.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }
    const body = await request.json();

    if (!body.code || !body.name || !body.type) {
      return NextResponse.json({ error: "code, name, and type are required" }, { status: 400 });
    }

    const codeErr = validatePaymentMethodCode(body.code);
    if (codeErr) {
      return NextResponse.json({ error: codeErr }, { status: 400 });
    }

    const data = await createPaymentMethod({
      code: body.code,
      name: body.name,
      name_en: body.name_en,
      type: body.type,
      sort_order: body.sort_order,
    });

    await logActionSafely({
      userId: user.id,
      action: "payment_method.create",
      entityType: "payment_method",
      entityId: (data as { id?: string } | null)?.id,
      details: { code: body.code, name: body.name, type: body.type },
    });

    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
