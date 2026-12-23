"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useI18n } from "@/contexts/i18n-context"
import { translate } from "@/i18n"
import { formatMoney } from "@/lib/format"
import { apiFetch } from "@/lib/client-api"
import { CatalogSkuPicker, type CatalogSkuOption } from "../_components"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { toast } from "sonner"
import { ArrowsClockwise, ChartBar, ClipboardText, DownloadSimple, MapPin, Package, Plus, ShoppingCart, Storefront, Truck, UploadSimple, Warning, Warehouse } from "@phosphor-icons/react"

interface ValuationSummary {
  total_units: number
  total_cost_value: number
  total_retail_value: number
  missing_cost_skus: number
  by_location: Array<{ location_name: string; units: number; cost_value: number; retail_value: number }>
}

const NONE = "__none__"

interface ProductOption {
  id: string
  title: string
  title_en?: string | null
}

interface VariantOption {
  id: string
  title?: string | null
  sku?: string | null
  barcode?: string | null
}

interface StoreOption {
  id: string
  name: string
  status?: string | null
}

interface WarehouseOption {
  id: string
  name: string
  location?: string | null
  type?: string | null
  is_active?: boolean | null
}

interface InventoryRecord {
  id: string
  product_id: string
  variant_id?: string | null
  store_id?: string | null
  warehouse_id?: string | null
  stock: number
  low_stock_threshold: number
  updated_at: string
  location_label?: string
  products: {
    id: string
    title: string
    title_en?: string | null
    type: string
    status: string
  } | null
  variants?: {
    id: string
    title?: string | null
    sku?: string | null
    barcode?: string | null
  } | null
  stores?: {
    id: string
    name?: string | null
  } | null
  warehouses?: {
    id: string
    name?: string | null
    location?: string | null
  } | null
}

interface StockTransaction {
  id: string
  type: string
  quantity: number
  before_stock: number
  after_stock: number
  note?: string | null
  created_at: string
  product_id?: string
  product_title?: string | null
  variant_title?: string | null
  variant_sku?: string | null
  warehouse_id?: string | null
  store_id?: string | null
  warehouse_name?: string | null
  store_name?: string | null
  reference_type?: string | null
  reference_id?: string | null
  operator_name?: string | null
  location_attributed?: number | boolean
}

interface ReplenishmentSuggestion {
  inventory_id: string
  product_id: string
  variant_id: string | null
  product_title: string
  variant_title: string | null
  variant_sku: string | null
  store_id: string | null
  warehouse_id: string | null
  location_label: string | null
  stock: number
  low_stock_threshold: number
  in_transit_qty: number
  target_stock: number
  net_needed: number
  suggested_packs: number
  suggested_units: number
  preferred_quote: {
    id: string
    supplier_id: string
    supplier_name: string
    supplier_code: string
    supplier_sku: string | null
    purchase_unit: string
    pack_size: number
    moq: number
    unit_price: string
    currency: string
    lead_time_days: number | null
    is_preferred: boolean
  } | null
}

interface ReceiptLotRow {
  id: string
  lot_number: string | null
  product_id: string
  variant_id: string | null
  accepted_qty: number
  rejected_qty: number
  rejection_reason: string | null
  unit_cost: string
  receipt_id: string
  receipt_number: string
  received_at: string
  purchase_order_id: string
  po_number: string
  currency: string
  supplier_id: string | null
  supplier_name: string | null
  product_title: string | null
  variant_title: string | null
  variant_sku: string | null
  warehouse_name: string | null
  store_name: string | null
}

type ActionType = "in" | "out" | "adjust"
type LocationType = "store" | "warehouse"

function variantLabel(variant?: VariantOption | InventoryRecord["variants"] | null) {
  if (!variant) return "默认"
  const name = variant.title || "未命名变体"
  return variant.sku ? `${name} / ${variant.sku}` : name
}

function recordSearchText(item: InventoryRecord) {
  return [
    item.products?.title,
    item.products?.title_en,
    item.variants?.title,
    item.variants?.sku,
    item.variants?.barcode,
    item.stores?.name,
    item.warehouses?.name,
    item.warehouses?.location,
    item.location_label,
  ].filter(Boolean).join(" ").toLowerCase()
}

function createClientIdempotencyKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID()
  return `idem-${Math.random().toString(36).slice(2, 12)}`
}

