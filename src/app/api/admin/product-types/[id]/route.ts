import { NextRequest, NextResponse } from "next/server";
import { ValidationError } from "@/lib/errors";
import { requireStaffRole, errorResponse } from "@/services/auth/auth-middleware";
import { deleteProductType, updateProductType } from "@/services/admin/product-type-service";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const { id } = await params;
    const body = await request.json();

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ValidationError("Invalid request body");
    }
    if (body.label !== undefined && (body.label === null || !String(body.label).trim())) {
      return NextResponse.json({ error: "label is required" }, { status: 400 });
    }

    const data = await updateProductType(id, {
      label: body.label !== undefined ? String(body.label).trim() : undefined,
      label_en: body.label_en !== undefined ? (body.label_en === null ? null : String(body.label_en).trim() || null) : undefined,
      description: body.description !== undefined ? (body.description === null ? null : String(body.description).trim() || null) : undefined,
      sort_order: body.sort_order,
      is_active: body.is_active,
    });

    if (!data) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Cannot ")) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    return errorResponse(err);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ["admin"]);
    const { id } = await params;

    const deleted = await deleteProductType(id);
    if (!deleted) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Cannot ")) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    return errorResponse(err);
  }
}
