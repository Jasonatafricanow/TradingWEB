"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { useI18n } from "@/contexts/i18n-context"
import { translate } from "@/i18n"
import { formatMoney } from "@/lib/format"
import { apiFetch } from "@/lib/client-api"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
  DialogDescription,
} from "@/components/ui/dialog"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { toast } from "sonner"
import { PageHeader, CatalogSkuPicker, type CatalogSkuOption } from "../_components";
import { ArrowsClockwise, ArrowsLeftRight, Eye, Package, PencilSimple, Plus, Printer, Truck, Warehouse, X } from "@phosphor-icons/react";

interface Warehouse {
  id: string; name: string; location?: string; is_active: boolean; type?: string
  sku_count?: number; total_units?: number; low_stock_count?: number; cost_value?: number
  open_transfers_in?: number; open_transfers_out?: number
}

interface TransferItem {
  id: string; product_id: string; product_title?: string; variant_id?: string
  variant_title?: string | null; sku?: string | null
  quantity: number; unit_cost?: number
}

interface Transfer {
  id: string; reference_no: string; from_warehouse_id: string; to_warehouse_id: string
  from_warehouse_name?: string; to_warehouse_name?: string
  status: string; note?: string; shipping_method?: string
  total_cost?: string; operator_id?: string
  item_count: number; completed_at?: string; created_at: string
  items?: TransferItem[]
}

interface SupplierOption {
  id: string;
  code: string;
  name: string;
  address?: string | null;
  is_active: boolean;
}

const statusLabels: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  pending: { label: "待处理", variant: "secondary" },
  in_transit: { label: "调拨中", variant: "default" },
  completed: { label: "已完成", variant: "outline" },
  cancelled: { label: "已取消", variant: "destructive" },
}

function createClientIdempotencyKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID()
  return `idem-${Math.random().toString(36).slice(2, 12)}`
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === "object" && "error" in err) {
    const inner = (err as { error?: unknown }).error
    if (typeof inner === "string" && inner) return inner
    if (inner && typeof inner === "object" && "message" in inner && typeof (inner as { message?: unknown }).message === "string") {
      return (inner as { message: string }).message
    }
  }
  return fallback
}

const WAREHOUSE_UI_TEXT: Record<string, string> = {
  approveAndShip: "审批并发出",
  approvedSuccess: "调拨已审批并发出",
  actionFailed: "操作失败",
}

