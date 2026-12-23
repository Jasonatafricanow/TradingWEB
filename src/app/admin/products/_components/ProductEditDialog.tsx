"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import { EntityTimelineCard } from "../../_components";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowsClockwise, WarningCircle } from "@phosphor-icons/react";
import { DeliveryMethodPicker } from "@/components/delivery-method-picker";
import type { ApiProductType } from "@/config/product-types";
import type { ProductFormData } from "../product-editor-state";
import { formReadinessIssueKeys, type ActiveSupplierOption, type Category } from "../product-catalog-helpers";
import type { ProductEditorController } from "./useProductEditor";
import { ProductVariantsSection } from "./ProductVariantsSection";
import { ProductInventoryAndQuotesSection } from "./ProductInventoryAndQuotesSection";
import { ProductMediaSection } from "./ProductMediaSection";

function FormField({ label, span2, children }: { label: string; span2?: boolean; children: ReactNode }) {
  return (
    <div className={span2 ? "col-span-2 space-y-2" : "space-y-2"}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}

interface ProductEditDialogProps {
  t: (key: string) => string;
  locale: Locale;
  categories: Category[];
  productTypeOptions: ApiProductType[];
  productTypeLabel: (code: string) => string;
  activeSupplierList: ActiveSupplierOption[];
  editor: ProductEditorController;
}

export function ProductEditDialog(props: ProductEditDialogProps) {
  const { t, locale, editor } = props;
  const { form, editTarget } = editor;
  const missingReadiness = formReadinessIssueKeys(form, editor.hasVariants, editor.variants, editor.productImages);
  let submitLabel = t("products.create_btn");
  if (editor.saving) submitLabel = t("products.saving");
  else if (editTarget) submitLabel = t("products.update_btn");

  const patchForm = (patch: Partial<ProductFormData>) => editor.setForm({ ...form, ...patch });

  return (
    <Dialog open={editor.open} onOpenChange={editor.onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editTarget ? t("products.edit_product") : t("products.new_product")}</DialogTitle>
        </DialogHeader>

        {editTarget && editor.sections.basic.state === "error" && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <span>{t("products.basic_load_failed")}{editor.sections.basic.error ? ` (${editor.sections.basic.error})` : ""}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => editor.retrySection("basic")}>
              <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.retry_load")}
            </Button>
          </div>
        )}

        {editor.conflictState && (
          <div className="space-y-3 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900">
            <div className="flex items-center gap-2 font-semibold text-sm">
              <WarningCircle className="h-4 w-4 text-red-600" />
              {t("products.conflict_title")}
            </div>
            <p>{t("products.conflict_desc")}</p>
            <div className="overflow-x-auto rounded border border-red-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="border-b bg-red-50/50">
                  <tr>
                    <th className="px-2 py-1.5">{t("products.conflict_field")}</th>
                    <th className="px-2 py-1.5">{t("products.conflict_yours_old")}</th>
                    <th className="px-2 py-1.5">{t("products.conflict_server_now")}</th>
                    <th className="px-2 py-1.5">{t("products.conflict_proposed")}</th>
                  </tr>
                </thead>
                <tbody>
                  {editor.conflictState.conflicts.map((item, idx) => (
                    <tr key={idx} className="border-b last:border-b-0">
                      <td className="px-2 py-1.5 font-mono">
                        {item.scope === "variant"
                          ? `${t("products.conflict_variant_prefix")} ${item.variant_label || item.variant_id || ""}: ${item.field}`
                          : item.field}
                      </td>
                      <td className="px-2 py-1.5">{item.expected ?? t("products.empty_value")}</td>
                      <td className="px-2 py-1.5 font-semibold text-blue-700">{item.current ?? t("products.empty_value")}</td>
                      <td className="px-2 py-1.5 font-semibold text-red-700">{item.proposed ?? t("products.empty_value")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={editor.saving} onClick={() => editor.applyServerConflictValues(editor.conflictState!)}>
                {t("products.conflict_use_server")}
              </Button>
              <Button type="button" size="sm" variant="destructive" disabled={editor.saving} onClick={() => void editor.confirmOverwriteConflicts(editor.conflictState!)}>
                {t("products.conflict_force_save")}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={editor.saving} onClick={() => editor.setConflictState(null)}>
                {t("products.conflict_cancel")}
              </Button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 py-4">
          <FormField label={t("products.field_title")}>
            <Input value={form.title} onChange={(e) => patchForm({ title: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_title_en")}>
            <Input value={form.title_en} onChange={(e) => patchForm({ title_en: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_description")} span2>
            <Textarea value={form.description} onChange={(e) => patchForm({ description: e.target.value })} rows={3} />
          </FormField>
          <FormField label={t("products.field_description_en")} span2>
            <Textarea value={form.description_en} onChange={(e) => patchForm({ description_en: e.target.value })} rows={3} />
          </FormField>

          <div className="col-span-2 mt-2 mb-1">
            <h3 className="text-sm font-semibold text-gray-700 border-b pb-1">{t("products.section_pt")}</h3>
          </div>
          <FormField label={t("products.field_title_pt")}>
            <Input value={form.title_pt} onChange={(e) => patchForm({ title_pt: e.target.value })} placeholder={t("products.field_title_pt_placeholder")} />
          </FormField>
          <FormField label={t("products.field_meta_title_pt")}>
            <Input value={form.meta_title_pt} onChange={(e) => patchForm({ meta_title_pt: e.target.value })} placeholder={t("products.field_meta_title_pt_placeholder")} />
          </FormField>
          <FormField label={t("products.field_description_pt")} span2>
            <Textarea value={form.description_pt} onChange={(e) => patchForm({ description_pt: e.target.value })} rows={3} placeholder={t("products.field_description_pt_placeholder")} />
          </FormField>
          <FormField label={t("products.field_meta_description_pt")} span2>
            <Textarea value={form.meta_description_pt} onChange={(e) => patchForm({ meta_description_pt: e.target.value })} rows={2} placeholder={t("products.field_meta_description_pt_placeholder")} />
          </FormField>

          <FormField label={t("products.field_price")}>
            {editor.hasVariants ? (
              <>
                <Input type="text" value={editor.variants.length > 0 ? t("products.field_price_auto_variant") : form.price} disabled className="text-gray-400" />
                <p className="text-xs text-muted-foreground">{t("products.field_price_variant_hint")}</p>
              </>
            ) : (
              <Input type="number" min="0" step="0.01" value={form.price} onChange={(e) => patchForm({ price: e.target.value })} />
            )}
          </FormField>
          <FormField label={t("products.field_cost_price")}>
            <Input type="number" min="0" step="0.01" value={form.cost_price} onChange={(e) => patchForm({ cost_price: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_compare_at_price")}>
            <Input type="number" min="0" step="0.01" value={form.compare_at_price} onChange={(e) => patchForm({ compare_at_price: e.target.value })} />
          </FormField>
          <FormField label={t("products.col_category")}>
            <Select value={form.category_id} onValueChange={(v) => patchForm({ category_id: v })} disabled={props.categories.length === 0}>
              <SelectTrigger><SelectValue placeholder={t("products.select_category_placeholder")} /></SelectTrigger>
              <SelectContent>
                {props.categories.length === 0 ? (
                  <div className="px-2 py-4 text-sm text-muted-foreground text-center space-y-2">
                    <p>{t("products.no_categories_yet")}</p>
                    <Link href="/admin/categories" className="text-blue-600 underline text-xs">{t("products.go_to_categories")} →</Link>
                  </div>
                ) : (
                  props.categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)
                )}
              </SelectContent>
            </Select>
          </FormField>
          <FormField label={t("products.col_type")}>
            <Select value={form.type} onValueChange={(v) => patchForm({ type: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {props.productTypeOptions.map((type) => (
                  <SelectItem key={type.code} value={type.code}>{props.productTypeLabel(type.code)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField label={t("products.lifecycle_label")}>
            <Select
              value={form.publish_status || "published"}
              onValueChange={(v) => patchForm({ publish_status: v, status: v === "published" ? "active" : "inactive" })}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="draft">{t("products.lifecycle_draft")}</SelectItem>
                <SelectItem value="in_review">{t("products.lifecycle_in_review")}</SelectItem>
                <SelectItem value="scheduled">{t("products.lifecycle_scheduled")}</SelectItem>
                <SelectItem value="published">{t("products.lifecycle_published")}</SelectItem>
                <SelectItem value="archived">{t("products.lifecycle_archived")}</SelectItem>
              </SelectContent>
            </Select>
          </FormField>
          {form.publish_status === "scheduled" && (
            <FormField label={t("products.scheduled_at")}>
              <Input type="datetime-local" value={form.scheduled_publish_at} onChange={(e) => patchForm({ scheduled_publish_at: e.target.value })} />
            </FormField>
          )}
          {form.publish_status === "archived" && (
            <FormField label={t("products.archive_redirect_label")} span2>
              <Input value={editor.archiveRedirectTo} onChange={(e) => editor.setArchiveRedirectTo(e.target.value)} placeholder={t("products.archive_redirect_placeholder")} />
            </FormField>
          )}
          <FormField label={t("products.slug_label")}>
            <Input value={form.slug} onChange={(e) => patchForm({ slug: e.target.value })} placeholder={t("products.slug_placeholder")} />
          </FormField>
          {missingReadiness.length > 0 && (
            <div className="col-span-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {t("products.readiness_missing")}: {missingReadiness.map((k) => t(k)).join(", ")}
            </div>
          )}
          <FormField label={t("products.field_duration")}>
            <Input value={form.duration} onChange={(e) => patchForm({ duration: e.target.value })} placeholder={t("products.field_duration_placeholder")} />
          </FormField>
          <FormField label={t("products.field_delivery_method")}>
            <DeliveryMethodPicker value={form.delivery_method} productType={form.type} onChange={(v) => patchForm({ delivery_method: v })} />
          </FormField>
          <FormField label={t("products.field_attribute_unit")}>
            <Input value={form.attribute_unit} onChange={(e) => patchForm({ attribute_unit: e.target.value })} placeholder={t("products.field_attribute_unit_placeholder")} />
          </FormField>
          <FormField label={t("products.field_barcode")}>
            <Input value={form.barcode} onChange={(e) => patchForm({ barcode: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_vendor")}>
            <Input value={form.vendor} onChange={(e) => patchForm({ vendor: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_collection")}>
            <Input value={form.collection} onChange={(e) => patchForm({ collection: e.target.value })} />
          </FormField>
          <FormField label={t("products.bulk_tags_label")} span2>
            <Input value={form.tags} onChange={(e) => patchForm({ tags: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_seo_title")}>
            <Input value={form.meta_title} onChange={(e) => patchForm({ meta_title: e.target.value })} />
          </FormField>
          <FormField label={t("products.field_seo_description")}>
            <Input value={form.meta_description} onChange={(e) => patchForm({ meta_description: e.target.value })} />
          </FormField>

          <ProductVariantsSection t={t} locale={locale} editor={editor} />
          <ProductInventoryAndQuotesSection t={t} editor={editor} activeSupplierList={props.activeSupplierList} />
          <ProductMediaSection t={t} locale={locale} editor={editor} />
        </div>

        {editTarget && (
          <div className="pt-2">
            <EntityTimelineCard entityType="product" entityId={editTarget.id} />
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={editor.closeEditDialog} disabled={editor.saving}>{t("common.cancel")}</Button>
          <Button onClick={() => void editor.saveProduct()} disabled={editor.saving}>{submitLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
