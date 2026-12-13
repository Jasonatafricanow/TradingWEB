import { NextResponse } from "next/server";
import { resolveStorefrontProduct } from "@/services/products/product-service";
import { getVariants } from "@/services/products/variant-service";
import { asc, eq } from "drizzle-orm";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const resolved = await resolveStorefrontProduct(id);
    if (resolved.kind === "not_found") {
      return NextResponse.json({ error: "Product not found" }, { status: 404 });
    }
    if (resolved.kind === "redirect") {
      const url = new URL(request.url);
      if (url.searchParams.get("raw_redirect") === "1") {
        return NextResponse.redirect(new URL(resolved.location, request.url), resolved.statusCode);
      }
      return NextResponse.json({
        redirect_to: resolved.location,
        status_code: resolved.statusCode,
      });
    }
    if (resolved.kind === "archived") {
      return NextResponse.json(
        {
          error: API_MESSAGES.productArchived,
          archived: true,
          category_id: resolved.categoryId,
          category_name: resolved.categoryName,
        },
        { status: 410 },
      );
    }

    const data = resolved.product;
    const productId = String(data.id || id);

    // 附带变体价格区间，方便前台渲染价格范围
    const variantsResult = await getVariants(productId);
    const variantPrices = (variantsResult.data || [])
      .map((v: { price?: string | number }) => Number(v.price))
      .filter((n: number) => Number.isFinite(n) && n >= 0);

    const price_range = variantPrices.length > 0
      ? { min: Math.min(...variantPrices).toFixed(2), max: Math.max(...variantPrices).toFixed(2) }
      : null;

    const images = IS_DEMO_MODE
      ? ((data as { gallery?: string[] }).gallery ?? []).map((src, i) => ({
          id: `${productId}-img-${i + 1}`,
          src,
          original_url: src,
          alt: (data as { title?: string }).title ?? "",
          variant_id: null,
          position: i + 1,
          mirror_status: "local",
        }))
      : await (async () => {
          const [{ db }, { productImages }] = await Promise.all([
            import("@/lib/db"),
            import("@/storage/database/shared/schema"),
          ]);
          return db
            .select({
              id: productImages.id,
              src: productImages.src,
              original_url: productImages.original_url,
              alt: productImages.alt,
              variant_id: productImages.variant_id,
              position: productImages.position,
              mirror_status: productImages.mirror_status,
            })
            .from(productImages)
            .where(eq(productImages.product_id, productId))
            .orderBy(asc(productImages.position), asc(productImages.created_at));
        })();

    return NextResponse.json(
      {
        data: {
          ...(() => {
            const copy = { ...(data as Record<string, unknown>) };
            delete copy.cost_price;
            delete copy.seller_id;
            return copy;
          })(),
          canonical_path: resolved.canonicalPath,
          price_range,
          images,
        },
      },
      {
        headers: { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=300" },
      },
    );
  } catch (err) {
    const message = err instanceof Error ? (err as Error).message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
