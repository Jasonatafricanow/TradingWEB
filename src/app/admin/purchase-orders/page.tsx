"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch, downloadAuthenticatedFile } from "@/lib/client-api";
import {
  CatalogSkuPicker,
  DataTable,
  FilterBar,
  PageHeader,
  type CatalogSkuOption,
  type ColumnDef,
} from "../_components";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Download, Eye, Plus, Trash } from "@phosphor-icons/react";
import { toast } from "sonner";

interface PurchaseOrderSummary {
  id: string;
  number: string;
  supplier: string;
  supplier_id: string | null;
  supplier_code: string | null;
  supplier_name: string;
  warehouse_name: string | null;
  store_name: string | null;
  status: string;
  expected_arrival_at: string | null;
  currency: string;
  total_ordered_qty: number;
  total_received_qty: number;
  in_transit_qty: number;
  total_amount: string;
  created_at: string;
}

interface ActiveSupplier {
  id: string;
  code: string;
  name: string;
}

interface ActiveWarehouse {
  id: string;
  name: string;
  is_active: boolean;
  type?: string;
}

interface SupplierQuoteItem {
  id: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  supplier_sku: string | null;
  purchase_unit: string;
  pack_size: number;
  moq: number;
  unit_price: string;
  base_unit_cost: string;
  currency: string;
  is_active?: boolean;
  is_effective?: boolean;
  effective_from?: string;
}

interface DraftPoLine {
  product_id: string;
  variant_id: string | null;
  skuOption: CatalogSkuOption | null;
  selectedLabel: string;
  supplier_product_id: string | null;
  supplier_sku: string;
  purchase_unit: string;
  pack_size: string;
  purchase_qty: string;
  pack_price: string;
  currency?: string;
}

function createPoIdempotencyKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `po-${Math.random().toString(36).slice(2, 12)}`;
}

function formatPoStatusLabel(status: string, t: (k: string) => string) {
  if (status === "draft") return t("po.status_draft");
  if (status === "ordered") return t("po.status_ordered");
  if (status === "partially_received") return t("po.status_partially_received");
  if (status === "received") return t("po.status_received");
  if (status === "cancelled") return t("po.status_cancelled");
  return status;
}

function poStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "received") return "default";
  if (status === "cancelled") return "destructive";
  if (status === "draft") return "outline";
  return "secondary";
}

