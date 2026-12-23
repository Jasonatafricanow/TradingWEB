"use client";

import { translate, type Locale } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { BookmarkSimple, PencilSimple, Plus, Power, Printer, Tag, Trash, X } from "@phosphor-icons/react";
import { mapCatalogViewForQuery } from "../product-editor-state";
import {
  PRODUCT_VIEWS,
  type CatalogGranularity,
  type ProductViewCounts,
  type ProductViewKey,
  type SavedViewItem,
} from "../product-catalog-helpers";

interface ProductViewToolbarProps {
  t: (key: string) => string;
  locale: Locale;
  granularity: CatalogGranularity;
  productView: ProductViewKey;
  viewCounts: ProductViewCounts;
  onSwitchView: (view: ProductViewKey) => void;
  onSwitchGranularity: (granularity: CatalogGranularity) => void;
  savedViews: SavedViewItem[];
  saveViewOpen: boolean;
  saveViewName: string;
  savingView: boolean;
  onSetSaveViewOpen: (open: boolean) => void;
  onSetSaveViewName: (name: string) => void;
  onCreateSavedView: () => void;
  onApplySavedView: (item: SavedViewItem) => void;
  onRemoveSavedView: (id: string) => void;
}

export function ProductViewToolbar(props: ProductViewToolbarProps) {
  const { t, locale, granularity, productView, viewCounts } = props;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {PRODUCT_VIEWS.map((view) => {
            const mappedTabView = mapCatalogViewForQuery(granularity, view.key);
            const active =
              productView === view.key ||
              (view.key === "whole_out_of_stock" && granularity === "product" && productView === "out_of_stock") ||
              (view.key === "variant_out_of_stock" && granularity === "sku" && productView === "out_of_stock");
            const countKey = (mappedTabView in viewCounts ? mappedTabView : view.key) as ProductViewKey;
            return (
              <Button
                key={view.key}
                type="button"
                variant={active ? "default" : "outline"}
                size="sm"
                onClick={() => props.onSwitchView(view.key)}
                className={active ? "" : view.tone}
              >
                {t(view.labelKey)}
                <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[11px] ${active ? "bg-white/20 text-current" : "bg-gray-100 text-gray-600"}`}>
                  {viewCounts[countKey] ?? 0}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="inline-flex rounded-md border bg-muted/40 p-0.5">
          <Button type="button" variant={granularity === "product" ? "default" : "ghost"} size="sm" className="h-7 px-2.5 text-xs" onClick={() => props.onSwitchGranularity("product")}>
            {t("products.mode_product")}
          </Button>
          <Button type="button" variant={granularity === "sku" ? "default" : "ghost"} size="sm" className="h-7 px-2.5 text-xs" onClick={() => props.onSwitchGranularity("sku")}>
            {t("products.mode_sku")}
          </Button>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
          <BookmarkSimple className="h-3.5 w-3.5" />
          {t("products.saved_views_title")}:
        </span>
        {props.savedViews.map((sv) => (
          <span key={sv.id} className="inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-0.5 hover:bg-muted/60">
            <button type="button" className="font-medium" onClick={() => props.onApplySavedView(sv)}>{sv.name}</button>
            <button
              type="button"
              aria-label={translate(locale, "products.saved_view_remove_aria", { name: sv.name })}
              className="text-muted-foreground hover:text-destructive"
              onClick={() => props.onRemoveSavedView(sv.id)}
            >
              ×
            </button>
          </span>
        ))}
        {props.saveViewOpen ? (
          <div className="inline-flex items-center gap-1.5">
            <Input className="h-7 w-40 text-xs" placeholder={t("products.saved_views_name")} value={props.saveViewName} onChange={(e) => props.onSetSaveViewName(e.target.value)} />
            <Button size="sm" className="h-7 px-2 text-xs" disabled={props.savingView || !props.saveViewName.trim()} onClick={props.onCreateSavedView}>
              <Plus className="h-3 w-3 mr-1" />{t("products.saved_views_save")}
            </Button>
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => props.onSetSaveViewOpen(false)}>
              <X className="h-3 w-3" />
            </Button>
          </div>
        ) : (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => props.onSetSaveViewOpen(true)}>
            <Plus className="h-3 w-3 mr-1" />{t("products.saved_views_save")}
          </Button>
        )}
      </div>
    </>
  );
}

interface ProductBulkActionBarProps {
  t: (key: string) => string;
  locale: Locale;
  selectedCount: number;
  total: number;
  selectAllMatching: boolean;
  bulkBusy: boolean;
  onSelectAllMatching: () => void;
  onBulkSetStatus: (status: "active" | "inactive" | "sold") => void;
  onOpenBulkCatalog: () => void;
  onOpenBulkSku: () => void;
  onPrintSelectedLabels: () => void;
  onClearSelection: () => void;
  onOpenBulkDelete: () => void;
}

export function ProductBulkActionBar(props: ProductBulkActionBarProps) {
  const { t, locale } = props;
  if (props.selectedCount <= 0) return null;

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm text-blue-900">
        <span className="font-medium">{translate(locale, "products.selected_count", { count: props.selectedCount })}</span>
        {props.selectAllMatching ? (
          <Badge variant="secondary" className="text-xs">
            {translate(locale, "products.all_matching_selected", { total: props.selectedCount })}
          </Badge>
        ) : (
          props.total > props.selectedCount && (
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs text-blue-700 underline" onClick={props.onSelectAllMatching}>
              {translate(locale, "products.select_all_matching", { total: props.total })}
            </Button>
          )
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={props.bulkBusy} onClick={() => props.onBulkSetStatus("active")}>
          <Power className="h-3.5 w-3.5 text-green-600" /> {t("products.activate")}
        </Button>
        <Button variant="outline" size="sm" disabled={props.bulkBusy} onClick={() => props.onBulkSetStatus("inactive")}>
          <Power className="h-3.5 w-3.5 text-gray-500" /> {t("products.deactivate")}
        </Button>
        <Button variant="outline" size="sm" disabled={props.bulkBusy} onClick={() => props.onBulkSetStatus("sold")}>
          <Tag className="h-3.5 w-3.5 text-yellow-600" /> {t("products.bulk_mark_sold")}
        </Button>
        <Button variant="outline" size="sm" disabled={props.bulkBusy} onClick={props.onOpenBulkCatalog}>
          <PencilSimple className="h-3.5 w-3.5" /> {t("products.bulk_edit_btn")}
        </Button>
        <Button variant="outline" size="sm" disabled={props.bulkBusy} onClick={props.onOpenBulkSku}>
          <PencilSimple className="h-3.5 w-3.5" /> {t("products.bulk_sku_edit")}
        </Button>
        <Button variant="outline" size="sm" disabled={props.bulkBusy} onClick={props.onPrintSelectedLabels}>
          <Printer className="h-3.5 w-3.5" /> {t("products.print_labels_btn")}
        </Button>
        <Button variant="ghost" size="sm" disabled={props.bulkBusy} onClick={props.onClearSelection}>
          <X className="h-3.5 w-3.5" /> {t("products.clear_selection")}
        </Button>
        <Button variant="destructive" size="sm" disabled={props.bulkBusy} onClick={props.onOpenBulkDelete}>
          <Trash className="h-3.5 w-3.5" /> {t("common.delete")}
        </Button>
      </div>
    </div>
  );
}
