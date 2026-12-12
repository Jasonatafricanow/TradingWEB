"use client"

import { useEffect, useState } from "react"
import { useI18n } from "@/contexts/i18n-context"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { toast } from "sonner"
import { apiFetch } from "@/lib/client-api"
import { getErrorMessage } from "@/lib/error-message"
import { PageHeader } from "../_components";
import { ArrowsClockwise, Package, PencilSimple, Plus, ToggleLeft, ToggleRight, Trash, Truck } from "@phosphor-icons/react";

interface ShippingTemplate {
  id: string
  name: string
  type: "flat" | "weight_based" | "price_based" | "free_shipping"
  base_rate: string
  free_shipping_min: string | null
  regions?: unknown
  conditions?: unknown
  description: string | null
  is_active: boolean
  sort_order: number
  created_at: string
}

interface DeliveryMethodItem {
  id: string
  code: string
  label: string
  label_en: string | null
  applicable_types: string[]
  sort_order: number
  is_active: boolean
  is_builtin: boolean
}

interface ProductTypeOption {
  code: string
  label: string
}

interface DeliveryZone {
  id: string
  name: string
  name_en: string | null
  base_rate: string
  free_shipping_min: string | null
  time_slots: unknown
  is_active: boolean
  sort_order: number
}

const TYPE_LABELS: Record<string, string> = {
  flat: "固定运费",
  weight_based: "按重量",
  price_based: "按金额",
  free_shipping: "包邮",
}

const TYPE_OPTIONS = [
  { value: "flat", label: "固定运费" },
  { value: "weight_based", label: "按重量计费" },
  { value: "price_based", label: "按金额计费" },
  { value: "free_shipping", label: "包邮" },
]

const emptyForm = {
  name: "",
  type: "flat",
  base_rate: "0.00",
  free_shipping_min: "",
  regions: "",
  conditions: "",
  description: "",
  is_active: true,
  sort_order: 0,
}

