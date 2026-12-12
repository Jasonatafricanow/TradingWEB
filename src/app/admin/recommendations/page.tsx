"use client"
import { useCallback, useEffect, useState } from "react"
import { useI18n } from "@/contexts/i18n-context"
import { formatMoney } from "@/lib/format"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "sonner"
import { apiFetch } from "@/lib/client-api"
import { getErrorMessage } from "@/lib/error-message"
import { CatalogSkuPicker, type CatalogSkuOption } from "../_components"
import { ArrowsClockwise, Lightbulb, Plus, Trash } from "@phosphor-icons/react"

interface ManualRecRow {
  id: string
  product_id: string
  recommended_product_id: string
  type: string
  sort_order: number
  recommended?: {
    id: string
    title: string
    price: string
    status: string
  } | null
}

export default function AdminRecommendationsPage() {
  const { t } = useI18n()
  const [sourceSku, setSourceSku] = useState<CatalogSkuOption | null>(null)
  const [recSku, setRecSku] = useState<CatalogSkuOption | null>(null)
  const productId = sourceSku?.product_id || ""
  const recProductId = recSku?.product_id || ""
  const [recs, setRecs] = useState<ManualRecRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!productId) {
      setRecs([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await apiFetch(`/api/admin/recommendations?product_id=${encodeURIComponent(productId)}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "Failed to load"))
      setRecs(json.data || [])
    } catch (e: unknown) {
      setError(getErrorMessage(e, "Unknown error"))
      setRecs([])
    } finally {
      setLoading(false)
    }
  }, [productId])

  useEffect(() => { void load() }, [load])

  const handleAdd = async () => {
    if (!recProductId) return toast.error("请输入推荐商品ID")
    if (recProductId === productId) return toast.error(t("recommendations.self_error"))
    try {
      const res = await apiFetch("/api/admin/recommendations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_id: productId, recommended_product_id: recProductId }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        return toast.error(getErrorMessage(err.error, "添加失败"))
      }
      toast.success("已添加")
      setRecSku(null)
      void load()
    } catch (e) {
      toast.error(getErrorMessage(e, "添加失败"))
    }
  }
  const handleDelete = async (id: string) => {
    try {
      const res = await apiFetch("/api/admin/recommendations", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        return toast.error(getErrorMessage(err.error, "移除失败"))
      }
      toast.success("已移除"); load()
    } catch (e) {
      toast.error(getErrorMessage(e, "移除失败"))
    }
  }

  return (<div className="flex"><div className="flex-1 p-8">
    <div className="flex items-center justify-between mb-6">
      <h1 className="text-2xl font-bold flex items-center gap-2"><Lightbulb className="h-6 w-6" /> 商品推荐管理</h1>
      <Button variant="outline" size="sm" onClick={() => void load()} disabled={!productId || loading}><ArrowsClockwise className="h-4 w-4 mr-1" /> 刷新</Button>
    </div>
    <Card className="mb-4"><CardContent className="p-4 space-y-1.5">
      <Label>{t("recommendations.select_source")}</Label>
      <CatalogSkuPicker
        value={sourceSku}
        onSelect={(opt) => setSourceSku(opt)}
        placeholder={t("recommendations.select_source")}
      />
    </CardContent></Card>
    {error && <div className="mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}
    {productId && (<><Card className="mb-4"><CardContent className="p-4 flex flex-wrap gap-2 items-end">
      <div className="flex-1 min-w-[260px] space-y-1.5">
        <Label>{t("recommendations.select_target")}</Label>
        <CatalogSkuPicker
          value={recSku}
          onSelect={(opt) => setRecSku(opt)}
          placeholder={t("recommendations.select_target")}
        />
      </div>
      <Button onClick={handleAdd} disabled={!recProductId}><Plus className="h-4 w-4 mr-1" /> 添加推荐</Button>
    </CardContent></Card>
    <Card><CardContent className="p-0"><Table><TableHeader><TableRow><TableHead>推荐商品</TableHead><TableHead>类型</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
    <TableBody>{loading ? (
      <TableRow><TableCell colSpan={3} className="p-4"><Skeleton className="h-10 w-full" /></TableCell></TableRow>
    ) : recs.length === 0 ? <TableRow><TableCell colSpan={3} className="text-center py-8 text-muted-foreground">暂无手动推荐</TableCell></TableRow> :
      recs.map((r) => (
        <TableRow key={r.id}>
          <TableCell>
            <div className="font-medium">{r.recommended?.title || String(r.recommended_product_id || "").slice(0, 8) || "-"}</div>
            {r.recommended?.price && <div className="text-xs font-mono text-muted-foreground">${formatMoney(r.recommended.price)}</div>}
          </TableCell>
          <TableCell><Badge variant="outline">手动</Badge></TableCell>
          <TableCell><Button variant="ghost" size="sm" onClick={() => handleDelete(r.id)}><Trash className="h-4 w-4 text-red-500" /></Button></TableCell>
        </TableRow>
      ))}
    </TableBody></Table></CardContent></Card></>)}
  </div></div>)
}

