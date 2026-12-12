import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { IS_DEMO_MODE } from "@/config/constants";
import { API_MESSAGES } from "@/lib/api-messages";
import { NotFoundError } from "@/lib/errors";
import { errorResponse, requireStaffRole, requireUser } from "@/services/auth/auth-middleware";
import { logAction } from "@/services/admin/audit-service";
import { productImages, products, productVariants } from "@/storage/database/shared/schema";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireStaffRole(request, ["admin", "operator"]);
    const user = await requireUser(request).catch(() => null);
    const { id } = await params;

    if (IS_DEMO_MODE) {
      return NextResponse.json({ data: { id: randomUUID() }, variant_count: 0, image_count: 0 }, { status: 201 });
    }

    const result = await db.transaction(async (tx) => {
      const [source] = await tx.select().from(products).where(eq(products.id, id)).limit(1);
      if (!source) {
        throw new NotFoundError(API_MESSAGES.productNotFound);
      }

      const sourceVariants = await tx
        .select()
        .from(productVariants)
        .where(eq(productVariants.product_id, id));
      const sourceImages = await tx
        .select()
        .from(productImages)
        .where(eq(productImages.product_id, id));

      const newProductId = randomUUID();
      const suffix = newProductId.replace(/-/g, "").slice(0, 6).toUpperCase();
      const appendCopy = (val: string | null) => (val ? `${val.slice(0, 185)} (${suffix})` : null);
      const clonedTitle = `${source.title.slice(0, 185)} (${suffix})`;
      const nextSlug = source.slug ? `${source.slug.slice(0, 180)}-copy-${suffix.toLowerCase()}` : null;

      await tx.insert(products).values({
        id: newProductId,
        title: clonedTitle,
        title_en: appendCopy(source.title_en),
        title_ja: appendCopy(source.title_ja),
        title_es: appendCopy(source.title_es),
        title_pt: appendCopy(source.title_pt),
        description: source.description,
        description_en: source.description_en,
        description_ja: source.description_ja,
        description_es: source.description_es,
        description_pt: source.description_pt,
        slug: nextSlug,
        price: source.price,
        compare_at_price: source.compare_at_price,
        cost_price: source.cost_price,
        category_id: source.category_id,
        type: source.type,
        image_key: source.image_key,
        seller_id: source.seller_id,
        status: "inactive",
        publish_status: "draft",
        scheduled_publish_at: null,
        barcode: null,
        vendor: source.vendor,
        collection: source.collection,
        tags: source.tags,
        duration: source.duration,
        delivery_method: source.delivery_method,
        attribute_unit: source.attribute_unit,
        meta_title: source.meta_title,
        meta_title_pt: source.meta_title_pt,
        meta_description: source.meta_description,
        meta_description_pt: source.meta_description_pt,
      });

      const variantIdMap = new Map<string, string>();
      if (sourceVariants.length > 0) {
        const clonedVariants = sourceVariants.map((v) => {
          const newVarId = randomUUID();
          variantIdMap.set(v.id, newVarId);
          return {
            id: newVarId,
            product_id: newProductId,
            title: v.title,
            sku: v.sku ? `${v.sku.slice(0, 88)}-${suffix}` : null,
            barcode: null,
            price: v.price,
            compare_at_price: v.compare_at_price,
            cost: v.cost,
            weight: v.weight,
            weight_unit: v.weight_unit,
            stock: 0,
            option1: v.option1,
            option2: v.option2,
            option3: v.option3,
            position: v.position,
            is_default: v.is_default,
            image: v.image,
          };
        });
        await tx.insert(productVariants).values(clonedVariants);
      }

      if (sourceImages.length > 0) {
        const clonedImages = sourceImages.map((img) => ({
          id: randomUUID(),
          product_id: newProductId,
          variant_id: img.variant_id ? (variantIdMap.get(img.variant_id) ?? null) : null,
          src: img.src,
          original_url: img.original_url,
          mirror_status: img.mirror_status,
          mirrored_at: img.mirrored_at,
          alt: img.alt,
          position: img.position,
          width: img.width,
          height: img.height,
        }));
        await tx.insert(productImages).values(clonedImages);
      }

      const [created] = await tx.select().from(products).where(eq(products.id, newProductId)).limit(1);

      await logAction(
        {
          userId: user?.staffId || user?.id || null,
          action: "product.duplicate",
          entityType: "product",
          entityId: newProductId,
          details: {
            source_product_id: id,
            source_title: source.title,
            variant_count: sourceVariants.length,
            image_count: sourceImages.length,
          },
        },
        tx,
      );

      return {
        data: created,
        variant_count: sourceVariants.length,
        image_count: sourceImages.length,
      };
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
