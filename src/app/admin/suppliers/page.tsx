"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch } from "@/lib/client-api";
import { PageHeader, DataTable, FilterBar, type ColumnDef } from "../_components";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Eye, PencilSimple, Plus, Power, Truck } from "@phosphor-icons/react";
import { toast } from "sonner";

interface SupplierRow {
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
  purchase_order_count?: number;
  created_at: string;
}

interface LegacyPurchaseOrderRow {
  id: string;
  number: string;
  supplier: string;
  status: string;
  created_at: string;
  name_candidates: Array<{ id: string; code: string; name: string }>;
}

interface LegacyWarehouseRow {
  id: string;
  name: string;
  location: string | null;
  type: string;
  is_active: boolean;
  linked_to_store: boolean;
  inventory_row_count: number;
  name_candidates: Array<{ id: string; code: string; name: string }>;
}

interface SupplierFormState {
  code: string;
  name: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  address: string;
  notes: string;
  is_active: boolean;
}

const EMPTY_FORM: SupplierFormState = {
  code: "",
  name: "",
  contact_name: "",
  contact_phone: "",
  contact_email: "",
  address: "",
  notes: "",
  is_active: true,
};

function readErrorMessage(json: unknown, fallback: string): string {
  if (!json || typeof json !== "object") return fallback;
  const err = (json as { error?: unknown }).error;
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return fallback;
}

