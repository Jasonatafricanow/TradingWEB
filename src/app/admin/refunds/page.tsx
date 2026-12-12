"use client"

import { useCallback, useEffect, useState } from "react"
import { useI18n } from "@/contexts/i18n-context"
import { apiFetch } from "@/lib/client-api"
import { formatMoney } from "@/lib/format"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { toast } from "sonner"
import { PageHeader, DataTable, type ColumnDef } from "../_components";
import { ArrowsClockwise, CheckCircle, Eye, MagnifyingGlass, Package, WarningCircle, XCircle } from "@phosphor-icons/react";

const REFUND_PAGE_SIZE = 20;

interface RefundOrderSummary {
  order_no: string;
  buyer_email?: string;
  total_amount: string;
  wallet_amount?: string;
  currency?: string;
  payment_method?: string | null;
}

interface Refund {
  items?: Array<{ id: string; product_title: string; product_type: string; quantity: number }>;
  id: string
  order_id: string
  reason: string
  amount: string
  status: "pending" | "approved" | "rejected" | "returned" | "completed" | "processing"
  evidence?: string
  admin_note?: string
  restocked: boolean
  created_at: string
  processed_at?: string
  order?: RefundOrderSummary
  orders?: RefundOrderSummary
}

function getRefundOrderNo(refund: Refund): string {
  return refund.orders?.order_no || refund.order?.order_no || refund.order_id;
}

function formatRefundAmount(refund: Refund): string {
  const code = (refund.orders?.currency || refund.order?.currency || "USD").toUpperCase();
  return `${code === "USD" ? "$" : `${code} `}${formatMoney(refund.amount)}`;
}

function extractApiError(json: unknown, fallback: string): string {
  if (json && typeof json === "object" && "error" in json) {
    const err = (json as { error?: unknown }).error;
    if (typeof err === "string" && err) return err;
    if (err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
      return (err as { message: string }).message;
    }
  }
  return fallback;
}

const REFUND_UI_TEXT: Record<string, string> = {
  all: "全部",
  pending: "待处理",
  approved: "已通过",
  returned: "已退货",
  processing: "处理中/待核对",
  completed: "已完成",
  rejected: "已拒绝",
  confirmReturn: "确认已退货",
  restockReturn: "退货入库",
  reconcilePayPal: "核对 PayPal 退款并完成（管理员）",
  completeManual: "确认打款/完成退款（管理员）",
  txRefInput: "第三方退款单号 / 转账凭证号（PayPal 核对必填，线下/钱包可选）",
  reconcileNoteInput: "核销/打款备注（可选）",
  reconcileDone: "退款已完成核销",
};

const statusLabels: Record<string, string> = {
  processing: "支付商处理中 / 待核对",
  pending: "待处理",
  approved: "已通过(待退货)",
  rejected: "已拒绝",
  returned: "已退货(待入库)",
  completed: "已完成",
}

const statusColors: Record<string, string> = {
  processing: "bg-orange-100 text-orange-700",
  pending: "bg-yellow-100 text-yellow-700",
  approved: "bg-blue-100 text-blue-700",
  rejected: "bg-red-100 text-red-700",
  returned: "bg-purple-100 text-purple-700",
  completed: "bg-green-100 text-green-700",
}

