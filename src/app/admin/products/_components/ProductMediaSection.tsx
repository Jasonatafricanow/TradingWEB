"use client";

import { translate, type Locale } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ArrowsClockwise, Image as ImageIcon, Plus, Trash, Upload } from "@phosphor-icons/react";
import { EMPTY_PRODUCT_IMAGE } from "../product-catalog-helpers";
import type { ProductEditorController } from "./useProductEditor";

export function ProductMediaSection({
  t,
  locale,
  editor,
}: {
  t: (key: string) => string;
  locale: Locale;
  editor: ProductEditorController;
}) {
  const { productImages, editTarget } = editor;
  const imageKey = editor.form.image_key;
  const load = editor.sections.images;

  let uploadLabel = t("products.media_upload");
  if (editor.uploadingImage) uploadLabel = t("products.media_uploading");
  else if (imageKey) uploadLabel = t("products.media_replace");

  const renderGalleryBody = () => {
    if (load.state === "loading") {
      return <p className="text-xs text-muted-foreground">{t("products.section_loading")}</p>;
    }
    if (load.state === "error") {
      return (
        <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <span>{t("products.images_load_failed")}{load.error ? ` (${load.error})` : ""}</span>
          {editTarget && (
            <Button type="button" variant="outline" size="sm" onClick={() => editor.retrySection("images")}>
              <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.retry_load")}
            </Button>
          )}
        </div>
      );
    }
    if (productImages.length === 0) {
      return <p className="text-xs text-muted-foreground">{t("products.gallery_empty_hint")}</p>;
    }

    const savedVariants = editor.variants.filter((v) => v.id);
    return (
      <div className="space-y-3">
        {productImages.map((image, index) => (
          <div key={image.id || index} className="grid grid-cols-1 gap-2 rounded-md border bg-gray-50/50 p-3 sm:grid-cols-[72px_1fr_160px_80px]">
            <div className="h-16 w-16 overflow-hidden rounded border bg-white">
              {image.src ? (
                <div className="h-full w-full bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url(${image.src})` }} />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-gray-300"><ImageIcon className="h-5 w-5" /></div>
              )}
            </div>
            <div className="space-y-2">
              <Input
                placeholder={t("products.gallery_url_placeholder")}
                value={image.src}
                onChange={(e) => editor.updateImage(index, { src: e.target.value, original_url: image.original_url || e.target.value })}
              />
              <Input
                placeholder={t("products.gallery_alt_placeholder")}
                value={image.alt}
                onChange={(e) => editor.updateImage(index, { alt: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <select
                className="h-9 w-full rounded-md border bg-white px-2 text-sm"
                value={image.variant_id}
                onChange={(e) => editor.updateImage(index, { variant_id: e.target.value })}
              >
                <option value="">{t("products.gallery_all_variants")}</option>
                {savedVariants.map((variant, variantIndex) => (
                  <option key={variant.id} value={variant.id}>
                    {variant.title || variant.sku || translate(locale, "products.variant_row_label", { index: variantIndex + 1 })}
                  </option>
                ))}
              </select>
              <div className="rounded-md border bg-white px-2 py-2 text-xs text-muted-foreground">
                {image.mirror_status || t("products.mirror_skipped")}
              </div>
            </div>
            <Button type="button" variant="ghost" size="sm" className="text-red-500" onClick={() => editor.removeImage(index)}>
              <Trash className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>
    );
  };

  return (
    <>
      <div className="col-span-2 space-y-2">
        <Label>{t("products.media_main_image")}</Label>
        <div className="flex items-center gap-3">
          {imageKey ? (
            <div className="relative h-20 w-20 overflow-hidden rounded-md border bg-gray-50">
              <div className="h-full w-full bg-contain bg-center bg-no-repeat" style={{ backgroundImage: `url(${imageKey})` }} />
              <button
                type="button"
                onClick={() => editor.setForm({ ...editor.form, image_key: "" })}
                className="absolute right-0 top-0 rounded-bl bg-black/60 px-1 text-xs text-white"
                aria-label={t("products.media_remove_aria")}
              >
                ×
              </button>
            </div>
          ) : (
            <div className="flex h-20 w-20 items-center justify-center rounded-md border border-dashed bg-gray-50 text-gray-400">
              <ImageIcon className="h-6 w-6" />
            </div>
          )}
          <label className="flex-1 cursor-pointer">
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void editor.handleImageUpload(f);
                e.target.value = "";
              }}
            />
            <span className="inline-flex items-center gap-2 rounded-md border bg-white px-3 py-2 text-sm hover:bg-gray-50">
              <Upload className="h-4 w-4" />
              {uploadLabel}
            </span>
            <p className="mt-1 text-xs text-muted-foreground">{t("products.media_formats_hint")}</p>
          </label>
        </div>
      </div>

      <div className="col-span-2 space-y-3">
        <div className="flex items-center justify-between">
          <Label>{t("products.gallery_title")}</Label>
          {load.state === "loaded" && (
            <div className="flex gap-2">
              {imageKey && (
                <Button
                  type="button" variant="outline" size="sm"
                  onClick={() => editor.addImage({ ...EMPTY_PRODUCT_IMAGE, src: imageKey, original_url: imageKey, position: productImages.length + 1 })}
                >
                  {t("products.gallery_use_main")}
                </Button>
              )}
              <Button
                type="button" variant="ghost" size="sm"
                onClick={() => editor.addImage({ ...EMPTY_PRODUCT_IMAGE, position: productImages.length + 1 })}
              >
                <Plus className="h-3.5 w-3.5 mr-1" /> {t("products.gallery_add")}
              </Button>
            </div>
          )}
        </div>
        {renderGalleryBody()}
      </div>
    </>
  );
}