export default function AdminShippingTemplatesPage() {
  const { t } = useI18n()
  const [templates, setTemplates] = useState<ShippingTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<typeof emptyForm>(emptyForm)

  // Delivery zones state
  const [zones, setZones] = useState<DeliveryZone[]>([])
  const [zonesLoading, setZonesLoading] = useState(true)
  const [zoneDialogOpen, setZoneDialogOpen] = useState(false)
  const [zoneEditingId, setZoneEditingId] = useState<string | null>(null)
  const [zoneForm, setZoneForm] = useState({ name: "", name_en: "", base_rate: "0.00", free_shipping_min: "", time_slots: "", sort_order: 0 })

  // Delivery methods state
  const [methods, setMethods] = useState<DeliveryMethodItem[]>([])
  const [methodsLoading, setMethodsLoading] = useState(true)
  const [productTypes, setProductTypes] = useState<ProductTypeOption[]>([])
  const [methodDialogOpen, setMethodDialogOpen] = useState(false)
  const [methodEditingId, setMethodEditingId] = useState<string | null>(null)
  const [methodForm, setMethodForm] = useState<{
    code: string; label: string; label_en: string; applicable_types: string[]; sort_order: number
  }>({ code: "", label: "", label_en: "", applicable_types: ["physical"], sort_order: 0 })

  const load = async () => {
    try {
      const res = await apiFetch("/api/admin/shipping-templates")
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) throw new Error(getErrorMessage(json.error, "加载失败"))
      setTemplates(json.data || [])
    } catch (err) { toast.error(err instanceof Error ? err.message : "加载失败") }
    finally { setLoading(false) }
  }

  useEffect(() => { load(); loadZones(); loadMethods() }, [])

  const openCreate = () => {
    setEditingId(null)
    setForm(emptyForm)
    setDialogOpen(true)
  }

  const openEdit = (tmpl: ShippingTemplate) => {
    setEditingId(tmpl.id)
    setForm({
      name: tmpl.name,
      type: tmpl.type,
      base_rate: tmpl.base_rate,
      free_shipping_min: tmpl.free_shipping_min || "",
      regions: tmpl.regions ? (typeof tmpl.regions === "string" ? tmpl.regions : JSON.stringify(tmpl.regions, null, 2)) : "",
      conditions: tmpl.conditions ? (typeof tmpl.conditions === "string" ? tmpl.conditions : JSON.stringify(tmpl.conditions, null, 2)) : "",
      description: tmpl.description || "",
      is_active: tmpl.is_active,
      sort_order: tmpl.sort_order,
    })
    setDialogOpen(true)
  }

  const save = async () => {
    if (!form.name.trim()) { toast.error("请输入模板名称"); return }
    let parsedRegions: unknown = null
    let parsedConditions: unknown = null
    if (form.regions.trim()) {
      try { parsedRegions = JSON.parse(form.regions.trim()) } catch { toast.error(t("shipping.invalid_json")); return }
    }
    if (form.conditions.trim()) {
      try { parsedConditions = JSON.parse(form.conditions.trim()) } catch { toast.error(t("shipping.invalid_json")); return }
    }
    try {
      const body = {
        ...form,
        free_shipping_min: form.free_shipping_min || null,
        regions: parsedRegions,
        conditions: parsedConditions,
        description: form.description || null,
      }
      const url = editingId
        ? `/api/admin/shipping-templates/${editingId}`
        : "/api/admin/shipping-templates"
      const res = await apiFetch(url, {
        method: editingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "保存失败"))
      toast.success(editingId ? "已更新" : "已创建")
      setDialogOpen(false)
      load()
    } catch (err) { toast.error(err instanceof Error ? err.message : "保存失败") }
  }

  const remove = async (id: string, name: string) => {
    if (!confirm(`确定删除模板「${name}」？`)) return
    try {
      const res = await apiFetch(`/api/admin/shipping-templates/${id}`, { method: "DELETE" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "删除失败"))
      toast.success("已删除")
      load()
    } catch (err) { toast.error(err instanceof Error ? err.message : "删除失败") }
  }

  const toggleActive = async (tmpl: ShippingTemplate) => {
    try {
      const res = await apiFetch(`/api/admin/shipping-templates/${tmpl.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !tmpl.is_active }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "操作失败"))
      load()
    } catch (err) { toast.error(err instanceof Error ? err.message : "操作失败") }
  }

  async function loadZones() {
    try {
      const res = await apiFetch("/api/admin/delivery-zones")
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) throw new Error(getErrorMessage(json.error, "加载配送区域失败"))
      setZones(json.data || [])
    } catch (err) { toast.error(err instanceof Error ? err.message : "加载配送区域失败") }
    finally { setZonesLoading(false) }
  }

  const openZoneCreate = () => {
    setZoneEditingId(null)
    setZoneForm({ name: "", name_en: "", base_rate: "0.00", free_shipping_min: "", time_slots: "", sort_order: 0 })
    setZoneDialogOpen(true)
  }

  const openZoneEdit = (z: DeliveryZone) => {
    setZoneEditingId(z.id)
    setZoneForm({
      name: z.name,
      name_en: z.name_en || "",
      base_rate: z.base_rate,
      free_shipping_min: z.free_shipping_min || "",
      time_slots: typeof z.time_slots === 'string' ? z.time_slots : JSON.stringify(z.time_slots || ""),
      sort_order: z.sort_order,
    })
    setZoneDialogOpen(true)
  }

  const saveZone = async () => {
    if (!zoneForm.name.trim()) { toast.error("请输入区域名称"); return }
    let parsedTimeSlots: unknown = null;
    const ts = zoneForm.time_slots.trim();
    if (ts) {
      try {
        parsedTimeSlots = JSON.parse(ts);
      } catch {
        toast.error(t("shipping.invalid_json"));
        return;
      }
    }
    try {
      const body: Record<string, unknown> = {
        name: zoneForm.name.trim(),
        name_en: zoneForm.name_en.trim() || null,
        base_rate: zoneForm.base_rate,
        free_shipping_min: zoneForm.free_shipping_min || null,
        time_slots: parsedTimeSlots,
        sort_order: zoneForm.sort_order,
      }
      const url = zoneEditingId
        ? `/api/admin/delivery-zones/${zoneEditingId}`
        : "/api/admin/delivery-zones"
      const res = await apiFetch(url, {
        method: zoneEditingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "保存失败"))
      toast.success(zoneEditingId ? "已更新" : "已创建")
      setZoneDialogOpen(false)
      loadZones()
    } catch (err) { toast.error(err instanceof Error ? err.message : "保存失败") }
  }

  const removeZone = async (id: string, name: string) => {
    if (!confirm(`确定删除配送区域「${name}」？`)) return
    try {
      const res = await apiFetch(`/api/admin/delivery-zones/${id}`, { method: "DELETE" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "删除失败"))
      toast.success("已删除")
      loadZones()
    } catch (err) { toast.error(err instanceof Error ? err.message : "删除失败") }
  }

  const toggleZoneActive = async (z: DeliveryZone) => {
    try {
      const res = await apiFetch(`/api/admin/delivery-zones/${z.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !z.is_active }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "操作失败"))
      loadZones()
    } catch (err) { toast.error(err instanceof Error ? err.message : "操作失败") }
  }

  async function loadMethods() {
    setMethodsLoading(true)
    try {
      const [mRes, ptRes] = await Promise.all([
        apiFetch("/api/admin/delivery-methods?includeInactive=true"),
        apiFetch("/api/admin/product-types?active=true").catch(() => null),
      ])
      const mJson = await mRes.json().catch(() => ({}))
      if (mRes.ok) setMethods(mJson.data || [])
      if (ptRes?.ok) {
        const ptJson = await ptRes.json().catch(() => ({}))
        setProductTypes(ptJson.data || [])
      }
    } catch { /* ignore */ }
    finally { setMethodsLoading(false) }
  }

  const openMethodCreate = () => {
    setMethodEditingId(null)
    setMethodForm({
      code: "",
      label: "",
      label_en: "",
      applicable_types: productTypes[0]?.code ? [productTypes[0].code] : ["physical"],
      sort_order: 0,
    })
    setMethodDialogOpen(true)
  }

  const openMethodEdit = (m: DeliveryMethodItem) => {
    setMethodEditingId(m.id)
    setMethodForm({
      code: m.code,
      label: m.label,
      label_en: m.label_en || "",
      applicable_types: Array.isArray(m.applicable_types) ? m.applicable_types : [],
      sort_order: m.sort_order ?? 0,
    })
    setMethodDialogOpen(true)
  }

  const toggleMethodProductType = (code: string) => {
    setMethodForm((prev) => ({
      ...prev,
      applicable_types: prev.applicable_types.includes(code)
        ? prev.applicable_types.filter((c) => c !== code)
        : [...prev.applicable_types, code],
    }))
  }

  const saveMethod = async () => {
    if (!methodForm.label.trim() || (!methodEditingId && !methodForm.code.trim())) {
      toast.error(t("pos.load_failed"))
      return
    }
    try {
      const url = methodEditingId
        ? `/api/admin/delivery-methods/${methodEditingId}`
        : "/api/admin/delivery-methods"
      const res = await apiFetch(url, {
        method: methodEditingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(methodEditingId ? {} : { code: methodForm.code.trim().toLowerCase() }),
          label: methodForm.label.trim(),
          label_en: methodForm.label_en.trim() || null,
          applicable_types: methodForm.applicable_types,
          sort_order: methodForm.sort_order,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, t("shipping.action_failed")))
      toast.success(t("shipping.action_saved"))
      setMethodDialogOpen(false)
      loadMethods()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("shipping.action_failed"))
    }
  }

  const toggleMethodActive = async (m: DeliveryMethodItem) => {
    if (m.is_builtin) return
    try {
      const res = await apiFetch(`/api/admin/delivery-methods/${m.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !m.is_active }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, t("shipping.action_failed")))
      loadMethods()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("shipping.action_failed"))
    }
  }

  const removeMethod = async (m: DeliveryMethodItem) => {
    if (m.is_builtin) return
    if (!confirm(t("shipping.delivery_method_delete_confirm"))) return
    try {
      const res = await apiFetch(`/api/admin/delivery-methods/${m.id}`, { method: "DELETE" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, t("shipping.action_failed")))
      toast.success(t("shipping.action_deleted"))
      loadMethods()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("shipping.action_failed"))
    }
  }

  return (
    <div className="flex"><div className="flex-1 p-8">
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-2"><Truck className="h-6 w-6" /> 物流模板</h1>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={load}><ArrowsClockwise className="h-4 w-4 mr-1" /> 刷新</Button>
            <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> 新建模板</Button>
          </div>
        </div>

        <Card><CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>模板名称</TableHead>
                <TableHead>计费方式</TableHead>
                <TableHead>基础运费</TableHead>
                <TableHead>包邮门槛</TableHead>
                <TableHead>排序</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">加载中...</TableCell></TableRow>
              ) : templates.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">暂无物流模板，点击上方按钮新建</TableCell></TableRow>
              ) : templates.map((tmpl) => (
                <TableRow key={tmpl.id}>
                  <TableCell>
                    <div className="font-medium">{tmpl.name}</div>
                    {tmpl.description && <div className="text-xs text-muted-foreground">{tmpl.description}</div>}
                  </TableCell>
                  <TableCell>{TYPE_LABELS[tmpl.type] || tmpl.type}</TableCell>
                  <TableCell>${tmpl.base_rate}</TableCell>
                  <TableCell>{tmpl.free_shipping_min ? `$${tmpl.free_shipping_min}` : "-"}</TableCell>
                  <TableCell>{tmpl.sort_order}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" onClick={() => toggleActive(tmpl)}>
                      {tmpl.is_active ? <ToggleRight className="h-5 w-5 text-green-600" /> : <ToggleLeft className="h-5 w-5 text-gray-400" />}
                    </Button>
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => openEdit(tmpl)}><PencilSimple className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="sm" onClick={() => remove(tmpl.id, tmpl.name)}><Trash className="h-4 w-4 text-red-500" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent></Card>

        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{editingId ? "编辑物流模板" : "新建物流模板"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>模板名称</Label>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：标准快递" />
              </div>
              <div>
                <Label>计费方式</Label>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v as ShippingTemplate['type'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TYPE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>基础运费 ($)</Label>
                  <Input type="number" step="0.01" value={form.base_rate} onChange={(e) => setForm({ ...form, base_rate: e.target.value })} />
                </div>
                <div>
                  <Label>包邮门槛 ($)</Label>
                  <Input type="number" step="0.01" value={form.free_shipping_min} onChange={(e) => setForm({ ...form, free_shipping_min: e.target.value })} placeholder="留空即不启用" />
                </div>
              </div>
              <div>
                <Label>排序（数字越小越靠前）</Label>
                <Input type="number" value={form.sort_order} onChange={(e) => setForm({ ...form, sort_order: parseInt(e.target.value) || 0 })} />
              </div>
              <div>
                <Label>{t("shipping.regions_json")}</Label>
                <Textarea value={form.regions} onChange={(e) => setForm({ ...form, regions: e.target.value })} rows={2} className="font-mono text-xs" />
              </div>
              <div>
                <Label>{t("shipping.conditions_json")}</Label>
                <Textarea value={form.conditions} onChange={(e) => setForm({ ...form, conditions: e.target.value })} rows={2} className="font-mono text-xs" />
              </div>
              <div>
                <Label>描述（选填）</Label>
                <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="例如：适用于3-5个工作日送达的订单" />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
              <Button onClick={save}>保存</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ── Maputo 配送区域 ── */}
        <div className="mt-10">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-bold flex items-center gap-2"><Truck className="h-5 w-5" /> Maputo 配送区域</h2>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={loadZones}><ArrowsClockwise className="h-4 w-4 mr-1" /> 刷新</Button>
              <Button size="sm" onClick={openZoneCreate}><Plus className="h-4 w-4 mr-1" /> 新建区域</Button>
            </div>
          </div>

          <Card><CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>区域名称</TableHead>
                  <TableHead>名称 (EN)</TableHead>
                  <TableHead>基础运费</TableHead>
                  <TableHead>免邮门槛</TableHead>
                  <TableHead>配送时段</TableHead>
                  <TableHead>排序</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {zonesLoading ? (
                  <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">加载中...</TableCell></TableRow>
                ) : zones.length === 0 ? (
                  <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">暂无配送区域，点击上方按钮新建</TableCell></TableRow>
                ) : zones.map((z) => (
                  <TableRow key={z.id}>
                    <TableCell className="font-medium">{z.name}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{z.name_en || "-"}</TableCell>
                    <TableCell>${z.base_rate}</TableCell>
                    <TableCell>{z.free_shipping_min ? `$${z.free_shipping_min}` : "-"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{z.time_slots ? (typeof z.time_slots === 'string' ? z.time_slots.slice(0, 30) : JSON.stringify(z.time_slots).slice(0, 30)) + "…" : "-"}</TableCell>
                    <TableCell>{z.sort_order}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => toggleZoneActive(z)}>
                        {z.is_active ? <ToggleRight className="h-5 w-5 text-green-600" /> : <ToggleLeft className="h-5 w-5 text-gray-400" />}
                      </Button>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => openZoneEdit(z)}><PencilSimple className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="sm" onClick={() => removeZone(z.id, z.name)}><Trash className="h-4 w-4 text-red-500" /></Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </div>

        {/* Zone Dialog */}
        <Dialog open={zoneDialogOpen} onOpenChange={setZoneDialogOpen}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{zoneEditingId ? "编辑配送区域" : "新建配送区域"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>区域名称</Label>
                <Input value={zoneForm.name} onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })} placeholder="例如：Maputo Cidade" />
              </div>
              <div>
                <Label>名称 (EN)</Label>
                <Input value={zoneForm.name_en} onChange={(e) => setZoneForm({ ...zoneForm, name_en: e.target.value })} placeholder="e.g. Maputo City" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label>基础运费 ($)</Label>
                  <Input type="number" step="0.01" value={zoneForm.base_rate} onChange={(e) => setZoneForm({ ...zoneForm, base_rate: e.target.value })} />
                </div>
                <div>
                  <Label>免邮门槛 ($)</Label>
                  <Input type="number" step="0.01" value={zoneForm.free_shipping_min} onChange={(e) => setZoneForm({ ...zoneForm, free_shipping_min: e.target.value })} placeholder="留空即不启用" />
                </div>
              </div>
              <div>
                <Label>配送时段 (JSON)</Label>
                <Textarea value={zoneForm.time_slots} onChange={(e) => setZoneForm({ ...zoneForm, time_slots: e.target.value })} rows={3} placeholder={'[{"label":"09:00-12:00","label_en":"Morning"},{"label":"14:00-17:00","label_en":"Afternoon"}]'} />
              </div>
              <div>
                <Label>排序（数字越小越靠前）</Label>
                <Input type="number" value={zoneForm.sort_order} onChange={(e) => setZoneForm({ ...zoneForm, sort_order: parseInt(e.target.value) || 0 })} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setZoneDialogOpen(false)}>取消</Button>
              <Button onClick={saveZone}>保存</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delivery Methods */}
        <div className="mt-10">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-bold flex items-center gap-2"><Package className="h-5 w-5" /> {t("shipping.delivery_methods_title")}</h2>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={loadMethods}><ArrowsClockwise className="h-4 w-4 mr-1" /> {t("admin.refresh")}</Button>
              <Button size="sm" onClick={openMethodCreate}><Plus className="h-4 w-4 mr-1" /> {t("shipping.delivery_methods_new")}</Button>
            </div>
          </div>

          <Card><CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("shipping.delivery_method_code")}</TableHead>
                  <TableHead>{t("shipping.delivery_method_label")}</TableHead>
                  <TableHead>{t("shipping.delivery_method_label_en")}</TableHead>
                  <TableHead>{t("shipping.delivery_method_types")}</TableHead>
                  <TableHead>{t("shipping.col_sort")}</TableHead>
                  <TableHead>{t("shipping.col_status")}</TableHead>
                  <TableHead className="text-right">{t("shipping.col_actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {methodsLoading ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">{t("common.loading")}</TableCell></TableRow>
                ) : methods.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">{t("shipping.delivery_methods_empty")}</TableCell></TableRow>
                ) : methods.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <code className="font-mono text-xs">{m.code}</code>
                        <Badge variant={m.is_builtin ? "secondary" : "outline"} className="text-[10px]">
                          {m.is_builtin ? t("shipping.delivery_method_builtin") : t("shipping.delivery_method_custom")}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell className="font-medium">{m.label}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{m.label_en || "-"}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {(m.applicable_types || []).map((pt) => (
                          <Badge key={pt} variant="outline" className="text-xs">{pt}</Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>{m.sort_order}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" disabled={m.is_builtin} onClick={() => toggleMethodActive(m)}>
                        {m.is_active ? <ToggleRight className="h-5 w-5 text-green-600" /> : <ToggleLeft className="h-5 w-5 text-gray-400" />}
                      </Button>
                    </TableCell>
                    <TableCell className="text-right">
                      {!m.is_builtin && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => openMethodEdit(m)}><PencilSimple className="h-4 w-4" /></Button>
                          <Button variant="ghost" size="sm" onClick={() => removeMethod(m)}><Trash className="h-4 w-4 text-red-500" /></Button>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </div>

        <Dialog open={methodDialogOpen} onOpenChange={setMethodDialogOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{methodEditingId ? t("shipping.delivery_methods_edit") : t("shipping.delivery_methods_new")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>{t("shipping.delivery_method_code")}</Label>
                <Input
                  value={methodForm.code}
                  disabled={!!methodEditingId}
                  onChange={(e) => setMethodForm({ ...methodForm, code: e.target.value.toLowerCase() })}
                />
              </div>
              <div>
                <Label>{t("shipping.delivery_method_label")}</Label>
                <Input value={methodForm.label} onChange={(e) => setMethodForm({ ...methodForm, label: e.target.value })} />
              </div>
              <div>
                <Label>{t("shipping.delivery_method_label_en")}</Label>
                <Input value={methodForm.label_en} onChange={(e) => setMethodForm({ ...methodForm, label_en: e.target.value })} />
              </div>
              <div>
                <Label>{t("shipping.delivery_method_types")}</Label>
                <div className="flex flex-wrap gap-2 mt-1.5">
                  {(productTypes.length > 0
                    ? productTypes.map((pt) => [pt.code, pt.label] as const)
                    : (["physical", "virtual", "service"] as const).map((code) => [code, code] as const)
                  ).map(([ptCode, ptLabel]) => {
                    const active = methodForm.applicable_types.includes(ptCode)
                    return (
                      <Button
                        key={ptCode}
                        type="button"
                        size="sm"
                        variant={active ? "default" : "outline"}
                        onClick={() => toggleMethodProductType(ptCode)}
                      >
                        {ptLabel}
                      </Button>
                    )
                  })}
                </div>
              </div>
              <div>
                <Label>{t("shipping.col_sort")}</Label>
                <Input type="number" value={methodForm.sort_order} onChange={(e) => setMethodForm({ ...methodForm, sort_order: parseInt(e.target.value) || 0 })} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setMethodDialogOpen(false)}>{t("common.cancel")}</Button>
              <Button onClick={saveMethod}>{t("common.save")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}