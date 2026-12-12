"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/client-api";
import { escapeCsvField } from "@/lib/csv";
import { useI18n } from "@/contexts/i18n-context";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { PageHeader } from "../../_components";
import { ArrowLeft, Download, Printer } from "@phosphor-icons/react";
import type { PosRangeReport } from "@/services/admin/pos-report-service";

interface StoreOption { id: string; name: string; status: string }

interface DailyReport {
  store: { id: string; name: string } | null;
  date: string;
  order_count: number;
  gross_amount?: number;
  refunded_amount?: number;
  total_amount: number;
  currency?: string;
  by_payment_method: { method: string; count: number; amount: number }[];
  orders: {
    order_no: string;
    created_at: string;
    total_amount: number;
    discount_amount: number;
    payment_method: string | null;
    buyer_phone: string | null;
  }[];
}

const PAYMENT_LABELS: Record<string, string> = { cash: "现金", card: "刷卡", transfer: "转账" };

function formatPosAmount(amount: string | number, currency?: string) {
  const code = (currency || "USD").toUpperCase();
  const num = Number(amount || 0).toFixed(2);
  return code === "USD" ? `$${num}` : `${code} ${num}`;
}

function dateOffsetStr(daysAgo: number) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PosReportPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<"range" | "daily">("range");
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [storeId, setStoreId] = useState("");
  const [date, setDate] = useState(dateOffsetStr(0));
  const [dateFrom, setDateFrom] = useState(dateOffsetStr(6));
  const [dateTo, setDateTo] = useState(dateOffsetStr(0));
  const [sourceFilter, setSourceFilter] = useState<"all" | "pos" | "web">("pos");

  const [report, setReport] = useState<DailyReport | null>(null);
  const [rangeReport, setRangeReport] = useState<PosRangeReport | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch("/api/admin/stores")
      .then((r) => r.json())
      .then((j) => {
        const active = (j.data || []).filter((s: StoreOption) => s.status === "active");
        setStores(active);
        const saved = localStorage.getItem("pos_store_id");
        if (saved && active.some((s: StoreOption) => s.id === saved)) setStoreId(saved);
        else if (active.length === 1) setStoreId(active[0].id);
      })
      .catch(() => toast.error("门店列表加载失败"));
  }, []);

  const loadDailyReport = useCallback(async () => {
    if (!storeId || !date) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/api/admin/pos/daily-report?store_id=${encodeURIComponent(storeId)}&date=${encodeURIComponent(date)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error?.message || json.error || "加载失败");
      setReport(json.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [storeId, date]);

  const loadRangeReport = useCallback(async () => {
    if (!storeId || !dateFrom || !dateTo) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        store_id: storeId,
        date_from: dateFrom,
        date_to: dateTo,
      });
      if (sourceFilter !== "all") params.set("source", sourceFilter);
      const res = await apiFetch(`/api/admin/pos/web-reports?${params.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error?.message || json.error || t("pos.load_failed"));
      setRangeReport(json.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("pos.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [storeId, dateFrom, dateTo, sourceFilter, t]);

  useEffect(() => {
    if (tab === "daily") void loadDailyReport();
    else void loadRangeReport();
  }, [tab, loadDailyReport, loadRangeReport]);

  const exportRangeCsv = () => {
    if (!rangeReport) return;
    const rows: string[][] = [
      ["Date", "Orders", "Gross", "Refunded", "Net", "Currency"],
      ...rangeReport.daily.map((d) => [
        d.date,
        String(d.order_count),
        d.gross_amount,
        d.refunded_amount,
        d.net_amount,
        rangeReport.currency,
      ]),
    ];
    const csv = rows.map((row) => row.map(escapeCsvField).join(",")).join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pos-report-${rangeReport.date_from}-to-${rangeReport.date_to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <style>{`@media print { body * { visibility: hidden; } #pos-daily-report, #pos-daily-report * { visibility: visible; } #pos-daily-report { position: absolute; left: 0; top: 0; width: 100%; } }`}</style>
      <PageHeader
        title="POS 日结"
        description="按门店按日的销售汇总,供班末对账"
        actions={
          <div className="flex items-center gap-2">
            <Link href="/admin/pos">
              <Button variant="outline" size="sm"><ArrowLeft className="h-4 w-4 mr-1" /> 返回收银</Button>
            </Link>
            {tab === "range" ? (
              <Button variant="outline" size="sm" onClick={exportRangeCsv} disabled={!rangeReport}>
                <Download className="h-4 w-4 mr-1" /> {t("pos.report_export_csv")}
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={() => window.print()} disabled={!report}>
                <Printer className="h-4 w-4 mr-1" /> 打印
              </Button>
            )}
          </div>
        }
      />

      <Tabs value={tab} onValueChange={(v) => setTab(v as "range" | "daily")} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="range">{t("pos.report_tab_range")}</TabsTrigger>
            <TabsTrigger value="daily">{t("pos.report_tab_daily")}</TabsTrigger>
          </TabsList>

          <div className="flex flex-wrap gap-2">
            <Select value={storeId || "__none__"} onValueChange={(v) => setStoreId(v === "__none__" ? "" : v)}>
              <SelectTrigger className="w-44"><SelectValue placeholder="选择门店" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">选择门店</SelectItem>
                {stores.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {tab === "range" ? (
              <>
                <Input type="date" className="w-36" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
                <Input type="date" className="w-36" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
                <Select value={sourceFilter} onValueChange={(v) => setSourceFilter(v as "all" | "pos" | "web")}>
                  <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("pos.report_source_all")}</SelectItem>
                    <SelectItem value="pos">{t("pos.report_source_pos")}</SelectItem>
                    <SelectItem value="web">{t("pos.report_source_web")}</SelectItem>
                  </SelectContent>
                </Select>
              </>
            ) : (
              <Input type="date" className="w-40" value={date} onChange={(e) => setDate(e.target.value)} />
            )}
          </div>
        </div>

        {loading && <p className="text-sm text-gray-400">加载中...</p>}
        {!loading && !storeId && <p className="text-sm text-gray-400">请先选择门店</p>}

        <TabsContent value="range" className="space-y-4">
          {!loading && rangeReport && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-xs text-muted-foreground">{t("pos.report_orders_count")}</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold">{rangeReport.order_count}</p></CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-xs text-muted-foreground">{t("pos.report_gross")}</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold font-mono">{formatPosAmount(rangeReport.gross, rangeReport.currency)}</p></CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-xs text-muted-foreground">{t("pos.report_refunded")}</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold font-mono text-red-600">{formatPosAmount(rangeReport.refunded, rangeReport.currency)}</p></CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-xs text-muted-foreground">{t("pos.report_net")}</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold font-mono text-emerald-700">{formatPosAmount(rangeReport.net, rangeReport.currency)}</p></CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-xs text-muted-foreground">{t("pos.report_aov")}</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold font-mono">{formatPosAmount(rangeReport.aov, rangeReport.currency)}</p></CardContent>
                </Card>
              </div>

              {rangeReport.by_currency.length > 1 && (
                <Card>
                  <CardHeader><CardTitle className="text-base">{t("pos.report_by_currency")}</CardTitle></CardHeader>
                  <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                    {rangeReport.by_currency.map((c) => (
                      <div key={c.currency} className="rounded border p-3 space-y-1">
                        <div className="font-semibold">{c.currency} ({c.order_count})</div>
                        <div className="text-xs text-muted-foreground font-mono">
                          {t("pos.report_net")}: {formatPosAmount(c.net, c.currency)}
                        </div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card>
                  <CardHeader><CardTitle className="text-base">{t("pos.report_by_payment")}</CardTitle></CardHeader>
                  <CardContent>
                    {rangeReport.by_payment_method.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("pos.report_empty")}</p>
                    ) : (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-muted-foreground text-left">
                            <th className="py-1.5">{t("pos.report_col_name")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_gross")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_refunded")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_net")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rangeReport.by_payment_method.map((m) => (
                            <tr key={m.method} className="border-b last:border-0">
                              <td className="py-1.5">{PAYMENT_LABELS[m.method] || m.label || m.method}</td>
                              <td className="py-1.5 text-right font-mono">{formatPosAmount(m.gross_amount, rangeReport.currency)}</td>
                              <td className="py-1.5 text-right font-mono text-red-600">{formatPosAmount(m.refunded_amount, rangeReport.currency)}</td>
                              <td className="py-1.5 text-right font-mono font-medium">{formatPosAmount(m.net_amount, rangeReport.currency)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader><CardTitle className="text-base">{t("pos.report_by_staff")}</CardTitle></CardHeader>
                  <CardContent>
                    {rangeReport.by_staff.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("pos.report_empty")}</p>
                    ) : (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-muted-foreground text-left">
                            <th className="py-1.5">{t("pos.report_col_name")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_orders_count")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_net")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rangeReport.by_staff.map((s) => (
                            <tr key={s.staff_id || s.name} className="border-b last:border-0">
                              <td className="py-1.5">{s.name}</td>
                              <td className="py-1.5 text-right">{s.order_count}</td>
                              <td className="py-1.5 text-right font-mono font-medium">{formatPosAmount(s.net_amount, rangeReport.currency)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </CardContent>
                </Card>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card>
                  <CardHeader><CardTitle className="text-base">{t("pos.report_top_items")}</CardTitle></CardHeader>
                  <CardContent>
                    {rangeReport.top_items.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("pos.report_empty")}</p>
                    ) : (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-muted-foreground text-left">
                            <th className="py-1.5">{t("pos.report_col_name")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_col_qty")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_gross")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rangeReport.top_items.map((item) => (
                            <tr key={item.name} className="border-b last:border-0">
                              <td className="py-1.5 truncate max-w-[220px]">{item.name}</td>
                              <td className="py-1.5 text-right">{item.quantity}</td>
                              <td className="py-1.5 text-right font-mono">{formatPosAmount(item.gross_amount, rangeReport.currency)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader><CardTitle className="text-base">{t("pos.report_daily_breakdown")}</CardTitle></CardHeader>
                  <CardContent>
                    {rangeReport.daily.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("pos.report_empty")}</p>
                    ) : (
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b text-muted-foreground text-left">
                            <th className="py-1.5">{t("pos.report_col_date")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_orders_count")}</th>
                            <th className="py-1.5 text-right">{t("pos.report_net")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rangeReport.daily.map((d) => (
                            <tr key={d.date} className="border-b last:border-0">
                              <td className="py-1.5 font-mono text-xs">{d.date}</td>
                              <td className="py-1.5 text-right">{d.order_count}</td>
                              <td className="py-1.5 text-right font-mono">{formatPosAmount(d.net_amount, rangeReport.currency)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="daily">
          {!loading && report && (
            <div id="pos-daily-report" className="space-y-4">
              <div className="hidden print:block text-center mb-2">
                <p className="font-bold">{report.store?.name} · POS 日结 · {report.date}</p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-sm text-gray-500">销售单数</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold">{report.order_count}</p></CardContent>
                </Card>
                <Card>
                  <CardHeader className="pb-1"><CardTitle className="text-sm text-gray-500">销售总额</CardTitle></CardHeader>
                  <CardContent><p className="text-2xl font-bold">{formatPosAmount(report.total_amount, report.currency)}</p></CardContent>
                </Card>
                {report.by_payment_method.map((m) => (
                  <Card key={m.method}>
                    <CardHeader className="pb-1">
                      <CardTitle className="text-sm text-gray-500">{PAYMENT_LABELS[m.method] || m.method}({m.count} 单)</CardTitle>
                    </CardHeader>
                    <CardContent><p className="text-2xl font-bold">{formatPosAmount(m.amount, report.currency)}</p></CardContent>
                  </Card>
                ))}
              </div>

              <Card>
                <CardHeader><CardTitle className="text-base">交易明细 ({report.orders.length})</CardTitle></CardHeader>
                <CardContent>
                  {report.orders.length === 0 && <p className="text-sm text-gray-400 py-3">当日无 POS 交易</p>}
                  {report.orders.length > 0 && (
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b text-gray-500 text-left">
                          <th className="py-2">单号</th>
                          <th className="py-2">时间</th>
                          <th className="py-2">收款方式</th>
                          <th className="py-2">客户</th>
                          <th className="py-2 text-right">折扣</th>
                          <th className="py-2 text-right">金额</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.orders.map((o) => (
                          <tr key={o.order_no} className="border-b last:border-0">
                            <td className="py-2 font-mono text-xs">{o.order_no}</td>
                            <td className="py-2 text-xs text-gray-500">
                              {new Date(o.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                            </td>
                            <td className="py-2">{PAYMENT_LABELS[o.payment_method || ""] || o.payment_method || "—"}</td>
                            <td className="py-2 text-xs text-gray-500">{o.buyer_phone || "—"}</td>
                            <td className="py-2 text-right text-gray-500">
                              {o.discount_amount > 0 ? `-${formatPosAmount(o.discount_amount, report.currency)}` : "—"}
                            </td>
                            <td className="py-2 text-right font-mono">{formatPosAmount(o.total_amount, report.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
