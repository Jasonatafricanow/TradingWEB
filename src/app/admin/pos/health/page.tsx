"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/client-api";
import { useI18n } from "@/contexts/i18n-context";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { PageHeader } from "../../_components";
import { ArrowLeft } from "@phosphor-icons/react";

interface StoreOption { id: string; name: string; status: string }
interface Health { store_id: string; event_count: number; sync_backlog: number; by_type: Record<string, number>; last_event_at: string | null }

export default function PosHealthPage() {
  const { t } = useI18n();
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [storeId, setStoreId] = useState("");
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState("");

  const loadForStore = useCallback(async (targetStoreId: string) => {
    const normalized = targetStoreId.trim();
    if (!normalized) return;
    setError("");
    const response = await apiFetch(`/api/admin/pos/telemetry/health?store_id=${encodeURIComponent(normalized)}`);
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      setError(json?.error?.message ?? "加载失败");
      return;
    }
    localStorage.setItem("pos_store_id", normalized);
    setHealth(json.data);
  }, []);

  useEffect(() => {
    apiFetch("/api/admin/stores")
      .then((r) => r.json())
      .then((j) => {
        const active = (j.data || []).filter((s: StoreOption) => s.status === "active");
        setStores(active);
        const saved = localStorage.getItem("pos_store_id") ?? "";
        const initial = saved && active.some((s: StoreOption) => s.id === saved)
          ? saved
          : active[0]?.id ?? "";
        setStoreId(initial);
        if (initial) void loadForStore(initial);
      })
      .catch(() => setError(t("pos.load_failed")));
  }, [loadForStore, t]);

  async function load() {
    await loadForStore(storeId);
  }

  return <div className="space-y-6">
    <PageHeader
      title="POS 运行健康"
      description="最近 24 小时结构化故障；不采集 PIN、令牌、客户地址或支付凭证。"
      actions={
        <Link href="/admin/pos">
          <Button variant="outline" size="sm">
            <ArrowLeft className="h-4 w-4 mr-1" /> {t("pos.back_to_pos")}
          </Button>
        </Link>
      }
    />
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={storeId || "__none__"}
        onValueChange={(v) => {
          const next = v === "__none__" ? "" : v;
          setStoreId(next);
          if (next) void loadForStore(next);
        }}
      >
        <SelectTrigger className="w-56">
          <SelectValue placeholder={t("pos.select_store_placeholder")} />
        </SelectTrigger>
        <SelectContent>
          {stores.map((s) => (
            <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button onClick={load} disabled={!storeId}>刷新</Button>
    </div>
    {error && <p className="text-sm text-destructive">{error}</p>}
    {health && <div className="grid gap-4 md:grid-cols-3">
      <Card><CardHeader><CardTitle>待同步积压</CardTitle></CardHeader><CardContent className="text-3xl font-bold">{health.sync_backlog}</CardContent></Card>
      <Card><CardHeader><CardTitle>故障事件</CardTitle></CardHeader><CardContent className="text-3xl font-bold">{health.event_count}</CardContent></Card>
      <Card><CardHeader><CardTitle>最近事件</CardTitle></CardHeader><CardContent>{health.last_event_at ? new Date(health.last_event_at).toLocaleString() : "无"}</CardContent></Card>
      {Object.entries(health.by_type).map(([type, count]) => <Card key={type}><CardHeader><CardTitle>{type}</CardTitle></CardHeader><CardContent>{count}</CardContent></Card>)}
    </div>}
  </div>;
}
