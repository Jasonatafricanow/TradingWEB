"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { apiFetch } from "@/lib/client-api";
import { extractApiErrorMessage } from "../products/product-editor-state";
import { PageHeader } from "../_components";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { ArrowsClockwise, CheckCircle, ClipboardText } from "@phosphor-icons/react";

interface StaffOption {
  id: string;
  name: string;
  email: string;
  role: string;
}

interface AdminTaskRow {
  id: string;
  task_type: "missing_info" | "low_stock" | "overdue_po" | "receipt_variance" | "inventory_shortfall";
  source_type: string;
  source_id: string;
  title: string;
  details: Record<string, unknown> | null;
  assignee_staff_id: string | null;
  assignee_name: string | null;
  warehouse_name: string | null;
  store_name: string | null;
  due_at: string | null;
  priority: string;
  status: "open" | "in_progress" | "resolved";
  resolution_note: string | null;
  created_at: string;
}

const PRIORITY_TONE: Record<string, string> = {
  urgent: "bg-red-100 text-red-700",
  high: "bg-amber-100 text-amber-800",
  normal: "bg-blue-100 text-blue-700",
  low: "bg-gray-100 text-gray-700",
};

const STATUS_TONE: Record<string, string> = {
  open: "bg-rose-100 text-rose-700",
  in_progress: "bg-amber-100 text-amber-700",
  resolved: "bg-emerald-100 text-emerald-700",
};

