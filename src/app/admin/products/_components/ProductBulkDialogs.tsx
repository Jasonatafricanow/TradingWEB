"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { translate, type Locale } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  KEEP_CATEGORY_VALUE,
  buildBulkCatalogPayload,
  buildBulkSkuRulesPayload,
  requestProductJson,
  type BulkRuleMode,
  type BulkSkuPreviewResponse,
  type BulkTagMode,
  type Category,
  type Product,
  type QuickPriceTarget,
} from "../product-catalog-helpers";

export function QuickPricingDialog({
  t,
  row,
  onClose,
  onSaved,
}: {
  t: (key: string) => string;
  row: Product | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const [target, setTarget] = useState<QuickPriceTarget | null>(null);
  const [priceVal, setPriceVal] = useState("");
  const [compareVal, setCompareVal] = useState("");
  const [costVal, setCostVal] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!row) { setTarget(null); return; }
    const productId = row.product_id || row.id;
    const variantId = row.variant_id || null;
    const label = [row.product_title || row.title, row.variant_title, row.sku].filter(Boolean).join(" · ");
    const fallbackCost = row.cost !== undefined && row.cost !== null ? String(row.cost) : "";
    setTarget({ productId, variantId, label });
    setPriceVal(row.price !== undefined && row.price !== null ? String(row.price) : "");
    setCompareVal(row.compare_at_price !== undefined && row.compare_at_price !== null ? String(row.compare_at_price) : "");
    setCostVal(variantId ? fallbackCost : (row.cost_price || fallbackCost));
  }, [row]);

  const saveQuickPricing = async () => {
    if (!target) return;
    setSaving(true);
    try {
      await requestProductJson(
        `/api/admin/products/${encodeURIComponent(target.productId)}/pricing`,
        {
          method: "PATCH",
          body: JSON.stringify({
            variant_id: target.variantId,
            price: priceVal,
            compare_at_price: compareVal.trim() === "" ? null : compareVal,
            cost: costVal.trim() === "" ? null : costVal,
          }),
        },
        t("common.unexpected_error"),
      );
      toast.success(t("products.quick_pricing_saved"));
      onClose();
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    } finally {
      setSaving(false);
    }
  };

  const priceNum = Number(priceVal);
  const costNum = Number(costVal);

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!saving && !open) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader><DialogTitle>{t("products.quick_pricing_title")}</DialogTitle></DialogHeader>
        {target && (
          <div className="space-y-3 py-1">
            <div className="text-xs font-medium text-muted-foreground">{target.label}</div>
            <div className="space-y-1">
              <Label className="text-xs">{t("products.quick_pricing_price")} *</Label>
              <Input type="number" min="0" step="0.01" value={priceVal} onChange={(e) => setPriceVal(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t("products.quick_pricing_compare")}</Label>
              <Input type="number" min="0" step="0.01" value={compareVal} onChange={(e) => setCompareVal(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t("products.quick_pricing_cost")}</Label>
              <Input type="number" min="0" step="0.01" value={costVal} onChange={(e) => setCostVal(e.target.value)} />
            </div>
            {priceNum > 0 && costNum > 0 && (
              <div className="rounded border bg-muted/30 px-3 py-2 text-xs flex items-center justify-between">
                <span className="text-muted-foreground">{t("products.quick_pricing_margin")}</span>
                <span className="font-mono font-semibold">{(((priceNum - costNum) / priceNum) * 100).toFixed(1)}%</span>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>{t("common.cancel")}</Button>
          <Button onClick={() => void saveQuickPricing()} disabled={saving || !priceVal.trim()}>{t("common.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface BulkDialogBaseProps {
  t: (key: string) => string;
  locale: Locale;
  open: boolean;
  selectedCount: number;
  categories: Category[];
  buildScope: () => Record<string, unknown>;
  onOpenChange: (open: boolean) => void;
  onCompleted: () => void;
}

export function BulkCatalogEditDialog(props: BulkDialogBaseProps) {
  const { t, locale, open, selectedCount, buildScope, onOpenChange, onCompleted } = props;
  const [busy, setBusy] = useState(false);
  const [categoryId, setCategoryId] = useState(KEEP_CATEGORY_VALUE);
  const [vendorEnabled, setVendorEnabled] = useState(false);
  const [vendor, setVendor] = useState("");
  const [collectionEnabled, setCollectionEnabled] = useState(false);
  const [collection, setCollection] = useState("");
  const [tagMode, setTagMode] = useState<BulkTagMode>("add");
  const [tags, setTags] = useState("");

  const resetForm = () => {
    setCategoryId(KEEP_CATEGORY_VALUE);
    setVendorEnabled(false);
    setVendor("");
    setCollectionEnabled(false);
    setCollection("");
    setTagMode("add");
    setTags("");
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy) return;
    onOpenChange(nextOpen);
    if (!nextOpen) resetForm();
  };

  const handleSave = async () => {
    if (selectedCount === 0) return;
    const { fields, tags: tagPayload } = buildBulkCatalogPayload({
      categoryId, vendorEnabled, vendor, collectionEnabled, collection, tagMode, tagsText: tags,
    });
    if (Object.keys(fields).length === 0 && !tagPayload) {
      toast.error(t("products.bulk_choose_field"));
      return;
    }
    setBusy(true);
    try {
      const json = await requestProductJson<{ data?: { updated?: number } }>(
        "/api/admin/products",
        { method: "PATCH", body: JSON.stringify({ action: "update_catalog", fields, tags: tagPayload, ...buildScope() }) },
        t("products.bulk_edit_failed"),
      );
      toast.success(translate(locale, "products.bulk_updated_count", { count: json.data?.updated ?? selectedCount }));
      onOpenChange(false);
      resetForm();
      onCompleted();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.bulk_edit_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader><DialogTitle>{t("products.bulk_catalog_title")}</DialogTitle></DialogHeader>
        <div className="space-y-5 py-2">
          <div className="rounded-md border bg-gray-50 px-3 py-2 text-sm text-gray-600">
            {translate(locale, "products.bulk_catalog_hint", { count: selectedCount })}
          </div>
          <div className="space-y-2">
            <Label>{t("products.bulk_category_label")}</Label>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={KEEP_CATEGORY_VALUE}>{t("products.bulk_keep_category")}</SelectItem>
                {props.categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-2 rounded-md border p-3">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={vendorEnabled} onChange={(e) => setVendorEnabled(e.target.checked)} className="h-4 w-4 rounded border-gray-300" />
                <span className="text-sm font-medium">{t("products.bulk_update_vendor")}</span>
              </div>
              <Input value={vendor} onChange={(e) => setVendor(e.target.value)} disabled={!vendorEnabled} placeholder={t("products.bulk_vendor_placeholder")} />
            </label>
            <label className="space-y-2 rounded-md border p-3">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={collectionEnabled} onChange={(e) => setCollectionEnabled(e.target.checked)} className="h-4 w-4 rounded border-gray-300" />
                <span className="text-sm font-medium">{t("products.bulk_update_collection")}</span>
              </div>
              <Input value={collection} onChange={(e) => setCollection(e.target.value)} disabled={!collectionEnabled} placeholder={t("products.bulk_collection_placeholder")} />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[150px_1fr]">
            <div className="space-y-2">
              <Label>{t("products.bulk_tags_label")}</Label>
              <Select value={tagMode} onValueChange={(v) => setTagMode(v as BulkTagMode)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="add">{t("products.bulk_tag_add")}</SelectItem>
                  <SelectItem value="remove">{t("products.bulk_tag_remove")}</SelectItem>
                  <SelectItem value="replace">{t("products.bulk_tag_replace")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-transparent">{t("products.bulk_tag_values_label")}</Label>
              <Textarea value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t("products.bulk_tags_multiline_placeholder")} rows={3} />
              <p className="text-xs text-muted-foreground">{t("products.bulk_tags_help")}</p>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>{t("common.cancel")}</Button>
          <Button onClick={() => void handleSave()} disabled={busy}>{busy ? t("products.saving") : t("products.bulk_apply_changes")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkRuleOptions({ t }: { t: (key: string) => string }) {
  return (
    <SelectContent>
      <SelectItem value="none">{t("products.bulk_rule_none")}</SelectItem>
      <SelectItem value="set">{t("products.bulk_rule_fixed")}</SelectItem>
      <SelectItem value="increase_percent">{t("products.bulk_rule_increase_pct")}</SelectItem>
      <SelectItem value="decrease_percent">{t("products.bulk_rule_decrease_pct")}</SelectItem>
      <SelectItem value="increase_fixed">{t("products.bulk_rule_increase_fixed")}</SelectItem>
      <SelectItem value="decrease_fixed">{t("products.bulk_rule_decrease_fixed")}</SelectItem>
    </SelectContent>
  );
}

const DEFAULT_BULK_SKU_RULES = {
  priceMode: "none" as BulkRuleMode,
  priceValue: "",
  costMode: "none" as BulkRuleMode,
  costValue: "",
  categoryId: KEEP_CATEGORY_VALUE,
  tagMode: "none" as "none" | BulkTagMode,
  tagsText: "",
};

export function BulkSkuEditDialog(props: BulkDialogBaseProps) {
  const { t, locale, open, selectedCount, buildScope, onOpenChange, onCompleted } = props;
  const [busy, setBusy] = useState(false);
  const [ruleState, setRuleState] = useState(DEFAULT_BULK_SKU_RULES);
  const [preview, setPreview] = useState<BulkSkuPreviewResponse | null>(null);

  const resetForm = () => {
    setRuleState(DEFAULT_BULK_SKU_RULES);
    setPreview(null);
  };

  const patchRules = (patch: Partial<typeof DEFAULT_BULK_SKU_RULES>) => {
    setRuleState((prev) => ({ ...prev, ...patch }));
    setPreview(null);
  };

  useEffect(() => { if (open) resetForm(); }, [open]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy) return;
    onOpenChange(nextOpen);
    if (!nextOpen) resetForm();
  };

  const runBulkSkuEdit = async (apply: boolean) => {
    if (selectedCount === 0) return;
    setBusy(true);
    try {
      const rules = buildBulkSkuRulesPayload(ruleState);
      const json = await requestProductJson<{ data?: BulkSkuPreviewResponse & { updated_skus?: number; updated_products?: number } }>(
        "/api/admin/products",
        {
          method: "PATCH",
          body: JSON.stringify({ action: apply ? "bulk_sku_edit" : "preview_sku_edit", rules, ...buildScope() }),
        },
        t("products.bulk_sku_edit_failed"),
      );
      if (!apply) {
        setPreview(json.data as BulkSkuPreviewResponse);
      } else {
        toast.success(
          translate(locale, "products.bulk_preview_summary", {
            changed: json.data?.updated_skus ?? 0,
            total: json.data?.updated_skus ?? 0,
            products: json.data?.updated_products ?? 0,
          }),
        );
        onOpenChange(false);
        resetForm();
        onCompleted();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("products.bulk_sku_edit_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{t("products.bulk_sku_edit")}</DialogTitle></DialogHeader>
        <div className="space-y-4 py-2">
          <div className="rounded-md border bg-gray-50 px-3 py-2 text-sm text-gray-600">
            {translate(locale, "products.bulk_sku_applying_hint", { count: selectedCount })}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-2 rounded-md border p-3">
              <Label>{t("products.bulk_price_rule")}</Label>
              <div className="grid grid-cols-[1fr_110px] gap-2">
                <Select value={ruleState.priceMode} onValueChange={(v) => patchRules({ priceMode: v as BulkRuleMode })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <BulkRuleOptions t={t} />
                </Select>
                <Input type="number" step="0.01" min="0" disabled={ruleState.priceMode === "none"} value={ruleState.priceValue} onChange={(e) => patchRules({ priceValue: e.target.value })} placeholder={t("products.bulk_number_placeholder")} />
              </div>
            </div>
            <div className="space-y-2 rounded-md border p-3">
              <Label>{t("products.bulk_cost_rule")}</Label>
              <div className="grid grid-cols-[1fr_110px] gap-2">
                <Select value={ruleState.costMode} onValueChange={(v) => patchRules({ costMode: v as BulkRuleMode })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <BulkRuleOptions t={t} />
                </Select>
                <Input type="number" step="0.01" min="0" disabled={ruleState.costMode === "none"} value={ruleState.costValue} onChange={(e) => patchRules({ costValue: e.target.value })} placeholder={t("products.bulk_number_placeholder")} />
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>{t("products.bulk_category_label")}</Label>
              <Select value={ruleState.categoryId} onValueChange={(v) => patchRules({ categoryId: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={KEEP_CATEGORY_VALUE}>{t("products.bulk_keep_category")}</SelectItem>
                  {props.categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{t("products.bulk_tags_label")}</Label>
              <div className="grid grid-cols-[120px_1fr] gap-2">
                <Select value={ruleState.tagMode} onValueChange={(v) => patchRules({ tagMode: v as "none" | BulkTagMode })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("products.bulk_rule_none")}</SelectItem>
                    <SelectItem value="add">{t("products.bulk_tag_add")}</SelectItem>
                    <SelectItem value="remove">{t("products.bulk_tag_remove")}</SelectItem>
                    <SelectItem value="replace">{t("products.bulk_tag_replace")}</SelectItem>
                  </SelectContent>
                </Select>
                <Input disabled={ruleState.tagMode === "none"} value={ruleState.tagsText} onChange={(e) => patchRules({ tagsText: e.target.value })} placeholder={t("products.bulk_tags_placeholder")} />
              </div>
            </div>
          </div>
          {preview && (
            <div className="space-y-2 rounded-md border bg-gray-50/60 p-3">
              <div className="text-xs font-medium text-gray-800">
                {translate(locale, "products.bulk_preview_summary", {
                  changed: preview.changed_skus, total: preview.total_skus, products: preview.affected_product_count,
                })}
              </div>
              {preview.warnings.map((w, idx) => <p key={idx} className="text-xs text-amber-700">{w}</p>)}
              <div className="max-h-56 overflow-y-auto rounded border bg-white">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b bg-gray-50 text-left text-muted-foreground">
                      <th className="px-2.5 py-1.5">{t("products.bulk_preview_col_item")}</th>
                      <th className="px-2.5 py-1.5">{t("products.bulk_preview_col_price")}</th>
                      <th className="px-2.5 py-1.5">{t("products.bulk_preview_col_cost")}</th>
                      <th className="px-2.5 py-1.5">{t("products.bulk_category_label")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.preview_rows.slice(0, 50).map((row) => (
                      <tr key={row.row_id} className="border-b last:border-0">
                        <td className="px-2.5 py-1.5">
                          <div className="font-medium">{row.product_title}{row.variant_title ? ` (${row.variant_title})` : ""}</div>
                          {row.sku && <div className="font-mono text-[11px] text-muted-foreground">{row.sku}</div>}
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">
                          {row.current_price.toFixed(2)} → <span className="font-semibold text-blue-700">{row.next_price.toFixed(2)}</span>
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">{(row.current_cost ?? 0).toFixed(2)} → {(row.next_cost ?? 0).toFixed(2)}</td>
                        <td className="px-2.5 py-1.5">{row.next_category_name || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>{t("common.cancel")}</Button>
          <Button variant="outline" onClick={() => void runBulkSkuEdit(false)} disabled={busy}>{t("products.bulk_sku_preview")}</Button>
          <Button onClick={() => void runBulkSkuEdit(true)} disabled={busy}>{t("products.bulk_sku_apply")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
