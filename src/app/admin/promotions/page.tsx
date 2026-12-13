"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { toast } from "sonner"
import { apiFetch } from "@/lib/client-api"
import { useI18n } from "@/contexts/i18n-context"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { FloppyDisk, Gift, PencilSimple, Plus, Tag, ToggleLeft, ToggleRight, Trash } from "@phosphor-icons/react"

interface PromotionCampaign {
  id: string
  name: string
  type: "flash_sale" | "spend_threshold" | "bundle" | "free_shipping"
  discount_type: "percentage" | "fixed"
  discount_value: number
  min_spend: number
  priority: number
  starts_at: string | null
  ends_at: string | null
  is_active: boolean
  notes: string | null
  created_at: string
}

interface ProgramSettings {
  membership: { enabled: boolean; stackMode: "best" | "stack" }
  wallet: { enabled: boolean; maxPercent: number; restoreGraceDays: number }
  affiliate: { enabled: boolean; attributionDays: number; holdDays: number }
}

function Switch(props: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="flex items-center gap-2 text-sm font-medium">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  )
}

function NumberField(props: { label: string; hint: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return (
    <div>
      <Label className="text-xs">{props.label}</Label>
      <Input
        type="number"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="h-8 w-32 text-sm"
      />
      <p className="mt-1 text-[11px] text-muted-foreground">{props.hint}</p>
    </div>
  )
}

export default function PromotionsPage() {
  const { t } = useI18n()
  const [settings, setSettings] = useState<ProgramSettings | null>(null)
  const [saving, setSaving] = useState(false)

  // Campaign rules state
  const [campaigns, setCampaigns] = useState<PromotionCampaign[]>([])
  const [nowMs, setNowMs] = useState<number>(0)
  const [campOpen, setCampOpen] = useState(false)
  const [campEditId, setCampEditId] = useState<string | null>(null)
  const [campSaving, setCampSaving] = useState(false)
  const [campForm, setCampForm] = useState({
    name: "",
    type: "flash_sale" as PromotionCampaign["type"],
    discount_type: "percentage" as "percentage" | "fixed",
    discount_value: "10",
    min_spend: "0",
    priority: "10",
    starts_at: "",
    ends_at: "",
    notes: "",
  })

  const loadCampaigns = () => {
    apiFetch("/api/admin/promotions/campaigns")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (Array.isArray(json?.data)) {
          setNowMs(Date.now())
          setCampaigns(json.data)
        }
      })
      .catch(() => {})
  }

  useEffect(() => {
    apiFetch("/api/admin/promotions")
      .then((res) => res.ok ? res.json() : Promise.reject(new Error(String(res.status))))
      .then((json) => setSettings(json.data))
      .catch(() => {
        toast.error(t("programs.load_failed"))
        setSettings({
          membership: { enabled: false, stackMode: "best" },
          wallet: { enabled: false, maxPercent: 100, restoreGraceDays: 30 },
          affiliate: { enabled: false, attributionDays: 30, holdDays: 14 },
        })
      })
    loadCampaigns()
  }, [t])

  const openCampCreate = () => {
    setCampEditId(null)
    setCampForm({
      name: "",
      type: "flash_sale",
      discount_type: "percentage",
      discount_value: "10",
      min_spend: "0",
      priority: "10",
      starts_at: "",
      ends_at: "",
      notes: "",
    })
    setCampOpen(true)
  }

  const openCampEdit = (c: PromotionCampaign) => {
    setCampEditId(c.id)
    setCampForm({
      name: c.name,
      type: c.type,
      discount_type: c.discount_type,
      discount_value: String(c.discount_value),
      min_spend: String(c.min_spend),
      priority: String(c.priority),
      starts_at: c.starts_at ? c.starts_at.slice(0, 10) : "",
      ends_at: c.ends_at ? c.ends_at.slice(0, 10) : "",
      notes: c.notes || "",
    })
    setCampOpen(true)
  }

  const saveCampaign = async () => {
    if (!campForm.name.trim()) {
      toast.error(t("programs.save_failed"))
      return
    }
    setCampSaving(true)
    try {
      const res = await apiFetch("/api/admin/promotions/campaigns", {
        method: campEditId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(campEditId ? { id: campEditId } : {}),
          name: campForm.name.trim(),
          type: campForm.type,
          discount_type: campForm.discount_type,
          discount_value: Number(campForm.discount_value) || 0,
          min_spend: Number(campForm.min_spend) || 0,
          priority: Number(campForm.priority) || 10,
          starts_at: campForm.starts_at || null,
          ends_at: campForm.ends_at || null,
          notes: campForm.notes || null,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json?.error || t("programs.save_failed"))
      toast.success(t("promotions.saved"))
      setCampOpen(false)
      loadCampaigns()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("programs.save_failed"))
    } finally {
      setCampSaving(false)
    }
  }

  const toggleCampaign = async (c: PromotionCampaign) => {
    try {
      const res = await apiFetch("/api/admin/promotions/campaigns", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: c.id, is_active: !c.is_active }),
      })
      if (!res.ok) throw new Error(t("programs.save_failed"))
      loadCampaigns()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("programs.save_failed"))
    }
  }

  const deleteCampaign = async (id: string) => {
    if (!confirm(t("promotions.delete_confirm"))) return
    try {
      const res = await apiFetch(`/api/admin/promotions/campaigns?id=${encodeURIComponent(id)}`, { method: "DELETE" })
      if (!res.ok) throw new Error(t("programs.save_failed"))
      toast.success(t("promotions.deleted"))
      loadCampaigns()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("programs.save_failed"))
    }
  }

  const campaignTypeLabel = (type: PromotionCampaign["type"]) => {
    if (type === "flash_sale") return t("promotions.type_flash_sale")
    if (type === "spend_threshold") return t("promotions.type_spend_threshold")
    if (type === "bundle") return t("promotions.type_bundle")
    return t("promotions.type_free_shipping")
  }

  const campaignStatusBadge = (c: PromotionCampaign) => {
    if (!c.is_active) return <Badge variant="outline">{t("promotions.status_paused")}</Badge>
    if (nowMs > 0 && c.ends_at && new Date(c.ends_at).getTime() + 86400_000 < nowMs) {
      return <Badge variant="secondary">{t("promotions.status_ended")}</Badge>
    }
    if (nowMs > 0 && c.starts_at && new Date(c.starts_at).getTime() > nowMs) {
      return <Badge className="bg-blue-100 text-blue-700">{t("promotions.status_scheduled")}</Badge>
    }
    return <Badge className="bg-green-100 text-green-700">{t("promotions.status_live")}</Badge>
  }

  const patch = <K extends keyof ProgramSettings>(section: K, value: Partial<ProgramSettings[K]>) =>
    setSettings((current) => current && { ...current, [section]: { ...current[section], ...value } })

  const save = async () => {
    if (!settings) return
    setSaving(true)
    try {
      const res = await apiFetch("/api/admin/promotions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(json.field || String(res.status))
      setSettings(json.data)
      toast.success(t("programs.saved"))
    } catch (err) {
      toast.error(`${t("programs.save_failed")} ${err instanceof Error ? err.message : ""}`.trim())
    } finally {
      setSaving(false)
    }
  }

  if (!settings) return <div className="p-8"><Skeleton className="h-96 w-full" /></div>

  return (
    <div className="p-8 space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold flex items-center gap-2"><Gift className="h-6 w-6" /> {t("programs.title")}</h1>
        <div className="flex items-center gap-2">
          <Link href="/admin/coupons">
            <Button variant="outline" size="sm"><Tag className="h-4 w-4 mr-1" /> {t("promotions.quick_coupons")}</Button>
          </Link>
          <Button onClick={save} disabled={saving}><FloppyDisk className="h-4 w-4 mr-1" /> {t("common.save")}</Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{t("programs.intro")}</p>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("programs.membership")}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <Switch checked={settings.membership.enabled} onChange={(enabled) => patch("membership", { enabled })} label={t("programs.enable_membership")} />
          <div className="space-y-1 text-sm">
            <Label className="text-xs">{t("programs.stack_mode")}</Label>
            <label className="flex items-center gap-2">
              <input type="radio" name="stack" checked={settings.membership.stackMode === "best"} onChange={() => patch("membership", { stackMode: "best" })} />
              {t("programs.stack_best")}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="stack" checked={settings.membership.stackMode === "stack"} onChange={() => patch("membership", { stackMode: "stack" })} />
              {t("programs.stack_both")}
            </label>
          </div>
          <p className="text-[11px] text-muted-foreground">{t("programs.membership_hint")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("programs.wallet")}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <Switch checked={settings.wallet.enabled} onChange={(enabled) => patch("wallet", { enabled })} label={t("programs.enable_wallet")} />
          <div className="flex flex-wrap gap-6">
            <NumberField label={t("programs.wallet_max_percent")} hint={t("programs.wallet_max_percent_hint")} value={settings.wallet.maxPercent} min={1} max={100} onChange={(maxPercent) => patch("wallet", { maxPercent })} />
            <NumberField label={t("programs.wallet_grace_days")} hint={t("programs.wallet_grace_days_hint")} value={settings.wallet.restoreGraceDays} min={1} max={3650} onChange={(restoreGraceDays) => patch("wallet", { restoreGraceDays })} />
          </div>
          <p className="text-[11px] text-muted-foreground">{t("programs.wallet_hint")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("programs.affiliate")}</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <Switch checked={settings.affiliate.enabled} onChange={(enabled) => patch("affiliate", { enabled })} label={t("programs.enable_affiliate")} />
          <div className="flex flex-wrap gap-6">
            <NumberField label={t("programs.attribution_days")} hint={t("programs.attribution_days_hint")} value={settings.affiliate.attributionDays} min={1} max={365} onChange={(attributionDays) => patch("affiliate", { attributionDays })} />
            <NumberField label={t("programs.hold_days")} hint={t("programs.hold_days_hint")} value={settings.affiliate.holdDays} min={0} max={365} onChange={(holdDays) => patch("affiliate", { holdDays })} />
          </div>
          <p className="text-[11px] text-muted-foreground">{t("programs.affiliate_hint")}</p>
        </CardContent>
      </Card>

      {/* Campaign Rules & Flash Sales */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">{t("promotions.campaigns_title")}</CardTitle>
            <CardDescription>{t("promotions.campaigns_desc")}</CardDescription>
          </div>
          <Button size="sm" onClick={openCampCreate}>
            <Plus className="h-4 w-4 mr-1" /> {t("promotions.campaigns_new")}
          </Button>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("promotions.field_name")}</TableHead>
                <TableHead>{t("promotions.field_type")}</TableHead>
                <TableHead>{t("promotions.field_discount")}</TableHead>
                <TableHead>{t("promotions.field_priority")}</TableHead>
                <TableHead>{t("shipping.col_status")}</TableHead>
                <TableHead className="text-right">{t("shipping.col_actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                    {t("promotions.campaigns_empty")}
                  </TableCell>
                </TableRow>
              ) : campaigns.map((c) => (
                <TableRow key={c.id}>
                  <TableCell>
                    <div className="font-medium">{c.name}</div>
                    {(c.starts_at || c.ends_at) && (
                      <div className="text-xs text-muted-foreground">
                        {c.starts_at || "—"} → {c.ends_at || "—"}
                      </div>
                    )}
                  </TableCell>
                  <TableCell><Badge variant="outline">{campaignTypeLabel(c.type)}</Badge></TableCell>
                  <TableCell className="font-mono text-sm">
                    {c.type === "free_shipping"
                      ? `$${c.min_spend}+`
                      : c.discount_type === "percentage"
                        ? `${c.discount_value}%`
                        : `$${c.discount_value}`}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{c.priority}</TableCell>
                  <TableCell>{campaignStatusBadge(c)}</TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button variant="ghost" size="sm" onClick={() => void toggleCampaign(c)}>
                      {c.is_active ? <ToggleRight className="h-5 w-5 text-green-600" /> : <ToggleLeft className="h-5 w-5 text-gray-400" />}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openCampEdit(c)}>
                      <PencilSimple className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void deleteCampaign(c.id)}>
                      <Trash className="h-4 w-4 text-red-500" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={campOpen} onOpenChange={setCampOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{campEditId ? t("promotions.campaigns_edit") : t("promotions.campaigns_new")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>{t("promotions.field_name")}</Label>
              <Input value={campForm.name} onChange={(e) => setCampForm({ ...campForm, name: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{t("promotions.field_type")}</Label>
                <Select value={campForm.type} onValueChange={(v) => setCampForm({ ...campForm, type: v as PromotionCampaign["type"] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="flash_sale">{t("promotions.type_flash_sale")}</SelectItem>
                    <SelectItem value="spend_threshold">{t("promotions.type_spend_threshold")}</SelectItem>
                    <SelectItem value="bundle">{t("promotions.type_bundle")}</SelectItem>
                    <SelectItem value="free_shipping">{t("promotions.type_free_shipping")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("promotions.field_priority")}</Label>
                <Input type="number" value={campForm.priority} onChange={(e) => setCampForm({ ...campForm, priority: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{t("promotions.field_discount")}</Label>
                <Input type="number" step="0.01" min="0" value={campForm.discount_value} onChange={(e) => setCampForm({ ...campForm, discount_value: e.target.value })} />
              </div>
              <div>
                <Label>{t("promotions.field_min_spend")}</Label>
                <Input type="number" step="0.01" min="0" value={campForm.min_spend} onChange={(e) => setCampForm({ ...campForm, min_spend: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>{t("promotions.field_starts")}</Label>
                <Input type="date" value={campForm.starts_at} onChange={(e) => setCampForm({ ...campForm, starts_at: e.target.value })} />
              </div>
              <div>
                <Label>{t("promotions.field_ends")}</Label>
                <Input type="date" value={campForm.ends_at} onChange={(e) => setCampForm({ ...campForm, ends_at: e.target.value })} />
              </div>
            </div>
            <div>
              <Label>{t("promotions.field_notes")}</Label>
              <Textarea rows={2} value={campForm.notes} onChange={(e) => setCampForm({ ...campForm, notes: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCampOpen(false)}>{t("common.cancel")}</Button>
            <Button onClick={() => void saveCampaign()} disabled={campSaving}>{t("common.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