export default function AdminInventoryPage() {
  const { t, locale } = useI18n()
  const pendingVariantFromUrl = useRef<string | null>(null)
  const [inventory, setInventory] = useState<InventoryRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState("")
  const [lowStockOnly, setLowStockOnly] = useState(false)
  const [alertFilter, setAlertFilter] = useState<"all" | "out" | "low" | "urgent">("all")
  const [locationFilter, setLocationFilter] = useState("all")
  const [quickMoveItem, setQuickMoveItem] = useState<InventoryRecord | null>(null)
  const [quickMoveMode, setQuickMoveMode] = useState<ActionType>("in")
  const [quickMoveQty, setQuickMoveQty] = useState("1")
  const [quickMoveNote, setQuickMoveNote] = useState("")
  const [quickMoveBusy, setQuickMoveBusy] = useState(false)
  const [inTransitTotal, setInTransitTotal] = useState(0)
  const [inTransitBySku, setInTransitBySku] = useState<Map<string, number>>(new Map())
  const [exporting, setExporting] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [actionType, setActionType] = useState<ActionType>("in")
  const [selectedProduct, setSelectedProduct] = useState("")
  const [selectedVariant, setSelectedVariant] = useState(NONE)
  const [selectedSkuOption, setSelectedSkuOption] = useState<CatalogSkuOption | null>(null)
  const [locationType, setLocationType] = useState<LocationType>("warehouse")
  const [selectedStore, setSelectedStore] = useState(NONE)
  const [selectedWarehouse, setSelectedWarehouse] = useState(NONE)
  const [quantity, setQuantity] = useState("")
  const [note, setNote] = useState("")
  const [submitIdemKey, setSubmitIdemKey] = useState("")
  const [submitting, setSubmitting] = useState(false)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyItem, setHistoryItem] = useState<InventoryRecord | null>(null)
  const [historyIncludeAll, setHistoryIncludeAll] = useState(false)
  const [historyTitle, setHistoryTitle] = useState("")
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyData, setHistoryData] = useState<StockTransaction[]>([])

  const [allProducts, setAllProducts] = useState<ProductOption[]>([])
  const [variants, setVariants] = useState<VariantOption[]>([])
  const [stores, setStores] = useState<StoreOption[]>([])
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([])
  const [thresholdItem, setThresholdItem] = useState<InventoryRecord | null>(null)
  const [thresholdValue, setThresholdValue] = useState("")
  const [thresholdSaving, setThresholdSaving] = useState(false)

  // Smart Replenishment Workbench
  const [replenishOpen, setReplenishOpen] = useState(false)
  const [replenishLoading, setReplenishLoading] = useState(false)
  const [replenishRows, setReplenishRows] = useState<ReplenishmentSuggestion[]>([])
  const [replenishSelected, setReplenishSelected] = useState<Record<string, boolean>>({})
  const [replenishPacks, setReplenishPacks] = useState<Record<string, string>>({})
  const [replenishFallbackWh, setReplenishFallbackWh] = useState("")
  const [replenishNote, setReplenishNote] = useState("")
  const [replenishBusy, setReplenishBusy] = useState(false)
  const [replenishCreated, setReplenishCreated] = useState<Array<{ id: string; number: string; currency: string; item_count: number }>>([])

  const openReplenish = async () => {
    setReplenishOpen(true)
    setReplenishLoading(true)
    setReplenishCreated([])
    setReplenishNote("")
    if (!replenishFallbackWh && warehouses[0]) {
      setReplenishFallbackWh(warehouses[0].id)
    }
    try {
      const res = await apiFetch("/api/admin/inventory/replenishment")
      const json = await res.json().catch(() => ({}))
      const list = Array.isArray(json.data) ? (json.data as ReplenishmentSuggestion[]) : []
      setReplenishRows(list)
      const initSel: Record<string, boolean> = {}
      const initPacks: Record<string, string> = {}
      for (const row of list) {
        initPacks[row.inventory_id] = String(row.suggested_packs > 0 ? row.suggested_packs : (row.preferred_quote?.moq || 1))
        initSel[row.inventory_id] = Boolean(row.preferred_quote && row.suggested_packs > 0)
      }
      setReplenishSelected(initSel)
      setReplenishPacks(initPacks)
    } catch {
      setReplenishRows([])
    } finally {
      setReplenishLoading(false)
    }
  }

  const replenishSelectedItems = useMemo(() => {
    return replenishRows.filter((r) => {
      if (!replenishSelected[r.inventory_id] || !r.preferred_quote) return false
      const qty = Number(replenishPacks[r.inventory_id] || 0)
      return Number.isInteger(qty) && qty > 0
    })
  }, [replenishRows, replenishSelected, replenishPacks])

  const replenishSupplierCount = useMemo(() => {
    return new Set(replenishSelectedItems.map((r) => r.preferred_quote?.supplier_id).filter(Boolean)).size
  }, [replenishSelectedItems])

  const submitReplenishment = async () => {
    if (replenishSelectedItems.length === 0) {
      toast.error(t("inventory.replenish_none_selected"))
      return
    }
    setReplenishBusy(true)
    try {
      const res = await apiFetch("/api/admin/inventory/replenishment", {
        method: "POST",
        body: JSON.stringify({
          fallback_warehouse_id: replenishFallbackWh || warehouses[0]?.id || null,
          notes: replenishNote.trim() || null,
          items: replenishSelectedItems.map((row) => ({
            product_id: row.product_id,
            variant_id: row.variant_id,
            supplier_id: row.preferred_quote!.supplier_id,
            supplier_product_id: row.preferred_quote!.id,
            supplier_sku: row.preferred_quote!.supplier_sku,
            warehouse_id: row.warehouse_id || replenishFallbackWh || warehouses[0]?.id || null,
            purchase_unit: row.preferred_quote!.purchase_unit,
            pack_size: row.preferred_quote!.pack_size,
            purchase_qty: Number(replenishPacks[row.inventory_id] || 1),
            pack_price: row.preferred_quote!.unit_price,
            currency: row.preferred_quote!.currency,
          })),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : t("common.unexpected_error"))
      }
      const created = Array.isArray(json.data?.created) ? json.data.created : []
      const errs = Array.isArray(json.data?.errors) ? json.data.errors as Array<{ message?: string }> : []
      setReplenishCreated(created)
      if (created.length > 0) {
        toast.success(translate(locale, "inventory.replenish_created", { count: created.length }))
        void loadInventory()
      } else if (errs.length > 0) {
        toast.error(errs[0]?.message || t("common.unexpected_error"))
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"))
    } finally {
      setReplenishBusy(false)
    }
  }

  // Valuation & Stocktake (Cycle Count)
  const [valuationOpen, setValuationOpen] = useState(false)
  const [valuation, setValuation] = useState<ValuationSummary | null>(null)
  const [valuationLoading, setValuationLoading] = useState(false)
  const [stocktakeOpen, setStocktakeOpen] = useState(false)
  const [stocktakeCounts, setStocktakeCounts] = useState<Record<string, string>>({})
  const [stocktakeNote, setStocktakeNote] = useState("")
  const [stocktakeApplying, setStocktakeApplying] = useState(false)

  // Tabs: stock | ledger | lots
  const [activeTab, setActiveTab] = useState("stock")
  const [ledgerRows, setLedgerRows] = useState<StockTransaction[]>([])
  const [ledgerLoading, setLedgerLoading] = useState(false)
  const [ledgerSearch, setLedgerSearch] = useState("")
  const [ledgerType, setLedgerType] = useState("all")
  const [ledgerLocation, setLedgerLocation] = useState("all")
  const [ledgerFrom, setLedgerFrom] = useState("")
  const [ledgerTo, setLedgerTo] = useState("")
  const [ledgerPage, setLedgerPage] = useState(1)
  const [ledgerTotal, setLedgerTotal] = useState(0)
  const [ledgerExporting, setLedgerExporting] = useState(false)
  const ledgerPageSize = 30

  const [lotRows, setLotRows] = useState<ReceiptLotRow[]>([])
  const [lotsLoading, setLotsLoading] = useState(false)
  const [lotSearch, setLotSearch] = useState("")
  const [lotFrom, setLotFrom] = useState("")
  const [lotTo, setLotTo] = useState("")
  const [lotIncludeUnlabeled, setLotIncludeUnlabeled] = useState(false)
  const [lotPage, setLotPage] = useState(1)
  const [lotTotal, setLotTotal] = useState(0)
  const lotPageSize = 25

  const loadLedger = useCallback(async () => {
    setLedgerLoading(true)
    try {
      const params = new URLSearchParams()
      params.set("page", String(ledgerPage))
      params.set("pageSize", String(ledgerPageSize))
      if (ledgerSearch.trim()) params.set("search", ledgerSearch.trim())
      if (ledgerType !== "all") params.set("type", ledgerType)
      if (ledgerLocation !== "all") params.set("location", ledgerLocation)
      if (ledgerFrom) params.set("from", ledgerFrom)
      if (ledgerTo) params.set("to", ledgerTo)
      const res = await apiFetch(`/api/admin/inventory/transactions?${params.toString()}`)
      const json = await res.json().catch(() => ({}))
      setLedgerRows(Array.isArray(json.data) ? (json.data as StockTransaction[]) : [])
      setLedgerTotal(Number(json.total || 0))
    } catch {
      setLedgerRows([])
      setLedgerTotal(0)
    } finally {
      setLedgerLoading(false)
    }
  }, [ledgerPage, ledgerSearch, ledgerType, ledgerLocation, ledgerFrom, ledgerTo])

  const exportLedgerCsv = async () => {
    setLedgerExporting(true)
    try {
      const params = new URLSearchParams()
      if (ledgerSearch.trim()) params.set("search", ledgerSearch.trim())
      if (ledgerType !== "all") params.set("type", ledgerType)
      if (ledgerLocation !== "all") params.set("location", ledgerLocation)
      if (ledgerFrom) params.set("from", ledgerFrom)
      if (ledgerTo) params.set("to", ledgerTo)
      const res = await apiFetch(`/api/admin/inventory/transactions/export?${params.toString()}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement("a")
      link.href = url
      link.download = "inventory-movements.csv"
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch {
      toast.error(t("inventory.export_failed"))
    } finally {
      setLedgerExporting(false)
    }
  }

  const loadLots = useCallback(async () => {
    setLotsLoading(true)
    try {
      const params = new URLSearchParams()
      params.set("page", String(lotPage))
      params.set("pageSize", String(lotPageSize))
      if (lotSearch.trim()) params.set("search", lotSearch.trim())
      if (lotFrom) params.set("from", lotFrom)
      if (lotTo) params.set("to", lotTo)
      if (lotIncludeUnlabeled) params.set("include_unlabeled", "true")
      const res = await apiFetch(`/api/admin/inventory/lots?${params.toString()}`)
      const json = await res.json().catch(() => ({}))
      setLotRows(Array.isArray(json.data) ? (json.data as ReceiptLotRow[]) : [])
      setLotTotal(Number(json.total || 0))
    } catch {
      setLotRows([])
      setLotTotal(0)
    } finally {
      setLotsLoading(false)
    }
  }, [lotPage, lotSearch, lotFrom, lotTo, lotIncludeUnlabeled])

  useEffect(() => {
    if (activeTab === "ledger") void loadLedger()
  }, [activeTab, loadLedger])

  useEffect(() => {
    if (activeTab === "lots") void loadLots()
  }, [activeTab, loadLots])

  const openValuation = async () => {
    setValuationOpen(true)
    setValuationLoading(true)
    try {
      const res = await apiFetch("/api/admin/inventory/valuation")
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.data) setValuation(json.data)
    } catch (err) {
      console.warn("[admin/inventory] failed to load valuation:", err)
    } finally { setValuationLoading(false) }
  }

  const loadInventory = async () => {
    try {
      const [res, transitRes] = await Promise.all([
        apiFetch("/api/admin/inventory"),
        apiFetch("/api/admin/purchase-orders?summary=in_transit").catch(() => null),
      ])
      const json = await res.json()
      setInventory(json.data || [])
      if (transitRes?.ok) {
        const tJson = await transitRes.json().catch(() => ({}))
        const summary = tJson?.data as {
          in_transit_qty?: number
          by_sku?: Array<{ product_id: string; variant_id: string | null; warehouse_id: string | null; in_transit_qty: number }>
        } | undefined
        setInTransitTotal(Number(summary?.in_transit_qty || 0))
        const nextMap = new Map<string, number>()
        for (const row of summary?.by_sku || []) {
          const exactKey = `${row.product_id}|${row.variant_id || ""}|${row.warehouse_id || ""}`
          nextMap.set(exactKey, (nextMap.get(exactKey) || 0) + Number(row.in_transit_qty || 0))
        }
        setInTransitBySku(nextMap)
      }
    } catch {
      toast.error("加载库存失败")
    } finally {
      setLoading(false)
    }
  }

  const handleExportCsv = async () => {
    setExporting(true)
    try {
      const params = new URLSearchParams()
      if (locationFilter !== "all") params.set("location", locationFilter)
      if (lowStockOnly) params.set("low_stock_only", "true")
      if (search.trim()) params.set("search", search.trim())
      const res = await apiFetch(`/api/admin/inventory/export?${params.toString()}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement("a")
      link.href = url
      link.download = "inventory-export.csv"
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch {
      toast.error(t("inventory.export_failed"))
    } finally {
      setExporting(false)
    }
  }

  useEffect(() => {
    loadInventory()
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get("view") === "low_stock") {
      setLowStockOnly(true)
    }
    const loc = params.get("location")
    if (loc) setLocationFilter(loc)
    const tab = params.get("tab")
    if (tab === "ledger" || tab === "lots") setActiveTab(tab)
    const productId = params.get("product_id")
    if (!productId) return

    const variantId = params.get("variant_id")
    const action = params.get("action")
    pendingVariantFromUrl.current = variantId || null
    setSelectedProduct(productId)
    if (action === "in" || action === "out" || action === "adjust") {
      setActionType(action)
    }
    setDialogOpen(true)
    setNote("Opened from product variant editor")
  }, [])

  useEffect(() => {
    Promise.all([
      apiFetch("/api/admin/products?pageSize=500").then((r) => r.json()),
      apiFetch("/api/admin/stores").then((r) => r.json()),
      apiFetch("/api/admin/warehouses?type=warehouse").then((r) => r.json()),
    ])
      .then(([productJson, storeJson, warehouseJson]) => {
        setAllProducts(productJson.data || [])
        setStores(storeJson.data || [])
        setWarehouses((warehouseJson.data || []).filter((w: { type?: string; is_active?: boolean }) => w.type !== "supplier" && w.is_active !== false))
      })
      .catch(() => toast.error("加载商品或地点失败"))
  }, [])

  useEffect(() => {
    setSelectedVariant(NONE)
    if (!selectedProduct) {
      setVariants([])
      return
    }
    apiFetch(`/api/admin/products/${selectedProduct}/variants`)
      .then((r) => r.json())
      .then((json) => {
        const data = json.data || []
        setVariants(data)
        const pendingVariant = pendingVariantFromUrl.current
        if (pendingVariant && data.some((variant: VariantOption) => variant.id === pendingVariant)) {
          setSelectedVariant(pendingVariant)
          pendingVariantFromUrl.current = null
        }
      })
      .catch(() => setVariants([]))
  }, [selectedProduct])

  useEffect(() => {
    if (locationType !== "store") setSelectedStore(NONE)
    if (locationType !== "warehouse") setSelectedWarehouse(NONE)
  }, [locationType])

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return inventory.filter((item) => {
      if (lowStockOnly && item.stock > item.low_stock_threshold) return false
      if (alertFilter === "out" && item.stock > 0) return false
      if (alertFilter === "low" && (item.stock <= 0 || item.stock > item.low_stock_threshold)) return false
      if (alertFilter === "urgent") {
        const key = `${item.product_id}|${item.variant_id || ""}|${item.warehouse_id || ""}`
        const transit = inTransitBySku.get(key) || 0
        if (item.stock + transit > item.low_stock_threshold) return false
      }
      if (locationFilter === "unattributed" && (item.store_id || item.warehouse_id)) return false
      if (locationFilter.startsWith("store:") && item.store_id !== locationFilter.slice("store:".length)) return false
      if (locationFilter.startsWith("warehouse:") && item.warehouse_id !== locationFilter.slice("warehouse:".length)) return false
      if (keyword && !recordSearchText(item).includes(keyword)) return false
      return true
    })
  }, [inventory, search, lowStockOnly, alertFilter, inTransitBySku, locationFilter])

  const urgentUncoveredCount = useMemo(() => {
    return inventory.filter((item) => {
      const key = `${item.product_id}|${item.variant_id || ""}|${item.warehouse_id || ""}`
      const transit = inTransitBySku.get(key) || 0
      return item.stock + transit <= item.low_stock_threshold
    }).length
  }, [inventory, inTransitBySku])

  const openQuickMove = (item: InventoryRecord) => {
    setQuickMoveItem(item)
    setQuickMoveMode("in")
    setQuickMoveQty("1")
    setQuickMoveNote("")
  }

  const submitQuickMove = async () => {
    if (!quickMoveItem) return
    const qty = Number(quickMoveQty)
    if (!Number.isInteger(qty) || qty < 0 || (quickMoveMode !== "adjust" && qty <= 0)) {
      toast.error(t("products.stock_non_negative_integer"))
      return
    }
    setQuickMoveBusy(true)
    try {
      const res = await apiFetch("/api/admin/inventory", {
        method: "POST",
        body: JSON.stringify({
          action: quickMoveMode,
          product_id: quickMoveItem.product_id,
          variant_id: quickMoveItem.variant_id || null,
          store_id: quickMoveItem.store_id || null,
          warehouse_id: quickMoveItem.warehouse_id || null,
          quantity: qty,
          note: quickMoveNote.trim() || undefined,
          idempotency_key: createClientIdempotencyKey(),
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("common.unexpected_error"))
      }
      toast.success(t("common.saved"))
      setQuickMoveItem(null)
      loadInventory()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"))
    } finally {
      setQuickMoveBusy(false)
    }
  }

  const handleStocktakeCsvFile = async (file: File) => {
    const text = await file.text()
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const skuMap = new Map<string, InventoryRecord>()
    for (const item of filtered) {
      if (item.variants?.sku) skuMap.set(item.variants.sku.trim().toLowerCase(), item)
      if (item.variants?.barcode) skuMap.set(item.variants.barcode.trim().toLowerCase(), item)
    }
    let matched = 0
    let unmatched = 0
    const nextCounts: Record<string, string> = { ...stocktakeCounts }
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""))
      if (cols.length < 2) continue
      const key = cols[0].toLowerCase()
      const val = Number(cols[1])
      if (i === 0 && !Number.isFinite(val)) continue // skip header row
      if (!Number.isInteger(val) || val < 0) {
        unmatched += 1
        continue
      }
      const row = skuMap.get(key)
      if (row) {
        nextCounts[row.id] = String(val)
        matched += 1
      } else {
        unmatched += 1
      }
    }
    setStocktakeCounts(nextCounts)
    toast.success(translate(locale, "inventory.stocktake_csv_loaded", { matched, unmatched }))
  }

  const downloadStocktakeTemplate = () => {
    const header = "SKU,Counted\n"
    const sample = filtered
      .filter((i) => i.variants?.sku || i.variants?.barcode)
      .slice(0, 100)
      .map((i) => `${i.variants?.sku || i.variants?.barcode},${i.stock}`)
      .join("\n")
    const blob = new Blob([`\uFEFF${header}${sample}`], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "stocktake-template.csv"
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  const openStocktake = () => {
    const initial: Record<string, string> = {}
    for (const item of filtered.slice(0, 100)) {
      initial[item.id] = String(item.stock)
    }
    setStocktakeCounts(initial)
    setStocktakeNote("")
    setStocktakeOpen(true)
  }

  const stocktakeChanges = useMemo(() => {
    const list: Array<{ item: InventoryRecord; counted: number; diff: number }> = []
    for (const item of filtered) {
      const raw = stocktakeCounts[item.id]
      if (raw === undefined || raw.trim() === "") continue
      const parsed = Number(raw)
      if (!Number.isInteger(parsed) || parsed < 0) continue
      if (parsed !== item.stock) {
        list.push({ item, counted: parsed, diff: parsed - item.stock })
      }
    }
    return list
  }, [filtered, stocktakeCounts])

  const applyStocktake = async () => {
    if (stocktakeChanges.length === 0) {
      toast.info(t("inventory.stocktake_no_changes"))
      return
    }
    setStocktakeApplying(true)
    let ok = 0
    let fail = 0
    for (const change of stocktakeChanges) {
      try {
        const res = await apiFetch("/api/admin/inventory", {
          method: "POST",
          body: JSON.stringify({
            action: "adjust",
            product_id: change.item.product_id,
            variant_id: change.item.variant_id || null,
            store_id: change.item.store_id || null,
            warehouse_id: change.item.warehouse_id || null,
            quantity: change.counted,
            note: stocktakeNote.trim() || "Cycle count",
            idempotency_key: `stocktake-${change.item.id}-${Date.now()}`,
          }),
        })
        if (res.ok) ok += 1
        else fail += 1
      } catch {
        fail += 1
      }
    }
    setStocktakeApplying(false)
    toast.success(translate(locale, "inventory.stocktake_done", { ok, fail }))
    setStocktakeOpen(false)
    loadInventory()
  }

  const lowStockItems = inventory.filter((item) => item.stock > 0 && item.stock <= item.low_stock_threshold)
  const outOfStockItems = inventory.filter((item) => item.stock <= 0)
  const totalStock = inventory.reduce((sum, item) => sum + Number(item.stock || 0), 0)

  const resetForm = () => {
    setSelectedProduct("")
    setSelectedVariant(NONE)
    setSelectedSkuOption(null)
    setLocationType("warehouse")
    setSelectedStore(NONE)
    setSelectedWarehouse(NONE)
    setQuantity("")
    setNote("")
    setSubmitIdemKey(createClientIdempotencyKey())
  }

  const handleSubmit = async () => {
    const parsedQuantity = Number(quantity)
    if (!selectedProduct || !Number.isInteger(parsedQuantity) || parsedQuantity < 0) {
      toast.error("请选择商品并输入有效数量")
      return
    }
    if (variants.length > 0 && selectedVariant === NONE) {
      toast.error(t("inventory.variant_required_hint"))
      return
    }
    if (actionType !== "adjust" && parsedQuantity <= 0) {
      toast.error("入库和出库数量必须大于 0")
      return
    }
    if (locationType === "store" && selectedStore === NONE) {
      toast.error(t("inventory.location_required_hint"))
      return
    }
    if (locationType === "warehouse" && selectedWarehouse === NONE) {
      toast.error(t("inventory.location_required_hint"))
      return
    }

    const idemKey = submitIdemKey || createClientIdempotencyKey()
    if (!submitIdemKey) setSubmitIdemKey(idemKey)

    setSubmitting(true)
    try {
      const res = await apiFetch("/api/admin/inventory", {
        method: "POST",
        body: JSON.stringify({
          action: actionType,
          product_id: selectedProduct,
          variant_id: selectedVariant === NONE ? null : selectedVariant,
          store_id: locationType === "store" ? selectedStore : null,
          warehouse_id: locationType === "warehouse" ? selectedWarehouse : null,
          quantity: parsedQuantity,
          note,
          idempotency_key: idemKey,
        }),
      })
      if (!res.ok) {
        const err = await res.json()
        throw new Error(typeof err.error === "string" ? err.error : err.error?.message || "操作失败")
      }
      toast.success(actionType === "in" ? "入库成功" : actionType === "out" ? "出库成功" : "库存已调整")
      setDialogOpen(false)
      resetForm()
      loadInventory()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败")
    } finally {
      setSubmitting(false)
    }
  }

  const openThresholdDialog = (item: InventoryRecord) => {
    setThresholdItem(item)
    setThresholdValue(String(item.low_stock_threshold ?? 0))
  }

  const handleSaveThreshold = async () => {
    if (!thresholdItem) return
    const nextVal = Number(thresholdValue)
    if (!Number.isInteger(nextVal) || nextVal < 0) {
      toast.error(t("products.stock_non_negative_integer"))
      return
    }
    setThresholdSaving(true)
    try {
      const res = await apiFetch("/api/admin/inventory", {
        method: "PATCH",
        body: JSON.stringify({
          inventory_id: thresholdItem.id,
          low_stock_threshold: nextVal,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("common.unexpected_error"))
      }
      toast.success(t("inventory.threshold_saved"))
      setThresholdItem(null)
      loadInventory()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"))
    } finally {
      setThresholdSaving(false)
    }
  }

  const loadHistory = async (item: InventoryRecord, includeAll = false) => {
    const params = new URLSearchParams({ product_id: item.product_id })
    params.set("variant_id", item.variant_id || "")
    if (!includeAll) {
      params.set("location_scope", "exact")
      params.set("warehouse_id", item.warehouse_id || "")
      params.set("store_id", item.store_id || "")
    } else {
      params.set("location_scope", "all")
    }
    setHistoryItem(item)
    setHistoryIncludeAll(includeAll)
    setHistoryTitle([
      item.products?.title || "未知商品",
      item.variants ? variantLabel(item.variants) : null,
      includeAll ? null : (item.location_label || t("inventory.location_unattributed")),
    ].filter(Boolean).join(" / "))
    setHistoryLoading(true)
    setHistoryOpen(true)
    try {
      const res = await apiFetch(`/api/admin/inventory/transactions?${params.toString()}`)
      const json = await res.json()
      setHistoryData(json.data || [])
    } catch {
      toast.error("加载历史失败")
      setHistoryData([])
    } finally {
      setHistoryLoading(false)
    }
  }

  const typeLabel: Record<string, string> = {
    in: t("inventory.ledger_type_in"),
    out: t("inventory.ledger_type_out"),
    restock: t("inventory.ledger_type_restock"),
    adjust: t("inventory.ledger_type_adjust"),
    transfer_in: t("inventory.ledger_type_transfer_in"),
    transfer_out: t("inventory.ledger_type_transfer_out"),
    transfer_revert: t("inventory.ledger_type_transfer_revert"),
  }
  const typeColor: Record<string, string> = {
    in: "text-green-700 bg-green-50",
    out: "text-red-700 bg-red-50",
    restock: "text-blue-700 bg-blue-50",
    adjust: "text-amber-700 bg-amber-50",
    transfer_in: "text-teal-700 bg-teal-50",
    transfer_out: "text-indigo-700 bg-indigo-50",
    transfer_revert: "text-orange-700 bg-orange-50",
  }

  if (loading) {
    return (
      <div className="flex min-w-0 w-full">
        <div className="min-w-0 flex-1 p-6 lg:p-8 space-y-4">
          <div className="flex items-center justify-between mb-6">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-9 w-24" />
          </div>
          <Skeleton className="h-96 w-full rounded-lg" />
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 w-full">
      <div className="min-w-0 flex-1 p-6 lg:p-8">
        <div className="mb-8">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Package className="h-6 w-6" /> 库存管理
          </h1>
          <p className="text-muted-foreground mt-1">按商品、变体、门店和仓库管理可售库存。</p>
        </div>

        <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">库存行</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{inventory.length}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">库存总数</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{totalStock}</div>
            </CardContent>
          </Card>
          <Card className={lowStockItems.length > 0 ? "border-amber-300" : ""}>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground flex items-center gap-1">
                <Warning className="h-3 w-3" /> 低库存
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className={`text-2xl font-bold ${lowStockItems.length > 0 ? "text-amber-600" : ""}`}>
                {lowStockItems.length}
              </div>
            </CardContent>
          </Card>
          <Card className={outOfStockItems.length > 0 ? "border-red-300" : ""}>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground">缺货</CardTitle>
            </CardHeader>
            <CardContent>
              <div className={`text-2xl font-bold ${outOfStockItems.length > 0 ? "text-red-600" : ""}`}>
                {outOfStockItems.length}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm text-muted-foreground flex items-center gap-1">
                <Truck className="h-3.5 w-3.5" /> {t("inventory.in_transit_kpi")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-blue-600">{inTransitTotal}</div>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList>
            <TabsTrigger value="stock">{t("inventory.tab_stock")}</TabsTrigger>
            <TabsTrigger value="ledger">{t("inventory.tab_ledger")}</TabsTrigger>
            <TabsTrigger value="lots">{t("inventory.tab_lots")}</TabsTrigger>
          </TabsList>

          <TabsContent value="stock" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Input
              placeholder="搜索商品、SKU、条码、门店或仓库..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="w-full sm:w-80 max-w-full"
            />
            <Select value={locationFilter} onValueChange={setLocationFilter}>
              <SelectTrigger className="w-44 h-9">
                <SelectValue placeholder={t("inventory.location_all")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("inventory.location_all")}</SelectItem>
                <SelectItem value="unattributed">{t("inventory.location_unattributed_filter")}</SelectItem>
                {warehouses.map((w) => (
                  <SelectItem key={`warehouse:${w.id}`} value={`warehouse:${w.id}`}>{w.name}</SelectItem>
                ))}
                {stores.map((s) => (
                  <SelectItem key={`store:${s.id}`} value={`store:${s.id}`}>{s.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant={alertFilter === "out" ? "destructive" : "outline"}
              size="sm"
              onClick={() => { setLowStockOnly(false); setAlertFilter((prev) => (prev === "out" ? "all" : "out")) }}
            >
              {translate(locale, "inventory.alert_out", { count: outOfStockItems.length })}
            </Button>
            <Button
              type="button"
              variant={alertFilter === "low" || lowStockOnly ? "default" : "outline"}
              size="sm"
              onClick={() => { setLowStockOnly(false); setAlertFilter((prev) => (prev === "low" ? "all" : "low")) }}
            >
              {translate(locale, "inventory.alert_low", { count: lowStockItems.length })}
            </Button>
            <Button
              type="button"
              variant={alertFilter === "urgent" ? "default" : "outline"}
              size="sm"
              onClick={() => { setLowStockOnly(false); setAlertFilter((prev) => (prev === "urgent" ? "all" : "urgent")) }}
            >
              {translate(locale, "inventory.alert_urgent", { count: urgentUncoveredCount })}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" onClick={() => void openReplenish()}>
              <ShoppingCart className="h-4 w-4 mr-1" /> {t("inventory.replenish_btn")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void openValuation()}>
              <ChartBar className="h-4 w-4 mr-1" /> {t("inventory.valuation_btn")}
            </Button>
            <Button variant="outline" size="sm" onClick={openStocktake}>
              <ClipboardText className="h-4 w-4 mr-1" /> {t("inventory.stocktake_btn")}
            </Button>
            <Button variant="outline" size="sm" onClick={handleExportCsv} disabled={exporting}>
              <DownloadSimple className="h-4 w-4 mr-1" /> {t("inventory.export_csv")}
            </Button>
            <Button variant="outline" size="sm" onClick={loadInventory}>
              <ArrowsClockwise className="h-4 w-4 mr-1" /> 刷新
            </Button>
            <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (open && !submitIdemKey) setSubmitIdemKey(createClientIdempotencyKey()); }}>
              <DialogTrigger asChild>
                <Button size="sm">
                  <Plus className="h-4 w-4 mr-1" /> 入库/出库
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>库存操作</DialogTitle>
                </DialogHeader>
                <div className="grid gap-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label>操作类型</Label>
                      <Select value={actionType} onValueChange={(value) => setActionType(value as ActionType)}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="in">入库</SelectItem>
                          <SelectItem value="out">出库</SelectItem>
                          <SelectItem value="adjust">盘点调整</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label>{actionType === "adjust" ? "目标库存" : "数量"}</Label>
                      <Input
                        type="number"
                        min={actionType === "adjust" ? "0" : "1"}
                        value={quantity}
                        onChange={(event) => setQuantity(event.target.value)}
                      />
                    </div>
                  </div>

                  <div>
                    <Label>{t("products.picker_select")}</Label>
                    <CatalogSkuPicker
                      value={selectedSkuOption}
                      selectedLabel={allProducts.find((p) => p.id === selectedProduct)?.title}
                      onSelect={(opt) => {
                        setSelectedSkuOption(opt)
                        setSelectedProduct(opt.product_id)
                        pendingVariantFromUrl.current = opt.variant_id || null
                        setSelectedVariant(opt.variant_id || NONE)
                      }}
                    />
                  </div>

                  <div>
                    <Label>变体 / SKU</Label>
                    <Select value={selectedVariant} onValueChange={setSelectedVariant} disabled={!selectedProduct || variants.length === 0}>
                      <SelectTrigger>
                        <SelectValue placeholder={variants.length > 0 ? "选择变体" : "该商品无变体"} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>默认商品</SelectItem>
                        {variants.map((variant) => (
                          <SelectItem key={variant.id} value={variant.id}>{variantLabel(variant)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label>库存地点类型</Label>
                      <Select value={locationType} onValueChange={(value) => setLocationType(value as LocationType)}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="warehouse">仓库</SelectItem>
                          <SelectItem value="store">门店</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {locationType === "store" ? (
                      <div>
                        <Label>门店</Label>
                        <Select value={selectedStore} onValueChange={setSelectedStore}>
                          <SelectTrigger><SelectValue placeholder="选择门店" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>选择门店</SelectItem>
                            {stores.map((store) => (
                              <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : (
                      <div>
                        <Label>仓库</Label>
                        <Select value={selectedWarehouse} onValueChange={setSelectedWarehouse} disabled={locationType !== "warehouse"}>
                          <SelectTrigger>
                            <SelectValue placeholder={locationType === "warehouse" ? "选择仓库" : "无需选择"} />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>选择仓库</SelectItem>
                            {warehouses.map((warehouse) => (
                              <SelectItem key={warehouse.id} value={warehouse.id}>{warehouse.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>

                  <div>
                    <Label>备注</Label>
                    <Input value={note} onChange={(event) => setNote(event.target.value)} placeholder="选填" />
                  </div>

                  <Button onClick={handleSubmit} disabled={submitting} className="w-full">
                    {submitting ? "处理中..." : actionType === "in" ? "确认入库" : actionType === "out" ? "确认出库" : "确认调整"}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        <Card className="min-w-0 overflow-hidden">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>商品</TableHead>
                  <TableHead>SKU / 条码</TableHead>
                  <TableHead>地点</TableHead>
                  <TableHead>当前库存</TableHead>
                  <TableHead>{t("inventory.in_transit_col")}</TableHead>
                  <TableHead>预警阈值</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>最后更新</TableHead>
                  <TableHead>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                      暂无库存数据
                    </TableCell>
                  </TableRow>
                ) : (
                  filtered.map((item) => {
                    const isOut = item.stock <= 0
                    const isLow = item.stock > 0 && item.stock <= item.low_stock_threshold
                    const product = item.products
                    return (
                      <TableRow key={item.id} className={isOut ? "bg-red-50" : isLow ? "bg-amber-50" : ""}>
                        <TableCell className="font-medium">
                          <div>{product?.title || "未知商品"}</div>
                          <div className="text-xs text-muted-foreground">{product?.type === "service" ? "咨询服务" : "商品"}</div>
                        </TableCell>
                        <TableCell>
                          <div>{variantLabel(item.variants)}</div>
                          {item.variants?.barcode ? <div className="text-xs text-muted-foreground">{item.variants.barcode}</div> : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            {item.store_id ? <Storefront className="h-4 w-4 text-blue-600" /> : item.warehouse_id ? <Warehouse className="h-4 w-4 text-slate-600" /> : <MapPin className="h-4 w-4 text-muted-foreground" />}
                            <span>{item.location_label || "未指定地点"}</span>
                            {!item.store_id && !item.warehouse_id && (
                              <Badge variant="outline" className="text-[11px] border-amber-300 text-amber-700">
                                {t("inventory.location_unattributed")}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className={`font-bold ${isOut ? "text-red-600" : isLow ? "text-amber-600" : ""}`}>
                            {item.stock}
                          </span>
                        </TableCell>
                        <TableCell className="font-mono text-sm">
                          {(() => {
                            const exactKey = `${item.product_id}|${item.variant_id || ""}|${item.warehouse_id || ""}`
                            const qty = inTransitBySku.get(exactKey) || 0
                            return qty > 0 ? <Badge variant="outline" className="border-blue-300 text-blue-700">+{qty}</Badge> : <span className="text-muted-foreground">0</span>
                          })()}
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 font-mono text-xs"
                            title={t("inventory.edit_threshold")}
                            onClick={() => openThresholdDialog(item)}
                          >
                            {item.low_stock_threshold}
                          </Button>
                        </TableCell>
                        <TableCell>
                          {isOut ? (
                            <Badge variant="destructive">缺货</Badge>
                          ) : isLow ? (
                            <Badge variant="outline" className="border-amber-300 text-amber-700">低库存</Badge>
                          ) : (
                            <Badge variant="secondary">正常</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                          {new Date(item.updated_at).toLocaleString("zh-CN")}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => openQuickMove(item)}>
                              {t("inventory.quick_move_btn")}
                            </Button>
                            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => loadHistory(item)}>
                              历史
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
            </div>
          </CardContent>
        </Card>
          </TabsContent>

          <TabsContent value="ledger" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  placeholder={t("inventory.ledger_search_placeholder")}
                  value={ledgerSearch}
                  onChange={(e) => { setLedgerSearch(e.target.value); setLedgerPage(1) }}
                  className="w-64 h-9"
                />
                <Select value={ledgerType} onValueChange={(v) => { setLedgerType(v); setLedgerPage(1) }}>
                  <SelectTrigger className="w-40 h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("inventory.ledger_type_all")}</SelectItem>
                    <SelectItem value="in">{t("inventory.ledger_type_in")}</SelectItem>
                    <SelectItem value="out">{t("inventory.ledger_type_out")}</SelectItem>
                    <SelectItem value="restock">{t("inventory.ledger_type_restock")}</SelectItem>
                    <SelectItem value="adjust">{t("inventory.ledger_type_adjust")}</SelectItem>
                    <SelectItem value="transfer_in">{t("inventory.ledger_type_transfer_in")}</SelectItem>
                    <SelectItem value="transfer_out">{t("inventory.ledger_type_transfer_out")}</SelectItem>
                    <SelectItem value="transfer_revert">{t("inventory.ledger_type_transfer_revert")}</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={ledgerLocation} onValueChange={(v) => { setLedgerLocation(v); setLedgerPage(1) }}>
                  <SelectTrigger className="w-44 h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("inventory.location_all")}</SelectItem>
                    {warehouses.map((w) => (
                      <SelectItem key={`warehouse:${w.id}`} value={`warehouse:${w.id}`}>{w.name}</SelectItem>
                    ))}
                    {stores.map((s) => (
                      <SelectItem key={`store:${s.id}`} value={`store:${s.id}`}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input type="date" value={ledgerFrom} onChange={(e) => { setLedgerFrom(e.target.value); setLedgerPage(1) }} className="w-36 h-9 text-xs" />
                <Input type="date" value={ledgerTo} onChange={(e) => { setLedgerTo(e.target.value); setLedgerPage(1) }} className="w-36 h-9 text-xs" />
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void exportLedgerCsv()} disabled={ledgerExporting}>
                  <DownloadSimple className="h-4 w-4 mr-1" /> {t("inventory.ledger_export_csv")}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void loadLedger()} disabled={ledgerLoading}>
                  <ArrowsClockwise className="h-4 w-4 mr-1" /> {t("common.refresh")}
                </Button>
              </div>
            </div>

            <Card className="min-w-0 overflow-hidden">
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("inventory.ledger_col_time")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_product")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_location")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_type")}</TableHead>
                      <TableHead className="text-right">{t("inventory.ledger_col_qty")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_change")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_ref")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_operator")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_note")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ledgerLoading ? (
                      <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">{t("common.loading")}</TableCell></TableRow>
                    ) : ledgerRows.length === 0 ? (
                      <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">{t("inventory.ledger_empty")}</TableCell></TableRow>
                    ) : ledgerRows.map((tx) => {
                      const loc = [tx.store_name, tx.warehouse_name].filter(Boolean).join(" · ")
                      const delta = Number(tx.after_stock) - Number(tx.before_stock)
                      const refHref = tx.reference_id
                        ? tx.reference_type === "purchase_order"
                          ? `/admin/purchase-orders/${tx.reference_id}`
                          : tx.reference_type === "order"
                            ? `/admin/orders/${tx.reference_id}`
                            : tx.reference_type === "stock_transfer"
                              ? "/admin/warehouses"
                              : null
                        : null
                      return (
                        <TableRow key={tx.id}>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            {new Date(tx.created_at).toLocaleString()}
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium truncate max-w-[200px]">{tx.product_title || tx.product_id?.slice(0, 8) || "—"}</div>
                            {(tx.variant_title || tx.variant_sku) && (
                              <div className="font-mono text-muted-foreground">
                                {[tx.variant_title, tx.variant_sku].filter(Boolean).join(" / ")}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs">
                            {loc || (
                              <Badge variant="outline" className="text-[11px] border-amber-300 text-amber-700">
                                {t("inventory.location_unattributed")}
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell>
                            <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${typeColor[tx.type] || "bg-gray-50 text-gray-600"}`}>
                              {typeLabel[tx.type] || tx.type}
                            </span>
                          </TableCell>
                          <TableCell className={`text-right font-mono text-xs font-semibold ${delta > 0 ? "text-emerald-700" : delta < 0 ? "text-red-600" : ""}`}>
                            {delta > 0 ? `+${delta}` : delta === 0 ? tx.quantity : delta}
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                            {tx.before_stock} → {tx.after_stock}
                          </TableCell>
                          <TableCell className="text-xs font-mono">
                            {refHref ? (
                              <Link href={refHref} className="text-blue-600 hover:underline">
                                {tx.reference_type}:{String(tx.reference_id).slice(0, 8)}
                              </Link>
                            ) : tx.reference_type ? (
                              <span className="text-muted-foreground">
                                {tx.reference_type}{tx.reference_id ? `:${String(tx.reference_id).slice(0, 8)}` : ""}
                              </span>
                            ) : "—"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{tx.operator_name || "—"}</TableCell>
                          <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate" title={tx.note || undefined}>
                            {tx.note || "—"}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            {ledgerTotal > ledgerPageSize && (
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {translate(locale, "inventory.page_info", {
                    page: ledgerPage,
                    totalPages: Math.max(1, Math.ceil(ledgerTotal / ledgerPageSize)),
                    total: ledgerTotal,
                  })}
                </span>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" disabled={ledgerPage <= 1} onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}>
                    {t("common.previous")}
                  </Button>
                  <Button variant="outline" size="sm" disabled={ledgerPage * ledgerPageSize >= ledgerTotal} onClick={() => setLedgerPage((p) => p + 1)}>
                    {t("common.next")}
                  </Button>
                </div>
              </div>
            )}
          </TabsContent>

          <TabsContent value="lots" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  placeholder={t("inventory.lots_search_placeholder")}
                  value={lotSearch}
                  onChange={(e) => { setLotSearch(e.target.value); setLotPage(1) }}
                  className="w-72 h-9"
                />
                <Input type="date" value={lotFrom} onChange={(e) => { setLotFrom(e.target.value); setLotPage(1) }} className="w-36 h-9 text-xs" />
                <Input type="date" value={lotTo} onChange={(e) => { setLotTo(e.target.value); setLotPage(1) }} className="w-36 h-9 text-xs" />
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lotIncludeUnlabeled}
                    onChange={(e) => { setLotIncludeUnlabeled(e.target.checked); setLotPage(1) }}
                  />
                  {t("inventory.lots_include_unlabeled")}
                </label>
              </div>
              <Button variant="outline" size="sm" onClick={() => void loadLots()} disabled={lotsLoading}>
                <ArrowsClockwise className="h-4 w-4 mr-1" /> {t("common.refresh")}
              </Button>
            </div>

            <Card className="min-w-0 overflow-hidden">
              <CardContent className="p-0 overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("inventory.lots_col_lot")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_product")}</TableHead>
                      <TableHead>{t("inventory.lots_col_po")}</TableHead>
                      <TableHead>{t("inventory.lots_col_supplier")}</TableHead>
                      <TableHead>{t("inventory.ledger_col_location")}</TableHead>
                      <TableHead className="text-right">{t("inventory.lots_col_qty")}</TableHead>
                      <TableHead className="text-right">{t("inventory.lots_col_cost")}</TableHead>
                      <TableHead>{t("inventory.lots_col_received")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lotsLoading ? (
                      <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">{t("common.loading")}</TableCell></TableRow>
                    ) : lotRows.length === 0 ? (
                      <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">{t("inventory.lots_empty")}</TableCell></TableRow>
                    ) : lotRows.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-mono text-xs font-semibold">
                          {row.lot_number || "—"}
                        </TableCell>
                        <TableCell className="text-xs">
                          <div className="font-medium truncate max-w-[200px]">{row.product_title || row.product_id.slice(0, 8)}</div>
                          {(row.variant_title || row.variant_sku) && (
                            <div className="font-mono text-muted-foreground">
                              {[row.variant_title, row.variant_sku].filter(Boolean).join(" / ")}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          <Link href={`/admin/purchase-orders/${row.purchase_order_id}`} className="text-blue-600 hover:underline block">
                            {row.po_number}
                          </Link>
                          <div className="text-muted-foreground">{row.receipt_number}</div>
                        </TableCell>
                        <TableCell className="text-xs">
                          {row.supplier_id ? (
                            <Link href={`/admin/suppliers/${row.supplier_id}`} className="text-blue-600 hover:underline">
                              {row.supplier_name || row.supplier_id.slice(0, 8)}
                            </Link>
                          ) : (row.supplier_name || "—")}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {[row.store_name, row.warehouse_name].filter(Boolean).join(" · ") || "—"}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          <span className="text-emerald-700 font-semibold">{row.accepted_qty}</span>
                          {row.rejected_qty > 0 && (
                            <span className="text-red-600 ml-1">/ -{row.rejected_qty}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {row.unit_cost} {row.currency}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {new Date(row.received_at).toLocaleString()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            {lotTotal > lotPageSize && (
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {translate(locale, "inventory.page_info", {
                    page: lotPage,
                    totalPages: Math.max(1, Math.ceil(lotTotal / lotPageSize)),
                    total: lotTotal,
                  })}
                </span>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" disabled={lotPage <= 1} onClick={() => setLotPage((p) => Math.max(1, p - 1))}>
                    {t("common.previous")}
                  </Button>
                  <Button variant="outline" size="sm" disabled={lotPage * lotPageSize >= lotTotal} onClick={() => setLotPage((p) => p + 1)}>
                    {t("common.next")}
                  </Button>
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>

        {/* Smart Replenishment Workbench Dialog */}
        <Dialog open={replenishOpen} onOpenChange={(o) => { if (!replenishBusy) setReplenishOpen(o) }}>
          <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("inventory.replenish_title")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground">{t("inventory.replenish_hint")}</p>
              {replenishCreated.length > 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-xs space-y-1.5">
                  <div className="font-semibold text-emerald-800">
                    {translate(locale, "inventory.replenish_created", { count: replenishCreated.length })}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {replenishCreated.map((po) => (
                      <Link key={po.id} href={`/admin/purchase-orders/${po.id}`} className="inline-flex items-center rounded bg-white px-2 py-1 font-mono text-blue-700 border hover:underline">
                        {po.number} ({po.item_count} · {po.currency})
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">{t("inventory.replenish_fallback_wh")}</Label>
                  <Select value={replenishFallbackWh || NONE} onValueChange={(v) => setReplenishFallbackWh(v === NONE ? "" : v)}>
                    <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>—</SelectItem>
                      {warehouses.map((w) => (
                        <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">{t("inventory.replenish_note")}</Label>
                  <Input className="h-9 text-xs" value={replenishNote} onChange={(e) => setReplenishNote(e.target.value)} />
                </div>
              </div>

              {replenishLoading ? (
                <div className="py-8"><Skeleton className="h-32 w-full" /></div>
              ) : replenishRows.length === 0 ? (
                <div className="py-8 text-center text-sm text-muted-foreground">{t("inventory.replenish_empty")}</div>
              ) : (
                <div className="rounded-lg border overflow-x-auto max-h-80 overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-8" />
                        <TableHead>{t("inventory.ledger_col_product")}</TableHead>
                        <TableHead>{t("inventory.ledger_col_location")}</TableHead>
                        <TableHead className="text-right">{t("inventory.replenish_col_stock")}</TableHead>
                        <TableHead>{t("inventory.replenish_col_supplier")}</TableHead>
                        <TableHead className="w-28 text-right">{t("inventory.replenish_col_packs")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {replenishRows.map((row) => {
                        const q = row.preferred_quote
                        const packs = Number(replenishPacks[row.inventory_id] || 0)
                        const units = q ? packs * q.pack_size : packs
                        return (
                          <TableRow key={row.inventory_id} className={!q ? "opacity-60" : ""}>
                            <TableCell>
                              <input
                                type="checkbox"
                                disabled={!q}
                                checked={Boolean(replenishSelected[row.inventory_id])}
                                onChange={(e) => setReplenishSelected((p) => ({ ...p, [row.inventory_id]: e.target.checked }))}
                              />
                            </TableCell>
                            <TableCell className="text-xs">
                              <div className="font-medium truncate max-w-[180px]">{row.product_title}</div>
                              {(row.variant_title || row.variant_sku) && (
                                <div className="font-mono text-muted-foreground">
                                  {[row.variant_title, row.variant_sku].filter(Boolean).join(" / ")}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{row.location_label || "—"}</TableCell>
                            <TableCell className="text-right font-mono text-xs whitespace-nowrap">
                              <span className={row.stock <= 0 ? "text-red-600 font-semibold" : "text-amber-700 font-semibold"}>{row.stock}</span>
                              {" / "}{row.low_stock_threshold}
                              {row.in_transit_qty > 0 && <span className="text-blue-600"> (+{row.in_transit_qty})</span>}
                            </TableCell>
                            <TableCell className="text-xs">
                              {q ? (
                                <div>
                                  <div className="font-medium">{q.supplier_name}</div>
                                  <div className="font-mono text-muted-foreground">
                                    {`${q.unit_price} ${q.currency}/${q.purchase_unit} (×${q.pack_size})`} · {t("suppliers.sourcing_moq")}: {q.moq}
                                  </div>
                                </div>
                              ) : (
                                <Badge variant="outline" className="text-[11px] border-amber-300 text-amber-700">
                                  {t("inventory.replenish_no_quote")}
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <Input
                                type="number"
                                min="0"
                                disabled={!q}
                                className="h-8 w-20 text-right font-mono text-xs ml-auto"
                                value={replenishPacks[row.inventory_id] ?? "0"}
                                onChange={(e) => setReplenishPacks((p) => ({ ...p, [row.inventory_id]: e.target.value }))}
                              />
                              {q && units > 0 && (
                                <div className="text-[10px] font-mono text-muted-foreground mt-0.5">={units} u</div>
                              )}
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}

              <Button
                className="w-full"
                disabled={replenishBusy || replenishSelectedItems.length === 0}
                onClick={() => void submitReplenishment()}
              >
                {translate(locale, "inventory.replenish_create_btn", {
                  items: replenishSelectedItems.length,
                  suppliers: replenishSupplierCount,
                })}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Inventory Valuation Dialog */}
        <Dialog open={valuationOpen} onOpenChange={setValuationOpen}>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("inventory.valuation_title")}</DialogTitle>
            </DialogHeader>
            {valuationLoading || !valuation ? (
              <div className="py-8"><Skeleton className="h-32 w-full" /></div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Card><CardContent className="p-3">
                    <div className="text-xs text-muted-foreground">{t("inventory.valuation_cost")}</div>
                    <div className="mt-1 text-lg font-bold font-mono">${formatMoney(valuation.total_cost_value)}</div>
                  </CardContent></Card>
                  <Card><CardContent className="p-3">
                    <div className="text-xs text-muted-foreground">{t("inventory.valuation_retail")}</div>
                    <div className="mt-1 text-lg font-bold font-mono text-emerald-700">${formatMoney(valuation.total_retail_value)}</div>
                  </CardContent></Card>
                  <Card><CardContent className="p-3">
                    <div className="text-xs text-muted-foreground">{t("inventory.valuation_margin")}</div>
                    <div className="mt-1 text-lg font-bold font-mono text-blue-700">
                      ${formatMoney(Math.max(0, valuation.total_retail_value - valuation.total_cost_value))}
                    </div>
                  </CardContent></Card>
                  <Card><CardContent className="p-3">
                    <div className="text-xs text-muted-foreground">{t("inventory.valuation_missing_cost")}</div>
                    <div className="mt-1 text-lg font-bold text-amber-600">{valuation.missing_cost_skus}</div>
                  </CardContent></Card>
                </div>
                {valuation.by_location.length > 0 && (
                  <div className="rounded-lg border overflow-x-auto">
                    <div className="px-3 py-2 text-xs font-semibold bg-muted/40 border-b">{t("inventory.valuation_by_location")}</div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("pos.ops_col_store")}</TableHead>
                          <TableHead className="text-right">{t("orders.packing_qty")}</TableHead>
                          <TableHead className="text-right">{t("inventory.valuation_cost")}</TableHead>
                          <TableHead className="text-right">{t("inventory.valuation_retail")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {valuation.by_location.map((loc) => (
                          <TableRow key={loc.location_name}>
                            <TableCell className="font-medium">{loc.location_name}</TableCell>
                            <TableCell className="text-right font-mono">{loc.units}</TableCell>
                            <TableCell className="text-right font-mono">${formatMoney(loc.cost_value)}</TableCell>
                            <TableCell className="text-right font-mono">${formatMoney(loc.retail_value)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Cycle Count / Stocktake Dialog */}
        <Dialog open={stocktakeOpen} onOpenChange={setStocktakeOpen}>
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("inventory.stocktake_title")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">{t("inventory.stocktake_hint")}</p>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={downloadStocktakeTemplate}>
                    <DownloadSimple className="h-3.5 w-3.5 mr-1" /> {t("inventory.stocktake_csv_template")}
                  </Button>
                  <label className="cursor-pointer">
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f) void handleStocktakeCsvFile(f)
                        e.target.value = ""
                      }}
                    />
                    <span className="inline-flex h-8 items-center rounded-md border bg-white px-2.5 text-xs font-medium hover:bg-muted">
                      <UploadSimple className="h-3.5 w-3.5 mr-1" /> {t("inventory.stocktake_csv_import")}
                    </span>
                  </label>
                </div>
              </div>
              <div>
                <Label>{t("inventory.stocktake_note")}</Label>
                <Input value={stocktakeNote} onChange={(e) => setStocktakeNote(e.target.value)} />
              </div>
              <div className="rounded-lg border overflow-x-auto max-h-80 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("orders.packing_item")}</TableHead>
                      <TableHead>{t("pos.ops_col_store")}</TableHead>
                      <TableHead className="text-right">{t("inventory.stocktake_system")}</TableHead>
                      <TableHead className="w-28 text-right">{t("inventory.stocktake_counted")}</TableHead>
                      <TableHead className="text-right">{t("inventory.stocktake_variance")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.slice(0, 100).map((item) => {
                      const raw = stocktakeCounts[item.id] ?? String(item.stock)
                      const parsed = Number(raw)
                      const diff = raw.trim() !== "" && Number.isInteger(parsed) ? parsed - item.stock : 0
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="text-xs">
                            <div className="font-medium truncate max-w-[200px]">{item.products?.title || item.product_id.slice(0, 8)}</div>
                            {item.variants?.sku && <div className="font-mono text-muted-foreground">{item.variants.sku}</div>}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{item.location_label || "—"}</TableCell>
                          <TableCell className="text-right font-mono text-xs">{item.stock}</TableCell>
                          <TableCell className="text-right">
                            <Input
                              type="number"
                              min="0"
                              className="h-8 w-24 text-right font-mono text-xs ml-auto"
                              value={raw}
                              onChange={(e) => setStocktakeCounts((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            />
                          </TableCell>
                          <TableCell className={`text-right font-mono text-xs font-medium ${diff < 0 ? "text-red-600" : diff > 0 ? "text-emerald-700" : "text-muted-foreground"}`}>
                            {diff > 0 ? `+${diff}` : diff}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
              <Button
                className="w-full"
                disabled={stocktakeApplying || stocktakeChanges.length === 0}
                onClick={() => void applyStocktake()}
              >
                {translate(locale, "inventory.stocktake_apply", { count: stocktakeChanges.length })}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={historyOpen} onOpenChange={setHistoryOpen}>
          <DialogContent className="max-w-3xl max-h-[75vh] overflow-y-auto">
            <DialogHeader>
              <div className="flex items-center justify-between gap-2 pr-6">
                <DialogTitle>库存变动历史 - {historyTitle}</DialogTitle>
                {historyItem && (
                  <Button
                    type="button"
                    size="sm"
                    variant={historyIncludeAll ? "default" : "outline"}
                    onClick={() => loadHistory(historyItem, !historyIncludeAll)}
                  >
                    {t("inventory.include_unattributed")}
                  </Button>
                )}
              </div>
            </DialogHeader>
            {historyLoading ? (
              <div className="py-8 text-center text-sm text-muted-foreground">加载中...</div>
            ) : historyData.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">暂无变动记录</div>
            ) : (
              <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>类型</TableHead>
                    <TableHead>{t("products.adjust_location_label")}</TableHead>
                    <TableHead>变动数量</TableHead>
                    <TableHead>变动前</TableHead>
                    <TableHead>变动后</TableHead>
                    <TableHead>备注</TableHead>
                    <TableHead>时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {historyData.map((tx) => {
                    const locLabel = tx.warehouse_name || tx.store_name || null
                    return (
                    <TableRow key={tx.id}>
                      <TableCell>
                        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${typeColor[tx.type] || "bg-gray-50 text-gray-600"}`}>
                          {typeLabel[tx.type] || tx.type}
                        </span>
                      </TableCell>
                      <TableCell>
                        {locLabel ? (
                          <span className="text-xs font-medium">{locLabel}</span>
                        ) : (
                          <Badge variant="outline" className="text-[11px] border-amber-300 text-amber-700">
                            {t("inventory.location_unattributed")}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="font-medium">{tx.quantity}</TableCell>
                      <TableCell className="text-muted-foreground">{tx.before_stock}</TableCell>
                      <TableCell className="text-muted-foreground">{tx.after_stock}</TableCell>
                      <TableCell className="text-sm text-muted-foreground max-w-[220px] truncate">{tx.note || "-"}</TableCell>
                      <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                        {new Date(tx.created_at).toLocaleString("zh-CN")}
                      </TableCell>
                    </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Quick Inline Stock Action Dialog */}
        <Dialog open={Boolean(quickMoveItem)} onOpenChange={(o) => { if (!quickMoveBusy && !o) setQuickMoveItem(null) }}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>{t("inventory.quick_move_title")}</DialogTitle>
            </DialogHeader>
            {quickMoveItem && (() => {
              const parsed = Number(quickMoveQty)
              const valid = Number.isInteger(parsed) && parsed >= 0
              const previewAfter = !valid
                ? quickMoveItem.stock
                : quickMoveMode === "in"
                  ? quickMoveItem.stock + parsed
                  : quickMoveMode === "out"
                    ? Math.max(0, quickMoveItem.stock - parsed)
                    : parsed
              return (
                <div className="space-y-3">
                  <div className="rounded-md border bg-muted/30 p-2.5 text-xs space-y-0.5">
                    <div className="font-medium">{quickMoveItem.products?.title || quickMoveItem.product_id}</div>
                    {quickMoveItem.variants && <div className="font-mono text-muted-foreground">{variantLabel(quickMoveItem.variants)}</div>}
                    <div className="text-muted-foreground">{quickMoveItem.location_label || t("inventory.location_unattributed")}</div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(["in", "out", "adjust"] as const).map((m) => (
                      <Button
                        key={m}
                        type="button"
                        size="sm"
                        variant={quickMoveMode === m ? "default" : "outline"}
                        className="h-8 text-xs px-1"
                        onClick={() => {
                          setQuickMoveMode(m)
                          setQuickMoveQty(m === "adjust" ? String(quickMoveItem.stock) : "1")
                        }}
                      >
                        {m === "in" ? t("inventory.quick_move_mode_in") : m === "out" ? t("inventory.quick_move_mode_out") : t("inventory.quick_move_mode_adjust")}
                      </Button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded border p-2 text-center">
                      <div className="text-muted-foreground">{t("inventory.quick_move_current")}</div>
                      <div className="font-mono text-base font-bold">{quickMoveItem.stock}</div>
                    </div>
                    <div className="rounded border p-2 text-center bg-blue-50/40">
                      <div className="text-muted-foreground">{t("inventory.quick_move_after")}</div>
                      <div className="font-mono text-base font-bold text-blue-700">{previewAfter}</div>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">{t("inventory.ledger_col_qty")}</Label>
                    <Input
                      type="number"
                      min={quickMoveMode === "adjust" ? "0" : "1"}
                      value={quickMoveQty}
                      onChange={(e) => setQuickMoveQty(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submitQuickMove() } }}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">{t("inventory.ledger_col_note")}</Label>
                    <Input value={quickMoveNote} onChange={(e) => setQuickMoveNote(e.target.value)} />
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <Button variant="outline" size="sm" onClick={() => setQuickMoveItem(null)} disabled={quickMoveBusy}>{t("common.cancel")}</Button>
                    <Button size="sm" onClick={() => void submitQuickMove()} disabled={quickMoveBusy}>{t("common.save")}</Button>
                  </div>
                </div>
              )
            })()}
          </DialogContent>
        </Dialog>

        <Dialog open={Boolean(thresholdItem)} onOpenChange={(open) => { if (!open && !thresholdSaving) setThresholdItem(null) }}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>{t("inventory.edit_threshold")}</DialogTitle>
            </DialogHeader>
            {thresholdItem && (
              <div className="space-y-3">
                <div className="text-xs text-muted-foreground">
                  {thresholdItem.products?.title || thresholdItem.product_id}
                  {thresholdItem.variants ? ` · ${variantLabel(thresholdItem.variants)}` : ""}
                  {thresholdItem.location_label ? ` @ ${thresholdItem.location_label}` : ""}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t("inventory.edit_threshold")}</Label>
                  <Input
                    type="number"
                    min="0"
                    value={thresholdValue}
                    onChange={(e) => setThresholdValue(e.target.value)}
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="outline" size="sm" onClick={() => setThresholdItem(null)} disabled={thresholdSaving}>
                    {t("common.cancel")}
                  </Button>
                  <Button size="sm" onClick={handleSaveThreshold} disabled={thresholdSaving}>
                    {t("common.save")}
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
