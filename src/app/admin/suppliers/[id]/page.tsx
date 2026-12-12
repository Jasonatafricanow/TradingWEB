"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { apiFetch, downloadAuthenticatedFile } from "@/lib/client-api";
import { CURRENCIES } from "@/config/currency";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CatalogSkuPicker, EntityTimelineCard, PageHeader, type CatalogSkuOption } from "../../_components";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ArrowLeft, CheckCircle, Download, PencilSimple, Plus, Power, Star, Trash } from "@phosphor-icons/react";
import { toast } from "sonner";

interface SupplierDetailPayload {
  supplier: {
    id: string;
    code: string;
    name: string;
    contact_name: string | null;
    contact_phone: string | null;
    contact_email: string | null;
    address: string | null;
    notes: string | null;
    is_active: boolean;
    source_warehouse_id: string | null;
  };
  scorecard?: {
    total_pos: number;
    completed_pos: number;
    open_pos: number;
    cancelled_pos: number;
    on_time_rate: number | null;
    eta_evaluated_count: number;
    avg_lead_days: number | null;
    total_accepted_qty: number;
    total_rejected_qty: number;
    rejection_rate: number | null;
    pending_variance_invoices: number;
  };
  purchaseOrders: Array<{
    id: string;
    number: string;
    supplier: string;
    status: string;
    created_at: string;
    received_at: string | null;
  }>;
  restockTransactions: Array<{
    id: string;
    product_id: string;
    variant_id: string | null;
    quantity: number;
    before_stock: number;
    after_stock: number;
    note: string | null;
    created_at: string;
    product_title?: string | null;
    variant_title?: string | null;
    variant_sku?: string | null;
    warehouse_name?: string | null;
    store_name?: string | null;
  }>;
  auditHistory: Array<{
    id: string;
    user_id: string | null;
    action: string;
    details: unknown;
    created_at: string;
  }>;
}

interface SupplierSkuQuoteRow {
  id: string;
  supplier_id: string;
  product_id: string;
  variant_id: string | null;
  product_title: string;
  variant_title: string | null;
  variant_sku: string | null;
  supplier_sku: string | null;
  purchase_unit: string;
  pack_size: number;
  moq: number;
  unit_price: string;
  base_unit_price: number;
  base_unit_cost: string;
  currency: string;
  lead_time_days: number | null;
  is_preferred: boolean;
  is_active: boolean;
  is_effective?: boolean;
  effective_from: string;
}

interface ReconciliationCurrencySummary {
  currency: string;
  total_ordered_value: string;
  total_po_accepted_value: string;
  total_billed_value: string;
  total_invoiced_accepted_value: string;
  pending_variance_amount: string;
  resolved_variance_amount: string;
  total_damaged_qty: number;
  invoice_count: number;
  pending_review_count: number;
}

interface ReconciliationSummary extends ReconciliationCurrencySummary {
  mixed_currency?: boolean;
}

interface ReconciliationInvoiceRow {
  id: string;
  purchase_order_id: string;
  po_number: string | null;
  invoice_number: string;
  currency: string;
  billed_total: string;
  accepted_value: string;
  variance_amount: string;
  status: "matched" | "pending_review" | "resolved";
  damaged_qty: number;
  damaged_receipts: Array<{
    receipt_id: string;
    receipt_number: string;
    rejected_qty: number;
    rejection_reason: string | null;
  }>;
  resolution_note: string | null;
  invoice_date?: string;
  created_at: string;
}

interface PoLineForInvoice {
  id: string;
  product_title: string;
  variant_title: string | null;
  ordered_qty: number;
  received_qty: number;
  rejected_qty: number;
  unit_cost: string;
}

