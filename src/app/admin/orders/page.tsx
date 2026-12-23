"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { PageHeader, DataTable, FilterBar, type ColumnDef } from "../_components";
import { CatalogSkuPicker, type CatalogSkuOption } from "../_components/CatalogSkuPicker";
import { CURRENCIES } from "@/config/currency";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiFetch } from "@/lib/client-api";
import { getErrorMessage } from "@/lib/error-message";
import { formatMoney } from "@/lib/format";
import { Card, CardContent } from "@/components/ui/card";
import { DownloadSimple, Plus, Trash } from "@phosphor-icons/react";
import { toast } from "sonner";

interface OrderStatsSummary {
  total: number;
  pending: number;
  todayOrders: number;
  todayRevenue: number;
  monthOrders: number;
  monthRevenue: number;
}

interface ManualOrderLine {
  product_id: string;
  variant_id: string | null;
  product_title: string;
  sku: string | null;
  quantity: number;
  unit_price: string;
}

// ── Types ──
interface OrderItem {
  id: string; product_title: string; product_title_en: string;
  quantity: number; unit_price: string; subtotal: string;
  duration: string | null; delivery_method: string | null;
}
interface Order {
  id: string; order_no: string; buyer_email: string | null;
  total_amount: string; currency?: string | null; status: string; created_at: string;
  buyer_name: string | null; buyer_phone: string | null;
  buyer_address: string | null; payment_method: string | null;
  paid_at: string | null; completed_at: string | null;
  notes: string | null; items: OrderItem[];
}

function formatOrderCurrency(amount: string, currency?: string | null): string {
  const code = (currency || "USD").toUpperCase();
  return code === "USD" ? `$${amount}` : `${code} ${amount}`;
}

const STATUS_MAP: Record<string, string> = {
  pending: "Pending", paid: "Paid", processing: "Processing",
  completed: "Completed", cancelled: "Cancelled", refunded: "Refunded",
  delivering: "Delivering", delivered: "Delivered", delivery_failed: "Delivery Failed",
};
const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-700", paid: "bg-blue-100 text-blue-700",
  processing: "bg-indigo-100 text-indigo-700", completed: "bg-green-100 text-green-700",
  cancelled: "bg-red-100 text-red-700", refunded: "bg-gray-100 text-gray-700",
  delivering: "bg-orange-100 text-orange-700", delivered: "bg-green-100 text-green-700",
  delivery_failed: "bg-red-100 text-red-700",
};

// P1-01 Saved Views:与后端 ORDER_VIEWS 的 key 一一对应
const ORDER_VIEW_TABS: { key: string; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "unpaid", label: "待付款" },
  { key: "paid_unfulfilled", label: "已付款未履约" },
  { key: "to_ship", label: "待发货" },
  { key: "today_delivery", label: "今日配送" },
  { key: "delivering", label: "派送中" },
  { key: "delivered", label: "已送达" },
  { key: "delivery_failed", label: "配送失败" },
  { key: "processing", label: "处理中" },
  { key: "refunding", label: "退款中" },
  { key: "offline_pending", label: "线下待确认" },
  { key: "pos", label: "POS 订单" },
];

