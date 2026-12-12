import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { logActionSafely } from "@/services/admin/audit-service";
import { products, productVariants } from "@/storage/database/shared/schema";

function parseNonNegativeMoney(val: unknown, required: boolean): string | null {
  if (val === undefined || val === null || val === "") {
    if (required) throw new ValidationError("price must be a non-negative number");
    return null;
  }
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw new ValidationError("price must be a non-negative number");
  }
  return num.toFixed(2);
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as {
      variant_id?: string | null;
      price?: string | number;
      compare_at_price?: string | number | null;
      cost?: string | number | null;
    };

    const price = parseNonNegativeMoney(body.price, true)!;
    const compareAtPrice = parseNonNegativeMoney(body.compare_at_price, false);
    const cost = parseNonNegativeMoney(body.cost, false);
    const variantId = body.variant_id ? String(body.variant_id).trim() : null;

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: { id, variant_id: variantId, price, compare_at_price: compareAtPrice, cost } });
    }

    await db.transaction(async (tx) => {
      const [prod] = await tx.select({ id: products.id, price: products.price, cost_price: products.cost_price })
        .from(products)
        .where(eq(products.id, id))
        .limit(1);
      if (!prod) throw new NotFoundError(API_MESSAGES.productNotFound);

      if (variantId) {
        const [variant] = await tx
          .select({ id: productVariants.id, price: productVariants.price, cost: productVariants.cost })
          .from(productVariants)
          .where(and(eq(productVariants.id, variantId), eq(productVariants.product_id, id)))
          .limit(1);
        if (!variant) throw new NotFoundError(API_MESSAGES.productNotFound);

        await tx
          .update(productVariants)
          .set({
            price,
            compare_at_price: compareAtPrice,
            cost,
            updated_at: new Date(),
          })
          .where(eq(productVariants.id, variantId));

        const [minRow] = await tx
          .select({ minPrice: sql<string | null>`MIN(${productVariants.price})` })
          .from(productVariants)
          .where(eq(productVariants.product_id, id));
        const minNum = minRow?.minPrice !== null && minRow?.minPrice !== undefined ? Number(minRow.minPrice) : NaN;
        if (Number.isFinite(minNum) && minNum >= 0) {
          await tx
            .update(products)
            .set({ price: minNum.toFixed(2), updated_at: new Date() })
            .where(eq(products.id, id));
        }
      } else {
        await tx
          .update(products)
          .set({
            price,
            compare_at_price: compareAtPrice,
            cost_price: cost,
            updated_at: new Date(),
          })
          .where(eq(products.id, id));
      }
    });

    await logActionSafely({
      userId: user?.staffId || user?.id || null,
      action: "product.quick_pricing",
      entityType: "product",
      entityId: id,
      details: { variant_id: variantId, price, compare_at_price: compareAtPrice, cost },
    });

    return NextResponse.json({
      data: { id, variant_id: variantId, price, compare_at_price: compareAtPrice, cost },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