export default function AdminWarehousesPage() {
  const { t, locale } = useI18n()
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [supplierRecords, setSupplierRecords] = useState<SupplierOption[]>([])
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [transferSearch, setTransferSearch] = useState("")
  const [transferStatusFilter, setTransferStatusFilter] = useState("all")
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  // Add warehouse
  const [addOpen, setAddOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState("")
  const [location, setLocation] = useState("")
  const [whType, setWhType] = useState("warehouse")

  // Edit warehouse
  const [editingWh, setEditingWh] = useState<Warehouse | null>(null)
  const [editWhName, setEditWhName] = useState("")
  const [editWhLocation, setEditWhLocation] = useState("")
  const [editWhSaving, setEditWhSaving] = useState(false)

  // Multi-SKU Transfer
  const [transferOpen, setTransferOpen] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const [txFromWh, setTxFromWh] = useState("")
  const [txToWh, setTxToWh] = useState("")
  const [txNote, setTxNote] = useState("")
  const [txShipping, setTxShipping] = useState("")
  const [txItems, setTxItems] = useState<Array<{ productId: string; variantId: string | null; skuOption: CatalogSkuOption | null; quantity: string; unitCost: string }>>([
    { productId: "", variantId: null, skuOption: null, quantity: "1", unitCost: "" },
  ])

  // Transfer detail
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailData, setDetailData] = useState<Transfer | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  // Restock
  const [restockOpen, setRestockOpen] = useState(false)
  const [restocking, setRestocking] = useState(false)
  const [restockSupplier, setRestockSupplier] = useState("")
  const [restockWarehouse, setRestockWarehouse] = useState("")
  const [restockProduct, setRestockProduct] = useState("")
  const [restockSkuOption, setRestockSkuOption] = useState<CatalogSkuOption | null>(null)
  const [restockQty, setRestockQty] = useState("")
  const [restockNote, setRestockNote] = useState("")
  const [restockIdemKey, setRestockIdemKey] = useState("")

  const resetRestockIdemKey = () => {
    setRestockIdemKey(createClientIdempotencyKey())
  }

  const load = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true)
    try {
      const [whRes, supRes, txRes] = await Promise.all([
        apiFetch("/api/admin/warehouses?include_stats=true"),
        apiFetch("/api/admin/suppliers"),
        apiFetch("/api/admin/inventory/transfers"),
      ])
      const whJson = await whRes.json()
      const supJson = await supRes.json().catch(() => ({ data: [] }))
      const txJson = await txRes.json()
      setWarehouses(whJson.data || [])
      setSupplierRecords(supJson.data || [])
      setTransfers(txJson.data || [])
    } catch {
      toast.error("加载失败")
    } finally { setLoading(false); setRefreshing(false) }
  }

  useEffect(() => { load() }, [])

  const activeSuppliers = supplierRecords.filter((s) => s.is_active)
  const suppliers = supplierRecords
  const allOrdinaryWarehouses = warehouses.filter((w) => w.type !== "supplier")
  const realWarehouses = allOrdinaryWarehouses.filter((w) => w.is_active)

  const filteredTransfers = useMemo(() => {
    const q = transferSearch.trim().toLowerCase()
    return transfers.filter((tr) => {
      if (transferStatusFilter !== "all" && tr.status !== transferStatusFilter) return false
      if (!q) return true
      const hay = [
        tr.reference_no,
        tr.from_warehouse_name,
        tr.to_warehouse_name,
        tr.note,
        tr.shipping_method,
      ].filter(Boolean).join(" ").toLowerCase()
      return hay.includes(q)
    })
  }, [transfers, transferSearch, transferStatusFilter])

  const printTransferSlip = (tr: Transfer) => {
    const esc = (v: unknown) =>
      String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    const rowsHtml = (tr.items || [])
      .map((item, i) => {
        const title = [item.product_title || item.product_id.slice(0, 8), item.variant_title].filter(Boolean).join(" · ")
        const unitCost = item.unit_cost !== undefined && item.unit_cost !== null && Number.isFinite(Number(item.unit_cost))
          ? Number(item.unit_cost).toFixed(2)
          : "—"
        return `<tr><td>${i + 1}</td><td>${esc(title)}</td><td style="font-family:monospace">${esc(item.sku || "—")}</td><td style="text-align:right;font-family:monospace">${esc(item.quantity)}</td><td style="text-align:right;font-family:monospace">${esc(unitCost)}</td></tr>`
      })
      .join("")
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(tr.reference_no || tr.id)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;padding:28px;color:#111;font-size:13px}h1{font-size:18px;margin:0 0 6px}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:left}th{background:#f3f4f6}.meta{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px;padding:10px;border:1px solid #e5e7eb;border-radius:6px}.sigs{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:48px}.sig-line{border-top:1px solid #374151;padding-top:6px;font-size:12px;color:#4b5563}@media print{body{padding:12px}}</style></head><body><h1>${esc(t("warehouses.slip_title"))} · ${esc(tr.reference_no || tr.id.slice(0, 8))}</h1><div class="meta"><div><strong>${esc(t("warehouses.slip_from"))}:</strong> ${esc(tr.from_warehouse_name || tr.from_warehouse_id)}</div><div><strong>${esc(t("warehouses.slip_to"))}:</strong> ${esc(tr.to_warehouse_name || tr.to_warehouse_id)}</div><div><strong>${esc(t("warehouses.slip_date"))}:</strong> ${esc(new Date(tr.created_at).toLocaleString())}</div><div><strong>${esc(t("suppliers.status"))}:</strong> ${esc(statusLabels[tr.status]?.label || tr.status)}</div>${tr.shipping_method ? `<div><strong>${esc(t("orders.packing_shipping"))}:</strong> ${esc(tr.shipping_method)}</div>` : ""}${tr.note ? `<div><strong>${esc(t("suppliers.notes"))}:</strong> ${esc(tr.note)}</div>` : ""}</div><table><thead><tr><th>#</th><th>${esc(t("suppliers.col_product"))}</th><th>SKU</th><th style="text-align:right">${esc(t("orders.packing_qty"))}</th><th style="text-align:right">${esc(t("inventory.lots_col_cost"))}</th></tr></thead><tbody>${rowsHtml}</tbody></table><div class="sigs"><div class="sig-line">${esc(t("warehouses.slip_shipper_sign"))}</div><div class="sig-line">${esc(t("warehouses.slip_receiver_sign"))}</div></div><script>window.onload=function(){window.print()}</script></body></html>`
    const win = window.open("", "_blank", "width=820,height=720")
    if (win) {
      win.document.open()
      win.document.write(html)
      win.document.close()
    }
  }

  const handleAdd = async () => {
    if (!name) return toast.error("请填写名称")
    setAdding(true)
    try {
      const res = await apiFetch("/api/admin/warehouses", {
        method: "POST",
        body: JSON.stringify({ name, location, type: whType }),
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, "添加失败")) }
      toast.success(whType === "supplier" ? "供应商已添加" : "仓库已添加")
      setAddOpen(false); setName(""); setLocation(""); setWhType("warehouse"); load()
    } catch (err) { toast.error(err instanceof Error ? (err as Error).message : "添加失败") }
    finally { setAdding(false) }
  }

  const openEditWh = (wh: Warehouse) => {
    setEditingWh(wh)
    setEditWhName(wh.name)
    setEditWhLocation(wh.location || "")
  }

  const handleEditWh = async () => {
    if (!editingWh) return
    if (!editWhName.trim()) return toast.error(t("warehouses.name_required"))
    setEditWhSaving(true)
    try {
      const res = await apiFetch("/api/admin/warehouses", {
        method: "PUT",
        body: JSON.stringify({
          id: editingWh.id,
          name: editWhName.trim(),
          location: editWhLocation.trim() || null,
        }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(extractErrorMessage(err, t("warehouses.edit_failed")))
      }
      toast.success(t("warehouses.edit_saved"))
      setEditingWh(null)
      load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("warehouses.edit_failed"))
    } finally {
      setEditWhSaving(false)
    }
  }

  const handleToggle = async (wh: Warehouse) => {
    try {
      const res = await apiFetch("/api/admin/warehouses", {
        method: "PUT",
        body: JSON.stringify({ id: wh.id, is_active: !wh.is_active }),
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, "操作失败")) }
      load()
    } catch (err) { toast.error(err instanceof Error ? err.message : "操作失败") }
  }

  const addTransferItem = () => {
    setTxItems([...txItems, { productId: "", variantId: null, skuOption: null, quantity: "1", unitCost: "" }])
  }

  const removeTransferItem = (index: number) => {
    if (txItems.length <= 1) return
    setTxItems(txItems.filter((_, i) => i !== index))
  }

  const updateTransferItem = (index: number, field: string, value: string) => {
    const newItems = [...txItems]
    ;(newItems[index] as Record<string, unknown>)[field] = value
    setTxItems(newItems)
  }

  const updateTransferItemSelection = (index: number, opt: CatalogSkuOption) => {
    setTxItems((prev) => prev.map((item, idx) => (
      idx === index
        ? {
            ...item,
            productId: opt.product_id,
            variantId: opt.variant_id,
            skuOption: opt,
            unitCost: item.unitCost || (opt.cost !== null ? String(opt.cost) : ""),
          }
        : item
    )))
  }

  const handleTransfer = async () => {
    if (!txFromWh || !txToWh) return toast.error("请选择源仓库和目标仓库")
    if (txFromWh === txToWh) return toast.error("不能调拨到同一仓库")

    const validItems = txItems.filter((item) => item.productId && Number(item.quantity) > 0)
    if (validItems.length === 0) return toast.error("请添加至少一个调拨商品")

    setTransferring(true)
    try {
      const res = await apiFetch("/api/admin/inventory/transfers", {
        method: "POST",
        body: JSON.stringify({
          fromWarehouseId: txFromWh,
          toWarehouseId: txToWh,
          shippingMethod: txShipping || undefined,
          items: validItems.map((item) => ({
            productId: item.productId,
            variantId: item.variantId || undefined,
            quantity: Number(item.quantity),
            unitCost: item.unitCost ? Number(item.unitCost) : undefined,
          })),
          note: txNote || undefined,
        }),
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, "调拨失败")) }
      toast.success("调拨已创建")
      setTransferOpen(false)
      setTxFromWh(""); setTxToWh(""); setTxNote(""); setTxShipping("")
      setTxItems([{ productId: "", variantId: null, skuOption: null, quantity: "1", unitCost: "" }])
      load()
    } catch (err) { toast.error(err instanceof Error ? (err as Error).message : "调拨失败") }
    finally { setTransferring(false) }
  }

  const handleRestock = async () => {
    if (!restockWarehouse) return toast.error(t("inventory.location_required_hint"))
    if (!restockSupplier || !restockProduct || !restockQty) return toast.error("请填写完整信息")
    const quantity = parseInt(restockQty)
    if (isNaN(quantity) || quantity <= 0) return toast.error("数量必须为正整数")
    const idempotencyKey = restockIdemKey || createClientIdempotencyKey()
    if (!restockIdemKey) setRestockIdemKey(idempotencyKey)
    setRestocking(true)
    try {
      const res = await apiFetch("/api/admin/inventory/restock", {
        method: "POST",
        body: JSON.stringify({
          supplierId: restockSupplier,
          warehouseId: restockWarehouse,
          productId: restockProduct,
          variantId: restockSkuOption?.variant_id || null,
          quantity,
          note: restockNote,
          idempotencyKey,
        }),
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, "补货失败")) }
      toast.success("补货完成")
      setRestockOpen(false); setRestockSupplier(""); setRestockWarehouse(""); setRestockProduct(""); setRestockSkuOption(null); setRestockQty(""); setRestockNote(""); setRestockIdemKey(""); load()
    } catch (err) { toast.error(err instanceof Error ? (err as Error).message : "补货失败") }
    finally { setRestocking(false) }
  }

  const handleApproveTransfer = async (transferId: string) => {
    try {
      const res = await apiFetch(`/api/admin/inventory/transfers/${transferId}`, {
        method: "PUT",
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, WAREHOUSE_UI_TEXT.actionFailed)) }
      toast.success(WAREHOUSE_UI_TEXT.approvedSuccess)
      load()
      if (detailData?.id === transferId) {
        setDetailData({ ...detailData, status: "in_transit" })
      }
    } catch (err) { toast.error(err instanceof Error ? (err as Error).message : WAREHOUSE_UI_TEXT.actionFailed) }
  }

  const handleCompleteTransfer = async (transferId: string) => {
    try {
      const res = await apiFetch(`/api/admin/inventory/transfers/${transferId}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "complete" }),
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, "操作失败")) }
      toast.success("调拨已完成")
      load()
      if (detailData?.id === transferId) setDetailData(null)
    } catch (err) { toast.error(err instanceof Error ? (err as Error).message : "操作失败") }
  }

  const handleCancelTransfer = async (transferId: string) => {
    try {
      const res = await apiFetch(`/api/admin/inventory/transfers/${transferId}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "cancel" }),
      })
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(extractErrorMessage(err, "操作失败")) }
      toast.success("调拨已取消")
      load()
      if (detailData?.id === transferId) setDetailData(null)
    } catch (err) { toast.error(err instanceof Error ? (err as Error).message : "操作失败") }
  }

  const openDetail = async (transfer: Transfer) => {
    setDetailOpen(true)
    setDetailLoading(true)
    try {
      const res = await apiFetch(`/api/admin/inventory/transfers/${transfer.id}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractErrorMessage(json, "加载详情失败"))
      setDetailData(json.data || null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载详情失败")
    } finally { setDetailLoading(false) }
  }

  if (loading) {
    return (
      <div className="flex"><div className="flex-1 p-8">
          <div className="flex items-center justify-between mb-6">
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-9 w-24" />
          </div>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <Card key={i}>
                <CardHeader className="pb-2">
                  <Skeleton className="h-5 w-32" />
                </CardHeader>
                <CardContent>
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-8 w-16 mt-2" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex"><div className="flex-1 p-8">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-2"><Warehouse className="h-6 w-6" /> 仓库管理</h1>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => load(true)} disabled={refreshing}>
              <ArrowsClockwise className={`h-4 w-4 mr-1 ${refreshing ? "animate-spin" : ""}`} /> 刷新
            </Button>

            {/* Restock dialog */}
            <Dialog open={restockOpen} onOpenChange={(open) => { setRestockOpen(open); if (open) resetRestockIdemKey(); }}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline">
                  <Truck className="h-4 w-4 mr-1" /> 补货
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>从供应商补货</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div>
                    <Label>供应商</Label>
                    <Select value={restockSupplier} onValueChange={setRestockSupplier}>
                      <SelectTrigger><SelectValue placeholder="选择供应商" /></SelectTrigger>
                      <SelectContent>
                        {activeSuppliers.length === 0 ? (
                          <SelectItem value="__none" disabled>暂无供应商，请先添加</SelectItem>
                        ) : activeSuppliers.map((s) => (
                          <SelectItem key={s.id} value={s.id}>{s.code} · {s.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>{t("warehouses.location_label")}</Label>
                    <Select value={restockWarehouse} onValueChange={setRestockWarehouse}>
                      <SelectTrigger><SelectValue placeholder={t("warehouses.location_placeholder")} /></SelectTrigger>
                      <SelectContent>
                        {realWarehouses.map((w) => (
                          <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>{t("products.picker_select")}</Label>
                    <CatalogSkuPicker
                      value={restockSkuOption}
                      typeFilter="physical"
                      onSelect={(opt) => {
                        setRestockSkuOption(opt)
                        setRestockProduct(opt.product_id)
                      }}
                    />
                  </div>
                  <div>
                    <Label>数量</Label>
                    <Input type="number" min="1" value={restockQty}
                      onChange={(e) => { const v = Number(e.target.value); setRestockQty(isNaN(v) || v < 0 ? "" : String(v)); }}
                    />
                  </div>
                  <div>
                    <Label>备注（可选）</Label>
                    <Input value={restockNote} onChange={(e) => setRestockNote(e.target.value)} placeholder="补货原因" />
                  </div>
                  <Button onClick={handleRestock} className="w-full" disabled={restocking}>
                    {restocking ? "补货中..." : "确认补货"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>

            {/* Multi-SKU Transfer dialog */}
            <Dialog open={transferOpen} onOpenChange={setTransferOpen}>
              <DialogTrigger asChild>
                <Button size="sm">
                  <ArrowsLeftRight className="h-4 w-4 mr-1" /> 多SKU调拨
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>多SKU库存调拨</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div className="flex gap-3">
                    <div className="flex-1">
                      <Label>源仓库</Label>
                      <Select value={txFromWh} onValueChange={setTxFromWh}>
                        <SelectTrigger><SelectValue placeholder="选择源仓库" /></SelectTrigger>
                        <SelectContent>
                          {realWarehouses.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="flex-1">
                      <Label>目标仓库</Label>
                      <Select value={txToWh} onValueChange={setTxToWh}>
                        <SelectTrigger><SelectValue placeholder="选择目标仓库" /></SelectTrigger>
                        <SelectContent>
                          {realWarehouses.map(w => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="border rounded-md p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm font-medium">调拨商品</Label>
                      <Button type="button" variant="ghost" size="sm" onClick={addTransferItem}>
                        <Plus className="h-3 w-3 mr-1" /> 添加商品
                      </Button>
                    </div>
                    {txItems.map((item, idx) => (
                      <div key={idx} className="flex items-end gap-2">
                        <div className="flex-1">
                          {idx === 0 && <Label className="text-xs">{t("products.picker_select")}</Label>}
                          <CatalogSkuPicker
                            value={item.skuOption}
                            typeFilter="physical"
                            onSelect={(opt) => updateTransferItemSelection(idx, opt)}
                          />
                        </div>
                        <div className="w-20">
                          {idx === 0 && <Label className="text-xs">数量</Label>}
                          <Input type="number" min="1" value={item.quantity}
                            onChange={(e) => updateTransferItem(idx, "quantity", e.target.value)}
                          />
                        </div>
                        <div className="w-24">
                          {idx === 0 && <Label className="text-xs">单价</Label>}
                          <Input type="number" min="0" step="0.01" value={item.unitCost}
                            onChange={(e) => updateTransferItem(idx, "unitCost", e.target.value)}
                            placeholder="可选"
                          />
                        </div>
                        {txItems.length > 1 && (
                          <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0"
                            onClick={() => removeTransferItem(idx)}>
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="flex gap-3">
                    <div className="flex-1">
                      <Label>运输方式（可选）</Label>
                      <Input value={txShipping} onChange={(e) => setTxShipping(e.target.value)} placeholder="如：陆运、空运" />
                    </div>
                  </div>
                  <div>
                    <Label>备注（可选）</Label>
                    <Input value={txNote} onChange={(e) => setTxNote(e.target.value)} placeholder="调拨原因" />
                  </div>
                  <Button onClick={handleTransfer} className="w-full" disabled={transferring}>
                    {transferring ? "创建调拨中..." : "创建调拨"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>

            {/* Add warehouse button */}
            <Dialog open={addOpen} onOpenChange={setAddOpen}>
              <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> 添加</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>添加仓库/供应商</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div>
                    <Label>类型</Label>
                    <Select value={whType} onValueChange={setWhType}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="warehouse">仓库</SelectItem>
                        <SelectItem value="supplier">供应商</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div><Label>名称</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
                  <div><Label>位置（可选）</Label><Input value={location} onChange={(e) => setLocation(e.target.value)} /></div>
                  <Button onClick={handleAdd} className="w-full" disabled={adding}>
                    {adding ? "添加中..." : "确认添加"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        <Tabs defaultValue="warehouses">
          <TabsList className="mb-4">
            <TabsTrigger value="warehouses">仓库列表 ({allOrdinaryWarehouses.length})</TabsTrigger>
            <TabsTrigger value="suppliers">供应商 ({suppliers.length})</TabsTrigger>
            <TabsTrigger value="transfers">调拨记录 ({transfers.length})</TabsTrigger>
          </TabsList>

          <TabsContent value="warehouses">
            {allOrdinaryWarehouses.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                  <Package className="h-12 w-12 mb-4" />
                  <p className="text-lg font-medium">暂无仓库</p>
                  <p className="text-sm mt-1">点击右上角"添加"创建仓库</p>
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {allOrdinaryWarehouses.map((wh) => (
                  <Card key={wh.id} className={wh.is_active ? "" : "opacity-60"}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-base flex items-center gap-2">
                          <Warehouse className="h-4 w-4 text-blue-600" /> {wh.name}
                        </CardTitle>
                        <Badge variant={wh.is_active ? "default" : "secondary"}>
                          {wh.is_active ? "启用" : "禁用"}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <p className="text-sm text-muted-foreground">{wh.location || "未设置位置"}</p>
                      <div className="grid grid-cols-3 gap-2 rounded-md border bg-muted/20 p-2 text-center text-xs">
                        <div>
                          <div className="text-[11px] text-muted-foreground">{t("warehouses.stat_skus")}</div>
                          <div className="font-mono font-semibold">{wh.sku_count ?? 0}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">{t("warehouses.stat_units")}</div>
                          <div className="font-mono font-semibold">{wh.total_units ?? 0}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-muted-foreground">{t("warehouses.stat_value")}</div>
                          <div className="font-mono font-semibold">${formatMoney(wh.cost_value ?? 0)}</div>
                        </div>
                      </div>
                      {((wh.low_stock_count ?? 0) > 0 || (wh.open_transfers_in ?? 0) > 0 || (wh.open_transfers_out ?? 0) > 0) && (
                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                          {(wh.low_stock_count ?? 0) > 0 && (
                            <Badge variant="outline" className="border-amber-300 text-amber-700 text-[11px]">
                              {translate(locale, "warehouses.stat_low", { count: wh.low_stock_count ?? 0 })}
                            </Badge>
                          )}
                          {((wh.open_transfers_in ?? 0) > 0 || (wh.open_transfers_out ?? 0) > 0) && (
                            <Badge variant="outline" className="border-blue-300 text-blue-700 text-[11px]">
                              {translate(locale, "warehouses.stat_in_transit", {
                                inCount: wh.open_transfers_in ?? 0,
                                outCount: wh.open_transfers_out ?? 0,
                              })}
                            </Badge>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1 pt-1">
                        <Link href={`/admin/inventory?location=${encodeURIComponent(`warehouse:${wh.id}`)}`}>
                          <Button variant="outline" size="sm" className="text-xs h-7">
                            <Package className="h-3.5 w-3.5 mr-1" /> {t("warehouses.view_inventory")}
                          </Button>
                        </Link>
                        <Button variant="ghost" size="sm" className="text-xs h-7" onClick={() => openEditWh(wh)}>
                          <PencilSimple className="h-3.5 w-3.5 mr-1" /> {t("warehouses.edit_title")}
                        </Button>
                        <Button variant="ghost" size="sm" className="text-xs h-7" onClick={() => handleToggle(wh)}>
                          {wh.is_active ? "禁用" : "启用"}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
            <Dialog open={!!editingWh} onOpenChange={(open) => { if (!open) setEditingWh(null) }}>
              <DialogContent>
                <DialogHeader><DialogTitle>{t("warehouses.edit_title")}</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div><Label>{t("warehouses.name_field")}</Label><Input value={editWhName} onChange={(e) => setEditWhName(e.target.value)} /></div>
                  <div><Label>{t("warehouses.location_optional")}</Label><Input value={editWhLocation} onChange={(e) => setEditWhLocation(e.target.value)} /></div>
                  <Button onClick={handleEditWh} className="w-full" disabled={editWhSaving}>
                    {t("warehouses.edit_save")}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </TabsContent>

          <TabsContent value="suppliers">
            <div className="mb-3 flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span>{t("warehouses.suppliers_moved_hint")}</span>
              <Link href="/admin/suppliers">
                <Button size="sm" variant="outline">{t("warehouses.suppliers_manage_link")}</Button>
              </Link>
            </div>
            {suppliers.length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                  <Truck className="h-12 w-12 mb-4" />
                  <p className="text-lg font-medium">暂无供应商</p>
                  <p className="text-sm mt-1">添加仓库时选择类型为"供应商"</p>
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {suppliers.map((s) => (
                  <Card key={s.id} className={`border-dashed ${s.is_active ? "" : "opacity-60"}`}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-base flex items-center gap-2">
                          <Truck className="h-4 w-4 text-green-600" />
                          <Link href={`/admin/suppliers/${s.id}`} className="hover:underline">{s.name}</Link>
                        </CardTitle>
                        <Badge variant={s.is_active ? "outline" : "secondary"}>
                          {s.is_active ? s.code : t("suppliers.inactive")}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <p className="text-sm text-muted-foreground">{s.address || "未设置"}</p>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="transfers" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={transferSearch}
                onChange={(e) => setTransferSearch(e.target.value)}
                placeholder={t("warehouses.transfers_search")}
                className="w-72 h-9"
              />
              <Select value={transferStatusFilter} onValueChange={setTransferStatusFilter}>
                <SelectTrigger className="w-40 h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("warehouses.transfers_status_all")}</SelectItem>
                  <SelectItem value="pending">{t("warehouses.transfers_status_pending")}</SelectItem>
                  <SelectItem value="in_transit">{t("warehouses.transfers_status_in_transit")}</SelectItem>
                  <SelectItem value="completed">{t("warehouses.transfers_status_completed")}</SelectItem>
                  <SelectItem value="cancelled">{t("warehouses.transfers_status_cancelled")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>单号</TableHead>
                      <TableHead>源仓库</TableHead>
                      <TableHead>目标仓库</TableHead>
                      <TableHead>SKU数</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>时间</TableHead>
                      <TableHead className="w-24">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredTransfers.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                          暂无调拨记录
                        </TableCell>
                      </TableRow>
                    ) : filteredTransfers.map((tr) => {
                      const st = statusLabels[tr.status] || { label: tr.status, variant: "secondary" }
                      return (
                        <TableRow key={tr.id}>
                          <TableCell className="font-mono text-xs">{tr.reference_no || String(tr.id || "").slice(0, 8) || "-"}</TableCell>
                          <TableCell>{tr.from_warehouse_name || String(tr.from_warehouse_id || "").slice(0, 8) || "-"}</TableCell>
                          <TableCell>{tr.to_warehouse_name || String(tr.to_warehouse_id || "").slice(0, 8) || "-"}</TableCell>
                          <TableCell>{tr.item_count} 项</TableCell>
                          <TableCell>
                            <Badge variant={st.variant}>{st.label}</Badge>
                          </TableCell>
                          <TableCell className="text-sm">
                            {new Date(tr.created_at).toLocaleString("zh-CN")}
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-1">
                              <Button variant="ghost" size="icon" className="h-8 w-8"
                                onClick={() => openDetail(tr)} title="查看详情">
                                <Eye className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Transfer Detail Dialog */}
        <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                调拨详情
                {detailData?.reference_no && (
                  <span className="ml-2 font-mono text-sm font-normal text-muted-foreground">
                    {detailData.reference_no}
                  </span>
                )}
              </DialogTitle>
              <DialogDescription>
                {detailData && (
                  <span>
                    {detailData.from_warehouse_name || String(detailData.from_warehouse_id || "").slice(0, 8) || "-"}
                    {" → "}
                    {detailData.to_warehouse_name || String(detailData.to_warehouse_id || "").slice(0, 8) || "-"}
                  </span>
                )}
              </DialogDescription>
            </DialogHeader>

            {detailLoading ? (
              <div className="py-8 text-center text-muted-foreground">加载中...</div>
            ) : detailData ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-sm text-muted-foreground">状态：</span>
                    <Badge variant={statusLabels[detailData.status]?.variant || "secondary"}>
                      {statusLabels[detailData.status]?.label || detailData.status}
                    </Badge>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => printTransferSlip(detailData)}>
                      <Printer className="h-3.5 w-3.5 mr-1" /> {t("warehouses.print_slip")}
                    </Button>
                    {detailData.status === "in_transit" && (
                      <>
                        <Button size="sm" onClick={() => handleCompleteTransfer(detailData.id)}>
                          完成调拨
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => handleCancelTransfer(detailData.id)}>
                          取消
                        </Button>
                      </>
                    )}
                    {detailData.status === "pending" && (
                      <>
                        <Button size="sm" onClick={() => handleApproveTransfer(detailData.id)}>
                          {WAREHOUSE_UI_TEXT.approveAndShip}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => handleCancelTransfer(detailData.id)}>
                          取消
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {detailData.shipping_method && (
                  <div className="text-sm">
                    <span className="text-muted-foreground">运输方式：</span>{detailData.shipping_method}
                  </div>
                )}
                {detailData.total_cost && (
                  <div className="text-sm">
                    <span className="text-muted-foreground">总成本：</span>
                    {Number.isFinite(Number(detailData.total_cost)) ? Number(detailData.total_cost).toFixed(2) : "0.00"}
                  </div>
                )}
                {detailData.note && (
                  <div className="text-sm">
                    <span className="text-muted-foreground">备注：</span>{detailData.note}
                  </div>
                )}
                {detailData.completed_at && (
                  <div className="text-sm">
                    <span className="text-muted-foreground">完成时间：</span>
                    {new Date(detailData.completed_at).toLocaleString("zh-CN")}
                  </div>
                )}

                <div>
                  <Label className="text-sm font-medium">调拨商品明细</Label>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>商品</TableHead>
                        <TableHead>数量</TableHead>
                        <TableHead>单价</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detailData.items && detailData.items.length > 0 ? (
                        detailData.items.map((item) => (
                          <TableRow key={item.id}>
                            <TableCell>
                              <div>{item.product_title || String(item.product_id || "").slice(0, 8) || "-"}</div>
                              {(item.variant_title || item.sku) && (
                                <div className="text-xs font-mono text-muted-foreground">
                                  {[item.variant_title, item.sku].filter(Boolean).join(" / ")}
                                </div>
                              )}
                            </TableCell>
                            <TableCell>{item.quantity}</TableCell>
                            <TableCell>
                              {item.unit_cost && Number.isFinite(Number(item.unit_cost)) ? Number(item.unit_cost).toFixed(2) : "-"}
                            </TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={3} className="text-center text-muted-foreground">
                            无明细
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ) : (
              <div className="py-8 text-center text-muted-foreground">加载失败</div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
