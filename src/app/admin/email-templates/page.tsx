"use client"

import { useCallback, useEffect, useState } from "react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "sonner"
import { apiFetch } from "@/lib/client-api"
import { useI18n } from "@/contexts/i18n-context"
import { getErrorMessage } from "@/lib/error-message"
import { ArrowsClockwise, Envelope, FloppyDisk, PaperPlaneTilt } from "@phosphor-icons/react"

interface EmailTemplate {
  id: string
  key: string
  name: string
  subject: string
  body_html: string
  variables?: string
  is_active: boolean
}

interface EmailLogRow {
  id: string
  to_email: string
  subject: string
  template_key: string | null
  status: string
  error: string | null
  attempts: number
  order_id: string | null
  retry_of: string | null
  created_at: string | null
}

export default function AdminEmailTemplatesPage() {
  const { t } = useI18n()
  const [activeTab, setActiveTab] = useState<"templates" | "logs">("templates")
  const [templates, setTemplates] = useState<EmailTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  // Email delivery logs state
  const [logs, setLogs] = useState<EmailLogRow[]>([])
  const [logsTotal, setLogsTotal] = useState(0)
  const [logsPage, setLogsPage] = useState(1)
  const [logsStatus, setLogsStatus] = useState("all")
  const [logsSearch, setLogsSearch] = useState("")
  const [logsLoading, setLogsLoading] = useState(false)
  const [resendingId, setResendingId] = useState<string | null>(null)

  const loadTemplates = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/email-templates")
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        throw new Error(getErrorMessage(json.error, "加载模板失败"))
      }
      setTemplates(json.data || [])
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载模板失败")
    } finally {
      setLoading(false)
    }
  }, [])

  const loadLogs = useCallback(async (page = logsPage, status = logsStatus, search = logsSearch) => {
    setLogsLoading(true)
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "30" })
      if (status !== "all") params.set("status", status)
      if (search.trim()) params.set("search", search.trim())
      const res = await apiFetch(`/api/admin/email-logs?${params.toString()}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        throw new Error(getErrorMessage(json.error, t("email.logs_load_failed")))
      }
      setLogs(json.data || [])
      setLogsTotal(Number(json.total || 0))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("email.logs_load_failed"))
    } finally {
      setLogsLoading(false)
    }
  }, [logsPage, logsSearch, logsStatus, t])

  useEffect(() => {
    void loadTemplates()
  }, [loadTemplates])

  useEffect(() => {
    if (activeTab === "logs") {
      void loadLogs(logsPage, logsStatus, logsSearch)
    }
  }, [activeTab, logsPage, logsStatus, logsSearch, loadLogs])

  const handleSave = async (tmpl: EmailTemplate) => {
    setSaving(true)
    try {
      const res = await apiFetch("/api/admin/email-templates", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: tmpl.id,
          subject: tmpl.subject,
          body_html: tmpl.body_html,
          is_active: tmpl.is_active,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(getErrorMessage(json.error, "保存失败"))
      toast.success("已保存")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败")
    } finally {
      setSaving(false)
    }
  }

  const handleResend = async (logId: string) => {
    setResendingId(logId)
    try {
      const res = await apiFetch(`/api/admin/email-logs/${logId}`, { method: "POST" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.error) {
        throw new Error(getErrorMessage(json.error, t("email.logs_resend_failed")))
      }
      toast.success(t("email.logs_resent"))
      void loadLogs(logsPage, logsStatus, logsSearch)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("email.logs_resend_failed"))
    } finally {
      setResendingId(null)
    }
  }

  const updateField = (id: string, field: string, value: unknown) => {
    setTemplates((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    )
  }

  const templateLabels: Record<string, string> = {
    order_confirmation: t("email.tmpl_order_confirmation"),
    payment_confirmed: "付款确认",
    order_shipped: t("email.tmpl_order_shipped"),
    shipped: "发货通知",
    order_delivered: t("email.tmpl_order_delivered"),
    order_cancelled: t("email.tmpl_order_cancelled"),
    abandoned_cart: "弃单挽回",
  }

  const statusBadge = (status: string) => {
    if (status === "sent") return <Badge variant="secondary" className="text-emerald-700">{t("email.logs_status_sent")}</Badge>
    if (status === "failed") return <Badge variant="destructive">{t("email.logs_status_failed")}</Badge>
    if (status === "sending") return <Badge variant="outline">{t("email.logs_status_sending")}</Badge>
    return <Badge variant="outline">{t("email.logs_status_queued")}</Badge>
  }

  const totalPages = Math.max(1, Math.ceil(logsTotal / 30))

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
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Envelope className="h-6 w-6" /> 邮件模板
            </h1>
            <p className="text-muted-foreground mt-1">管理通知邮件模板，支持 {`{{变量}}`} 替换</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => (activeTab === "templates" ? void loadTemplates() : void loadLogs())}
          >
            <ArrowsClockwise className="h-4 w-4 mr-1" /> 刷新
          </Button>
        </div>

        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "templates" | "logs")}>
          <TabsList className="mb-6">
            <TabsTrigger value="templates">{t("email.tab_templates")}</TabsTrigger>
            <TabsTrigger value="logs">{t("email.tab_logs")}</TabsTrigger>
          </TabsList>

          <TabsContent value="templates">
            {templates.length === 0 ? (
              <Card>
                <CardContent className="py-8 text-center text-muted-foreground">
                  {t("email.empty_templates")}
                </CardContent>
              </Card>
            ) : (
              <Tabs defaultValue={templates[0]?.key}>
                <TabsList className="mb-4 flex-wrap h-auto">
                  {templates.map((tmpl) => (
                    <TabsTrigger key={tmpl.key} value={tmpl.key}>
                      {templateLabels[tmpl.key] || tmpl.name}
                    </TabsTrigger>
                  ))}
                </TabsList>

                {templates.map((tmpl) => (
                  <TabsContent key={tmpl.key} value={tmpl.key}>
                    <div className="space-y-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <h3 className="font-semibold">{templateLabels[tmpl.key] || tmpl.name}</h3>
                          <p className="text-sm text-muted-foreground">
                            可用变量: <code className="text-xs bg-gray-100 px-1 rounded">{tmpl.variables?.split(",").map(v => `{{${v.trim()}}}`).join(", ")}</code>
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Label className="text-sm">启用</Label>
                          <Switch
                            checked={tmpl.is_active}
                            onCheckedChange={(v) => updateField(tmpl.id, "is_active", v)}
                          />
                        </div>
                      </div>

                      <div>
                        <Label>邮件主题</Label>
                        <Input value={tmpl.subject} onChange={(e) => updateField(tmpl.id, "subject", e.target.value)} />
                      </div>

                      <div>
                        <Label>邮件内容 (HTML)</Label>
                        <Textarea
                          value={tmpl.body_html}
                          onChange={(e) => updateField(tmpl.id, "body_html", e.target.value)}
                          rows={15}
                          className="font-mono text-sm"
                        />
                      </div>

                      <div className="flex justify-end">
                        <Button onClick={() => handleSave(tmpl)} disabled={saving}>
                          <FloppyDisk className="h-4 w-4 mr-1" /> {saving ? "保存中..." : "保存"}
                        </Button>
                      </div>
                    </div>
                  </TabsContent>
                ))}
              </Tabs>
            )}
          </TabsContent>

          <TabsContent value="logs" className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Input
                value={logsSearch}
                onChange={(e) => {
                  setLogsPage(1)
                  setLogsSearch(e.target.value)
                }}
                placeholder={t("email.logs_search_placeholder")}
                className="w-72"
              />
              <Select
                value={logsStatus}
                onValueChange={(v) => {
                  setLogsPage(1)
                  setLogsStatus(v)
                }}
              >
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("email.logs_status_all")}</SelectItem>
                  <SelectItem value="sent">{t("email.logs_status_sent")}</SelectItem>
                  <SelectItem value="failed">{t("email.logs_status_failed")}</SelectItem>
                  <SelectItem value="queued">{t("email.logs_status_queued")}</SelectItem>
                  <SelectItem value="sending">{t("email.logs_status_sending")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Card>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("email.logs_col_recipient")}</TableHead>
                      <TableHead>{t("email.logs_col_subject")}</TableHead>
                      <TableHead>{t("email.logs_col_template")}</TableHead>
                      <TableHead>{t("email.logs_col_status")}</TableHead>
                      <TableHead>{t("email.logs_col_attempts")}</TableHead>
                      <TableHead>{t("email.logs_col_error")}</TableHead>
                      <TableHead>{t("email.logs_col_time")}</TableHead>
                      <TableHead className="text-right">{t("email.logs_col_action")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logsLoading ? (
                      <TableRow>
                        <TableCell colSpan={8} className="py-6 text-center text-muted-foreground">
                          {t("common.loading")}
                        </TableCell>
                      </TableRow>
                    ) : logs.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={8} className="py-6 text-center text-muted-foreground">
                          {t("email.logs_empty")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      logs.map((log) => (
                        <TableRow key={log.id}>
                          <TableCell className="text-sm font-medium">{log.to_email}</TableCell>
                          <TableCell className="max-w-[220px] truncate text-sm">{log.subject}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{log.template_key || "—"}</TableCell>
                          <TableCell>{statusBadge(log.status)}</TableCell>
                          <TableCell className="text-xs">{log.attempts}</TableCell>
                          <TableCell className="max-w-[200px] truncate text-xs text-red-600">{log.error || "—"}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {log.created_at ? new Date(log.created_at).toLocaleString() : "—"}
                          </TableCell>
                          <TableCell className="text-right">
                            {log.template_key !== "password_reset" && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={resendingId === log.id}
                                onClick={() => void handleResend(log.id)}
                              >
                                <PaperPlaneTilt className="h-3.5 w-3.5 mr-1" />
                                {t("email.logs_resend")}
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            {totalPages > 1 && (
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={logsPage <= 1}
                  onClick={() => setLogsPage((p) => Math.max(1, p - 1))}
                >
                  {t("email.logs_prev")}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {logsPage} / {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={logsPage >= totalPages}
                  onClick={() => setLogsPage((p) => Math.min(totalPages, p + 1))}
                >
                  {t("email.logs_next")}
                </Button>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}
