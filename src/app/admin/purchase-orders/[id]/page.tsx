"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch, downloadAuthenticatedFile } from "@/lib/client-api";
import { EntityTimelineCard, PageHeader } from "../../_components";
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
import { ArrowLeft, CheckCircle, Download, Package, Printer, XCircle } from "@phosphor-icons/react";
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
    product_title: string;
    variant_title: string | null;
    variant_sku: string | null;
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
  const { t } = useI18n();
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

  const handleAction = async (action: "confirm" | "cancel") => {
    if (!id) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/purchase-orders/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(typeof json.error === "string" ? json.error : json.error?.message || t("common.unexpected_error"));
      }
      toast.success(action === "confirm" ? t("po.confirmed") : t("po.cancelled"));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.unexpected_error"));
    } finally {
      setBusy(false);
    }
  };

  const openReceiveDialog = () => {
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
    setReceiveNotes("");
    setReceiveIdemKey(createReceiptIdempotencyKey());
    setReceiveOpen(true);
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

    const idemKey = receiveIdemKey || createReceiptIdempotencyKey();
    if (!receiveIdemKey) setReceiveIdemKey(idemKey);

    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/purchase-orders/${id}/receive`, {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: idemKey,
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
              <Button size="sm" disabled={busy} onClick={() => handleAction("confirm")}>
                <CheckCircle className="h-4 w-4 mr-1" /> {t("po.confirm_order")}
              </Button>
            )}
            {(order.status === "draft" || (order.status === "ordered" && totalReceivedQty === 0)) && (
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => handleAction("cancel")}>
                <XCircle className="h-4 w-4 mr-1" /> {t("po.cancel_order")}
              </Button>
            )}
          </div>
        }
      />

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
            <div className="text-xs text-muted-foreground">{t("po.status")}: <Badge variant="outline">{order.status}</Badge></div>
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
        <CardContent className="p-0">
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
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("po.receipt_number")}</TableHead>
                <TableHead>{t("po.warehouse")}</TableHead>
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
                  <TableCell colSpan={7} className="text-center py-6 text-muted-foreground">
                    {t("po.receipt_empty")}
                  </TableCell>
                </TableRow>
              ) : (
                receipts.flatMap((rec) =>
                  rec.items.map((line) => (
                    <TableRow key={line.id}>
                      <TableCell className="font-mono text-xs">{rec.receipt_number}</TableCell>
                      <TableCell className="text-xs">{rec.warehouse_name || rec.store_name || "—"}</TableCell>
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
        <CardContent className="p-0">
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
        <CardContent className="p-0">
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
                      <Badge variant={inv.status === "pending_review" ? "destructive" : "secondary"}>{inv.status}</Badge>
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
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("po.receive_batch")} · {order.number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {items.filter((i) => i.remaining_qty > 0).map((item) => {
              const row = receiveLines[item.id] ?? { accepted: "0", rejected: "0", reason: "", lot: "" };
              return (
                <div key={item.id} className="rounded border p-3 space-y-2 bg-gray-50/40">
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
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReceiveOpen(false)} disabled={busy}>{t("common.cancel")}</Button>
            <Button onClick={submitBatchReceive} disabled={busy}>{t("po.confirm_receive")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
