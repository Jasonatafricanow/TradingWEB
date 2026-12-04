import { NextResponse } from 'next/server';
import { API_MESSAGES } from '@/lib/api-messages';
import { requireStaffRole, errorResponse } from '@/services/auth/auth-middleware';
import {
  getVariants,
  bulkSaveVariantsWithTx,
  deleteVariantsSafelyWithTx,
  type VariantInput,
} from '@/services/products/variant-service';
import { db } from '@/lib/db';
import { products, productVariants } from '@/storage/database/shared/schema';
import { eq, sql } from 'drizzle-orm';
import { NotFoundError, ValidationError } from '@/lib/errors';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ['admin', 'operator']);
    const { id } = await params;
    const result = await getVariants(id);
    if (result.error) {
      return NextResponse.json({ error: API_MESSAGES.variantsLoadFailed, data: [] }, { status: 500 });
    }
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireStaffRole(request, ['admin', 'operator']);
    const { id } = await params;
    const body = await request.json();

    // body should contain { variants: [...] } or be an array directly
    const rawVariants = Array.isArray(body)
      ? body
      : body && typeof body === 'object' && Array.isArray((body as { variants?: unknown }).variants)
        ? (body as { variants: unknown[] }).variants
        : null;

    if (!rawVariants) {
      throw new ValidationError('variants must be an array');
    }

    const variants = rawVariants as Array<VariantInput & { id?: string | null }>;

    const result = await db.transaction(async (tx) => {
      const [existingProduct] = await tx
        .select({ id: products.id })
        .from(products)
        .where(eq(products.id, id))
        .limit(1);
      if (!existingProduct) {
        throw new NotFoundError(API_MESSAGES.productNotFound);
      }

      if (variants.length === 0) {
        const existingVariants = await tx
          .select({ id: productVariants.id })
          .from(productVariants)
          .where(eq(productVariants.product_id, id));
        const allIds = existingVariants.map((v) => v.id);
        if (allIds.length > 0) {
          await deleteVariantsSafelyWithTx(id, allIds, tx);
        }
        await tx
          .update(products)
          .set({ updated_at: new Date() })
          .where(eq(products.id, id));
        return { count: 0, ids: [] as string[] };
      }

      const saved = await bulkSaveVariantsWithTx(id, variants, tx);

      const [minRow] = await tx
        .select({
          minPrice: sql<string | null>`MIN(${productVariants.price})`,
        })
        .from(productVariants)
        .where(eq(productVariants.product_id, id));

      const minNumeric = minRow?.minPrice !== null && minRow?.minPrice !== undefined
        ? Number(minRow.minPrice)
        : NaN;

      await tx
        .update(products)
        .set({
          ...(Number.isFinite(minNumeric) && minNumeric >= 0 ? { price: minNumeric.toFixed(2) } : {}),
          updated_at: new Date(),
        })
        .where(eq(products.id, id));

      return saved;
    });

    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