export default function AdminPurchaseOrdersPage() {
  const { t } = useI18n();
  const router = useRouter();
  const [orders, setOrders] = useState<PurchaseOrderSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [supplierFilter, setSupplierFilter] = useState("all");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [etaFrom, setEtaFrom] = useState("");
  const [etaTo, setEtaTo] = useState("");

  useEffect(() => {
    const view = new URLSearchParams(window.location.search).get("view");
    if (view === "overdue") setOverdueOnly(true);
  }, []);

  const [suppliersList, setSuppliersList] = useState<ActiveSupplier[]>([]);
  const [warehousesList, setWarehousesList] = useState<ActiveWarehouse[]>([]);
  const [supplierQuotes, setSupplierQuotes] = useState<SupplierQuoteItem[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState("");
  const [poLocationId, setPoLocationId] = useState("");
  const [poEta, setPoEta] = useState("");
  const [poPaymentTerms, setPoPaymentTerms] = useState("");
  const [poCurrency, setPoCurrency] = useState("MZN");
  const [poNotes, setPoNotes] = useState("");
  const [poIdemKey, setPoIdemKey] = useState("");
  const [lines, setLines] = useState<DraftPoLine[]>([
    {
      product_id: "",
      variant_id: null,
      skuOption: null,
      selectedLabel: "",
      supplier_product_id: null,
      supplier_sku: "",
      purchase_unit: "unit",
      pack_size: "1",
      purchase_qty: "1",
      pack_price: "",
    },
  ]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      if (search.trim()) params.set("search", search.trim());
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (supplierFilter !== "all") params.set("supplier_id", supplierFilter);
      if (overdueOnly) params.set("view", "overdue");
      if (etaFrom) params.set("eta_from", etaFrom);
      if (etaTo) params.set("eta_to", etaTo);
      const res = await apiFetch(`/api/admin/purchase-orders?${params.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json.error) {
        setOrders((json.data || []) as PurchaseOrderSummary[]);
        setTotal(Number(json.total || 0));
      }
    } finally {
      setLoading(false);
    }
  }, [page, search, statusFilter, supplierFilter, overdueOnly, etaFrom, etaTo]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    Promise.all([
      apiFetch("/api/admin/suppliers?active=true").then((r) => r.json()).catch(() => ({ data: [] })),
      apiFetch("/api/admin/warehouses?type=warehouse").then((r) => r.json()).catch(() => ({ data: [] })),
    ]).then(([supJson, whJson]) => {
      const activeSups = (supJson.data || []) as ActiveSupplier[];
      const activeWhs = ((whJson.data || []) as ActiveWarehouse[]).filter((w) => w.is_active && w.type !== "supplier");
      setSuppliersList(activeSups);
      setWarehousesList(activeWhs);

      const urlParams = new URLSearchParams(window.location.search);
      const preSup = urlParams.get("supplier_id");
      const preQuote = urlParams.get("quote_id");
      if (preSup) {
        setPoSupplierId(preSup);
        if (activeWhs[0]) setPoLocationId(activeWhs[0].id);
        setPoIdemKey(createPoIdempotencyKey());
        setCreateOpen(true);
        if (preQuote) {
          apiFetch(`/api/admin/suppliers/${encodeURIComponent(preSup)}/skus`)
            .then((r) => r.json())
            .then((qJson) => {
              const items = (qJson.data?.items || []) as SupplierQuoteItem[];
              setSupplierQuotes(items);
              const target = items.find((q) => q.id === preQuote);
              if (target) {
                if (target.is_effective === false || target.is_active === false) {
                  toast.error(t("po.quote_not_effective_hint"));
                } else {
                  const targetCurrency = (target.currency || "MZN").toUpperCase();
                  setPoCurrency(targetCurrency);
                  setLines([
                    {
                      product_id: target.product_id,
                      variant_id: target.variant_id,
                      skuOption: null,
                      selectedLabel: [target.product_title, target.variant_title].filter(Boolean).join(" · "),
                      supplier_product_id: target.id,
                      supplier_sku: target.supplier_sku || "",
                      purchase_unit: target.purchase_unit,
                      pack_size: String(target.pack_size),
                      purchase_qty: String(target.moq || 1),
                      pack_price: target.unit_price,
                      currency: targetCurrency,
                    },
                  ]);
                }
              }
            })
            .catch(() => {});
        }
      }
    });
  }, []);

  useEffect(() => {
    if (!poSupplierId) {
      setSupplierQuotes([]);
      return;
    }
    apiFetch(`/api/admin/suppliers/${encodeURIComponent(poSupplierId)}/skus`)
      .then((r) => r.json())
      .then((json) => setSupplierQuotes((json.data?.items || []) as SupplierQuoteItem[]))
      .catch(() => setSupplierQuotes([]));
  }, [poSupplierId]);

  const applyQuoteToLine = (idx: number, quoteId: string) => {
    const q = supplierQuotes.find((item) => item.id === quoteId);
    if (!q) return;
    if (q.is_effective === false || q.is_active === false) {
      toast.error(t("po.quote_not_effective_hint"));
      return;
    }
    const qCur = (q.currency || "MZN").trim().toUpperCase() || "MZN";
    const conflictingOther = lines.some((line, i) => {
      if (i === idx) return false;
      if (!line.product_id && !line.supplier_product_id) return false;
      const otherCur = (line.currency || poCurrency || "MZN").trim().toUpperCase();
      return otherCur !== qCur;
    });
    if (conflictingOther) {
      toast.error(t("po.currency_mismatch_split_hint"));
      return;
    }
    const hasPopulatedOther = lines.some((line, i) => i !== idx && Boolean(line.product_id || line.supplier_product_id));
    if (!hasPopulatedOther) {
      setPoCurrency(qCur);
    }
    setLines((prev) =>
      prev.map((line, i) =>
        i === idx
          ? {
              ...line,
              product_id: q.product_id,
              variant_id: q.variant_id,
              skuOption: null,
              selectedLabel: [q.product_title, q.variant_title].filter(Boolean).join(" · "),
              supplier_product_id: q.id,
              supplier_sku: q.supplier_sku || "",
              purchase_unit: q.purchase_unit,
              pack_size: String(q.pack_size),
              purchase_qty: String(q.moq || 1),
              pack_price: q.unit_price,
              currency: qCur,
            }
          : line,
      ),
    );
  };

  const openCreateModal = () => {
    setPoIdemKey(createPoIdempotencyKey());
    if (!poLocationId && warehousesList[0]) setPoLocationId(warehousesList[0].id);
    setCreateOpen(true);
  };

  const submitPo = async (targetStatus: "draft" | "ordered") => {
    if (!poSupplierId || !poLocationId) {
      toast.error(t("inventory.location_required_hint"));
      return;
    }
    const validLines = lines.filter((l) => l.product_id && Number(l.purchase_qty) > 0);
    if (validLines.length === 0) {
      toast.error(t("po.add_line"));
      return;
    }
    const headerCurrency = (poCurrency || "MZN").trim().toUpperCase() || "MZN";
    const distinctLineCurrencies = Array.from(
      new Set(validLines.map((l) => (l.currency || headerCurrency).trim().toUpperCase())),
    );
    if (distinctLineCurrencies.length > 1 || distinctLineCurrencies[0] !== headerCurrency) {
      toast.error(t("po.currency_mismatch_split_hint"));
      return;
    }
    const idemKey = poIdemKey || createPoIdempotencyKey();
    if (!poIdemKey) setPoIdemKey(idemKey);

    setSaving(true);
    try {
      const res = await apiFetch("/api/admin/purchase-orders", {
        method: "POST",
        body: JSON.stringify({
          supplier_id: poSupplierId,
          location_id: poLocationId,
          status: targetStatus,
          expected_arrival_at: poEta || null,
          payment_terms: poPaymentTerms || null,
          currency: headerCurrency,
          notes: poNotes || null,
          idempotency_key: idemKey,
          items: validLines.map((l) => ({
            product_id: l.product_id,
            variant_id: l.variant_id,
            supplier_product_id: l.supplier_product_id,
            supplier_sku: l.supplier_sku || null,
            purchase_unit: l.purchase_unit || "unit",
            pack_size: Number(l.pack_size || 1),
            purchase_qty: Number(l.purchase_qty || 1),
            pack_price: l.pack_price !== "" ? Number(l.pack_price) : null,
            currency: (l.currency || headerCurrency).trim().toUpperCase(),
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || "Failed");
      }
      toast.success(targetStatus === "ordered" ? t("po.confirmed") : t("po.saved"));
      setCreateOpen(false);
      setPoNotes("");
      setPoEta("");
      setPoPaymentTerms("");
      setPoIdemKey("");
      setLines([
        {
          product_id: "",
          variant_id: null,
          skuOption: null,
          selectedLabel: "",
          supplier_product_id: null,
          supplier_sku: "",
          purchase_unit: "unit",
          pack_size: "1",
          purchase_qty: "1",
          pack_price: "",
        },
      ]);
      const createdId = json.data?.order?.id;
      if (createdId) {
        router.push(`/admin/purchase-orders/${createdId}`);
      } else {
        loadOrders();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("po.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const columns: ColumnDef<PurchaseOrderSummary>[] = [
    {
      header: t("po.number"),
      accessor: (r) => (
        <Link href={`/admin/purchase-orders/${r.id}`} className="font-mono text-xs font-semibold text-blue-600 hover:underline">
          {r.number}
        </Link>
      ),
    },
    {
      header: t("po.supplier"),
      accessor: (r) => (
        <div className="text-xs">
          <div className="font-medium">{r.supplier_name}</div>
          {r.supplier_code && <div className="text-muted-foreground font-mono">{r.supplier_code}</div>}
        </div>
      ),
    },
    {
      header: t("po.warehouse"),
      accessor: (r) => <span className="text-xs">{r.warehouse_name || r.store_name || "—"}</span>,
    },
    {
      header: t("po.eta"),
      accessor: (r) => (
        <span className="font-mono text-xs">
          {r.expected_arrival_at ? new Date(r.expected_arrival_at).toISOString().slice(0, 10) : "—"}
        </span>
      ),
    },
    {
      header: t("po.ordered_qty"),
      accessor: (r) => <span className="font-mono text-xs">{r.total_ordered_qty}</span>,
    },
    {
      header: t("po.in_transit_qty"),
      accessor: (r) => <span className="font-mono text-xs font-semibold">{r.in_transit_qty}</span>,
    },
    {
      header: t("po.received_qty"),
      accessor: (r) => <span className="font-mono text-xs">{r.total_received_qty}</span>,
    },
    {
      header: t("po.total_amount"),
      accessor: (r) => <span className="font-mono text-xs font-medium">{r.total_amount} {r.currency}</span>,
    },
    {
      header: t("po.status"),
      accessor: (r) => (
        <Badge variant={poStatusVariant(r.status)}>{formatPoStatusLabel(r.status, t)}</Badge>
      ),
    },
  ];

  const exportParams = new URLSearchParams();
  if (search.trim()) exportParams.set("search", search.trim());
  if (statusFilter !== "all") exportParams.set("status", statusFilter);
  if (supplierFilter !== "all") exportParams.set("supplier_id", supplierFilter);
  if (overdueOnly) exportParams.set("view", "overdue");
  if (etaFrom) exportParams.set("eta_from", etaFrom);
  if (etaTo) exportParams.set("eta_to", etaTo);

  const handleExportCsv = async () => {
    try {
      const qs = exportParams.toString();
      await downloadAuthenticatedFile(
        `/api/admin/purchase-orders/export${qs ? `?${qs}` : ""}`,
        "purchase-orders.csv",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("po.title")}
        description={t("po.subtitle")}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleExportCsv}>
              <Download className="h-4 w-4 mr-1" /> {t("po.export_csv")}
            </Button>
            <Button size="sm" onClick={openCreateModal}>
              <Plus className="h-4 w-4 mr-1" /> {t("po.create")}
            </Button>
          </div>
        }
      />

      <FilterBar
        searchValue={search}
        onSearchChange={(val) => { setSearch(val); setPage(1); }}
        searchPlaceholder={t("po.filter_search")}
        filters={[
          {
            key: "status",
            label: t("po.status"),
            value: statusFilter,
            options: [
              { label: t("po.all_statuses"), value: "all" },
              { label: t("po.status_draft"), value: "draft" },
              { label: t("po.status_ordered"), value: "ordered" },
              { label: t("po.status_partially_received"), value: "partially_received" },
              { label: t("po.status_received"), value: "received" },
              { label: t("po.status_cancelled"), value: "cancelled" },
            ],
            onChange: (val) => { setStatusFilter(val); setPage(1); },
          },
          {
            key: "supplier",
            label: t("po.supplier"),
            value: supplierFilter,
            options: [
              { label: t("po.all_suppliers"), value: "all" },
              ...suppliersList.map((s) => ({ label: `${s.code} · ${s.name}`, value: s.id })),
            ],
            onChange: (val) => { setSupplierFilter(val); setPage(1); },
          },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={overdueOnly ? "destructive" : "outline"}
              className="h-8 text-xs"
              onClick={() => { setOverdueOnly((v) => !v); setPage(1); }}
            >
              {t("po.filter_overdue")}
            </Button>
            <Input type="date" className="h-8 w-36 text-xs" value={etaFrom} onChange={(e) => { setEtaFrom(e.target.value); setPage(1); }} />
            <Input type="date" className="h-8 w-36 text-xs" value={etaTo} onChange={(e) => { setEtaTo(e.target.value); setPage(1); }} />
          </div>
        }
      />

      <DataTable
        data={orders}
        columns={columns}
        keyExtractor={(r) => r.id}
        loading={loading}
        emptyState={<div className="py-8 text-center text-sm text-muted-foreground">{t("po.empty")}</div>}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        rowActions={(row) => (
          <Link href={`/admin/purchase-orders/${row.id}`}>
            <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
              <Eye className="h-4 w-4" />
            </Button>
          </Link>
        )}
      />

      <Dialog open={createOpen} onOpenChange={(o) => { if (!saving) setCreateOpen(o); }}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("po.create")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 min-w-0">
                <Label>{t("po.supplier")} *</Label>
                <Select value={poSupplierId} onValueChange={setPoSupplierId}>
                  <SelectTrigger className="w-full min-w-0"><SelectValue placeholder={t("products.supplier_select")} /></SelectTrigger>
                  <SelectContent>
                    {suppliersList.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.code} · {s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 min-w-0">
                <Label>{t("po.warehouse")} *</Label>
                <Select value={poLocationId} onValueChange={setPoLocationId}>
                  <SelectTrigger className="w-full min-w-0"><SelectValue placeholder={t("warehouses.location_placeholder")} /></SelectTrigger>
                  <SelectContent>
                    {warehousesList.map((w) => (
                      <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t("po.eta")}</Label>
                <Input type="date" value={poEta} onChange={(e) => setPoEta(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t("po.payment_terms")}</Label>
                <Input value={poPaymentTerms} onChange={(e) => setPoPaymentTerms(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t("po.currency")}</Label>
                <Input
                  value={poCurrency}
                  disabled={lines.some((l) => Boolean(l.supplier_product_id))}
                  onChange={(e) => setPoCurrency(e.target.value.toUpperCase())}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label>{t("po.notes")}</Label>
                <Textarea rows={2} value={poNotes} onChange={(e) => setPoNotes(e.target.value)} />
              </div>
            </div>

            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-sm font-medium">{t("po.add_line")}</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setLines((prev) => [
                      ...prev,
                      {
                        product_id: "",
                        variant_id: null,
                        skuOption: null,
                        selectedLabel: "",
                        supplier_product_id: null,
                        supplier_sku: "",
                        purchase_unit: "unit",
                        pack_size: "1",
                        purchase_qty: "1",
                        pack_price: "",
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5 mr-1" /> {t("po.add_line")}
                </Button>
              </div>

              {lines.map((line, idx) => {
                const packSize = Math.max(1, Number(line.pack_size || 1));
                const qty = Math.max(0, Number(line.purchase_qty || 0));
                const orderedBase = packSize * qty;
                const packPrice = Number(line.pack_price || 0);
                const subtotal = qty * packPrice;
                return (
                  <div key={idx} className="space-y-2 rounded border bg-gray-50/40 p-2.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-12 items-end">
                      <div className="sm:col-span-6 space-y-1 min-w-0">
                        <Label className="text-xs">{t("products.picker_select")}</Label>
                        <CatalogSkuPicker
                          value={line.skuOption}
                          selectedLabel={line.selectedLabel}
                          typeFilter="physical"
                          onSelect={(opt) => {
                            const headerCur = (poCurrency || "MZN").trim().toUpperCase() || "MZN";
                            const matchedQuote = supplierQuotes.find(
                              (q) =>
                                q.is_active !== false &&
                                q.is_effective !== false &&
                                (q.currency || "MZN").toUpperCase() === headerCur &&
                                q.product_id === opt.product_id &&
                                (q.variant_id || null) === (opt.variant_id || null),
                            );
                            setLines((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? {
                                      ...row,
                                      product_id: opt.product_id,
                                      variant_id: opt.variant_id,
                                      skuOption: opt,
                                      selectedLabel: opt.variant_title ? `${opt.product_title} · ${opt.variant_title}` : opt.product_title,
                                      supplier_product_id: matchedQuote?.id ?? null,
                                      supplier_sku: matchedQuote?.supplier_sku ?? "",
                                      purchase_unit: matchedQuote?.purchase_unit ?? "unit",
                                      pack_size: String(matchedQuote?.pack_size ?? 1),
                                      purchase_qty: String(matchedQuote?.moq ?? 1),
                                      pack_price: matchedQuote?.unit_price ?? (opt.cost !== null ? String(opt.cost) : ""),
                                      currency: matchedQuote?.currency ?? headerCur,
                                    }
                                  : row,
                              ),
                            );
                          }}
                        />
                      </div>
                      {supplierQuotes.length > 0 && (
                        <div className="sm:col-span-5 space-y-1 min-w-0">
                          <Label className="text-xs">{t("po.use_quote")}</Label>
                          <Select value={line.supplier_product_id || ""} onValueChange={(qid) => applyQuoteToLine(idx, qid)}>
                            <SelectTrigger className="h-9 w-full min-w-0 text-xs"><SelectValue placeholder={t("po.use_quote")} /></SelectTrigger>
                            <SelectContent>
                              {supplierQuotes.map((q) => {
                                const qCur = (q.currency || "MZN").trim().toUpperCase();
                                const otherHasDifferentCurrency = lines.some(
                                  (other, otherIdx) =>
                                    otherIdx !== idx &&
                                    Boolean(other.product_id || other.supplier_product_id) &&
                                    (other.currency || poCurrency || "MZN").trim().toUpperCase() !== qCur,
                                );
                                const quoteUnavailable = q.is_effective === false || q.is_active === false;
                                return (
                                  <SelectItem key={q.id} value={q.id} disabled={quoteUnavailable || otherHasDifferentCurrency}>
                                    {q.product_title}{q.variant_title ? ` · ${q.variant_title}` : ""} ({q.unit_price} {q.currency}/{q.purchase_unit})
                                    {quoteUnavailable ? ` · ${t("suppliers.sourcing_scheduled_badge")}` : ""}
                                  </SelectItem>
                                );
                              })}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      {lines.length > 1 && (
                        <div className="sm:col-span-1 flex justify-end">
                          <Button type="button" size="sm" variant="ghost" className="text-red-500" onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}>
                            <Trash className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      <div className="space-y-1">
                        <Label className="text-xs">{t("suppliers.sourcing_sku")}</Label>
                        <Input className="h-8 text-xs" value={line.supplier_sku} onChange={(e) => setLines((prev) => prev.map((r, i) => i === idx ? { ...r, supplier_sku: e.target.value } : r))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t("suppliers.sourcing_unit")}</Label>
                        <Input className="h-8 text-xs" value={line.purchase_unit} onChange={(e) => setLines((prev) => prev.map((r, i) => i === idx ? { ...r, purchase_unit: e.target.value } : r))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t("suppliers.sourcing_pack_size")}</Label>
                        <Input type="number" min="1" className="h-8 text-xs" value={line.pack_size} onChange={(e) => setLines((prev) => prev.map((r, i) => i === idx ? { ...r, pack_size: e.target.value } : r))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t("po.purchase_qty")}</Label>
                        <Input type="number" min="1" className="h-8 text-xs" value={line.purchase_qty} onChange={(e) => setLines((prev) => prev.map((r, i) => i === idx ? { ...r, purchase_qty: e.target.value } : r))} />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t("po.pack_price")}</Label>
                        <Input type="number" min="0" step="0.01" className="h-8 text-xs" value={line.pack_price} onChange={(e) => setLines((prev) => prev.map((r, i) => i === idx ? { ...r, pack_price: e.target.value } : r))} />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
                      <span>{t("po.ordered_qty")}: <strong className="font-mono text-foreground">{orderedBase}</strong></span>
                      <span>{t("po.line_total")}: <strong className="font-mono text-foreground">{subtotal.toFixed(2)} {poCurrency}</strong></span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={saving}>{t("common.cancel")}</Button>
            <Button variant="outline" onClick={() => submitPo("draft")} disabled={saving}>{t("po.create_draft")}</Button>
            <Button onClick={() => submitPo("ordered")} disabled={saving}>{t("po.confirm_order")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
