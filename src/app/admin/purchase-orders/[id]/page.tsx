"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { translate } from "@/i18n";
import { apiFetch, downloadAuthenticatedFile } from "@/lib/client-api";
import { EntityTimelineCard, PageHeader, CatalogSkuPicker, type CatalogSkuOption } from "../../_components";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ArrowLeft, Barcode, CheckCircle, Download, Package, PencilSimple, Plus, Printer, Trash, XCircle } from "@phosphor-icons/react";
import { toast } from "sonner";

function createReceiptIdempotencyKey() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `rec-${Math.random().toString(36).slice(2, 12)}`;
}

interface PurchaseOrderDetailData {
  order: {
    id: string;
    number: string;
    supplier: string;
    supplier_id: string | null;
    supplier_code: string | null;
    supplier_name: string;
    location_id: string | null;
    store_id: string | null;
    warehouse_name: string | null;
    store_name: string | null;
    status: string;
    expected_arrival_at: string | null;
    payment_terms: string | null;
    currency: string;
    notes: string | null;
    total_ordered_qty: number;
    total_received_qty: number;
    total_rejected_qty: number;
    in_transit_qty: number;
    total_amount: string;
    created_at: string;
    confirmed_at: string | null;
  };
  items: Array<{
    id: string;
    product_id: string;
    variant_id: string | null;
    supplier_product_id: string | null;
    product_title: string;
    product_barcode?: string | null;
    variant_title: string | null;
    variant_sku: string | null;
    variant_barcode?: string | null;
    supplier_sku: string | null;
    purchase_unit: string;
    pack_size: number;
    purchase_qty: number;
    pack_price: string | null;
    ordered_qty: number;
    received_qty: number;
    rejected_qty: number;
    remaining_qty: number;
    unit_cost: string;
    currency: string;
    computed_line_total: string;
  }>;
  receipts: Array<{
    id: string;
    receipt_number: string;
    warehouse_name: string | null;
    store_name: string | null;
    received_by_name: string | null;
    approved_by_name: string | null;
    received_at: string;
    notes: string | null;
    items: Array<{
      id: string;
      purchase_order_item_id: string;
      product_title: string;
      variant_title: string | null;
      variant_sku: string | null;
      accepted_qty: number;
      rejected_qty: number;
      rejection_reason: string | null;
      lot_number: string | null;
    }>;
  }>;
  auditHistory: Array<{
    id: string;
    action: string;
    details: unknown;
    created_at: string;
  }>;
}

