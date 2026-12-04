import { NextResponse } from 'next/server';
import { API_MESSAGES } from '@/lib/api-messages';
import { requireStaffRole } from '@/services/auth/auth-middleware';
import { getProductById } from '@/services/products/product-service';
import { getVariants } from '@/services/products/variant-service';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const product = await getProductById(id);
    if (!product) {
      const isStaff = await requireStaffRole(request, ['admin', 'operator']).then(() => true).catch(() => false);
      if (!isStaff) {
        return NextResponse.json({ data: [] }, { status: 404 });
      }
    }
    const targetProductId = product ? String(product.id || id) : id;
    const result = await getVariants(targetProductId);
    if (result.error) {
      return NextResponse.json({ error: API_MESSAGES.variantsLoadFailed, data: [] }, { status: 500 });
    }
    const sanitized = (result.data || []).map((variant) => {
      const copy = { ...(variant as Record<string, unknown>) };
      delete copy.cost;
      return copy;
    });
    return NextResponse.json({ ...result, data: sanitized });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message, data: [] }, { status: 500 });
  }
}