export default function AdminRefundsPage() {
  const { t } = useI18n()
  const [refunds, setRefunds] = useState<Refund[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState("")
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [restocking, setRestocking] = useState(false);
  const [reconcileTxId, setReconcileTxId] = useState("");
  const [reconcileNote, setReconcileNote] = useState("");
  const [reconciling, setReconciling] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "approved" | "rejected" | "returned" | "processing" | "completed">("all")
  const [loading, setLoading] = useState(true)
  const [detailOpen, setDetailOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkAction, setBulkAction] = useState<"approved" | "rejected">("approved")
  const [bulkIds, setBulkIds] = useState("")
  const [bulkNote, setBulkNote] = useState("")
  const [bulkRunning, setBulkRunning] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [selected, setSelected] = useState<Refund | null>(null)

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }
  const allOnPageSelected = refunds.length > 0 && refunds.every((r) => selectedIds.includes(r.id))
  const toggleSelectAllOnPage = () => {
    if (allOnPageSelected) {
      const pageSet = new Set(refunds.map((r) => r.id))
      setSelectedIds((prev) => prev.filter((id) => !pageSet.has(id)))
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...refunds.map((r) => r.id)])])
    }
  }

  // Create form
  const [orderId, setOrderId] = useState("")
  const [reason, setReason] = useState("")
  const [amount, setAmount] = useState("")
  const [adminNote, setAdminNote] = useState("")

  const loadRefunds = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      params.set("page", String(page))
      params.set("pageSize", String(REFUND_PAGE_SIZE))
      if (search) params.set("search", search)
      if (statusFilter !== "all") params.set("status", statusFilter)
      const res = await apiFetch(`/api/admin/refunds?${params.toString()}`)
      const json = await res.json()
      setRefunds(json.data || [])
      setTotal(Number(json.total) || 0)
    } catch {
      toast.error("加载退款列表失败")
    } finally {
      setLoading(false)
    }
  }, [page, search, statusFilter])

  useEffect(() => { loadRefunds() }, [loadRefunds])
  useEffect(() => { setPage(1) }, [search, statusFilter])

  const handleProcess = async (id: string, action: "approved" | "rejected") => {
    try {
      const res = await apiFetch("/api/admin/refunds", {
        method: "PUT",
        body: JSON.stringify({ id, action, admin_note: adminNote || undefined }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractApiError(json, "操作失败"))
      toast.success(action === "approved" ? "已通过" : "已拒绝")
      setAdminNote("")
      loadRefunds()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败")
    }
  }

  const handlePayout = async (id: string) => {
    try {
      const response = await apiFetch("/api/admin/refunds", { method: "PUT", body: JSON.stringify({ id, action: "payout" }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(json, "Refund requires reconciliation; check provider status before any further action"));
      toast.success(t("admin.refunds.paypal_confirmed"));
      setDetailOpen(false);
      loadRefunds();
    } catch (error) { toast.error(error instanceof Error ? error.message : t("admin.refunds.refund_failed")); loadRefunds(); }
  };

  const handleReconcile = async (id: string) => {
    if (reconciling) return;
    setReconciling(true);
    try {
      const response = await apiFetch("/api/admin/refunds", {
        method: "PUT",
        body: JSON.stringify({
          id,
          action: "reconcile",
          transaction_id: reconcileTxId.trim() || undefined,
          admin_note: reconcileNote.trim() || undefined,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(json, t("admin.refunds.refund_failed")));
      toast.success(REFUND_UI_TEXT.reconcileDone);
      setReconcileTxId("");
      setReconcileNote("");
      setDetailOpen(false);
      loadRefunds();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("admin.refunds.refund_failed"));
    } finally {
      setReconciling(false);
    }
  };

  const handleReturn = async (id: string) => {
    try {
      const res = await apiFetch("/api/admin/refunds", {
        method: "PUT",
        body: JSON.stringify({ id, action: "returned" }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractApiError(json, "退货处理失败"))
      toast.success(t("admin.refunds.return_confirmed"))
      loadRefunds()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "退货处理失败")
    }
  }

  const openDetail = async (id: string) => {
    try {
      const res = await apiFetch(`/api/admin/refunds/${id}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) throw new Error(extractApiError(json, "Failed to load refund detail"))
      setReturnQuantities({});
      setReconcileTxId("");
      setReconcileNote("");
      setSelected(json.data)
      setDetailOpen(true)
    } catch {
      toast.error("加载详情失败")
    }
  }

  const handleRestock = async () => {
    if (!selected || restocking) return;
    setRestocking(true);
    try {
      const response = await apiFetch("/api/admin/refunds", { method: "PUT", body: JSON.stringify({ id: selected.id, action: "restock", return_items: Object.entries(returnQuantities).filter(([, quantity]) => quantity > 0).map(([order_item_id, quantity]) => ({ order_item_id, quantity })) }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(json, "入库失败：请核对退货数量和原始扣库记录；历史无记录订单需人工对账。"));
      toast.success(t("admin.refunds.restocked_original"));
      setDetailOpen(false); loadRefunds();
    } catch (error) { toast.error(error instanceof Error ? error.message : t("admin.refunds.restock_failed")); }
    finally { setRestocking(false); }
  };

  const handleCreate = async () => {
    if (!orderId || !reason || !amount) {
      toast.error("请填写完整信息")
      return
    }
    try {
      const res = await apiFetch("/api/admin/refunds", {
        method: "POST",
        body: JSON.stringify({ order_id: orderId, reason, amount }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(extractApiError(err, "创建失败"))
      }
      toast.success("退款申请已创建")
      setCreateOpen(false)
      setOrderId(""); setReason(""); setAmount("")
      loadRefunds()
    } catch (err) {
      toast.error(err instanceof Error ? (err as Error).message : "创建失败")
    }
  }

  const handleBulk = async () => {
    // 接受换行/逗号/空格分隔；过滤空字符串与太长行（防 DoS）
    const ids = bulkIds
      .split(/[\s,;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 64);
    if (ids.length === 0) {
      toast.error("请填写至少 1 个退款 ID");
      return;
    }
    if (ids.length > 200) {
      toast.error("单次最多 200 个");
      return;
    }
    setBulkRunning(true);
    try {
      const res = await apiFetch("/api/admin/refunds/bulk", {
        method: "POST",
        body: JSON.stringify({ ids, action: bulkAction, admin_note: bulkNote || undefined }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? json?.error ?? "批量操作失败");
      const data = json.data as { ok: number; fail: number; errors: Array<{ id: string; message: string }> };
      if (data.fail === 0) {
        toast.success(`批量${bulkAction === "approved" ? "通过" : "拒绝"} ${data.ok} 条`);
      } else {
        toast.warning(`成功 ${data.ok} 条，失败 ${data.fail} 条`);
      }
      setBulkOpen(false);
      setBulkIds(""); setBulkNote("");
      loadRefunds();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量操作失败");
    } finally {
      setBulkRunning(false);
    }
  }

  if (loading) {
    return (
      <div className="flex"><div className="flex-1 p-8 space-y-4">
          <div className="flex items-center justify-between mb-6">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-9 w-24" />
          </div>
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      </div>
    )
  }

  
  return (
    <div className="flex"><div className="flex-1 p-8">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <WarningCircle className="h-6 w-6" /> {t("refund.title")}
            </h1>
            <p className="text-muted-foreground mt-1">{t("refund.title_desc")}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={loadRefunds}>
              <ArrowsClockwise className="h-4 w-4 mr-1" /> 刷新
            </Button>
            <Button variant="outline" size="sm" onClick={() => { setBulkOpen(true); setBulkAction("approved"); setBulkIds(selectedIds.join("\n")); setBulkNote(""); }}>
              批量操作{selectedIds.length > 0 ? ` (${selectedIds.length})` : ""}
            </Button>
            <Dialog open={createOpen} onOpenChange={setCreateOpen}>
              <DialogTrigger asChild>
                <Button size="sm">{t("refund.create_btn")}</Button>
              </DialogTrigger>
              <DialogContent className="max-w-md">
                <DialogHeader><DialogTitle>{t("refund.create_title")}</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div>
                    <Label>{t("refund.order_id_label")}</Label>
                    <Input value={orderId} onChange={(e) => setOrderId(e.target.value)} />
                  </div>
                  <div>
                    <Label>{t("refund.amount_label")}</Label>
                    <Input type="number" step="0.01" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </div>
                  <div>
                    <Label>{t("refund.reason_label")}</Label>
                    <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
                  </div>
                  <Button onClick={handleCreate} className="w-full">{t("refund.create_submit")}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-4 gap-4 mb-6">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">待处理</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-yellow-600">
                {refunds.filter((r) => r.status === "pending").length}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">已通过待退货</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-blue-600">
              {refunds.filter((r) => r.status === "approved" || r.status === "returned").length}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">已完成</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-green-600">
         {refunds.filter((r) => r.status === "completed").length}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">已拒绝</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-red-600">
    {refunds.filter((r) => r.status === "rejected").length}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Search + Status filter */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <div className="relative w-80">
            <MagnifyingGlass className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="搜索订单号 / 退款原因"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="pl-9"
            />
          </div>
          <div className="flex gap-1 flex-wrap">
            {(["all", "pending", "approved", "returned", "processing", "completed", "rejected"] as const).map((key) => (
              <Button
                key={key}
                size="sm"
                variant={statusFilter === key ? "default" : "outline"}
                onClick={() => setStatusFilter(key)}
              >
                {REFUND_UI_TEXT[key]}
              </Button>
            ))}
          </div>
        </div>

        {/* Table */}
        {(() => {
          const columns: ColumnDef<Refund>[] = [
            {
              id: "select",
              header: (
                <input
                  type="checkbox"
                  aria-label={t("bulk.select_all")}
                  checked={allOnPageSelected}
                  onChange={toggleSelectAllOnPage}
                />
              ),
              accessor: (r) => (
                <input
                  type="checkbox"
                  aria-label={t("bulk.select_row")}
                  checked={selectedIds.includes(r.id)}
                  onChange={() => toggleSelect(r.id)}
                />
              ),
            },
            {
              header: "订单号",
              accessor: (r) => <span className="font-mono text-sm">{getRefundOrderNo(r)}</span>,
            },
            { header: "退款金额", accessor: (r) => <span className="font-medium">{formatRefundAmount(r)}</span> },
            {
              header: "原因",
              accessor: (r) => (
                <span className="max-w-[160px] truncate inline-block align-middle" title={r.reason}>
                  {r.reason}
                </span>
              ),
            },
            {
              header: "状态",
              accessor: (r) => (
                <Badge className={statusColors[r.status]} variant="outline">
                  {statusLabels[r.status]}
                </Badge>
              ),
            },
            {
              header: "已退库",
              accessor: (r) =>
                r.restocked ? (
                  <span className="flex items-center gap-1 text-green-600 text-sm">
                    <Package className="h-3 w-3" /> 已退库
                  </span>
                ) : (
                  <span className="text-muted-foreground text-sm">-</span>
                ),
            },
            {
              header: "申请时间",
              accessor: (r) => <span className="text-sm text-muted-foreground">{new Date(r.created_at).toLocaleDateString("zh-CN")}</span>,
            },
            {
              header: "操作",
              accessor: (r) => (
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => openDetail(r.id)} title="详情">
                    <Eye className="h-4 w-4" />
                  </Button>
                  {r.status === "pending" && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => handleProcess(r.id, "approved")} className="text-green-600" title="通过">
                        <CheckCircle className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => handleProcess(r.id, "rejected")} className="text-red-600" title="拒绝">
                        <XCircle className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                  {r.status === "approved" && (
                    <Button variant="ghost" size="sm" onClick={() => handleReturn(r.id)} title={REFUND_UI_TEXT.confirmReturn}>
                      <CheckCircle className="h-4 w-4 text-purple-600" />
                    </Button>
                  )}
                  {(r.status === "approved" || r.status === "returned") && !r.restocked && (
                    <Button variant="ghost" size="sm" onClick={() => openDetail(r.id)} title={REFUND_UI_TEXT.restockReturn}>
                      <Package className="h-4 w-4 text-blue-600" />
                    </Button>
                  )}
                </div>
              ),
            },
          ];

          return loading && refunds.length === 0 ? (
            <Skeleton className="h-64 w-full rounded-lg" />
          ) : (
            <DataTable
              data={refunds}
              columns={columns}
              keyExtractor={(r) => r.id}
              pagination={{
                page,
                pageSize: REFUND_PAGE_SIZE,
                total,
                onPageChange: setPage,
              }}
            />
          );
        })()}

        {/* Bulk Dialog */}
        <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>批量退款操作</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>动作</Label>
                <div className="flex gap-2 mt-1">
                  <Button
                    size="sm"
                    variant={bulkAction === "approved" ? "default" : "outline"}
                    onClick={() => setBulkAction("approved")}
                    className="text-green-700"
                  >
                    批量通过
                  </Button>
                  <Button
                    size="sm"
                    variant={bulkAction === "rejected" ? "default" : "outline"}
                    onClick={() => setBulkAction("rejected")}
                    className="text-red-600"
                  >
                    批量拒绝
                  </Button>
                </div>
              </div>
              <div>
                <Label>退款 ID（每行 / 逗号 / 空格 分隔，最多 200 个）</Label>
                <Textarea
                  rows={6}
                  value={bulkIds}
                  onChange={(e) => setBulkIds(e.target.value)}
                  placeholder="uuid-1&#10;uuid-2&#10;uuid-3"
                  className="font-mono text-xs"
                />
              </div>
              <div>
                <Label>备注（可选，作用于全部条目）</Label>
                <Textarea
                  rows={2}
                  value={bulkNote}
                  onChange={(e) => setBulkNote(e.target.value)}
                  placeholder="批量通过：客户提供新证据..."
                />
              </div>
              <Button onClick={handleBulk} disabled={bulkRunning} className="w-full">
                {bulkRunning ? "处理中..." : `确认批量${bulkAction === "approved" ? "通过" : "拒绝"}`}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Detail Dialog */}
        <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
          <DialogContent>
            <DialogHeader><DialogTitle>退款详情</DialogTitle></DialogHeader>
            {selected && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div><span className="text-muted-foreground">退款 ID:</span> <code className="text-xs">{selected.id}</code></div>
                  <div><span className="text-muted-foreground">订单:</span> {getRefundOrderNo(selected)}</div>
                  <div><span className="text-muted-foreground">金额:</span> {formatRefundAmount(selected)}</div>
                  <div>
                    <span className="text-muted-foreground">状态:</span>{" "}
                    <Badge className={statusColors[selected.status]} variant="outline">
                      {statusLabels[selected.status]}
                    </Badge>
                  </div>
                </div>
                <div className="space-y-2">
                  {selected.status === "pending" && (
                    <div className="space-y-2 p-3 border rounded-md bg-gray-50">
                      <Input
                        value={adminNote}
                        onChange={(e) => setAdminNote(e.target.value)}
                        placeholder={t("refund.admin_note_placeholder")}
                      />
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => { void handleProcess(selected.id, "approved"); setDetailOpen(false); }}>
                          {statusLabels.approved}
                        </Button>
                        <Button size="sm" variant="destructive" onClick={() => { void handleProcess(selected.id, "rejected"); setDetailOpen(false); }}>
                          {statusLabels.rejected}
                        </Button>
                      </div>
                    </div>
                  )}
                  {["paypal", "stripe"].includes(selected.order?.payment_method || "") && ["approved", "returned"].includes(selected.status) && (
                    <Button onClick={() => handlePayout(selected.id)}>{t("admin.refunds.payout_button")}</Button>
                  )}
                  {((selected.order?.payment_method === "paypal" && selected.status === "processing") ||
                    (selected.order?.payment_method !== "paypal" && ["approved", "returned", "processing"].includes(selected.status))) && (
                    <div className="space-y-2 p-3 border rounded-md bg-gray-50">
                      <Input
                        value={reconcileTxId}
                        onChange={(e) => setReconcileTxId(e.target.value)}
                        placeholder={REFUND_UI_TEXT.txRefInput}
                      />
                      <Input
                        value={reconcileNote}
                        onChange={(e) => setReconcileNote(e.target.value)}
                        placeholder={REFUND_UI_TEXT.reconcileNoteInput}
                      />
                      <Button
                        disabled={reconciling || (selected.order?.payment_method === "paypal" && !reconcileTxId.trim())}
                        onClick={() => handleReconcile(selected.id)}
                      >
                        {selected.order?.payment_method === "paypal"
                          ? REFUND_UI_TEXT.reconcilePayPal
                          : REFUND_UI_TEXT.completeManual}
                      </Button>
                    </div>
                  )}
                  <Label>退款原因</Label>
                  <p className="text-sm p-2 bg-gray-50 rounded mt-1">{selected.reason}</p>
                </div>
                {!selected.restocked && ["approved", "returned", "processing", "completed"].includes(selected.status) && selected.items?.some(item => item.product_type === "physical") && <div className="space-y-2">
                  <Label>{t("admin.refunds.return_quantity_label")}</Label>
                  {selected.items.filter(item => item.product_type === "physical").map(item => <div key={item.id} className="flex items-center gap-2">
                    <span className="flex-1 text-sm">{item.product_title}</span>
                    <Input className="w-24" type="number" min={0} max={item.quantity} step={1} value={returnQuantities[item.id] || 0} onChange={e => setReturnQuantities(values => ({ ...values, [item.id]: Number(e.target.value) }))} />
                  </div>)}
                  <Button disabled={restocking} onClick={handleRestock}>{t("admin.refunds.restock_button")}</Button>
                </div>}
                {selected.evidence && (
                  <div>
                    <Label>凭证说明</Label>
                    <p className="text-sm p-2 bg-gray-50 rounded mt-1">{selected.evidence}</p>
                  </div>
                )}
                {selected.admin_note && (
                  <div>
                    <Label>处理备注</Label>
                    <p className="text-sm p-2 bg-gray-50 rounded mt-1">{selected.admin_note}</p>
                  </div>
                )}
                <div className="text-xs text-muted-foreground">
                  创建: {new Date(selected.created_at).toLocaleString("zh-CN")}
                  {selected.processed_at && ` | 处理: ${new Date(selected.processed_at).toLocaleString("zh-CN")}`}
                  {selected.restocked && " | 已退库"}
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
