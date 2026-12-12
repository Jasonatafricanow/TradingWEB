"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch } from "@/lib/client-api";
import { formatMoney } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import {
  ArrowLeft,
  ArrowsClockwise,
  ArrowsLeftRight,
  Clock,
  Desktop,
  ListChecks,
  SignOut,
  Storefront,
} from "@phosphor-icons/react";

interface StoreOption {
  id: string;
  name: string;
}

interface ShiftRow {
  id: string;
  store_id: string;
  store_name: string | null;
  status: string;
  opening_float: string;
  expected_cash: string | null;
  counted_cash: string | null;
  difference_cash: string | null;
  cash_in: string | number;
  cash_out: string | number;
  opened_by_name: string | null;
  closed_by_name: string | null;
  opened_at: string;
  closed_at: string | null;
}

interface ExchangeRow {
  id: string;
  store_name: string | null;
  original_order_id: string;
  original_order_no: string | null;
  replacement_order_id: string;
  replacement_order_no: string | null;
  refund_amount: string;
  new_order_amount: string;
  difference_amount: string;
  operator_name: string | null;
  created_at: string;
}

interface SessionRow {
  id: string;
  store_name: string | null;
  staff_id: string;
  staff_name: string | null;
  staff_role: string | null;
  device_id: string;
  permissions: unknown;
  expires_at: string;
  created_at: string;
}

interface OutboxRow {
  id: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  store_name: string | null;
  status: string;
  attempts: number;
  processed_at: string | null;
  created_at: string;
}

interface OpsPayload {
  shifts: ShiftRow[];
  exchanges: ExchangeRow[];
  sessions: SessionRow[];
  outbox: OutboxRow[];
  outboxCounts: { pending: number; failed: number; processed: number };
}

