import { NextResponse } from "next/server";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import {
  buildPoDraftPresetFromQuote,
  deleteSupplierSkuQuote,
  listSupplierSkus,
  updateSupplierSkuStatusOrPreferred,
  upsertSupplierSkuQuote,
} from "@/services/admin/supplier-sourcing-service";
import { db } from "@/lib/db";
import { supplierProducts } from "@/storage/database/shared/schema";
import { and, eq } from "drizzle-orm";
import { API_MESSAGES } from "@/lib/api-messages";
import { NotFoundError, ValidationError } from "@/lib/errors";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search") || undefined;
    const quoteId = searchParams.get("quote_id");
    const purchaseQtyRaw = searchParams.get("purchase_qty");

    if (quoteId) {
      const [quote] = await db
        .select()
        .from(supplierProducts)
        .where(and(eq(supplierProducts.id, quoteId), eq(supplierProducts.supplier_id, id)))
        .limit(1);
      if (!quote) throw new NotFoundError(API_MESSAGES.supplierSkuNotFound);
      const purchaseQty = purchaseQtyRaw ? Number(purchaseQtyRaw) : undefined;
      const effectiveMs = new Date(quote.effective_from).getTime();
      return NextResponse.json({
        data: {
          ...buildPoDraftPresetFromQuote(quote, purchaseQty),
          effective_from: quote.effective_from,
          is_active: Boolean(quote.is_active),
          is_effective: Number.isFinite(effectiveMs) ? effectiveMs <= Date.now() : true,
        },
      });
    }

    const result = await listSupplierSkus(id, search);
    return NextResponse.json({ data: result });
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
    if (!body.product_id) {
      throw new ValidationError("product_id is required");
    }
    if (body.unit_price === undefined || body.unit_price === null || body.unit_price === "") {
      throw new ValidationError("unit_price is required");
    }

    const data = await upsertSupplierSkuQuote(
      {
        id: body.id ? String(body.id) : null,
        supplier_id: id,
        product_id: String(body.product_id),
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

    return NextResponse.json({ data }, { status: body.id ? 200 : 201 });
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

    const data = await updateSupplierSkuStatusOrPreferred(
      quoteId,
      {
        ...(body.is_preferred !== undefined ? { is_preferred: Boolean(body.is_preferred) } : {}),
        ...(body.is_active !== undefined ? { is_active: Boolean(body.is_active) } : {}),
      },
      { id: user?.id ?? null, staffId: user?.staffId ?? null },
      id,
    );
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const quoteId = searchParams.get("quote_id") || "";
    if (!quoteId) throw new ValidationError("quote_id is required");

    const data = await deleteSupplierSkuQuote(
      quoteId,
      {
        id: user?.id ?? null,
        staffId: user?.staffId ?? null,
      },
      id,
    );
    return NextResponse.json({ data });
  } catch (err) {
    return errorResponse(err);
  }
}
