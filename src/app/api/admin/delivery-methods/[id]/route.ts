import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { AuthError, requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { db } from "@/lib/db";
import { listProductTypes } from "@/services/admin/product-type-service";
import { deliveryMethods } from "@/storage/database/shared/schema";
import { API_MESSAGES } from "@/lib/api-messages";

function normalizeText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

async function getActiveProductTypeCodes(): Promise<Set<string>> {
  const result = await listProductTypes({ active: true });
  return new Set((result.data || []).map((type) => type.code));
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }

    const { id } = await context.params;
    if (!id || id.startsWith("builtin-")) {
      return NextResponse.json({ error: API_MESSAGES.deliveryMethodBuiltinReadonly }, { status: 400 });
    }

    const [existing] = await db
      .select()
      .from(deliveryMethods)
      .where(and(eq(deliveryMethods.id, id), isNull(deliveryMethods.deleted_at)))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: API_MESSAGES.deliveryMethodNotFound }, { status: 404 });
    }

    const body = await request.json() as Record<string, unknown>;
    const updates: Record<string, unknown> = {};

    if (body.label !== undefined) {
      const label = normalizeText(body.label, 128);
      if (!label) {
        return NextResponse.json({ error: API_MESSAGES.deliveryMethodLabelRequired }, { status: 400 });
      }
      updates.label = label;
    }

    if (body.label_en !== undefined) {
      updates.label_en = normalizeText(body.label_en, 128) || null;
    }

    if (body.sort_order !== undefined) {
      updates.sort_order = Number.isFinite(Number(body.sort_order)) ? Number(body.sort_order) : 0;
    }

    if (body.is_active !== undefined) {
      updates.is_active = Boolean(body.is_active);
    }

    if (body.applicable_types !== undefined) {
      const types: string[] = Array.isArray(body.applicable_types)
        ? [...new Set<string>(body.applicable_types.map((t: unknown) => normalizeText(t, 64)).filter(Boolean))]
        : [];
      if (types.length === 0) {
        return NextResponse.json({ error: API_MESSAGES.deliveryMethodTypesRequired }, { status: 400 });
      }
      const activeTypeCodes = await getActiveProductTypeCodes();
      const invalidTypes = types.filter((type) => !activeTypeCodes.has(type));
      if (invalidTypes.length > 0) {
        return NextResponse.json(
          { error: API_MESSAGES.deliveryMethodInvalidTypes(invalidTypes) },
          { status: 400 },
        );
      }
      updates.applicable_types = types;
    }

    if (Object.keys(updates).length > 0) {
      await db.update(deliveryMethods).set(updates).where(eq(deliveryMethods.id, id));
    }
    const [updated] = await db.select().from(deliveryMethods).where(eq(deliveryMethods.id, id)).limit(1);

    await logActionSafely({
      userId: actor.id,
      action: "delivery_method.update",
      entityType: "delivery_method",
      entityId: id,
      details: { updates: Object.keys(updates) },
    });

    return NextResponse.json({
      data: updated
        ? { ...updated, is_builtin: false }
        : null,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const actor = await requireUser(request);
    if (actor.role !== "admin") {
      throw new AuthError("Admin role required", 403);
    }

    const { id } = await context.params;
    if (!id || id.startsWith("builtin-")) {
      return NextResponse.json({ error: API_MESSAGES.deliveryMethodBuiltinReadonly }, { status: 400 });
    }

    const [existing] = await db
      .select({ id: deliveryMethods.id, code: deliveryMethods.code })
      .from(deliveryMethods)
      .where(and(eq(deliveryMethods.id, id), isNull(deliveryMethods.deleted_at)))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: API_MESSAGES.deliveryMethodNotFound }, { status: 404 });
    }

    await db
      .update(deliveryMethods)
      .set({ is_active: false, deleted_at: new Date() })
      .where(eq(deliveryMethods.id, id));

    await logActionSafely({
      userId: actor.id,
      action: "delivery_method.delete",
      entityType: "delivery_method",
      entityId: id,
      details: { code: existing.code },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