export default function AdminPosOperationsPage() {
  const { t, locale } = useI18n();
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [storeId, setStoreId] = useState("__all__");
  const [data, setData] = useState<OpsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const fmtTime = (iso: string | null | undefined) => {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(locale === "zh" ? "zh-CN" : locale === "pt" ? "pt-BR" : "en-US", { hour12: false });
  };

  useEffect(() => {
    apiFetch("/api/admin/stores")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (Array.isArray(j?.data)) setStores(j.data);
      })
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = storeId !== "__all__" ? `?store_id=${encodeURIComponent(storeId)}` : "";
      const res = await apiFetch(`/api/admin/pos/web-operations${qs}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || t("pos.load_failed"));
      setData(json.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("pos.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [storeId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevokeSession = async (id: string) => {
    setRevokingId(id);
    try {
      const res = await apiFetch(`/api/admin/pos/web-operations/sessions/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || t("pos.ops_revoke_failed"));
      toast.success(t("pos.ops_session_revoked"));
      void load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("pos.ops_revoke_failed"));
    } finally {
      setRevokingId(null);
    }
  };

  const openShiftsCount = (data?.shifts || []).filter((s) => s.status === "open").length;
  const pendingFailedOutbox = (data?.outboxCounts.pending || 0) + (data?.outboxCounts.failed || 0);

  return (
    <div className="p-6 lg:p-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/admin/pos" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline mb-2">
            <ArrowLeft className="h-3.5 w-3.5" /> {t("pos.ops_back")}
          </Link>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Storefront className="h-6 w-6" /> {t("pos.ops_title")}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{t("pos.ops_subtitle")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={storeId} onValueChange={setStoreId}>
            <SelectTrigger className="w-48 h-9">
              <SelectValue placeholder={t("pos.ops_all_stores")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t("pos.ops_all_stores")}</SelectItem>
              {stores.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <ArrowsClockwise className={`h-4 w-4 mr-1 ${loading ? "animate-spin" : ""}`} /> {t("admin.refresh")}
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-muted-foreground">{t("pos.ops_kpi_open_shifts")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{openShiftsCount}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-muted-foreground">{t("pos.ops_kpi_exchanges")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{data?.exchanges.length ?? 0}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-muted-foreground">{t("pos.ops_kpi_sessions")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600">{data?.sessions.length ?? 0}</div>
          </CardContent>
        </Card>
        <Card className={pendingFailedOutbox > 0 ? "border-amber-300" : ""}>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-muted-foreground">{t("pos.ops_kpi_outbox")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className={`text-2xl font-bold ${pendingFailedOutbox > 0 ? "text-amber-600" : ""}`}>
              {data?.outboxCounts.pending ?? 0} / {data?.outboxCounts.failed ?? 0}
            </div>
          </CardContent>
        </Card>
      </div>

      {loading && !data ? (
        <Skeleton className="h-72 w-full rounded-lg" />
      ) : (
        <Tabs defaultValue="shifts">
          <TabsList className="mb-4">
            <TabsTrigger value="shifts" className="gap-1.5">
              <Clock className="h-4 w-4" /> {t("pos.ops_tab_shifts")} ({data?.shifts.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="exchanges" className="gap-1.5">
              <ArrowsLeftRight className="h-4 w-4" /> {t("pos.ops_tab_exchanges")} ({data?.exchanges.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="sessions" className="gap-1.5">
              <Desktop className="h-4 w-4" /> {t("pos.ops_tab_sessions")} ({data?.sessions.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="outbox" className="gap-1.5">
              <ListChecks className="h-4 w-4" /> {t("pos.ops_tab_outbox")} ({data?.outbox.length ?? 0})
            </TabsTrigger>
          </TabsList>

          {/* Shifts */}
          <TabsContent value="shifts">
            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pos.ops_col_store")}</TableHead>
                      <TableHead>{t("pos.ops_col_operator")}</TableHead>
                      <TableHead>{t("pos.ops_col_status")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_float")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_cash_io")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_expected")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_variance")}</TableHead>
                      <TableHead>{t("pos.ops_col_time")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.shifts.length ? (
                      <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">{t("pos.ops_empty")}</TableCell></TableRow>
                    ) : data.shifts.map((sh) => {
                      const diff = sh.difference_cash !== null ? Number(sh.difference_cash) : null;
                      return (
                        <TableRow key={sh.id}>
                          <TableCell className="font-medium">{sh.store_name || sh.store_id.slice(0, 8)}</TableCell>
                          <TableCell className="text-xs">
                            <div>{sh.opened_by_name || "—"}</div>
                            {sh.closed_by_name && <div className="text-muted-foreground">→ {sh.closed_by_name}</div>}
                          </TableCell>
                          <TableCell>
                            <Badge variant={sh.status === "open" ? "default" : "secondary"}>{sh.status}</Badge>
                          </TableCell>
                          <TableCell className="text-right font-mono">{formatMoney(sh.opening_float)}</TableCell>
                          <TableCell className="text-right font-mono text-xs">
                            +{formatMoney(sh.cash_in)} / -{formatMoney(sh.cash_out)}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs">
                            {sh.expected_cash !== null ? formatMoney(sh.expected_cash) : "—"} / {sh.counted_cash !== null ? formatMoney(sh.counted_cash) : "—"}
                          </TableCell>
                          <TableCell className={`text-right font-mono font-medium ${diff !== null && diff !== 0 ? (diff < 0 ? "text-red-600" : "text-emerald-700") : ""}`}>
                            {diff !== null ? formatMoney(diff) : "—"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            <div>{fmtTime(sh.opened_at)}</div>
                            {sh.closed_at && <div>{fmtTime(sh.closed_at)}</div>}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Exchanges */}
          <TabsContent value="exchanges">
            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pos.ops_col_store")}</TableHead>
                      <TableHead>{t("pos.ops_col_original")}</TableHead>
                      <TableHead>{t("pos.ops_col_replacement")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_refund")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_new_amt")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_diff")}</TableHead>
                      <TableHead>{t("pos.ops_col_operator")}</TableHead>
                      <TableHead>{t("pos.ops_col_time")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.exchanges.length ? (
                      <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">{t("pos.ops_empty")}</TableCell></TableRow>
                    ) : data.exchanges.map((ex) => (
                      <TableRow key={ex.id}>
                        <TableCell className="font-medium">{ex.store_name || "—"}</TableCell>
                        <TableCell>
                          <Link href={`/admin/orders/${ex.original_order_id}`} className="font-mono text-xs text-blue-600 hover:underline">
                            {ex.original_order_no || ex.original_order_id.slice(0, 8)}
                          </Link>
                        </TableCell>
                        <TableCell>
                          <Link href={`/admin/orders/${ex.replacement_order_id}`} className="font-mono text-xs text-blue-600 hover:underline">
                            {ex.replacement_order_no || ex.replacement_order_id.slice(0, 8)}
                          </Link>
                        </TableCell>
                        <TableCell className="text-right font-mono">{formatMoney(ex.refund_amount)}</TableCell>
                        <TableCell className="text-right font-mono">{formatMoney(ex.new_order_amount)}</TableCell>
                        <TableCell className="text-right font-mono font-medium">{formatMoney(ex.difference_amount)}</TableCell>
                        <TableCell className="text-xs">{ex.operator_name || "—"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtTime(ex.created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Active Sessions */}
          <TabsContent value="sessions">
            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pos.ops_col_store")}</TableHead>
                      <TableHead>{t("pos.ops_col_operator")}</TableHead>
                      <TableHead>{t("pos.ops_col_device")}</TableHead>
                      <TableHead>{t("pos.ops_col_expires")}</TableHead>
                      <TableHead className="text-right">{t("shipping.col_actions")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.sessions.length ? (
                      <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">{t("pos.ops_empty")}</TableCell></TableRow>
                    ) : data.sessions.map((s) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium">{s.store_name || "—"}</TableCell>
                        <TableCell>
                          <div className="font-medium text-sm">{s.staff_name || s.staff_id.slice(0, 8)}</div>
                          {s.staff_role && <Badge variant="outline" className="text-[10px]">{s.staff_role}</Badge>}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{s.device_id}</TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtTime(s.expires_at)}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={revokingId === s.id}
                            onClick={() => void handleRevokeSession(s.id)}
                          >
                            <SignOut className="h-3.5 w-3.5 mr-1" /> {t("pos.ops_revoke_session")}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Audit Outbox */}
          <TabsContent value="outbox">
            <Card>
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pos.ops_col_event")}</TableHead>
                      <TableHead>{t("pos.ops_col_entity")}</TableHead>
                      <TableHead>{t("pos.ops_col_store")}</TableHead>
                      <TableHead>{t("pos.ops_col_status")}</TableHead>
                      <TableHead className="text-right">{t("pos.ops_col_attempts")}</TableHead>
                      <TableHead>{t("pos.ops_col_time")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data?.outbox.length ? (
                      <TableRow><TableCell colSpan={6} className="text-center py-8 text-muted-foreground">{t("pos.ops_empty")}</TableCell></TableRow>
                    ) : data.outbox.map((ev) => (
                      <TableRow key={ev.id}>
                        <TableCell className="font-mono text-xs font-medium">{ev.event_type}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {ev.entity_type}:{ev.entity_id.slice(0, 8)}
                        </TableCell>
                        <TableCell className="text-xs">{ev.store_name || "—"}</TableCell>
                        <TableCell>
                          <Badge
                            variant={ev.status === "processed" ? "secondary" : ev.status === "failed" ? "destructive" : "outline"}
                          >
                            {ev.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">{ev.attempts}</TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">{fmtTime(ev.created_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
