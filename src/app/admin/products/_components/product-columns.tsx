"use client";

import { translate, type Locale } from "@/i18n";
import { formatMoney } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import type { ColumnDef } from "../../_components";
import {
  PUBLISH_STATUS_LABEL_KEYS,
  STATUS_COLORS,
  TYPE_COLORS,
  formatRangeValue,
  productReadinessIssueKeys,
  type CatalogGranularity,
  type Product,
  type ProductSelectionControls,
} from "../product-catalog-helpers";

function marginColorClass(margin: number): string {
  if (margin < 0) return "text-red-600";
  if (margin < 20) return "text-amber-600";
  return "text-green-700";
}

function renderPriceCell(row: Product) {
  return (
    <div className="font-mono text-sm">
      <div>${formatMoney(row.price)}</div>
      {row.compare_at_price && Number(row.compare_at_price) > Number(row.price) && (
        <div className="text-[11px] text-gray-400 line-through">${formatMoney(row.compare_at_price)}</div>
      )}
    </div>
  );
}

function renderProductStatusCell(row: Product, t: (key: string) => string) {
  const psLabelKey =
    row.publish_status && row.publish_status !== "published"
      ? PUBLISH_STATUS_LABEL_KEYS[row.publish_status]
      : undefined;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Badge className={`text-xs font-medium ${STATUS_COLORS[row.status] || "bg-gray-100"}`}>{row.status}</Badge>
      {psLabelKey && (
        <Badge
          variant="outline"
          className="text-[11px] font-normal text-muted-foreground"
          title={row.scheduled_publish_at ? new Date(row.scheduled_publish_at).toLocaleString() : undefined}
        >
          {t(psLabelKey)}
        </Badge>
      )}
    </div>
  );
}

