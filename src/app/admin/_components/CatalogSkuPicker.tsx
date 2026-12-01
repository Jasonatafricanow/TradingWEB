"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/client-api";
import { useI18n } from "@/contexts/i18n-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { CaretDown, MagnifyingGlass } from "@phosphor-icons/react";

export interface CatalogSkuOption {
  id: string;
  sku_key: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  sku: string | null;
  barcode: string | null;
  product_barcode?: string | null;
  price: number;
  cost: number | null;
  stock: number;
  whole_product_stock?: number;
  type?: string;
  status?: string;
}

interface CatalogSkuPickerProps {
  value?: CatalogSkuOption | null;
  selectedLabel?: string;
  onSelect: (item: CatalogSkuOption) => void;
  typeFilter?: string;
  placeholder?: string;
  pageSize?: number;
  disabled?: boolean;
}

function formatSkuLabel(item: CatalogSkuOption): string {
  const parts = [item.product_title];
  if (item.variant_title) parts.push(item.variant_title);
  const code = item.sku || item.barcode || item.product_barcode;
  if (code) parts.push(`[${code}]`);
  return parts.join(" · ");
}

export function CatalogSkuPicker({
  value,
  selectedLabel,
  onSelect,
  typeFilter,
  placeholder,
  pageSize = 10,
  disabled = false,
}: CatalogSkuPickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [items, setItems] = useState<CatalogSkuOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 200);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadItems = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("granularity", "sku");
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (typeFilter && typeFilter !== "all") params.set("type", typeFilter);
      const res = await apiFetch(`/api/admin/products?${params.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json.error) {
        setItems((json.data || []) as CatalogSkuOption[]);
        setTotal(Number(json.total || 0));
      }
    } finally {
      setLoading(false);
    }
  }, [open, page, pageSize, debouncedSearch, typeFilter]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const triggerText = value
    ? formatSkuLabel(value)
    : selectedLabel || placeholder || t("products.picker_select");

  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        variant="outline"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="w-full justify-between font-normal text-left h-auto min-h-9 py-1.5"
      >
        <span className={`truncate ${value || selectedLabel ? "text-foreground" : "text-muted-foreground"}`}>
          {triggerText}
        </span>
        <CaretDown className="h-4 w-4 shrink-0 opacity-60 ml-2" />
      </Button>

      {open && (
        <div className="rounded-md border bg-background p-2 shadow-sm space-y-2">
          <div className="relative">
            <MagnifyingGlass className="h-4 w-4 absolute left-2.5 top-2.5 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t("products.picker_placeholder")}
              className="pl-8 h-8 text-sm"
            />
          </div>

          <div className="max-h-56 overflow-y-auto divide-y rounded border">
            {loading ? (
              <div className="p-3 text-center text-xs text-muted-foreground">...</div>
            ) : items.length === 0 ? (
              <div className="p-3 text-center text-xs text-muted-foreground">
                {t("products.picker_empty")}
              </div>
            ) : (
              items.map((item) => {
                const isSelected = value?.sku_key === item.sku_key;
                const code = item.sku || item.barcode || item.product_barcode;
                return (
                  <button
                    key={item.sku_key}
                    type="button"
                    onClick={() => {
                      onSelect(item);
                      setOpen(false);
                    }}
                    className={`w-full px-2.5 py-2 text-left text-xs hover:bg-accent transition-colors flex items-center justify-between gap-2 ${
                      isSelected ? "bg-accent/70 font-medium" : ""
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-sm">
                        {item.product_title}
                        {item.variant_title ? ` · ${item.variant_title}` : ""}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground mt-0.5">
                        {code && <span className="font-mono">{code}</span>}
                        {item.cost !== null && (
                          <span>
                            {t("products.col_cost")}: {item.cost}
                          </span>
                        )}
                      </div>
                    </div>
                    <Badge variant={item.stock > 0 ? "secondary" : "destructive"} className="shrink-0 text-[11px]">
                      {t("products.col_stock")}: {item.stock}
                    </Badge>
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
            <span>
              {page} / {totalPages} ({total})
            </span>
            <div className="flex gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t("products.picker_prev")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                {t("products.picker_next")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