export default function AdminSupplierDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [detail, setDetail] = useState<SupplierDetailPayload | null>(null);
  const [skuQuotes, setSkuQuotes] = useState<SupplierSkuQuoteRow[]>([]);
  const [reconSummary, setReconSummary] = useState<ReconciliationSummary | null>(null);
  const [reconCurrencySummaries, setReconCurrencySummaries] = useState<ReconciliationCurrencySummary[]>([]);
  const [reconInvoices, setReconInvoices] = useState<ReconciliationInvoiceRow[]>([]);
  const [reconFrom, setReconFrom] = useState("");
  const [reconTo, setReconTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [editOpen, setEditOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [editingQuoteId, setEditingQuoteId] = useState<string | null>(null);
  const [quoteSaving, setQuoteSaving] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoicePoId, setInvoicePoId] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [invoicePoLines, setInvoicePoLines] = useState<PoLineForInvoice[]>([]);
  const [invoiceLineInputs, setInvoiceLineInputs] = useState<Record<string, { qty: string; price: string }>>({});
  const [invoiceSaving, setInvoiceSaving] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<ReconciliationInvoiceRow | null>(null);
  const [resolutionNote, setResolutionNote] = useState("");
  const [resolving, setResolving] = useState(false);
  const [approvalToken, setApprovalToken] = useState("");
  const [invoiceDetail, setInvoiceDetail] = useState<{
    invoice_number: string;
    currency: string;
    items?: Array<{
      id: string;
      product_id: string;
      product_title?: string | null;
      variant_title?: string | null;
      variant_sku?: string | null;
      billed_qty: number;
      billed_unit_price: string;
      accepted_qty: number;
      rejected_qty: number;
      variance_amount: string;
      variance_reason?: string | null;
    }>;
  } | null>(null);
  const [selectedSku, setSelectedSku] = useState<CatalogSkuOption | null>(null);
  const [quoteForm, setQuoteForm] = useState({
    supplier_sku: "",
    purchase_unit: "box",
    pack_size: "12",
    moq: "1",
    unit_price: "",
    currency: "MZN",
    lead_time_days: "",
    effective_from: "",
    is_preferred: true,
    notes: "",
  });
  const [form, setForm] = useState({
    name: "",
    contact_name: "",
    contact_phone: "",
    contact_email: "",
    address: "",
    notes: "",
  });

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const reconParams = new URLSearchParams();
      if (reconFrom) reconParams.set("from", reconFrom);
      if (reconTo) reconParams.set("to", reconTo);
      const reconQuery = reconParams.toString() ? `?${reconParams.toString()}` : "";

      const [res, skusRes, reconRes] = await Promise.all([
        apiFetch(`/api/admin/suppliers/${id}`),
        apiFetch(`/api/admin/suppliers/${id}/skus`),
        apiFetch(`/api/admin/suppliers/${id}/reconciliation${reconQuery}`),
      ]);
      const json = await res.json().catch(() => ({}));
      const skusJson = await skusRes.json().catch(() => ({}));
      const reconJson = await reconRes.json().catch(() => ({}));
      if (!res.ok || json.error || !json.data) {
        throw new Error(t("suppliers.load_failed"));
      }
      setDetail(json.data as SupplierDetailPayload);
      setSkuQuotes((skusJson.data?.items || []) as SupplierSkuQuoteRow[]);
      setReconSummary((reconJson.data?.summary || null) as ReconciliationSummary | null);
      setReconCurrencySummaries(
        Array.isArray(reconJson.data?.currency_summaries)
          ? (reconJson.data.currency_summaries as ReconciliationCurrencySummary[])
          : [],
      );
      setReconInvoices((reconJson.data?.invoices || []) as ReconciliationInvoiceRow[]);
      const s = (json.data as SupplierDetailPayload).supplier;
      setForm({
        name: s.name,
        contact_name: s.contact_name || "",
        contact_phone: s.contact_phone || "",
        contact_email: s.contact_email || "",
        address: s.address || "",
        notes: s.notes || "",
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [id, reconFrom, reconTo, t]);

  const loadPoLinesForInvoice = async (poId: string) => {
    setInvoicePoId(poId);
    if (!poId) {
      setInvoicePoLines([]);
      setInvoiceLineInputs({});
      return;
    }
    try {
      const res = await apiFetch(`/api/admin/purchase-orders/${encodeURIComponent(poId)}`);
      const json = await res.json().catch(() => ({}));
      const items = (json.data?.items || []) as PoLineForInvoice[];
      setInvoicePoLines(items);
      const nextInputs: Record<string, { qty: string; price: string }> = {};
      for (const item of items) {
        nextInputs[item.id] = {
          qty: String(item.ordered_qty),
          price: String(item.unit_cost),
        };
      }
      setInvoiceLineInputs(nextInputs);
    } catch {
      toast.error(t("recon.load_po_failed"));
    }
  };

  const submitSupplierInvoice = async () => {
    if (!id || !invoicePoId || !invoiceNumber.trim() || invoicePoLines.length === 0) return;
    setInvoiceSaving(true);
    try {
      const items = invoicePoLines.map((line) => ({
        purchase_order_item_id: line.id,
        billed_qty: Number(invoiceLineInputs[line.id]?.qty || 0),
        billed_unit_price: Number(invoiceLineInputs[line.id]?.price || 0),
      }));
      const res = await apiFetch("/api/admin/supplier-invoices", {
        method: "POST",
        body: JSON.stringify({
          supplier_id: id,
          purchase_order_id: invoicePoId,
          invoice_number: invoiceNumber.trim(),
          invoice_date: invoiceDate || undefined,
          items,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error?.message || json.error || t("recon.save_failed"));
      toast.success(t("recon.invoice_saved"));
      setInvoiceOpen(false);
      setInvoiceNumber("");
      setInvoiceDate(new Date().toISOString().slice(0, 10));
      setInvoicePoId("");
      setInvoicePoLines([]);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("recon.save_failed"));
    } finally {
      setInvoiceSaving(false);
    }
  };

  const submitVarianceResolution = async () => {
    if (!resolveTarget || !resolutionNote.trim()) return;
    setResolving(true);
    try {
      const res = await apiFetch(`/api/admin/supplier-invoices/${encodeURIComponent(resolveTarget.id)}`, {
        method: "POST",
        body: JSON.stringify({
          resolution_note: resolutionNote.trim(),
          ...(approvalToken.trim() ? { supervisor_approval_token: approvalToken.trim() } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error?.message || json.error || t("recon.resolve_failed"));
      toast.success(t("recon.variance_resolved"));
      setResolveTarget(null);
      setResolutionNote("");
      setApprovalToken("");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("recon.resolve_failed"));
    } finally {
      setResolving(false);
    }
  };

  useEffect(() => {
    load();
  }, [load]);

  const saveEdit = async () => {
    if (!id || !form.name.trim()) return;
    setSaving(true);
    try {
      const res = await apiFetch(`/api/admin/suppliers/${id}`, {
        method: "PUT",
        body: JSON.stringify(form),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(t("suppliers.save_failed"));
      toast.success(t("suppliers.saved"));
      setEditOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async () => {
    if (!detail) return;
    try {
      const res = await apiFetch(`/api/admin/suppliers/${detail.supplier.id}`, {
        method: "PUT",
        body: JSON.stringify({ is_active: !detail.supplier.is_active }),
      });
      if (!res.ok) throw new Error(t("suppliers.save_failed"));
      toast.success(t("suppliers.saved"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    }
  };

  const openNewQuote = () => {
    setEditingQuoteId(null);
    setSelectedSku(null);
    setQuoteForm({
      supplier_sku: "",
      purchase_unit: "box",
      pack_size: "12",
      moq: "1",
      unit_price: "",
      currency: "MZN",
      lead_time_days: "",
      effective_from: "",
      is_preferred: true,
      notes: "",
    });
    setQuoteOpen(true);
  };

  const openEditQuote = (q: SupplierSkuQuoteRow) => {
    setEditingQuoteId(q.id);
    setSelectedSku({
      id: q.variant_id || q.product_id,
      sku_key: `${q.product_id}:${q.variant_id || "default"}`,
      product_id: q.product_id,
      variant_id: q.variant_id,
      product_title: q.product_title,
      variant_title: q.variant_title,
      sku: q.variant_sku,
      barcode: null,
      price: Number(q.unit_price) || 0,
      cost: Number(q.base_unit_cost) || null,
      stock: 0,
      type: "physical",
    });
    setQuoteForm({
      supplier_sku: q.supplier_sku || "",
      purchase_unit: q.purchase_unit || "unit",
      pack_size: String(q.pack_size || 1),
      moq: String(q.moq || 1),
      unit_price: String(q.unit_price || ""),
      currency: q.currency || "MZN",
      lead_time_days: q.lead_time_days !== null && q.lead_time_days !== undefined ? String(q.lead_time_days) : "",
      effective_from: q.effective_from ? new Date(q.effective_from).toISOString().slice(0, 10) : "",
      is_preferred: q.is_preferred,
      notes: "",
    });
    setQuoteOpen(true);
  };

  const saveQuote = async () => {
    if (!id || !selectedSku || !quoteForm.unit_price) {
      toast.error(t("products.picker_select"));
      return;
    }
    setQuoteSaving(true);
    try {
      const res = await apiFetch(`/api/admin/suppliers/${id}/skus`, {
        method: "POST",
        body: JSON.stringify({
          ...(editingQuoteId ? { id: editingQuoteId } : {}),
          product_id: selectedSku.product_id,
          variant_id: selectedSku.variant_id,
          supplier_sku: quoteForm.supplier_sku || null,
          purchase_unit: quoteForm.purchase_unit || "unit",
          pack_size: Number(quoteForm.pack_size || 1),
          moq: Number(quoteForm.moq || 1),
          unit_price: Number(quoteForm.unit_price),
          currency: quoteForm.currency || "MZN",
          lead_time_days: quoteForm.lead_time_days ? Number(quoteForm.lead_time_days) : null,
          effective_from: quoteForm.effective_from || null,
          is_preferred: quoteForm.is_preferred,
          notes: quoteForm.notes || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("suppliers.save_failed"));
      }
      toast.success(t("suppliers.saved"));
      setQuoteOpen(false);
      setEditingQuoteId(null);
      setSelectedSku(null);
      setQuoteForm({
        supplier_sku: "",
        purchase_unit: "box",
        pack_size: "12",
        moq: "1",
        unit_price: "",
        currency: "MZN",
        lead_time_days: "",
        effective_from: "",
        is_preferred: true,
        notes: "",
      });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    } finally {
      setQuoteSaving(false);
    }
  };

  const toggleQuoteActive = async (q: SupplierSkuQuoteRow) => {
    if (!id) return;
    try {
      const res = await apiFetch(`/api/admin/suppliers/${id}/skus`, {
        method: "PATCH",
        body: JSON.stringify({ quote_id: q.id, is_active: !q.is_active }),
      });
      if (!res.ok) throw new Error(t("suppliers.save_failed"));
      toast.success(t("suppliers.saved"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    }
  };

  const setQuotePreferred = async (quoteId: string) => {
    if (!id) return;
    try {
      const res = await apiFetch(`/api/admin/suppliers/${id}/skus`, {
        method: "PATCH",
        body: JSON.stringify({ quote_id: quoteId, is_preferred: true }),
      });
      if (!res.ok) throw new Error(t("suppliers.save_failed"));
      toast.success(t("suppliers.saved"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    }
  };

  const deleteQuote = async (quoteId: string) => {
    if (!id) return;
    try {
      const res = await apiFetch(`/api/admin/suppliers/${id}/skus?quote_id=${encodeURIComponent(quoteId)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(t("suppliers.save_failed"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    }
  };

  if (loading || !detail) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">
        {loading ? t("common.loading") : t("suppliers.load_failed")}
      </div>
    );
  }

  const { supplier } = detail;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${supplier.name} (${supplier.code})`}
        breadcrumbOverride={supplier.name}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/admin/suppliers">
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-4 w-4 mr-1" /> {t("suppliers.back_to_list")}
              </Button>
            </Link>
            {supplier.is_active && (
              <Link href={`/admin/purchase-orders?supplier_id=${encodeURIComponent(supplier.id)}`}>
                <Button size="sm">
                  <Plus className="h-4 w-4 mr-1" /> {t("suppliers.quick_create_po")}
                </Button>
              </Link>
            )}
            <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
              <PencilSimple className="h-4 w-4 mr-1" /> {t("suppliers.edit")}
            </Button>
            <Button variant="outline" size="sm" onClick={toggleActive}>
              <Power className="h-4 w-4 mr-1" />
              {supplier.is_active ? t("suppliers.deactivate") : t("suppliers.activate")}
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="grid grid-cols-1 gap-4 pt-6 sm:grid-cols-3 text-sm">
          <div>
            <div className="text-xs text-muted-foreground">{t("suppliers.status")}</div>
            <Badge className="mt-1" variant={supplier.is_active ? "default" : "secondary"}>
              {supplier.is_active ? t("suppliers.active") : t("suppliers.inactive")}
            </Badge>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("suppliers.contact_name")}</div>
            <div className="mt-1">{supplier.contact_name || "—"}</div>
            <div className="text-xs text-muted-foreground">
              {[supplier.contact_phone, supplier.contact_email].filter(Boolean).join(" · ") || "—"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("suppliers.address")}</div>
            <div className="mt-1">{supplier.address || "—"}</div>
            {supplier.source_warehouse_id && (
              <div className="text-xs text-muted-foreground mt-1">
                {t("suppliers.source_warehouse")}: <span className="font-mono">{supplier.source_warehouse_id}</span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {detail.scorecard && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("suppliers.scorecard_pos")}</div>
              <div className="mt-1 font-mono text-lg font-bold">
                {detail.scorecard.completed_pos} / {detail.scorecard.open_pos}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("suppliers.scorecard_ontime")}</div>
              <div className={`mt-1 font-mono text-lg font-bold ${detail.scorecard.on_time_rate !== null && detail.scorecard.on_time_rate < 80 ? "text-amber-700" : "text-emerald-700"}`}>
                {detail.scorecard.on_time_rate !== null ? `${detail.scorecard.on_time_rate}%` : "—"}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("suppliers.scorecard_rejection")}</div>
              <div className={`mt-1 font-mono text-lg font-bold ${detail.scorecard.rejection_rate !== null && detail.scorecard.rejection_rate > 5 ? "text-red-600" : ""}`}>
                {detail.scorecard.rejection_rate !== null ? `${detail.scorecard.rejection_rate}%` : "—"}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("suppliers.scorecard_lead_days")}</div>
              <div className="mt-1 font-mono text-lg font-bold">
                {detail.scorecard.avg_lead_days !== null
                  ? translate(locale, "suppliers.scorecard_days", { days: detail.scorecard.avg_lead_days })
                  : "—"}
              </div>
            </CardContent>
          </Card>
          <Card className={detail.scorecard.pending_variance_invoices > 0 ? "border-amber-300" : ""}>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{t("suppliers.scorecard_variances")}</div>
              <div className={`mt-1 font-mono text-lg font-bold ${detail.scorecard.pending_variance_invoices > 0 ? "text-amber-700" : ""}`}>
                {detail.scorecard.pending_variance_invoices}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-2">
          <CardTitle className="text-base">{t("suppliers.sourcing_title")}</CardTitle>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  await downloadAuthenticatedFile(
                    `/api/admin/suppliers/${encodeURIComponent(supplier.id)}/skus/export`,
                    `supplier-quotes-${supplier.code || supplier.id}.csv`,
                  );
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
                }
              }}
            >
              <Download className="h-3.5 w-3.5 mr-1" /> {t("suppliers.export_quotes_csv")}
            </Button>
            {supplier.is_active && (
              <Button size="sm" onClick={openNewQuote}>
                <Plus className="h-3.5 w-3.5 mr-1" /> {t("suppliers.sourcing_add")}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.col_product")}</TableHead>
                <TableHead>{t("suppliers.sourcing_sku")}</TableHead>
                <TableHead>{t("suppliers.sourcing_unit")}</TableHead>
                <TableHead>{t("suppliers.sourcing_pack_price")}</TableHead>
                <TableHead>{t("suppliers.sourcing_base_price")}</TableHead>
                <TableHead>{t("suppliers.sourcing_moq")}</TableHead>
                <TableHead>{t("suppliers.col_action")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {skuQuotes.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-6 text-muted-foreground">
                    {t("suppliers.sourcing_empty")}
                  </TableCell>
                </TableRow>
              ) : (
                skuQuotes.map((q) => (
                  <TableRow key={q.id}>
                    <TableCell className="text-xs">
                      <div className="font-medium">{q.product_title}{q.variant_title ? ` · ${q.variant_title}` : ""}</div>
                      <div className="font-mono text-muted-foreground">{q.variant_sku || q.product_id}</div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{q.supplier_sku || "—"}</TableCell>
                    <TableCell className="text-xs">{q.purchase_unit} (×{q.pack_size})</TableCell>
                    <TableCell className="font-mono text-xs">{q.unit_price} {q.currency}</TableCell>
                    <TableCell className="font-mono text-xs font-semibold">
                      {q.base_unit_price.toFixed(2)} {q.currency}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {q.moq} {q.lead_time_days ? translate(locale, "suppliers.sourcing_lead_days", { days: q.lead_time_days }) : ""}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        {!q.is_active && (
                          <Badge variant="secondary" className="text-[11px]">
                            {t("suppliers.sourcing_inactive_badge")}
                          </Badge>
                        )}
                        {q.is_effective === false && (
                          <Badge variant="outline" className="text-[11px] border-amber-300 text-amber-700">
                            {t("suppliers.sourcing_scheduled_badge")}
                          </Badge>
                        )}
                        {q.is_preferred ? (
                          <Badge className="text-[11px]">{t("suppliers.sourcing_preferred")}</Badge>
                        ) : (
                          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setQuotePreferred(q.id)}>
                            <Star className="h-3.5 w-3.5 mr-1" /> {t("suppliers.sourcing_set_preferred")}
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0"
                          title={t("suppliers.sourcing_edit")}
                          onClick={() => openEditQuote(q)}
                        >
                          <PencilSimple className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0"
                          title={q.is_active ? t("suppliers.sourcing_toggle_inactive") : t("suppliers.sourcing_toggle_active")}
                          onClick={() => toggleQuoteActive(q)}
                        >
                          <Power className={`h-3.5 w-3.5 ${q.is_active ? "text-emerald-600" : "text-muted-foreground"}`} />
                        </Button>
                        {q.is_effective === false || !q.is_active ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled
                            title={t("po.quote_not_effective_hint")}
                          >
                            {t("suppliers.sourcing_create_po")}
                          </Button>
                        ) : (
                          <Link href={`/admin/purchase-orders?supplier_id=${encodeURIComponent(supplier.id)}&quote_id=${encodeURIComponent(q.id)}`}>
                            <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs">
                              {t("suppliers.sourcing_create_po")}
                            </Button>
                          </Link>
                        )}
                        <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0 text-red-500" onClick={() => deleteQuote(q.id)}>
                          <Trash className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("suppliers.detail_po_history")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>{t("suppliers.original_po_name")}</TableHead>
                <TableHead>{t("suppliers.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.purchaseOrders.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3} className="text-center py-6 text-muted-foreground">
                    {t("suppliers.detail_no_pos")}
                  </TableCell>
                </TableRow>
              ) : (
                detail.purchaseOrders.map((po) => (
                  <TableRow key={po.id}>
                    <TableCell className="font-mono text-xs">
                      <Link href={`/admin/purchase-orders/${po.id}`} className="text-blue-600 hover:underline">
                        {po.number}
                      </Link>
                    </TableCell>
                    <TableCell className="text-sm">{po.supplier}</TableCell>
                    <TableCell><Badge variant="outline">{po.status}</Badge></TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("suppliers.detail_restock_history")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.col_time")}</TableHead>
                <TableHead>{t("suppliers.col_product")}</TableHead>
                <TableHead>{t("suppliers.col_location")}</TableHead>
                <TableHead>{t("suppliers.col_qty")}</TableHead>
                <TableHead>{t("suppliers.col_before_after")}</TableHead>
                <TableHead>{t("suppliers.notes")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.restockTransactions.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-6 text-muted-foreground">
                    {t("suppliers.detail_no_restocks")}
                  </TableCell>
                </TableRow>
              ) : (
                detail.restockTransactions.map((tx) => (
                  <TableRow key={tx.id}>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(tx.created_at).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-medium">{tx.product_title || tx.product_id.slice(0, 8)}</div>
                      {(tx.variant_title || tx.variant_sku) && (
                        <div className="font-mono text-muted-foreground">
                          {[tx.variant_title, tx.variant_sku].filter(Boolean).join(" / ")}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {[tx.store_name, tx.warehouse_name].filter(Boolean).join(" · ") || "—"}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-emerald-700 font-semibold">+{tx.quantity}</TableCell>
                    <TableCell className="font-mono text-xs">{tx.before_stock} → {tx.after_stock}</TableCell>
                    <TableCell className="text-xs">{tx.note || "—"}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("suppliers.detail_audit_history")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.col_action")}</TableHead>
                <TableHead>{t("suppliers.col_details")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {detail.auditHistory.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={2} className="text-center py-6 text-muted-foreground">
                    {t("suppliers.detail_no_audits")}
                  </TableCell>
                </TableRow>
              ) : (
                detail.auditHistory.map((log) => (
                  <TableRow key={log.id}>
                    <TableCell className="font-mono text-xs">{log.action}</TableCell>
                    <TableCell className="font-mono text-xs">{JSON.stringify(log.details)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-2">
          <CardTitle className="text-base">{t("recon.title")}</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">{t("recon.date_from")}</span>
              <Input
                type="date"
                value={reconFrom}
                onChange={(e) => setReconFrom(e.target.value)}
                className="h-8 w-36 text-xs"
              />
              <span className="text-muted-foreground">{t("recon.date_to")}</span>
              <Input
                type="date"
                value={reconTo}
                onChange={(e) => setReconTo(e.target.value)}
                className="h-8 w-36 text-xs"
              />
              {(reconFrom || reconTo) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 text-xs"
                  onClick={() => {
                    setReconFrom("");
                    setReconTo("");
                  }}
                >
                  {t("recon.clear_dates")}
                </Button>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  const params = new URLSearchParams({ supplier_id: supplier.id });
                  if (reconFrom) params.set("from", reconFrom);
                  if (reconTo) params.set("to", reconTo);
                  await downloadAuthenticatedFile(
                    `/api/admin/supplier-invoices/export?${params.toString()}`,
                    `supplier-reconciliation-${supplier.code || supplier.id}.csv`,
                  );
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
                }
              }}
            >
              <Download className="h-3.5 w-3.5 mr-1" /> {t("recon.export_csv")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setInvoiceDate(new Date().toISOString().slice(0, 10));
                setInvoiceOpen(true);
                const firstPo = detail.purchaseOrders[0]?.id;
                if (firstPo) loadPoLinesForInvoice(firstPo);
              }}
              disabled={detail.purchaseOrders.length === 0}
            >
              <Plus className="h-3.5 w-3.5 mr-1" /> {t("recon.record_invoice")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {(reconCurrencySummaries.length > 0 ? reconCurrencySummaries : reconSummary && !reconSummary.mixed_currency ? [reconSummary] : []).map((group) => (
            <div key={group.currency || "MZN"} className="space-y-1.5">
              {reconCurrencySummaries.length > 1 && (
                <div className="text-xs font-semibold text-muted-foreground">{group.currency}</div>
              )}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">{t("recon.summary_billed")}</div>
                  <div className="mt-1 font-mono text-base font-semibold">
                    {group.total_billed_value} {group.currency || t("recon.currency_mzn")}
                  </div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">{t("recon.summary_accepted")}</div>
                  <div className="mt-1 font-mono text-base font-semibold text-emerald-700">
                    {group.total_po_accepted_value} {group.currency || t("recon.currency_mzn")}
                  </div>
                </div>
                <div className={`rounded-lg border p-3 ${Number(group.pending_variance_amount) !== 0 ? "border-amber-300 bg-amber-50/50" : ""}`}>
                  <div className="text-muted-foreground">{t("recon.summary_pending_variance")}</div>
                  <div className="mt-1 font-mono text-base font-semibold text-amber-700">
                    {group.pending_variance_amount} {group.currency || t("recon.currency_mzn")}
                  </div>
                </div>
                <div className="rounded-lg border p-3">
                  <div className="text-muted-foreground">{t("recon.summary_resolved_variance")}</div>
                  <div className="mt-1 font-mono text-base font-semibold">
                    {group.resolved_variance_amount} {group.currency || t("recon.currency_mzn")}
                  </div>
                </div>
              </div>
            </div>
          ))}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("recon.invoice_number")}</TableHead>
                <TableHead>{t("recon.invoice_date")}</TableHead>
                <TableHead>#</TableHead>
                <TableHead>{t("suppliers.status")}</TableHead>
                <TableHead>{t("recon.billed_total")}</TableHead>
                <TableHead>{t("recon.accepted_value")}</TableHead>
                <TableHead>{t("recon.variance_amount")}</TableHead>
                <TableHead>{t("recon.damaged_receipts")}</TableHead>
                <TableHead>{t("suppliers.col_action")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reconInvoices.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-6 text-muted-foreground">
                    {t("recon.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                reconInvoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono text-xs font-medium">{inv.invoice_number}</TableCell>
                    <TableCell className="font-mono text-xs">
                      <div>{(inv.invoice_date || inv.created_at || "").slice(0, 10) || "—"}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {t("recon.recorded_at")}: {(inv.created_at || "").slice(0, 10) || "—"}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      <Link href={`/admin/purchase-orders/${inv.purchase_order_id}`} className="text-blue-600 hover:underline">
                        {inv.po_number || inv.purchase_order_id}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <Badge variant={inv.status === "pending_review" ? "destructive" : inv.status === "resolved" ? "secondary" : "default"}>
                        {inv.status === "pending_review"
                          ? t("recon.status_pending_review")
                          : inv.status === "resolved"
                            ? t("recon.status_resolved")
                            : t("recon.status_matched")}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{inv.billed_total} {inv.currency}</TableCell>
                    <TableCell className="font-mono text-xs text-emerald-700">{inv.accepted_value} {inv.currency}</TableCell>
                    <TableCell className="font-mono text-xs font-semibold text-amber-700">
                      {inv.variance_amount} {inv.currency}
                    </TableCell>
                    <TableCell className="text-xs">
                      {inv.damaged_receipts.length > 0 ? (
                        inv.damaged_receipts.map((d) => (
                          <div key={d.receipt_id} className="font-mono text-red-600">
                            {d.receipt_number} (-{d.rejected_qty})
                          </div>
                        ))
                      ) : "—"}
                      {inv.resolution_note && (
                        <div className="text-muted-foreground mt-0.5">{inv.resolution_note}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          onClick={async () => {
                            try {
                              const res = await apiFetch(`/api/admin/supplier-invoices/${encodeURIComponent(inv.id)}`);
                              const json = await res.json().catch(() => ({}));
                              if (res.ok && json.data) setInvoiceDetail(json.data);
                            } catch {
                              toast.error(t("pos.load_failed"));
                            }
                          }}
                        >
                          {t("suppliers.ap_view_lines")}
                        </Button>
                        {inv.status === "pending_review" && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            onClick={() => {
                              setResolveTarget(inv);
                              setResolutionNote("");
                              setApprovalToken("");
                            }}
                          >
                            <CheckCircle className="h-3.5 w-3.5 mr-1" />
                            {t("recon.resolve_variance")}
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <EntityTimelineCard entityType="supplier" entityId={supplier.id} />

      <Dialog open={quoteOpen} onOpenChange={(o) => { if (!quoteSaving) setQuoteOpen(o); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingQuoteId ? t("suppliers.sourcing_edit") : t("suppliers.sourcing_add")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label>{t("products.picker_select")} *</Label>
              <CatalogSkuPicker value={selectedSku} onSelect={setSelectedSku} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>{t("suppliers.sourcing_sku")}</Label>
                <Input value={quoteForm.supplier_sku} onChange={(e) => setQuoteForm((p) => ({ ...p, supplier_sku: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.sourcing_unit")}</Label>
                <Input value={quoteForm.purchase_unit} onChange={(e) => setQuoteForm((p) => ({ ...p, purchase_unit: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.sourcing_pack_size")}</Label>
                <Input type="number" min="1" value={quoteForm.pack_size} onChange={(e) => setQuoteForm((p) => ({ ...p, pack_size: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.sourcing_moq")}</Label>
                <Input type="number" min="1" value={quoteForm.moq} onChange={(e) => setQuoteForm((p) => ({ ...p, moq: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.sourcing_pack_price")} *</Label>
                <Input type="number" min="0" step="0.01" value={quoteForm.unit_price} onChange={(e) => setQuoteForm((p) => ({ ...p, unit_price: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.sourcing_lead_time")}</Label>
                <Input type="number" min="0" value={quoteForm.lead_time_days} onChange={(e) => setQuoteForm((p) => ({ ...p, lead_time_days: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.quote_currency")}</Label>
                <Select value={quoteForm.currency} onValueChange={(v) => setQuoteForm((p) => ({ ...p, currency: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CURRENCIES.map((c) => (
                      <SelectItem key={c.code} value={c.code}>{c.code}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t("suppliers.quote_effective_from")}</Label>
                <Input type="date" value={quoteForm.effective_from} onChange={(e) => setQuoteForm((p) => ({ ...p, effective_from: e.target.value }))} />
              </div>
            </div>
            {quoteForm.unit_price && Number(quoteForm.pack_size || 1) > 0 && (
              <div className="text-xs text-muted-foreground">
                {t("suppliers.sourcing_base_price")}:{" "}
                <span className="font-mono font-semibold text-foreground">
                  {(Number(quoteForm.unit_price) / Math.max(1, Number(quoteForm.pack_size || 1))).toFixed(2)} {quoteForm.currency}
                </span>
              </div>
            )}
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={quoteForm.is_preferred}
                onChange={(e) => setQuoteForm((p) => ({ ...p, is_preferred: e.target.checked }))}
              />
              {t("suppliers.sourcing_preferred")}
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setQuoteOpen(false)} disabled={quoteSaving}>{t("common.cancel")}</Button>
            <Button onClick={saveQuote} disabled={quoteSaving}>{quoteSaving ? t("suppliers.saving") : t("suppliers.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={(o) => { if (!saving) setEditOpen(o); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("suppliers.edit")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label>{t("suppliers.name")} *</Label>
              <Input value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.contact_name")}</Label>
              <Input value={form.contact_name} onChange={(e) => setForm((p) => ({ ...p, contact_name: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.contact_phone")}</Label>
              <Input value={form.contact_phone} onChange={(e) => setForm((p) => ({ ...p, contact_phone: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.contact_email")}</Label>
              <Input value={form.contact_email} onChange={(e) => setForm((p) => ({ ...p, contact_email: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.address")}</Label>
              <Input value={form.address} onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.notes")}</Label>
              <Textarea value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditOpen(false)} disabled={saving}>{t("common.cancel")}</Button>
            <Button onClick={saveEdit} disabled={saving}>{saving ? t("suppliers.saving") : t("suppliers.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={invoiceOpen} onOpenChange={(o) => { if (!invoiceSaving) setInvoiceOpen(o); }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("recon.record_invoice")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>{t("recon.po_label")}</Label>
                <select
                  className="w-full rounded border bg-white px-2 py-2"
                  value={invoicePoId}
                  onChange={(e) => loadPoLinesForInvoice(e.target.value)}
                >
                  {detail.purchaseOrders.map((po) => (
                    <option key={po.id} value={po.id}>{po.number} ({po.status})</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label>{t("recon.invoice_number")} *</Label>
                <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder={t("recon.invoice_placeholder")} />
              </div>
              <div className="space-y-1">
                <Label>{t("recon.invoice_date")}</Label>
                <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
              </div>
            </div>
            {invoicePoLines.map((line) => {
              const vals = invoiceLineInputs[line.id] ?? { qty: String(line.ordered_qty), price: String(line.unit_cost) };
              return (
                <div key={line.id} className="rounded border p-2.5 space-y-2">
                  <div className="flex items-center justify-between font-medium">
                    <span>{line.product_title}{line.variant_title ? ` · ${line.variant_title}` : ""}</span>
                    <span className="text-muted-foreground font-mono">
                      {translate(locale, "recon.line_counts", {
                        ordered: line.ordered_qty,
                        received: line.received_qty,
                        rejected: line.rejected_qty,
                      })}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label>{t("recon.billed_qty_label")}</Label>
                      <Input
                        type="number"
                        min="1"
                        value={vals.qty}
                        onChange={(e) => setInvoiceLineInputs((p) => ({ ...p, [line.id]: { ...vals, qty: e.target.value } }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>{t("recon.unit_price_label")}</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={vals.price}
                        onChange={(e) => setInvoiceLineInputs((p) => ({ ...p, [line.id]: { ...vals, price: e.target.value } }))}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInvoiceOpen(false)} disabled={invoiceSaving}>{t("common.cancel")}</Button>
            <Button onClick={submitSupplierInvoice} disabled={invoiceSaving || !invoiceNumber.trim() || !invoicePoId}>
              {t("recon.record_invoice")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!resolveTarget} onOpenChange={(o) => { if (!resolving && !o) setResolveTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("recon.resolve_variance")} · {resolveTarget?.invoice_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-xs">
            <div className="rounded border bg-amber-50/50 p-3 font-mono">
              {t("recon.variance_amount")}: {resolveTarget?.variance_amount} {resolveTarget?.currency}
            </div>
            <div className="space-y-1">
              <Label>{t("recon.resolution_note")} *</Label>
              <Textarea
                rows={3}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder={t("recon.resolve_note_placeholder")}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("recon.approval_token_label")}</Label>
              <Input
                value={approvalToken}
                onChange={(e) => setApprovalToken(e.target.value)}
                placeholder={t("recon.approval_token_placeholder")}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveTarget(null)} disabled={resolving}>{t("common.cancel")}</Button>
            <Button onClick={submitVarianceResolution} disabled={resolving || !resolutionNote.trim()}>
              {t("recon.resolve_variance")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={invoiceDetail !== null} onOpenChange={(o) => { if (!o) setInvoiceDetail(null); }}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("suppliers.ap_lines_title")} · {invoiceDetail?.invoice_number}</DialogTitle>
          </DialogHeader>
          {invoiceDetail && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("suppliers.ap_col_item")}</TableHead>
                  <TableHead>{t("suppliers.ap_col_billed")}</TableHead>
                  <TableHead>{t("suppliers.ap_col_accepted")}</TableHead>
                  <TableHead>{t("suppliers.ap_col_rejected")}</TableHead>
                  <TableHead>{t("suppliers.ap_col_variance")}</TableHead>
                  <TableHead>{t("suppliers.ap_col_reason")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(invoiceDetail.items || []).map((line) => (
                  <TableRow key={line.id}>
                    <TableCell className="text-xs">
                      <div className="font-medium">{line.product_title || line.product_id.slice(0, 8)}</div>
                      {(line.variant_title || line.variant_sku) && (
                        <div className="text-muted-foreground">{[line.variant_title, line.variant_sku].filter(Boolean).join(" · ")}</div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{line.billed_qty} × {line.billed_unit_price}</TableCell>
                    <TableCell className="font-mono text-xs text-emerald-700">{line.accepted_qty}</TableCell>
                    <TableCell className="font-mono text-xs text-red-600">{line.rejected_qty}</TableCell>
                    <TableCell className="font-mono text-xs font-semibold text-amber-700">{line.variance_amount} {invoiceDetail.currency}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{line.variance_reason || "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
