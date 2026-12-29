import { NextResponse } from "next/server";
import { IS_DEMO_MODE } from "@/config/constants";
import {
  demoListProductSupplierQuotes,
  demoSetPreferredSupplierQuote,
  demoUpsertProductSupplierQuote,
} from "@/lib/demo/admin-runtime";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import {
  listProductSupplierQuotes,
  updateSupplierSkuStatusOrPreferred,
  upsertSupplierSkuQuote,
} from "@/services/admin/supplier-sourcing-service";
import { ValidationError } from "@/lib/errors";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const variantId = searchParams.has("variant_id")
      ? (searchParams.get("variant_id") || null)
      : undefined;
    const data = IS_DEMO_MODE
      ? demoListProductSupplierQuotes(id, variantId)
      : await listProductSupplierQuotes(id, variantId);
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;
    if (!body.supplier_id) throw new ValidationError("supplier_id is required");
    if (body.unit_price === undefined || body.unit_price === null || body.unit_price === "") {
      throw new ValidationError("unit_price is required");
    }

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: demoUpsertProductSupplierQuote(id, body) }, { status: 201 });
    }

    const data = await upsertSupplierSkuQuote(
      {
        id: body.id ? String(body.id) : null,
        supplier_id: String(body.supplier_id),
        product_id: id,
        variant_id: body.variant_id ? String(body.variant_id) : null,
        supplier_sku: body.supplier_sku ? String(body.supplier_sku) : null,
        purchase_unit: body.purchase_unit ? String(body.purchase_unit) : "unit",
        pack_size: body.pack_size as number | string | null | undefined,
        moq: body.moq as number | string | null | undefined,
        unit_price: body.unit_price as number | string,
        currency: body.currency ? String(body.currency) : "MZN",
        lead_time_days: body.lead_time_days as number | string | null | undefined,
        effective_from: body.effective_from ? String(body.effective_from) : null,
        is_preferred: Boolean(body.is_preferred),
        is_active: body.is_active !== false,
        notes: body.notes ? String(body.notes) : null,
      },
      { id: user?.id ?? null, staffId: user?.staffId ?? null },
    );
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;
    const quoteId = String(body.quote_id || body.id || "").trim();
    if (!quoteId) throw new ValidationError("quote_id is required");

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: demoSetPreferredSupplierQuote(id, quoteId, body) });
    }

    const data = await updateSupplierSkuStatusOrPreferred(
      quoteId,
      {
        ...(body.is_preferred !== undefined ? { is_preferred: Boolean(body.is_preferred) } : {}),
        ...(body.is_active !== undefined ? { is_active: Boolean(body.is_active) } : {}),
      },
      { id: user?.id ?? null, staffId: user?.staffId ?? null },
      undefined,
      id,
    );
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