const orderColumns: ColumnDef<Order>[] = [
  { header: "Order #", accessor: (r) => <span className="font-mono text-xs font-medium">{r.order_no}</span> },
  { header: "Buyer", accessor: (r) => <span className="text-xs">{r.buyer_email || r.buyer_name || "—"}</span> },
  { header: "Amount", accessor: (r) => <span className="font-mono text-sm font-medium">{formatOrderCurrency(r.total_amount, r.currency)}</span> },
  {
    header: "Status", accessor: (r) => (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[r.status] || "bg-gray-100 text-gray-700"}`}>
        {STATUS_MAP[r.status] || r.status}
      </span>
    ),
  },
  {
    header: "Date", accessor: (r) => (
      <span className="text-xs text-gray-400">{new Date(r.created_at).toLocaleDateString()}</span>
    ),
  },
];

export default function AdminOrdersPage() {
  const router = useRouter();
  const { t } = useI18n();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [stats, setStats] = useState<OrderStatsSummary | null>(null);
  const [exporting, setExporting] = useState(false);
  const [view, setView] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const v = new URLSearchParams(window.location.search).get("view");
    return v && ORDER_VIEW_TABS.some((tab) => tab.key === v) ? v : "all";
  });
  const [viewCounts, setViewCounts] = useState<Record<string, number>>({});
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 20;

  // Manual order creation dialog state
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [manualBuyerName, setManualBuyerName] = useState("");
  const [manualBuyerEmail, setManualBuyerEmail] = useState("");
  const [manualBuyerPhone, setManualBuyerPhone] = useState("");
  const [manualCurrency, setManualCurrency] = useState("USD");
  const [manualStatus, setManualStatus] = useState<"pending" | "paid">("pending");
  const [manualPaymentMethod, setManualPaymentMethod] = useState("offline_bank");
  const [manualShippingCost, setManualShippingCost] = useState("0");
  const [manualNotes, setManualNotes] = useState("");
  const [manualLines, setManualLines] = useState<ManualOrderLine[]>([]);

  const handleAddManualSku = (sku: CatalogSkuOption) => {
    setManualLines((prev) => {
      const idx = prev.findIndex((l) => l.product_id === sku.product_id && l.variant_id === sku.variant_id);
      if (idx >= 0) {
        return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [
        ...prev,
        {
          product_id: sku.product_id,
          variant_id: sku.variant_id,
          product_title: sku.variant_title ? `${sku.product_title} (${sku.variant_title})` : sku.product_title,
          sku: sku.sku,
          quantity: 1,
          unit_price: Number(sku.price || 0).toFixed(2),
        },
      ];
    });
  };

  const manualComputedTotal = (
    manualLines.reduce((sum, l) => sum + Math.max(0, Number(l.unit_price || 0)) * Math.max(1, l.quantity), 0)
    + Math.max(0, Number(manualShippingCost || 0))
  ).toFixed(2);

  const handleCreateManualOrder = async () => {
    if (manualLines.length === 0) {
      toast.error(t("orders.manual_items_required"));
      return;
    }
    setCreating(true);
    try {
      const res = await apiFetch("/api/admin/orders", {
        method: "POST",
        body: JSON.stringify({
          buyer_name: manualBuyerName.trim() || undefined,
          buyer_email: manualBuyerEmail.trim() || undefined,
          buyer_phone: manualBuyerPhone.trim() || undefined,
          currency: manualCurrency,
          status: manualStatus,
          payment_status: manualStatus === "paid" ? "paid" : "unpaid",
          payment_method: manualPaymentMethod || undefined,
          shipping_cost: manualShippingCost || "0",
          notes: manualNotes.trim() || undefined,
          items: manualLines.map((l) => ({
            product_id: l.product_id,
            variant_id: l.variant_id,
            product_title: l.product_title,
            sku: l.sku,
            quantity: l.quantity,
            unit_price: Number(l.unit_price || 0),
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(getErrorMessage(json.error, t("orders.manual_create_failed")));
      }
      toast.success(t("orders.manual_created"));
      setCreateOpen(false);
      setManualBuyerName("");
      setManualBuyerEmail("");
      setManualBuyerPhone("");
      setManualShippingCost("0");
      setManualNotes("");
      setManualLines([]);
      void fetchOrders();
      void fetchViewCounts();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("orders.manual_create_failed"));
    } finally {
      setCreating(false);
    }
  };

  const changeView = (v: string) => {
    setView(v);
    setPage(1);
    const url = new URL(window.location.href);
    if (v === "all") url.searchParams.delete("view");
    else url.searchParams.set("view", v);
    window.history.replaceState(null, "", url.toString());
  };

  const fetchViewCounts = useCallback(async () => {
    try {
      const [vcRes, statsRes] = await Promise.all([
        apiFetch("/api/admin/orders?view_counts=1"),
        apiFetch("/api/admin/orders/stats").catch(() => null),
      ]);
      const json = await vcRes.json().catch(() => ({}));
      if (vcRes.ok && json.data) setViewCounts(json.data);
      if (statsRes?.ok) {
        const sJson = await statsRes.json().catch(() => ({}));
        if (sJson?.data) setStats(sJson.data);
      }
    } catch (err) {
      console.warn("[admin/orders] view counts load failed:", err);
    }
  }, []);

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (view !== "all") params.set("view", view);
      if (dateFrom) params.set("date_from", dateFrom);
      if (dateTo) params.set("date_to", dateTo);
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      const res = await apiFetch(`/api/admin/orders?${params}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || "Failed to load orders");
      }
      setOrders(json.data || []);
      setTotal(json.total || json.data?.length || 0);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load orders");
    } finally { setLoading(false); }
  }, [search, statusFilter, view, dateFrom, dateTo, page]);

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (view !== "all") params.set("view", view);
      if (dateFrom) params.set("date_from", dateFrom);
      if (dateTo) params.set("date_to", dateTo);
      const res = await apiFetch(`/api/admin/orders/export?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `orders-${dateFrom || "all"}${dateTo ? `-to-${dateTo}` : ""}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      toast.error(t("orders.export_failed"));
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => { fetchOrders(); }, [fetchOrders]);
  useEffect(() => { fetchViewCounts(); }, [fetchViewCounts]);

  return (
    <>
      <PageHeader
        title={t("admin.orders")}
        description="Track and manage customer orders"
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={exporting} onClick={() => void handleExportCsv()}>
              <DownloadSimple className="h-4 w-4 mr-1" />
              {t("orders.export_csv")}
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4 mr-1" />
              {t("orders.create_manual_btn")}
            </Button>
          </div>
        }
      />

      {stats && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("orders.stats_total")}</div>
              <div className="mt-1 text-2xl font-bold">{stats.total}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("orders.stats_pending")}</div>
              <div className="mt-1 text-2xl font-bold text-amber-600">{stats.pending}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("orders.stats_today")}</div>
              <div className="mt-1 text-lg font-bold">
                {stats.todayOrders} · <span className="font-mono text-emerald-700">${formatMoney(stats.todayRevenue)}</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("orders.stats_month")}</div>
              <div className="mt-1 text-lg font-bold">
                {stats.monthOrders} · <span className="font-mono text-blue-700">${formatMoney(stats.monthRevenue)}</span>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Saved Views */}
      <div className="mb-4 flex flex-wrap gap-1 border-b border-gray-200">
        {ORDER_VIEW_TABS.map((tab) => {
          const active = view === tab.key;
          const count = viewCounts[tab.key];
          return (
            <button
              key={tab.key}
              onClick={() => changeView(tab.key)}
              className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                active
                  ? "border-blue-600 text-blue-700"
                  : "border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300"
              }`}
            >
              {tab.label}
              {typeof count === "number" && (
                <span className={`ml-1.5 rounded-full px-1.5 py-0.5 text-xs ${active ? "bg-blue-50 text-blue-700" : "bg-gray-100 text-gray-500"}`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <FilterBar
        searchValue={search}
        onSearchChange={(v) => { setSearch(v); setPage(1); }}
        searchPlaceholder="Search orders..."
        filters={[
          {
            key: "status", label: "Status", value: statusFilter,
            options: [
              { label: "All Statuses", value: "all" },
              ...Object.entries(STATUS_MAP).map(([k, v]) => ({ label: v, value: k })),
            ],
            onChange: (v) => { setStatusFilter(v); setPage(1); },
          },
        ]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label={t("orders.date_from")}
              value={dateFrom}
              onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
              className="h-9 w-36 text-xs"
            />
            <span className="text-xs text-muted-foreground">–</span>
            <Input
              type="date"
              aria-label={t("orders.date_to")}
              value={dateTo}
              onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
              className="h-9 w-36 text-xs"
            />
            {(dateFrom || dateTo) && (
              <Button variant="ghost" size="sm" onClick={() => { setDateFrom(""); setDateTo(""); setPage(1); }}>
                {t("orders.clear_dates")}
              </Button>
            )}
          </div>
        }
      />

      <DataTable
        data={orders}
        columns={orderColumns}
        keyExtractor={(r) => r.id}
        loading={loading}
        pagination={{ page, pageSize, total, onPageChange: setPage }}
        onRowClick={(r) => router.push(`/admin/orders/${r.id}`)}
      />

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("orders.create_manual_title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <Label>{t("orders.manual_buyer_name")}</Label>
                <Input value={manualBuyerName} onChange={(e) => setManualBuyerName(e.target.value)} />
              </div>
              <div>
                <Label>{t("orders.manual_buyer_email")}</Label>
                <Input type="email" value={manualBuyerEmail} onChange={(e) => setManualBuyerEmail(e.target.value)} />
              </div>
              <div>
                <Label>{t("orders.manual_buyer_phone")}</Label>
                <Input value={manualBuyerPhone} onChange={(e) => setManualBuyerPhone(e.target.value)} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <Label>{t("orders.manual_currency")}</Label>
                <Select value={manualCurrency} onValueChange={setManualCurrency}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CURRENCIES.map((c) => (
                      <SelectItem key={c.code} value={c.code}>{c.code}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("orders.manual_status")}</Label>
                <Select value={manualStatus} onValueChange={(v) => setManualStatus(v as "pending" | "paid")}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">{t("orders.manual_status_pending")}</SelectItem>
                    <SelectItem value="paid">{t("orders.manual_status_paid")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("orders.manual_payment_method")}</Label>
                <Input value={manualPaymentMethod} onChange={(e) => setManualPaymentMethod(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t("orders.manual_add_sku")}</Label>
              <CatalogSkuPicker onSelect={handleAddManualSku} />
              {manualLines.length > 0 && (
                <div className="space-y-2 rounded-lg border p-3">
                  {manualLines.map((line, idx) => (
                    <div key={`${line.product_id}-${line.variant_id || "base"}`} className="flex flex-wrap items-center gap-2 text-sm">
                      <div className="flex-1 min-w-[160px] truncate font-medium">{line.product_title}</div>
                      <Input
                        type="number"
                        min={1}
                        className="w-20"
                        value={line.quantity}
                        aria-label={t("orders.manual_qty")}
                        onChange={(e) => {
                          const qty = Math.max(1, Math.trunc(Number(e.target.value) || 1));
                          setManualLines((prev) => prev.map((l, i) => (i === idx ? { ...l, quantity: qty } : l)));
                        }}
                      />
                      <Input
                        type="number"
                        step="0.01"
                        min={0}
                        className="w-28"
                        value={line.unit_price}
                        aria-label={t("orders.manual_unit_price")}
                        onChange={(e) =>
                          setManualLines((prev) => prev.map((l, i) => (i === idx ? { ...l, unit_price: e.target.value } : l)))
                        }
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={t("orders.manual_remove_item")}
                        onClick={() => setManualLines((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash className="h-4 w-4 text-red-500" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label>{t("orders.manual_shipping_cost")}</Label>
                <Input type="number" step="0.01" min={0} value={manualShippingCost} onChange={(e) => setManualShippingCost(e.target.value)} />
              </div>
              <div className="flex flex-col justify-end text-right">
                <span className="text-xs text-muted-foreground">{t("orders.manual_total")}</span>
                <span className="text-lg font-bold font-mono">{manualCurrency} {manualComputedTotal}</span>
              </div>
            </div>

            <div>
              <Label>{t("orders.manual_notes")}</Label>
              <Textarea rows={2} value={manualNotes} onChange={(e) => setManualNotes(e.target.value)} />
            </div>

            <Button className="w-full" disabled={creating} onClick={() => void handleCreateManualOrder()}>
              {t("orders.manual_submit")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