export default function AdminSuppliersPage() {
  const { t } = useI18n();
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<SupplierRow | null>(null);
  const [form, setForm] = useState<SupplierFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [legacyPOs, setLegacyPOs] = useState<LegacyPurchaseOrderRow[]>([]);
  const [legacyWarehouses, setLegacyWarehouses] = useState<LegacyWarehouseRow[]>([]);
  const [legacySuppliers, setLegacySuppliers] = useState<Array<{ id: string; code: string; name: string; is_active: boolean }>>([]);
  const [poMatchChoice, setPoMatchChoice] = useState<Record<string, string>>({});
  const [whMatchChoice, setWhMatchChoice] = useState<Record<string, string>>({});
  const [matchingId, setMatchingId] = useState<string | null>(null);

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (statusFilter === "active") params.set("active", "true");
      if (statusFilter === "inactive") params.set("active", "false");
      const res = await apiFetch(`/api/admin/suppliers?${params}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(readErrorMessage(json, t("suppliers.load_failed")));
      }
      setSuppliers(json.data || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, t]);

  const loadLegacy = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/suppliers/legacy-match");
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error || !json.data) return;
      setLegacyPOs(json.data.unlinkedPurchaseOrders || []);
      setLegacyWarehouses(json.data.candidateWarehouses || []);
      setLegacySuppliers(json.data.suppliers || []);
    } catch {
      /* ignore legacy panel errors */
    }
  }, []);

  useEffect(() => {
    loadSuppliers();
  }, [loadSuppliers]);

  useEffect(() => {
    loadLegacy();
  }, [loadLegacy]);

  const openCreate = () => {
    setEditTarget(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (row: SupplierRow) => {
    setEditTarget(row);
    setForm({
      code: row.code,
      name: row.name,
      contact_name: row.contact_name || "",
      contact_phone: row.contact_phone || "",
      contact_email: row.contact_email || "",
      address: row.address || "",
      notes: row.notes || "",
      is_active: row.is_active,
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error(t("suppliers.save_failed"));
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch(
        editTarget ? `/api/admin/suppliers/${editTarget.id}` : "/api/admin/suppliers",
        {
          method: editTarget ? "PUT" : "POST",
          body: JSON.stringify(form),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(readErrorMessage(json, t("suppliers.save_failed")));
      }
      toast.success(editTarget ? t("suppliers.saved") : t("suppliers.created"));
      setDialogOpen(false);
      await Promise.all([loadSuppliers(), loadLegacy()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (row: SupplierRow) => {
    try {
      const res = await apiFetch(`/api/admin/suppliers/${row.id}`, {
        method: "PUT",
        body: JSON.stringify({ is_active: !row.is_active }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(readErrorMessage(json, t("suppliers.save_failed")));
      }
      toast.success(t("suppliers.saved"));
      await Promise.all([loadSuppliers(), loadLegacy()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.save_failed"));
    }
  };

  const matchPO = async (purchaseOrderId: string) => {
    const supplierId = poMatchChoice[purchaseOrderId];
    if (!supplierId) return;
    setMatchingId(purchaseOrderId);
    try {
      const res = await apiFetch("/api/admin/suppliers/legacy-match", {
        method: "POST",
        body: JSON.stringify({ kind: "purchase_order", purchaseOrderId, supplierId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(readErrorMessage(json, t("suppliers.match_failed")));
      }
      toast.success(t("suppliers.match_success"));
      await Promise.all([loadSuppliers(), loadLegacy()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.match_failed"));
    } finally {
      setMatchingId(null);
    }
  };

  const matchWarehouse = async (warehouseId: string, createNew: boolean) => {
    const supplierId = whMatchChoice[warehouseId];
    if (!createNew && !supplierId) return;
    setMatchingId(warehouseId);
    try {
      const res = await apiFetch("/api/admin/suppliers/legacy-match", {
        method: "POST",
        body: JSON.stringify({
          kind: "warehouse",
          warehouseId,
          supplierId: createNew ? undefined : supplierId,
          createNew,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(readErrorMessage(json, t("suppliers.match_failed")));
      }
      toast.success(t("suppliers.match_success"));
      await Promise.all([loadSuppliers(), loadLegacy()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("suppliers.match_failed"));
    } finally {
      setMatchingId(null);
    }
  };

  const columns: ColumnDef<SupplierRow>[] = [
    {
      header: t("suppliers.code"),
      accessor: (r) => <span className="font-mono text-xs">{r.code}</span>,
    },
    {
      header: t("suppliers.name"),
      accessor: (r) => (
        <div>
          <Link href={`/admin/suppliers/${r.id}`} className="font-medium text-sm text-blue-600 hover:underline">
            {r.name}
          </Link>
          {r.address && <div className="text-xs text-muted-foreground">{r.address}</div>}
        </div>
      ),
    },
    {
      header: t("suppliers.contact_name"),
      accessor: (r) => (
        <div className="text-xs">
          <div>{r.contact_name || "—"}</div>
          {(r.contact_phone || r.contact_email) && (
            <div className="text-muted-foreground">
              {[r.contact_phone, r.contact_email].filter(Boolean).join(" · ")}
            </div>
          )}
        </div>
      ),
    },
    {
      header: t("suppliers.po_count"),
      accessor: (r) => <span className="font-mono text-xs">{r.purchase_order_count ?? 0}</span>,
    },
    {
      header: t("suppliers.status"),
      accessor: (r) => (
        <Badge variant={r.is_active ? "default" : "secondary"}>
          {r.is_active ? t("suppliers.active") : t("suppliers.inactive")}
        </Badge>
      ),
    },
  ];

  const pendingLegacyCount = legacyPOs.length;

  return (
    <>
      <PageHeader
        title={t("suppliers.title")}
        description={t("suppliers.subtitle")}
        actions={
          <Button size="sm" onClick={openCreate}>
            <Plus className="h-4 w-4 mr-1.5" /> {t("suppliers.new")}
          </Button>
        }
      />

      <Tabs defaultValue="directory">
        <TabsList className="mb-4">
          <TabsTrigger value="directory">
            <Truck className="h-4 w-4 mr-1.5" /> {t("suppliers.tab_directory")} ({suppliers.length})
          </TabsTrigger>
          <TabsTrigger value="legacy">
            {t("suppliers.tab_legacy")} ({pendingLegacyCount})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="directory">
          <FilterBar
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder={t("suppliers.search_placeholder")}
            filters={[
              {
                key: "status",
                label: t("suppliers.status"),
                value: statusFilter,
                options: [
                  { label: t("suppliers.filter_all"), value: "all" },
                  { label: t("suppliers.filter_active"), value: "active" },
                  { label: t("suppliers.filter_inactive"), value: "inactive" },
                ],
                onChange: setStatusFilter,
              },
            ]}
          />

          <DataTable
            data={suppliers}
            columns={columns}
            keyExtractor={(r) => r.id}
            loading={loading}
            emptyState={<div className="py-8 text-center text-sm text-muted-foreground">{t("suppliers.empty")}</div>}
            rowActions={(row) => (
              <>
                <Link href={`/admin/suppliers/${row.id}`}>
                  <Button variant="ghost" size="sm" className="h-8 px-2" title={t("suppliers.view_detail")}>
                    <Eye className="h-3.5 w-3.5" />
                  </Button>
                </Link>
                <Button variant="ghost" size="sm" className="h-8 px-2" onClick={() => openEdit(row)} title={t("suppliers.edit")}>
                  <PencilSimple className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2"
                  onClick={() => toggleActive(row)}
                  title={row.is_active ? t("suppliers.deactivate") : t("suppliers.activate")}
                >
                  <Power className={`h-3.5 w-3.5 ${row.is_active ? "text-green-600" : "text-gray-400"}`} />
                </Button>
              </>
            )}
          />
        </TabsContent>

        <TabsContent value="legacy" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("suppliers.legacy_po_title")}</CardTitle>
              <CardDescription>{t("suppliers.legacy_po_desc")}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>{t("suppliers.original_po_name")}</TableHead>
                    <TableHead>{t("suppliers.status")}</TableHead>
                    <TableHead>{t("suppliers.select_supplier")}</TableHead>
                    <TableHead>{t("suppliers.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {legacyPOs.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                        {t("suppliers.legacy_po_empty")}
                      </TableCell>
                    </TableRow>
                  ) : (
                    legacyPOs.map((po) => (
                      <TableRow key={po.id}>
                        <TableCell className="font-mono text-xs">{po.number}</TableCell>
                        <TableCell className="text-sm">{po.supplier}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{po.status}</Badge>
                        </TableCell>
                        <TableCell className="min-w-[240px]">
                          <Select
                            value={poMatchChoice[po.id] || ""}
                            onValueChange={(value) => setPoMatchChoice((prev) => ({ ...prev, [po.id]: value }))}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder={t("suppliers.select_supplier")} />
                            </SelectTrigger>
                            <SelectContent>
                              {legacySuppliers.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.code} · {s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            disabled={!poMatchChoice[po.id] || matchingId === po.id}
                            onClick={() => matchPO(po.id)}
                          >
                            {t("suppliers.match_action")}
                          </Button>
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
              <CardTitle className="text-base">{t("suppliers.legacy_wh_title")}</CardTitle>
              <CardDescription>{t("suppliers.legacy_wh_desc")}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("suppliers.name")}</TableHead>
                    <TableHead>{t("suppliers.address")}</TableHead>
                    <TableHead>{t("suppliers.select_supplier")}</TableHead>
                    <TableHead>{t("suppliers.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {legacyWarehouses.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                        {t("suppliers.legacy_wh_empty")}
                      </TableCell>
                    </TableRow>
                  ) : (
                    legacyWarehouses.map((wh) => (
                      <TableRow key={wh.id}>
                        <TableCell className="font-medium text-sm">{wh.name}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{wh.location || "—"}</TableCell>
                        <TableCell className="min-w-[220px]">
                          <Select
                            value={whMatchChoice[wh.id] || ""}
                            onValueChange={(value) => setWhMatchChoice((prev) => ({ ...prev, [wh.id]: value }))}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder={t("suppliers.select_supplier")} />
                            </SelectTrigger>
                            <SelectContent>
                              {legacySuppliers.map((s) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.code} · {s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={!whMatchChoice[wh.id] || wh.linked_to_store || wh.inventory_row_count > 0 || matchingId === wh.id}
                              onClick={() => matchWarehouse(wh.id, false)}
                            >
                              {t("suppliers.match_action")}
                            </Button>
                            <Button
                              size="sm"
                              disabled={wh.linked_to_store || wh.inventory_row_count > 0 || matchingId === wh.id}
                              onClick={() => matchWarehouse(wh.id, true)}
                            >
                              {t("suppliers.create_and_match")}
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

          <p className="text-xs text-muted-foreground">{t("suppliers.vendor_note")}</p>
        </TabsContent>
      </Tabs>

      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!saving) setDialogOpen(open); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editTarget ? t("suppliers.edit") : t("suppliers.new")}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 py-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>{t("suppliers.code")}</Label>
              <Input
                value={form.code}
                onChange={(e) => setForm((prev) => ({ ...prev, code: e.target.value }))}
                placeholder={t("suppliers.code_hint")}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.name")} *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.contact_name")}</Label>
              <Input
                value={form.contact_name}
                onChange={(e) => setForm((prev) => ({ ...prev, contact_name: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("suppliers.contact_phone")}</Label>
              <Input
                value={form.contact_phone}
                onChange={(e) => setForm((prev) => ({ ...prev, contact_phone: e.target.value }))}
              />
            </div>
            <div className="sm:col-span-2 space-y-1">
              <Label>{t("suppliers.contact_email")}</Label>
              <Input
                type="email"
                value={form.contact_email}
                onChange={(e) => setForm((prev) => ({ ...prev, contact_email: e.target.value }))}
              />
            </div>
            <div className="sm:col-span-2 space-y-1">
              <Label>{t("suppliers.address")}</Label>
              <Input
                value={form.address}
                onChange={(e) => setForm((prev) => ({ ...prev, address: e.target.value }))}
              />
            </div>
            <div className="sm:col-span-2 space-y-1">
              <Label>{t("suppliers.notes")}</Label>
              <Textarea
                rows={2}
                value={form.notes}
                onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? t("suppliers.saving") : t("suppliers.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