export default function AdminTasksPage() {
  const { t, locale } = useI18n();
  const [tasks, setTasks] = useState<AdminTaskRow[]>([]);
  const [staffOptions, setStaffOptions] = useState<StaffOption[]>([]);
  const [counts, setCounts] = useState({ open: 0, in_progress: 0, resolved: 0 });
  const [statusFilter, setStatusFilter] = useState("open");
  const [typeFilter, setTypeFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 50;
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const loadTasks = useCallback(async (sync = false, targetPage = page) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (typeFilter !== "all") params.set("task_type", typeFilter);
      params.set("page", String(targetPage));
      params.set("pageSize", String(pageSize));
      if (sync) params.set("sync", "1");
      const res = await apiFetch(`/api/admin/tasks?${params}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiErrorMessage(json, t("tasks.load_failed")));
      setTasks(json.data || []);
      setTotal(Number(json.total ?? (json.data?.length || 0)));
      setCounts(json.counts || { open: 0, in_progress: 0, resolved: 0 });
      setStaffOptions(json.staff_options || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("tasks.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter, page, t]);

  useEffect(() => {
    void loadTasks(page === 1, page);
  }, [loadTasks, page]);

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      const res = await apiFetch("/api/admin/tasks", { method: "POST" });
      if (!res.ok) throw new Error(t("tasks.sync_failed"));
      await loadTasks(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("tasks.sync_failed"));
    } finally {
      setSyncing(false);
    }
  };

  const patchTask = async (id: string, body: Record<string, unknown>) => {
    setBusyId(id);
    try {
      const res = await apiFetch(`/api/admin/tasks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(extractApiErrorMessage(json, t("tasks.update_failed")));
      toast.success(t("tasks.updated"));
      await loadTasks(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("tasks.update_failed"));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreatePoDraft = async (id: string) => {
    setBusyId(id);
    try {
      const res = await apiFetch(`/api/admin/tasks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "create_po_draft" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(extractApiErrorMessage(json, t("tasks.po_create_failed")));
      toast.success(t("tasks.po_created"));
      await loadTasks(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("tasks.po_create_failed"));
    } finally {
      setBusyId(null);
    }
  };

  const taskTypeLabel = (type: string) => {
    if (type === "missing_info") return t("tasks.type_missing_info");
    if (type === "low_stock") return t("tasks.type_low_stock");
    if (type === "overdue_po") return t("tasks.type_overdue_po");
    if (type === "receipt_variance") return t("tasks.type_receipt_variance");
    if (type === "inventory_shortfall") return t("tasks.type_inventory_shortfall");
    return type;
  };

  const statusLabel = (st: string) => {
    if (st === "open") return t("tasks.status_open");
    if (st === "in_progress") return t("tasks.status_in_progress");
    if (st === "resolved") return t("tasks.status_resolved");
    return st;
  };

  return (
    <>
      <PageHeader
        title={t("tasks.title")}
        description={t("tasks.subtitle")}
        actions={
          <Button size="sm" variant="outline" disabled={syncing} onClick={handleSyncNow}>
            <ArrowsClockwise className="h-4 w-4 mr-1.5" />
            {t("tasks.sync_now")}
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {[
            { key: "open", label: `${t("tasks.status_open")} (${counts.open})` },
            { key: "in_progress", label: `${t("tasks.status_in_progress")} (${counts.in_progress})` },
            { key: "resolved", label: `${t("tasks.status_resolved")} (${counts.resolved})` },
            { key: "all", label: t("tasks.filter_all") },
          ].map((tab) => (
            <Button
              key={tab.key}
              size="sm"
              variant={statusFilter === tab.key ? "default" : "outline"}
              onClick={() => {
                setPage(1);
                setStatusFilter(tab.key);
              }}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        <Select
          value={typeFilter}
          onValueChange={(v) => {
            setPage(1);
            setTypeFilter(v);
          }}
        >
          <SelectTrigger className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("tasks.all_types")}</SelectItem>
            <SelectItem value="missing_info">{t("tasks.type_missing_info")}</SelectItem>
            <SelectItem value="low_stock">{t("tasks.type_low_stock")}</SelectItem>
            <SelectItem value="overdue_po">{t("tasks.type_overdue_po")}</SelectItem>
            <SelectItem value="receipt_variance">{t("tasks.type_receipt_variance")}</SelectItem>
            <SelectItem value="inventory_shortfall">{t("tasks.type_inventory_shortfall")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-3">
        {loading ? (
          <div className="rounded-lg border p-6 text-sm text-muted-foreground">{t("common.loading")}</div>
        ) : tasks.length === 0 ? (
          <div className="rounded-lg border p-8 text-center text-sm text-muted-foreground">{t("tasks.empty")}</div>
        ) : (
          tasks.map((task) => {
            const detailLink =
              task.details && typeof task.details.link === "string" ? task.details.link : null;
            const draftPoId =
              task.details && typeof task.details.draft_po_id === "string"
                ? task.details.draft_po_id
                : null;
            const draftPoNumber =
              task.details && typeof task.details.draft_po_number === "string"
                ? task.details.draft_po_number
                : null;

            return (
              <div
                key={task.id}
                className="flex flex-col gap-3 rounded-xl border bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="text-[11px]">
                      {taskTypeLabel(task.task_type)}
                    </Badge>
                    <Badge className={`text-[11px] ${PRIORITY_TONE[task.priority] || ""}`}>
                      {task.priority}
                    </Badge>
                    <Badge className={`text-[11px] ${STATUS_TONE[task.status] || ""}`}>
                      {statusLabel(task.status)}
                    </Badge>
                    {(task.warehouse_name || task.store_name) && (
                      <span className="text-xs text-muted-foreground">
                        {task.warehouse_name || task.store_name}
                      </span>
                    )}
                  </div>
                  <div className="font-medium text-sm text-gray-900">{task.title}</div>
                  {task.task_type === "inventory_shortfall" && task.details && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono text-amber-800 bg-amber-50 rounded px-1.5 py-0.5">
                        {translate(locale, "tasks.shortfall_summary", {
                          sold: String(task.details.sold_qty ?? "?"),
                          shortfall: String(task.details.shortfall_qty ?? "?"),
                        })}
                      </span>
                      <Badge variant="outline" className="text-[11px]">
                        {task.details.goods_handed_over === true
                          ? t("tasks.shortfall_handed_over")
                          : translate(locale, "tasks.shortfall_owed", {
                              method: String(task.details.fulfillment_method ?? "pickup"),
                            })}
                      </Badge>
                      {task.details.device_clock_ahead === true && (
                        <Badge variant="destructive" className="text-[11px]">
                          {t("tasks.shortfall_clock_ahead")}
                        </Badge>
                      )}
                      {typeof task.details.occurred_at === "string" && (
                        <span className="text-muted-foreground">
                          {new Date(task.details.occurred_at).toLocaleString()}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    {detailLink && (
                      <Link href={detailLink} className="text-blue-600 hover:underline">
                        {t("tasks.open_source")}
                      </Link>
                    )}
                    {task.task_type === "inventory_shortfall" && (
                      <Link href="/admin/inventory" className="text-amber-700 hover:underline">
                        {t("tasks.open_inventory")}
                      </Link>
                    )}
                    {draftPoId && (
                      <Link href={`/admin/purchase-orders/${draftPoId}`} className="text-emerald-700 hover:underline">
                        {translate(locale, "tasks.po_link", { number: draftPoNumber || draftPoId })}
                      </Link>
                    )}
                    {task.resolution_note && <span>{task.resolution_note}</span>}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Select
                    value={task.assignee_staff_id || "__unassigned__"}
                    disabled={busyId === task.id}
                    onValueChange={(v) =>
                      patchTask(task.id, {
                        assignee_staff_id: v === "__unassigned__" ? null : v,
                      })
                    }
                  >
                    <SelectTrigger className="h-8 w-40 text-xs">
                      <SelectValue placeholder={t("tasks.assignee")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__unassigned__">{t("tasks.unassigned")}</SelectItem>
                      {staffOptions.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name} ({s.role})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Input
                    type="date"
                    className="h-8 w-36 text-xs"
                    disabled={busyId === task.id}
                    value={task.due_at ? String(task.due_at).slice(0, 10) : ""}
                    onChange={(e) =>
                      patchTask(task.id, {
                        due_at: e.target.value ? new Date(e.target.value).toISOString() : null,
                      })
                    }
                  />

                  {task.task_type === "low_stock" && task.status !== "resolved" && !draftPoId && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyId === task.id}
                      onClick={() => handleCreatePoDraft(task.id)}
                    >
                      <ClipboardText className="h-3.5 w-3.5 mr-1" />
                      {t("tasks.create_po_draft")}
                    </Button>
                  )}

                  {task.status !== "resolved" && (
                    <Button
                      size="sm"
                      disabled={busyId === task.id}
                      onClick={() =>
                        patchTask(task.id, {
                          status: "resolved",
                          resolution_note: "Marked resolved by staff",
                        })
                      }
                    >
                      <CheckCircle className="h-3.5 w-3.5 mr-1" />
                      {t("tasks.resolve")}
                    </Button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {total > pageSize && (
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            {t("tasks.prev_page")}
          </Button>
          <span className="text-xs text-muted-foreground">
            {page} / {Math.max(1, Math.ceil(total / pageSize))}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= Math.ceil(total / pageSize) || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            {t("tasks.next_page")}
          </Button>
        </div>
      )}
    </>
  );
}
