import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { API_MESSAGES } from "@/lib/api-messages";
import { requireStaffRole, requireUser, errorResponse } from "@/services/auth/auth-middleware";
import { productImages, productVariants, products } from "@/storage/database/shared/schema";
import {
  evaluateProductPublishReadiness,
  parsePublishStatus,
  transitionProductLifecycle,
} from "@/services/admin/product-lifecycle-service";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const { id } = await params;

    const [product] = await db.select().from(products).where(eq(products.id, id)).limit(1);
    if (!product) {
      return NextResponse.json({ error: API_MESSAGES.productNotFound }, { status: 404 });
    }

    const [variants, [galleryRow]] = await Promise.all([
      db
        .select({ cost: productVariants.cost, price: productVariants.price })
        .from(productVariants)
        .where(eq(productVariants.product_id, id)),
      db
        .select({ cnt: sql<number>`COUNT(*)` })
        .from(productImages)
        .where(eq(productImages.product_id, id)),
    ]);

    const readiness = evaluateProductPublishReadiness({
      product,
      variants,
      galleryCount: Number(galleryRow?.cnt || 0),
    });

    return NextResponse.json({
      data: {
        id: product.id,
        status: product.status,
        publish_status: product.publish_status,
        scheduled_publish_at: product.scheduled_publish_at,
        published_at: product.published_at,
        archived_at: product.archived_at,
        slug: product.slug,
        readiness,
      },
    });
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
    const user = await requireUser(request);
    const { id } = await params;
    const body = (await request.json()) as Record<string, unknown>;
    const targetStatus = parsePublishStatus(body.target_status ?? body.publish_status);
    const ipAddress =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      null;

    const result = await transitionProductLifecycle({
      productId: id,
      targetStatus,
      scheduledPublishAt:
        typeof body.scheduled_publish_at === "string" || body.scheduled_publish_at instanceof Date
          ? body.scheduled_publish_at
          : null,
      archiveRedirectTo:
        typeof body.archive_redirect_to === "string" ? body.archive_redirect_to : null,
      actor: {
        userId: user.id,
        ipAddress,
      },
    });

    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    return errorResponse(err);
  }
}