export default function AdminPurchaseOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t, locale } = useI18n();
  const [data, setData] = useState<PurchaseOrderDetailData | null>(null);
  const [poInvoices, setPoInvoices] = useState<Array<{
    id: string;
    invoice_number: string;
    billed_total: string;
    accepted_value: string;
    variance_amount: string;
    status: string;
    currency: string;
    resolution_note: string | null;
  }>>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receiveIdemKey, setReceiveIdemKey] = useState("");
  const [receiveNotes, setReceiveNotes] = useState("");
  const [receiveLines, setReceiveLines] = useState<Record<string, {
    accepted: string;
    rejected: string;
    reason: string;
    lot: string;
  }>>({});
  const [scanCode, setScanCode] = useState("");
  const [lastScannedItemId, setLastScannedItemId] = useState<string | null>(null);
  const [approvers, setApprovers] = useState<Array<{ id: string; name: string; role: string; has_pin: boolean }>>([]);
  const [approverStaffId, setApproverStaffId] = useState("");
  const [approverPin, setApproverPin] = useState("");
  // Server says no second admin/manager with a PIN exists, so this receiver may confirm alone.
  const [selfReceiveAllowed, setSelfReceiveAllowed] = useState(false);
  const [editDraftOpen, setEditDraftOpen] = useState(false);
  const [warehousesList, setWarehousesList] = useState<Array<{ id: string; name: string; type: string; is_active: boolean }>>([]);
  const [draftLocationId, setDraftLocationId] = useState("");
  const [draftEta, setDraftEta] = useState("");
  const [draftPaymentTerms, setDraftPaymentTerms] = useState("");
  const [draftNotes, setDraftNotes] = useState("");
  const [draftLines, setDraftLines] = useState<Array<{
    product_id: string;
    variant_id: string | null;
    label: string;
    skuOption: CatalogSkuOption | null;
    supplier_product_id: string | null;
    supplier_sku: string | null;
    purchase_unit: string;
    pack_size: string;
    purchase_qty: string;
    pack_price: string;
    currency: string;
  }>>([]);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const [res, invRes] = await Promise.all([
        apiFetch(`/api/admin/purchase-orders/${id}`),
        apiFetch(`/api/admin/supplier-invoices?purchase_order_id=${encodeURIComponent(id)}`),
      ]);
      const json = await res.json().catch(() => ({}));
      const invJson = await invRes.json().catch(() => ({ data: [] }));
      if (!res.ok || json.error || !json.data) {
        throw new Error(t("common.unexpected_error"));
      }
      setData(json.data as PurchaseOrderDetailData);
      setPoInvoices(Array.isArray(invJson.data) ? invJson.data : []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    } finally {
      setLoading(false);
    }
  }, [id, t]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAction = async (action: "confirm" | "cancel", reason?: string) => {
    if (!id) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/purchase-orders/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ action, ...(reason ? { reason } : {}) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("common.unexpected_error"));
      }
      toast.success(action === "confirm" ? t("po.confirmed") : t("po.cancelled"));
      setCancelOpen(false);
      setCancelReason("");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    } finally {
      setBusy(false);
    }
  };

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  const openReceiveDialog = async () => {
    if (!data) return;
    const draft: typeof receiveLines = {};
    for (const item of data.items) {
      if (item.remaining_qty > 0) {
        draft[item.id] = {
          accepted: String(item.remaining_qty),
          rejected: "0",
          reason: "",
          lot: "",
        };
      }
    }
    setReceiveLines(draft);
    setScanCode("");
    setLastScannedItemId(null);
    setReceiveNotes("");
    setApproverPin("");
    setApproverStaffId("");
    setApprovers([]);
    setSelfReceiveAllowed(false);
    setReceiveIdemKey(createReceiptIdempotencyKey());
    setReceiveOpen(true);

    try {
      const res = await apiFetch(`/api/admin/purchase-orders/${id}/approval`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.data?.approvers)) {
        const list = json.data.approvers as Array<{ id: string; name: string; role: string; has_pin: boolean }>;
        setApprovers(list);
        setSelfReceiveAllowed(json.data?.self_receive_allowed === true);
        const firstReady = list.find((a) => a.has_pin) || list[0];
        if (firstReady) setApproverStaffId(firstReady.id);
      }
    } catch (err) {
      console.warn("[admin/purchase-orders] failed to load approvers:", err);
    }
  };

  const handleScanReceive = (raw: string) => {
    const code = raw.trim().toLowerCase();
    setScanCode("");
    if (!code || !data) return;
    const remaining = data.items.filter((i) => i.remaining_qty > 0);
    const matched = remaining.find((i) =>
      [i.variant_barcode, i.product_barcode, i.variant_sku, i.supplier_sku]
        .filter(Boolean)
        .some((c) => String(c).trim().toLowerCase() === code),
    );
    if (!matched) {
      toast.error(translate(locale, "po.scan_not_found", { code: raw.trim() }));
      return;
    }
    const label = [matched.product_title, matched.variant_title].filter(Boolean).join(" · ");
    const cur = receiveLines[matched.id] ?? { accepted: "0", rejected: "0", reason: "", lot: "" };
    const curAcc = Number.parseInt(cur.accepted || "0", 10) || 0;
    const curRej = Number.parseInt(cur.rejected || "0", 10) || 0;
    if (curAcc + curRej >= matched.remaining_qty) {
      setLastScannedItemId(matched.id);
      toast.warning(translate(locale, "po.scan_at_max", { name: label, remaining: matched.remaining_qty }));
      return;
    }
    const nextAcc = curAcc + 1;
    setReceiveLines((prev) => ({
      ...prev,
      [matched.id]: { ...cur, accepted: String(nextAcc) },
    }));
    setLastScannedItemId(matched.id);
    toast.success(translate(locale, "po.scan_matched", { name: label, accepted: nextAcc, remaining: matched.remaining_qty }));
  };

  const zeroAllReceive = () => {
    if (!data) return;
    setReceiveLines((prev) => {
      const next = { ...prev };
      for (const item of data.items) {
        if (item.remaining_qty > 0) {
          const cur = next[item.id] ?? { accepted: "0", rejected: "0", reason: "", lot: "" };
          next[item.id] = { ...cur, accepted: "0", rejected: "0" };
        }
      }
      return next;
    });
  };

  const fillAllReceive = () => {
    if (!data) return;
    setReceiveLines((prev) => {
      const next = { ...prev };
      for (const item of data.items) {
        if (item.remaining_qty > 0) {
          const cur = next[item.id] ?? { accepted: "0", rejected: "0", reason: "", lot: "" };
          next[item.id] = { ...cur, accepted: String(item.remaining_qty), rejected: "0" };
        }
      }
      return next;
    });
  };

  const openEditDraftDialog = async () => {
    if (!data) return;
    const { order, items } = data;
    setDraftLocationId(order.location_id || "");
    setDraftEta(order.expected_arrival_at ? new Date(order.expected_arrival_at).toISOString().slice(0, 10) : "");
    setDraftPaymentTerms(order.payment_terms || "");
    setDraftNotes(order.notes || "");
    setDraftLines(
      items.map((item) => ({
        product_id: item.product_id,
        variant_id: item.variant_id,
        label: `${item.product_title}${item.variant_title ? ` · ${item.variant_title}` : ""}`,
        skuOption: null,
        supplier_product_id: item.supplier_product_id ?? null,
        supplier_sku: item.supplier_sku ?? null,
        purchase_unit: item.purchase_unit || "unit",
        pack_size: String(item.pack_size || 1),
        purchase_qty: String(item.purchase_qty || item.ordered_qty || 1),
        pack_price: item.pack_price !== null ? String(item.pack_price) : String((Number(item.unit_cost) * (item.pack_size || 1)).toFixed(2)),
        currency: item.currency || order.currency || "MZN",
      })),
    );
    setEditDraftOpen(true);
    try {
      const res = await apiFetch("/api/admin/warehouses?type=warehouse");
      const json = await res.json().catch(() => ({ data: [] }));
      const list = ((json.data || []) as Array<{ id: string; name: string; type: string; is_active: boolean }>)
        .filter((w) => w.is_active && w.type !== "supplier");
      setWarehousesList(list);
    } catch (err) {
      console.warn("[admin/purchase-orders] failed to load warehouses for draft editor:", err);
    }
  };

  const submitEditDraft = async () => {
    if (!id || !data) return;
    const validLines = draftLines.filter((l) => l.product_id && Number(l.purchase_qty) > 0);
    if (validLines.length === 0) {
      toast.error(t("po.add_line"));
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/purchase-orders/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          location_id: draftLocationId || undefined,
          expected_arrival_at: draftEta || null,
          payment_terms: draftPaymentTerms.trim() || null,
          notes: draftNotes.trim() || null,
          items: validLines.map((l) => ({
            product_id: l.product_id,
            variant_id: l.variant_id,
            supplier_product_id: l.supplier_product_id,
            supplier_sku: l.supplier_sku,
            purchase_unit: l.purchase_unit || "unit",
            pack_size: Math.max(1, Number(l.pack_size || 1)),
            purchase_qty: Math.max(1, Number(l.purchase_qty || 1)),
            pack_price: l.pack_price ? Number(l.pack_price) : undefined,
            currency: l.currency || data.order.currency || "MZN",
          })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("po.save_failed"));
      }
      toast.success(t("po.draft_updated"));
      setEditDraftOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("po.save_failed"));
    } finally {
      setBusy(false);
    }
  };

  const submitBatchReceive = async () => {
    if (!id || !data) return;
    const lines = data.items
      .filter((item) => item.remaining_qty > 0)
      .map((item) => {
        const row = receiveLines[item.id] ?? { accepted: "0", rejected: "0", reason: "", lot: "" };
        return {
          purchase_order_item_id: item.id,
          accepted_qty: Math.max(0, Number(row.accepted || 0)),
          rejected_qty: Math.max(0, Number(row.rejected || 0)),
          rejection_reason: row.reason.trim() || null,
          lot_number: row.lot.trim() || null,
        };
      })
      .filter((line) => line.accepted_qty + line.rejected_qty > 0);

    if (lines.length === 0) {
      toast.error(t("po.accepted_qty"));
      return;
    }
    const useSecondApprover = !selfReceiveAllowed || Boolean(approverStaffId && approverPin.trim());
    if (useSecondApprover && (!approverStaffId || !approverPin.trim())) {
      toast.error(t("po.approver_required_hint"));
      return;
    }

    const idemKey = receiveIdemKey || createReceiptIdempotencyKey();
    if (!receiveIdemKey) setReceiveIdemKey(idemKey);

    setBusy(true);
    try {
      let approvalToken: string | null = null;
      if (useSecondApprover) {
        const approvalRes = await apiFetch(`/api/admin/purchase-orders/${id}/approval`, {
          method: "POST",
          body: JSON.stringify({
            approver_staff_id: approverStaffId,
            pin: approverPin.trim(),
            items: lines,
          }),
        });
        const approvalJson = await approvalRes.json().catch(() => ({}));
        if (!approvalRes.ok || approvalJson.error || !approvalJson.data?.approval_token) {
          throw new Error(
            typeof approvalJson.error === "string"
              ? approvalJson.error
              : approvalJson.error?.message || t("po.approver_required_hint"),
          );
        }
        approvalToken = approvalJson.data.approval_token;
      }

      const res = await apiFetch(`/api/admin/purchase-orders/${id}/receive`, {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: idemKey,
          approval_token: approvalToken,
          notes: receiveNotes.trim() || null,
          items: lines,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("common.unexpected_error"));
      }
      toast.success(t("po.receive_saved"));
      setReceiveOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    } finally {
      setBusy(false);
    }
  };

  if (loading || !data) {
    return (
      <div className="py-12 text-center text-sm text-muted-foreground">
        {loading ? t("common.loading") : t("common.unexpected_error")}
      </div>
    );
  }

  const { order, items, receipts, auditHistory } = data;
  const totalReceivedQty = order.total_received_qty + order.total_rejected_qty;
  const poStatusLabels: Record<string, string> = {
    draft: t("po.status_draft"),
    ordered: t("po.status_ordered"),
    partially_received: t("po.status_partially_received"),
    received: t("po.status_received"),
    cancelled: t("po.status_cancelled"),
  };
  const invoiceStatusLabels: Record<string, string> = {
    matched: t("recon.status_matched"),
    pending_review: t("recon.status_pending_review"),
    resolved: t("recon.status_resolved"),
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={order.number}
        breadcrumbOverride={order.number}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <Link href="/admin/purchase-orders">
              <Button variant="outline" size="sm">
                <ArrowLeft className="h-4 w-4 mr-1" /> {t("po.back_to_list")}
              </Button>
            </Link>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={async () => {
                try {
                  await downloadAuthenticatedFile(
                    `/api/admin/purchase-orders/export?id=${encodeURIComponent(order.id)}`,
                    `po-${order.number || order.id}.csv`,
                  );
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
                }
              }}
            >
              <Download className="h-4 w-4 mr-1" /> {t("po.export_csv")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => window.print()}>
              <Printer className="h-4 w-4 mr-1" /> {t("po.print")}
            </Button>
            {(order.status === "ordered" || order.status === "partially_received") && (
              <Button size="sm" disabled={busy} onClick={openReceiveDialog}>
                <Package className="h-4 w-4 mr-1" /> {t("po.receive_batch")}
              </Button>
            )}
            {order.status === "draft" && (
              <>
                <Button variant="outline" size="sm" disabled={busy} onClick={openEditDraftDialog}>
                  <PencilSimple className="h-4 w-4 mr-1" /> {t("po.edit_draft")}
                </Button>
                <Button size="sm" disabled={busy} onClick={() => handleAction("confirm")}>
                  <CheckCircle className="h-4 w-4 mr-1" /> {t("po.confirm_order")}
                </Button>
              </>
            )}
            {(order.status === "draft" || (order.status === "ordered" && totalReceivedQty === 0)) && (
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => setCancelOpen(true)}>
                <XCircle className="h-4 w-4 mr-1" /> {t("po.cancel_order")}
              </Button>
            )}
          </div>
        }
      />

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("po.cancel_dialog_title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">{t("po.cancel_dialog_hint")}</p>
            <div>
              <Label>{t("po.cancel_reason_label")}</Label>
              <Textarea rows={3} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" disabled={busy} onClick={() => void handleAction("cancel", cancelReason.trim() || undefined)}>
              {t("po.cancel_confirm_btn")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Card>
        <CardContent className="grid grid-cols-1 gap-4 pt-6 sm:grid-cols-4 text-sm">
          <div>
            <div className="text-xs text-muted-foreground">{t("po.supplier")}</div>
            <div className="font-medium mt-1">{order.supplier_name}</div>
            {order.supplier_code && <div className="text-xs font-mono text-muted-foreground">{order.supplier_code}</div>}
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("po.warehouse")}</div>
            <div className="font-medium mt-1">{order.warehouse_name || order.store_name || "—"}</div>
            <div className="text-xs text-muted-foreground">{t("po.status")}: <Badge variant="outline">{poStatusLabels[order.status] || order.status}</Badge></div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("po.in_transit_qty")} / {t("po.ordered_qty")}</div>
            <div className="font-mono font-semibold mt-1">{order.in_transit_qty} / {order.total_ordered_qty}</div>
            <div className="text-xs text-muted-foreground">{t("po.received_qty")}: {order.total_received_qty}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">{t("po.total_amount")}</div>
            <div className="font-mono font-semibold mt-1">{order.total_amount} {order.currency}</div>
            <div className="text-xs text-muted-foreground">
              {t("po.eta")}: {order.expected_arrival_at ? new Date(order.expected_arrival_at).toISOString().slice(0, 10) : "—"}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("po.total_amount")}: {order.total_amount} {order.currency}</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.col_product")}</TableHead>
                <TableHead>{t("suppliers.sourcing_sku")}</TableHead>
                <TableHead>{t("suppliers.sourcing_unit")}</TableHead>
                <TableHead>{t("po.purchase_qty")}</TableHead>
                <TableHead>{t("po.ordered_qty")}</TableHead>
                <TableHead>{t("po.received_qty")}</TableHead>
                <TableHead>{t("po.rejected_qty")}</TableHead>
                <TableHead>{t("po.in_transit_qty")}</TableHead>
                <TableHead>{t("po.unit_cost")}</TableHead>
                <TableHead>{t("po.line_total")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="text-xs">
                    <div className="font-medium">{item.product_title}{item.variant_title ? ` · ${item.variant_title}` : ""}</div>
                    {item.variant_sku && <div className="font-mono text-muted-foreground">{item.variant_sku}</div>}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{item.supplier_sku || "—"}</TableCell>
                  <TableCell className="text-xs">{item.purchase_unit} (×{item.pack_size})</TableCell>
                  <TableCell className="font-mono text-xs">{item.purchase_qty}</TableCell>
                  <TableCell className="font-mono text-xs">{item.ordered_qty}</TableCell>
                  <TableCell className="font-mono text-xs">{item.received_qty}</TableCell>
                  <TableCell className="font-mono text-xs text-red-600">{item.rejected_qty}</TableCell>
                  <TableCell className="font-mono text-xs font-semibold">{item.remaining_qty}</TableCell>
                  <TableCell className="font-mono text-xs">{item.unit_cost} {item.currency}</TableCell>
                  <TableCell className="font-mono text-xs font-semibold">{item.computed_line_total} {item.currency}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="print:hidden">
        <CardHeader>
          <CardTitle className="text-base">{t("po.receipt_batches")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("po.receipt_number")}</TableHead>
                <TableHead>{t("po.warehouse")}</TableHead>
                <TableHead>{t("po.received_by_col")}</TableHead>
                <TableHead>{t("po.approved_by_col")}</TableHead>
                <TableHead>{t("suppliers.col_product")}</TableHead>
                <TableHead>{t("po.accepted_qty")}</TableHead>
                <TableHead>{t("po.rejected_qty")}</TableHead>
                <TableHead>{t("po.rejection_reason")}</TableHead>
                <TableHead>{t("po.lot_number")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {receipts.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="text-center py-6 text-muted-foreground">
                    {t("po.receipt_empty")}
                  </TableCell>
                </TableRow>
              ) : (
                receipts.flatMap((rec) =>
                  rec.items.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell className="font-mono text-xs">{rec.receipt_number}</TableCell>
                      <TableCell className="text-xs">{rec.warehouse_name || rec.store_name || "—"}</TableCell>
                      <TableCell className="text-xs">{rec.received_by_name || "—"}</TableCell>
                      <TableCell className="text-xs">{rec.approved_by_name || "—"}</TableCell>
                      <TableCell className="text-xs">
                        {line.product_title}{line.variant_title ? ` · ${line.variant_title}` : ""}
                      </TableCell>
                      <TableCell className="font-mono text-xs font-semibold text-green-700">{line.accepted_qty}</TableCell>
                      <TableCell className="font-mono text-xs text-red-600">{line.rejected_qty}</TableCell>
                      <TableCell className="text-xs">{line.rejection_reason || "—"}</TableCell>
                      <TableCell className="font-mono text-xs">{line.lot_number || "—"}</TableCell>
                    </TableRow>
                  )),
                )
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="print:hidden">
        <CardHeader>
          <CardTitle className="text-base">{t("suppliers.detail_audit_history")}</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("suppliers.col_action")}</TableHead>
                <TableHead>{t("suppliers.col_details")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {auditHistory.map((log) => (
                <TableRow key={log.id}>
                  <TableCell className="font-mono text-xs">{log.action}</TableCell>
                  <TableCell className="font-mono text-xs">{JSON.stringify(log.details)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="print:hidden">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">{t("recon.title")}</CardTitle>
          {order.supplier_id && (
            <Link href={`/admin/suppliers/${order.supplier_id}`} className="text-xs text-blue-600 hover:underline">
              {order.supplier_name} →
            </Link>
          )}
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("recon.invoice_number")}</TableHead>
                <TableHead>{t("recon.billed_total")}</TableHead>
                <TableHead>{t("recon.accepted_value")}</TableHead>
                <TableHead>{t("recon.variance_amount")}</TableHead>
                <TableHead>{t("po.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {poInvoices.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-4 text-muted-foreground">
                    {t("recon.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                poInvoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono text-xs font-medium">{inv.invoice_number}</TableCell>
                    <TableCell className="font-mono text-xs">{inv.billed_total} {inv.currency}</TableCell>
                    <TableCell className="font-mono text-xs text-emerald-700">{inv.accepted_value} {inv.currency}</TableCell>
                    <TableCell className="font-mono text-xs font-semibold text-amber-700">{inv.variance_amount} {inv.currency}</TableCell>
                    <TableCell>
                      <Badge variant={inv.status === "pending_review" ? "destructive" : "secondary"}>{invoiceStatusLabels[inv.status] || inv.status}</Badge>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="print:hidden">
        <EntityTimelineCard entityType="purchase_order" entityId={order.id} />
      </div>

      <Dialog open={receiveOpen} onOpenChange={(o) => { if (!busy) setReceiveOpen(o); }}>
        <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("po.receive_batch")} · {order.number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-blue-50/40 p-2.5">
              <Barcode className="h-4 w-4 text-blue-600 shrink-0" />
              <Input
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleScanReceive(scanCode);
                  }
                }}
                placeholder={t("po.scan_placeholder")}
                className="h-8 flex-1 min-w-[200px] bg-white text-xs font-mono"
              />
              <Button type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={zeroAllReceive}>
                {t("po.scan_zero_all")}
              </Button>
              <Button type="button" size="sm" variant="outline" className="h-8 text-xs" onClick={fillAllReceive}>
                {t("po.scan_fill_all")}
              </Button>
            </div>
            {items.filter((i) => i.remaining_qty > 0).map((item) => {
              const row = receiveLines[item.id] ?? { accepted: "0", rejected: "0", reason: "", lot: "" };
              return (
                <div key={item.id} className={`rounded border p-3 space-y-2 transition-colors ${lastScannedItemId === item.id ? "border-blue-400 bg-blue-50/50" : "bg-gray-50/40"}`}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">
                      {item.product_title}{item.variant_title ? ` · ${item.variant_title}` : ""}
                    </span>
                    <Badge variant="outline">
                      {t("po.remaining_qty")}: {item.remaining_qty}
                    </Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="space-y-1">
                      <Label className="text-xs">{t("po.accepted_qty")}</Label>
                      <Input
                        type="number"
                        min="0"
                        max={item.remaining_qty}
                        value={row.accepted}
                        onChange={(e) => setReceiveLines((p) => ({ ...p, [item.id]: { ...row, accepted: e.target.value } }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t("po.rejected_qty")}</Label>
                      <Input
                        type="number"
                        min="0"
                        max={item.remaining_qty}
                        value={row.rejected}
                        onChange={(e) => setReceiveLines((p) => ({ ...p, [item.id]: { ...row, rejected: e.target.value } }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t("po.rejection_reason")}</Label>
                      <Input
                        value={row.reason}
                        onChange={(e) => setReceiveLines((p) => ({ ...p, [item.id]: { ...row, reason: e.target.value } }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t("po.lot_number")}</Label>
                      <Input
                        value={row.lot}
                        onChange={(e) => setReceiveLines((p) => ({ ...p, [item.id]: { ...row, lot: e.target.value } }))}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
            <div className="space-y-1">
              <Label className="text-xs">{t("po.notes")}</Label>
              <Textarea rows={2} value={receiveNotes} onChange={(e) => setReceiveNotes(e.target.value)} />
            </div>

            {selfReceiveAllowed && approvers.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("po.self_receive_hint")}</p>
            ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3 space-y-2">
              <div className="text-xs font-medium text-amber-900">{t("po.approver_required_hint")}</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">{t("po.approver_label")} *</Label>
                  <select
                    className="w-full h-9 rounded border bg-white px-2 text-xs"
                    value={approverStaffId}
                    onChange={(e) => setApproverStaffId(e.target.value)}
                  >
                    <option value="">{t("po.approver_placeholder")}</option>
                    {approvers.map((ap) => (
                      <option key={ap.id} value={ap.id}>
                        {ap.name} ({ap.role})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">{t("po.approver_pin")} *</Label>
                  <Input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    placeholder={t("po.approver_pin_placeholder")}
                    value={approverPin}
                    onChange={(e) => setApproverPin(e.target.value)}
                  />
                </div>
              </div>
              {approvers.some((a) => a.id === approverStaffId && !a.has_pin) && (
                <p className="text-xs text-red-600">{t("po.approver_no_pin_hint")}</p>
              )}
            </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReceiveOpen(false)} disabled={busy}>{t("common.cancel")}</Button>
            <Button onClick={submitBatchReceive} disabled={busy || (!selfReceiveAllowed && (!approverStaffId || !approverPin.trim()))}>{t("po.confirm_receive")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editDraftOpen} onOpenChange={(o) => { if (!busy) setEditDraftOpen(o); }}>
        <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("po.edit_draft")} · {order.number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>{t("po.warehouse")}</Label>
                <select
                  className="w-full h-9 rounded border bg-white px-2 text-xs"
                  value={draftLocationId}
                  onChange={(e) => setDraftLocationId(e.target.value)}
                >
                  {warehousesList.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                  {!warehousesList.some((w) => w.id === draftLocationId) && order.location_id && (
                    <option value={order.location_id}>{order.warehouse_name || order.location_id}</option>
                  )}
                </select>
              </div>
              <div className="space-y-1">
                <Label>{t("po.eta")}</Label>
                <Input type="date" value={draftEta} onChange={(e) => setDraftEta(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>{t("po.payment_terms")}</Label>
                <Input value={draftPaymentTerms} onChange={(e) => setDraftPaymentTerms(e.target.value)} />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>{t("suppliers.col_product")}</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setDraftLines((prev) => [
                      ...prev,
                      {
                        product_id: "",
                        variant_id: null,
                        label: "",
                        skuOption: null,
                        supplier_product_id: null,
                        supplier_sku: null,
                        purchase_unit: "unit",
                        pack_size: "1",
                        purchase_qty: "1",
                        pack_price: "",
                        currency: order.currency || "MZN",
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5 mr-1" /> {t("po.add_line")}
                </Button>
              </div>
              {draftLines.map((line, idx) => (
                <div key={idx} className="rounded border p-2.5 space-y-2 bg-gray-50/40">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      {line.product_id ? (
                        <div className="font-medium truncate">{line.label || line.product_id}</div>
                      ) : (
                        <CatalogSkuPicker
                          value={line.skuOption}
                          onSelect={(sku) => {
                            setDraftLines((prev) =>
                              prev.map((row, i) =>
                                i === idx
                                  ? {
                                      ...row,
                                      product_id: sku.product_id,
                                      variant_id: sku.variant_id,
                                      label: `${sku.product_title}${sku.variant_title ? ` · ${sku.variant_title}` : ""}`,
                                      skuOption: sku,
                                      pack_price: sku.cost !== null && sku.cost !== undefined ? String(sku.cost) : String(sku.price),
                                    }
                                  : row,
                              ),
                            );
                          }}
                        />
                      )}
                    </div>
                    {draftLines.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7 p-0 text-red-500"
                        onClick={() => setDraftLines((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="space-y-1">
                      <Label>{t("po.purchase_qty")}</Label>
                      <Input
                        type="number"
                        min="1"
                        value={line.purchase_qty}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, purchase_qty: e.target.value } : row)),
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>{t("suppliers.sourcing_pack_size")}</Label>
                      <Input
                        type="number"
                        min="1"
                        value={line.pack_size}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, pack_size: e.target.value } : row)),
                          )
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>{t("po.pack_price")}</Label>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.pack_price}
                        onChange={(e) =>
                          setDraftLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, pack_price: e.target.value } : row)),
                          )
                        }
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1">
              <Label>{t("po.notes")}</Label>
              <Textarea rows={2} value={draftNotes} onChange={(e) => setDraftNotes(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditDraftOpen(false)} disabled={busy}>{t("common.cancel")}</Button>
            <Button onClick={submitEditDraft} disabled={busy}>{t("po.save_draft")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