export function buildProductColumns(
  typeLabel: (code: string) => string,
  selection: ProductSelectionControls,
  t: (key: string) => string,
  locale: Locale,
  granularity: CatalogGranularity,
): ColumnDef<Product>[] {
  const selectColumn: ColumnDef<Product> = {
    id: "select",
    className: "w-10",
    header: (
      <input
        type="checkbox"
        aria-label={t("products.select_all_page")}
        checked={selection.allVisibleSelected}
        disabled={selection.visibleIds.length === 0}
        onChange={selection.onToggleVisible}
        className="h-4 w-4 rounded border-gray-300"
      />
    ),
    accessor: (r) => (
      <input
        type="checkbox"
        aria-label={translate(locale, "products.select_item_aria", { name: r.variant_title || r.title })}
        checked={selection.isSelected(r.id)}
        onClick={(e) => e.stopPropagation()}
        onChange={() => selection.onToggleOne(r.id)}
        className="h-4 w-4 rounded border-gray-300"
      />
    ),
  };

  if (granularity === "sku") {
    return [
      selectColumn,
      {
        header: t("products.col_title"),
        accessor: (r) => (
          <div>
            <div className="font-medium text-sm">{r.product_title || r.title}</div>
            <div className="text-[11px] text-gray-500">{r.categories?.name || "—"} {r.vendor ? `· ${r.vendor}` : ""}</div>
          </div>
        ),
      },
      { header: t("products.col_variant"), accessor: (r) => <span className="text-sm">{r.variant_title || "—"}</span> },
      {
        header: t("products.col_sku"),
        accessor: (r) => (
          <div className="font-mono text-xs space-y-0.5">
            {r.sku && <div className="font-semibold text-gray-800">{r.sku}</div>}
            {(r.barcode || r.product_barcode) && <div className="text-gray-500">{r.barcode || r.product_barcode}</div>}
            {!r.sku && !r.barcode && !r.product_barcode && <span className="text-gray-400">—</span>}
          </div>
        ),
      },
      { header: t("products.col_price"), accessor: renderPriceCell },
      {
        header: t("products.col_cost"),
        accessor: (r) =>
          r.cost !== null && r.cost !== undefined
            ? <span className="font-mono text-xs">${formatMoney(r.cost)}</span>
            : <span className="text-xs text-gray-400">—</span>,
      },
      {
        header: t("products.col_margin"),
        accessor: (r) => {
          if (r.margin_percent === null || r.margin_percent === undefined) {
            return <span className="text-xs text-gray-400">—</span>;
          }
          return <span className={`font-mono text-xs ${marginColorClass(r.margin_percent)}`}>{r.margin_percent.toFixed(0)}%</span>;
        },
      },
      {
        header: t("products.col_stock"),
        accessor: (r) => {
          const skuStock = Number(r.stock ?? 0);
          return (
            <div className="text-xs space-y-0.5">
              <Badge variant={skuStock > 0 ? "secondary" : "destructive"} className="font-mono">{skuStock}</Badge>
              <div className="text-[11px] text-gray-500">{t("products.whole_stock_label")}: {Number(r.whole_product_stock ?? skuStock)}</div>
            </div>
          );
        },
      },
      { header: t("products.col_status"), accessor: (r) => renderProductStatusCell(r, t) },
    ];
  }

  return [
    selectColumn,
    {
      header: t("products.col_title"),
      accessor: (r) => (
        <div>
          <div className="font-medium text-sm">{r.title}</div>
          {(r.vendor || r.collection || r.barcode) && (
            <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-gray-400">
              {r.vendor && <span>{r.vendor}</span>}
              {r.collection && <span>{r.collection}</span>}
              {r.barcode && <span className="font-mono">{r.barcode}</span>}
            </div>
          )}
          {r.matched_variants && r.matched_variants.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-blue-600">{t("products.matched_variants_label")}:</span>
              {r.matched_variants.slice(0, 4).map((mv) => (
                <Badge key={mv.id} variant="outline" className="text-[11px] font-mono">
                  {[mv.title, mv.sku || mv.barcode].filter(Boolean).join(" · ")} ({mv.stock})
                </Badge>
              ))}
            </div>
          )}
        </div>
      ),
    },
    { header: t("products.col_price"), accessor: renderPriceCell },
    {
      header: t("products.col_margin"),
      accessor: (r) => {
        if (r.margin_min !== null && r.margin_min !== undefined) {
          const marginText = formatRangeValue(r.margin_min, r.margin_max, (v) => `${v.toFixed(0)}%`);
          const costText = formatRangeValue(r.effective_cost_min, r.effective_cost_max, (v) => `$${formatMoney(v)}`);
          return (
            <div className="font-mono text-xs" title={costText}>
              <span className={marginColorClass(r.margin_min)}>{marginText}</span>
              <div className="text-[11px] text-gray-400">{costText}</div>
            </div>
          );
        }
        const price = Number(r.price);
        const cost = Number(r.cost_price);
        if (!r.cost_price || !Number.isFinite(cost) || cost <= 0 || !Number.isFinite(price) || price <= 0) {
          return <span className="text-xs text-gray-400">—</span>;
        }
        const margin = ((price - cost) / price) * 100;
        return (
          <span className={`font-mono text-xs ${marginColorClass(margin)}`} title={translate(locale, "products.cost_tooltip", { amount: `$${formatMoney(r.cost_price)}` })}>
            {margin.toFixed(0)}%
          </span>
        );
      },
    },
    {
      header: t("products.col_stock"),
      accessor: (r) => {
        const totalStock = Number(r.total_stock ?? 0);
        const oosVariants = Number(r.out_of_stock_variant_count ?? 0);
        return (
          <div className="text-xs space-y-0.5">
            <Badge variant={totalStock > 0 ? "secondary" : "destructive"} className="font-mono">{totalStock}</Badge>
            {oosVariants > 0 && (r.variant_count ?? 0) > 1 && totalStock > 0 && (
              <div className="text-[11px] text-amber-700">{translate(locale, "products.variant_oos_badge", { count: oosVariants })}</div>
            )}
          </div>
        );
      },
    },
    {
      header: t("products.col_readiness"),
      accessor: (r) => {
        const issues = productReadinessIssueKeys(r);
        if (issues.length === 0) return <Badge className="bg-green-50 text-green-700">{t("products.readiness_ready")}</Badge>;
        return (
          <div className="flex flex-wrap gap-1">
            {issues.map((issueKey) => (
              <Badge key={issueKey} variant="outline" className="border-amber-200 bg-amber-50 text-amber-700">{t(issueKey)}</Badge>
            ))}
          </div>
        );
      },
    },
    { header: t("products.col_category"), accessor: (r) => <span className="text-xs text-gray-500">{r.categories?.name || "—"}</span> },
    { header: t("products.col_type"), accessor: (r) => <Badge className={`text-xs font-medium ${TYPE_COLORS[r.type] || "bg-gray-100"}`}>{typeLabel(r.type)}</Badge> },
    { header: t("products.col_status"), accessor: (r) => renderProductStatusCell(r, t) },
  ];
}
