"use client";

import Link from "next/link";
import { translate, type Locale } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ArrowsClockwise, Package, Plus, Trash, X } from "@phosphor-icons/react";
import { EMPTY_VARIANT } from "../product-catalog-helpers";
import type { ProductEditorController } from "./useProductEditor";

export function ProductVariantsSection({
  t,
  locale,
  editor,
}: {
  t: (key: string) => string;
  locale: Locale;
  editor: ProductEditorController;
}) {
  const { variants, hasVariants, variantBulk, editTarget } = editor;
  const load = editor.sections.variants;

  const renderBody = () => {
    if (load.state === "loading") {
      return <p className="text-xs text-muted-foreground">{t("products.section_loading")}</p>;
    }
    if (load.state === "error") {
      return (
        <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <span>{t("products.variants_load_failed")}{load.error ? ` (${load.error})` : ""}</span>
          {editTarget && (
            <Button type="button" variant="outline" size="sm" onClick={() => editor.retrySection("variants")}>
              <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.retry_load")}
            </Button>
          )}
        </div>
      );
    }
    if (!hasVariants) return <p className="text-xs text-muted-foreground">{t("products.variants_disabled_hint")}</p>;
    if (variants.length === 0) return <p className="text-xs text-muted-foreground">{t("products.variants_empty_hint")}</p>;

    return (
      <div className="space-y-3">
        <div className="rounded-md border bg-white p-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium">{t("products.variants_bulk_title")}</div>
              <p className="text-xs text-muted-foreground">{t("products.variants_bulk_desc")}</p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={editor.resetVariantBulk}>
              <X className="h-3.5 w-3.5" /> {t("products.variants_bulk_clear")}
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="flex gap-1">
              <Input type="number" min="0" step="0.01" placeholder={t("products.col_price")} value={variantBulk.price} onChange={(e) => editor.patchVariantBulk({ price: e.target.value })} />
              <Button type="button" variant="outline" size="sm" disabled={!variantBulk.price} onClick={() => editor.applyVariantBulkValue("price", variantBulk.price)}>{t("products.variants_bulk_apply")}</Button>
            </div>
            <div className="flex gap-1">
              <Input type="number" min="0" step="0.01" placeholder={t("products.field_compare_at_price")} value={variantBulk.compareAt} onChange={(e) => editor.patchVariantBulk({ compareAt: e.target.value })} />
              <Button type="button" variant="outline" size="sm" onClick={() => editor.applyVariantBulkValue("compare_at_price", variantBulk.compareAt)}>{t("products.variants_bulk_apply")}</Button>
            </div>
            <div className="flex gap-1">
              <Input type="number" min="0" step="0.01" placeholder={t("products.col_cost")} value={variantBulk.cost} onChange={(e) => editor.patchVariantBulk({ cost: e.target.value })} />
              <Button type="button" variant="outline" size="sm" onClick={() => editor.applyVariantBulkValue("cost", variantBulk.cost)}>{t("products.variants_bulk_apply")}</Button>
            </div>
            {!editTarget && (
              <div className="flex gap-1">
                <Input type="number" min="0" placeholder={t("products.col_stock")} value={variantBulk.stock} onChange={(e) => editor.patchVariantBulk({ stock: e.target.value })} />
                <Button type="button" variant="outline" size="sm" disabled={!variantBulk.stock} onClick={() => editor.applyVariantBulkValue("stock", variantBulk.stock)}>{t("products.variants_bulk_apply")}</Button>
              </div>
            )}
            <div className="flex gap-1">
              <Input type="number" step="0.01" placeholder={t("products.variants_bulk_weight")} value={variantBulk.weight} onChange={(e) => editor.patchVariantBulk({ weight: e.target.value })} />
              <Button
                type="button" variant="outline" size="sm"
                onClick={() => {
                  editor.applyVariantBulkValue("weight", variantBulk.weight);
                  editor.applyVariantBulkValue("weight_unit", variantBulk.weightUnit);
                }}
              >
                {t("products.variants_bulk_apply")}
              </Button>
            </div>
            <Input placeholder={t("products.variants_bulk_weight_unit")} value={variantBulk.weightUnit} onChange={(e) => editor.patchVariantBulk({ weightUnit: e.target.value })} />
            <div className="flex gap-1 sm:col-span-2">
              <Input placeholder={t("products.variants_bulk_sku_prefix")} value={variantBulk.skuPrefix} onChange={(e) => editor.patchVariantBulk({ skuPrefix: e.target.value })} />
              <Button type="button" variant="outline" size="sm" onClick={editor.generateVariantSkus}>{t("products.variants_bulk_generate_skus")}</Button>
            </div>
          </div>
        </div>

        {variants.map((v, i) => (
          <div key={v.id || i} className="rounded-md border bg-gray-50/40 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                {translate(locale, "products.variant_row_label", { index: i + 1 })}
              </span>
              {editTarget?.id && v.id && (
                <Link className="ml-auto" href={`/admin/inventory?product_id=${encodeURIComponent(editTarget.id)}&variant_id=${encodeURIComponent(v.id)}&action=adjust`}>
                  <Button type="button" variant="outline" size="sm" className="h-7 px-2">
                    <Package className="h-3.5 w-3.5 mr-1" /> {t("products.col_stock")}
                  </Button>
                </Link>
              )}
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-red-500" onClick={() => editor.removeVariant(i)}>
                <Trash className="h-3.5 w-3.5 mr-1" /> {t("common.delete")}
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{t("products.variant_field_title")}</Label>
                <Input value={v.title} onChange={(e) => editor.updateVariant(i, { title: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{t("products.variant_field_sku")}</Label>
                <Input value={v.sku} onChange={(e) => editor.updateVariant(i, { sku: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{t("products.variant_field_price")}</Label>
                <Input type="number" min="0" step="0.01" value={v.price} onChange={(e) => editor.updateVariant(i, { price: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{t("products.variant_field_stock")}</Label>
                <Input type="number" value={v.stock} disabled={Boolean(editTarget)} onChange={(e) => editor.updateVariant(i, { stock: e.target.value })} />
              </div>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Input placeholder={t("products.variant_option1_placeholder")} value={v.option1} onChange={(e) => editor.updateVariant(i, { option1: e.target.value })} />
              <Input placeholder={t("products.variant_option2_placeholder")} value={v.option2} onChange={(e) => editor.updateVariant(i, { option2: e.target.value })} />
              <Input placeholder={t("products.variant_option3_placeholder")} value={v.option3} onChange={(e) => editor.updateVariant(i, { option3: e.target.value })} />
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Input placeholder={t("products.field_barcode")} value={v.barcode} onChange={(e) => editor.updateVariant(i, { barcode: e.target.value })} />
              <Input type="number" min="0" step="0.01" placeholder={t("products.field_compare_at_price")} value={v.compare_at_price} onChange={(e) => editor.updateVariant(i, { compare_at_price: e.target.value })} />
              <Input type="number" min="0" step="0.01" placeholder={t("products.col_cost")} value={v.cost} onChange={(e) => editor.updateVariant(i, { cost: e.target.value })} />
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_90px_160px]">
              <Input type="number" min="0" step="0.01" placeholder={t("products.variants_bulk_weight")} value={v.weight} onChange={(e) => editor.updateVariant(i, { weight: e.target.value })} />
              <Input placeholder={t("products.variant_weight_unit_placeholder")} value={v.weight_unit} onChange={(e) => editor.updateVariant(i, { weight_unit: e.target.value })} />
              <label className="flex items-center gap-2 rounded-md border bg-white px-3 py-2 text-xs text-muted-foreground">
                <input type="radio" name="default-variant" checked={v.is_default} onChange={() => editor.markDefaultVariant(i)} />
                {t("products.variant_default_label")}
              </label>
            </div>
            <Input className="mt-2" placeholder={t("products.variant_image_placeholder")} value={v.image} onChange={(e) => editor.updateVariant(i, { image: e.target.value })} />
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="col-span-2 space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Label>{t("products.variants_title")}</Label>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hasVariants}
              disabled={load.state !== "loaded"}
              onChange={(e) => editor.toggleHasVariants(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-xs text-muted-foreground">{t("products.variants_enable")}</span>
          </label>
        </div>
        {hasVariants && load.state === "loaded" && (
          <Button
            type="button" variant="ghost" size="sm"
            onClick={() => editor.addVariant({ ...EMPTY_VARIANT, price: editor.form.price || "0", is_default: variants.length === 0 })}
          >
            <Plus className="h-3.5 w-3.5 mr-1" /> {t("products.variants_add")}
          </Button>
        )}
      </div>
      {renderBody()}
    </div>
  );
}
