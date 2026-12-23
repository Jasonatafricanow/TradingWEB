"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowsClockwise } from "@phosphor-icons/react";
import type { ActiveSupplierOption } from "../product-catalog-helpers";
import type { ProductEditorController } from "./useProductEditor";

export function ProductInventoryAndQuotesSection({
  t,
  editor,
  activeSupplierList,
}: {
  t: (key: string) => string;
  editor: ProductEditorController;
  activeSupplierList: ActiveSupplierOption[];
}) {
  const isEdit = Boolean(editor.editTarget);
  const { hasVariants, variants, locationTargets, newAdjust, quoteDraft } = editor;
  const savedVariants = variants.filter((v) => v.id);

  return (
    <>
      {!isEdit && editor.form.type === "physical" && locationTargets.length > 0 && (
        <div className="col-span-2 grid grid-cols-1 gap-3 rounded-lg border p-3 bg-gray-50/40 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">{t("products.initial_location_label")}</Label>
            <Select value={editor.createLocationKey} onValueChange={editor.setCreateLocationKey}>
              <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {locationTargets.map((loc) => <SelectItem key={loc.key} value={loc.key}>{loc.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {!hasVariants && (
            <div className="space-y-1">
              <Label className="text-xs">{t("products.initial_stock_label")}</Label>
              <Input type="number" min="0" className="h-9 text-xs" value={editor.createSingleStock} onChange={(e) => editor.setCreateSingleStock(e.target.value)} />
            </div>
          )}
        </div>
      )}

      {isEdit && editor.form.type === "physical" && (
        <div className="col-span-2 space-y-3 rounded-lg border p-3 bg-gray-50/40">
          <div>
            <Label className="text-sm font-medium">{t("products.location_inventory_title")}</Label>
            <p className="text-xs text-muted-foreground mt-0.5">{t("products.location_stock_hint")}</p>
          </div>

          {editor.locationInventoryRows.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("products.no_location_stock")}</p>
          ) : (
            <div className="space-y-2">
              {editor.locationInventoryRows.map((row) => {
                const draft = editor.inventoryDrafts[row.id] ?? { targetStock: String(row.stock ?? 0), note: "", idemKey: "" };
                const skuName = row.variants ? [row.variants.title, row.variants.sku].filter(Boolean).join(" / ") : "—";
                const isUnattributed = !row.warehouse_id && !row.store_id;
                return (
                  <div key={row.id} className="grid grid-cols-1 gap-2 rounded border bg-white p-2 sm:grid-cols-12 items-center">
                    <div className="sm:col-span-4 text-xs">
                      <div className="font-medium flex items-center gap-1.5">
                        <span>{row.location_label || t("inventory.location_unattributed")}</span>
                        {isUnattributed && (
                          <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700">
                            {t("inventory.location_unattributed")}
                          </Badge>
                        )}
                      </div>
                      <div className="text-muted-foreground font-mono">{skuName}</div>
                    </div>
                    <div className="sm:col-span-3">
                      <Input type="number" min="0" disabled={isUnattributed} value={draft.targetStock} onChange={(e) => editor.updateInventoryDraft(row.id, { ...draft, targetStock: e.target.value })} />
                    </div>
                    <div className="sm:col-span-5">
                      <Input disabled={isUnattributed} placeholder={t("products.adjust_note")} value={draft.note} onChange={(e) => editor.updateInventoryDraft(row.id, { ...draft, note: e.target.value })} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {locationTargets.length > 0 && (
            <div className="grid grid-cols-1 gap-2 border-t pt-2 sm:grid-cols-12 items-end">
              <div className="sm:col-span-4 space-y-1">
                <Label className="text-xs">{t("products.adjust_location_label")}</Label>
                <Select value={newAdjust.locationKey} onValueChange={(v) => editor.patchNewAdjust({ locationKey: v })}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {locationTargets.map((loc) => <SelectItem key={loc.key} value={loc.key}>{loc.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {hasVariants && savedVariants.length > 0 && (
                <div className="sm:col-span-3 space-y-1">
                  <Label className="text-xs">{t("products.adjust_sku_label")}</Label>
                  <Select value={newAdjust.variantId} onValueChange={(v) => editor.patchNewAdjust({ variantId: v })}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__default__">—</SelectItem>
                      {savedVariants.map((v) => <SelectItem key={v.id} value={v.id!}>{v.title || v.sku || v.id}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="sm:col-span-2 space-y-1">
                <Label className="text-xs">{t("products.adjust_target_stock")}</Label>
                <Input type="number" min="0" className="h-8 text-xs" value={newAdjust.targetStock} onChange={(e) => editor.patchNewAdjust({ targetStock: e.target.value })} />
              </div>
              <div className="sm:col-span-3 space-y-1">
                <Label className="text-xs">{t("products.adjust_note")}</Label>
                <Input className="h-8 text-xs" value={newAdjust.note} onChange={(e) => editor.patchNewAdjust({ note: e.target.value })} />
              </div>
            </div>
          )}
        </div>
      )}

      {isEdit && (
        <div className="col-span-2 space-y-3 rounded-lg border p-3 bg-gray-50/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label className="text-sm font-medium">{t("products.supplier_quotes_title")}</Label>
            {editor.supplierQuotes.length > 0 && (
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={editor.syncCostFromPreferredQuotes}>
                <ArrowsClockwise className="h-3.5 w-3.5 mr-1" /> {t("products.sync_preferred_cost")}
              </Button>
            )}
          </div>
          {editor.supplierQuotes.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("products.supplier_quotes_empty")}</p>
          ) : (
            <div className="space-y-1.5">
              {editor.supplierQuotes.map((q) => (
                <div key={q.id} className="flex flex-wrap items-center justify-between gap-2 rounded border bg-white px-2.5 py-1.5 text-xs">
                  <div>
                    <div className="font-medium flex items-center gap-1.5">
                      <span>{q.supplier_name} ({q.supplier_code})</span>
                      {q.is_preferred && <Badge className="text-[10px]">{t("suppliers.sourcing_preferred")}</Badge>}
                      {q.is_lowest_price && (
                        <Badge variant="secondary" className="text-[10px] text-green-700 bg-green-50">
                          {t("suppliers.sourcing_lowest_badge")} ({q.currency})
                        </Badge>
                      )}
                      {q.is_effective === false && (
                        <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-300 bg-amber-50">
                          {t("suppliers.sourcing_scheduled_badge")}
                          {q.effective_from ? ` ${new Date(q.effective_from).toISOString().slice(0, 10)}` : ""}
                        </Badge>
                      )}
                    </div>
                    <div className="text-muted-foreground font-mono">
                      {q.variant_sku || q.variant_title || "—"} · {q.purchase_unit}×{q.pack_size} = {q.unit_price} {q.currency}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold">{q.base_unit_price.toFixed(2)} {q.currency}</span>
                    {!q.is_preferred && (
                      <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => void editor.setPreferredProductQuote(q.id)}>
                        {t("suppliers.sourcing_set_preferred")}
                      </Button>
                    )}
                    {q.is_effective !== false && (
                      <Link href={`/admin/purchase-orders?supplier_id=${encodeURIComponent(q.supplier_id)}&quote_id=${encodeURIComponent(q.id)}`}>
                        <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-[11px]">
                          {t("suppliers.sourcing_create_po")}
                        </Button>
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          {activeSupplierList.length > 0 && (
            <div className="grid grid-cols-1 gap-2 border-t pt-2 sm:grid-cols-12 items-end">
              <div className="sm:col-span-3 space-y-1">
                <Label className="text-xs">{t("products.supplier_select")}</Label>
                <Select value={quoteDraft.supplier_id} onValueChange={(v) => editor.updateQuoteDraft({ supplier_id: v })}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder={t("products.supplier_select")} /></SelectTrigger>
                  <SelectContent>
                    {activeSupplierList.map((s) => <SelectItem key={s.id} value={s.id}>{s.code} · {s.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {hasVariants && savedVariants.length > 0 && (
                <div className="sm:col-span-2 space-y-1">
                  <Label className="text-xs">{t("products.adjust_sku_label")}</Label>
                  <Select value={quoteDraft.variant_id} onValueChange={(v) => editor.updateQuoteDraft({ variant_id: v })}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__default__">—</SelectItem>
                      {savedVariants.map((v) => <SelectItem key={v.id} value={v.id!}>{v.title || v.sku || v.id}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="sm:col-span-2 space-y-1">
                <Label className="text-xs">{t("suppliers.sourcing_unit")}</Label>
                <Input className="h-8 text-xs" value={quoteDraft.purchase_unit} onChange={(e) => editor.updateQuoteDraft({ purchase_unit: e.target.value })} />
              </div>
              <div className="sm:col-span-1 space-y-1">
                <Label className="text-xs">{t("suppliers.sourcing_pack_size")}</Label>
                <Input type="number" min="1" className="h-8 text-xs" value={quoteDraft.pack_size} onChange={(e) => editor.updateQuoteDraft({ pack_size: e.target.value })} />
              </div>
              <div className="sm:col-span-2 space-y-1">
                <Label className="text-xs">{t("suppliers.sourcing_pack_price")}</Label>
                <Input type="number" min="0" step="0.01" className="h-8 text-xs" value={quoteDraft.unit_price} onChange={(e) => editor.updateQuoteDraft({ unit_price: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <Button type="button" size="sm" className="h-8 w-full text-xs" disabled={editor.quoteAdding} onClick={() => void editor.addProductSupplierQuote()}>
                  {t("suppliers.sourcing_add")}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
