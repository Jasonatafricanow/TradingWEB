"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/contexts/i18n-context";
import { apiFetch } from "@/lib/client-api";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface AuditRow {
  id: string;
  action: string;
  user_id?: string | null;
  actor_name?: string | null;
  actor_email?: string | null;
  details?: Record<string, unknown> | null;
  created_at: string;
}

export function EntityTimelineCard({
  entityType,
  entityId,
  limit = 20,
}: {
  entityType: string;
  entityId: string;
  limit?: number;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!entityId) return;
    let active = true;
    setLoading(true);
    apiFetch(
      `/api/admin/audit-logs?entity_type=${encodeURIComponent(entityType)}&entity_id=${encodeURIComponent(entityId)}&limit=${limit}`,
    )
      .then((r) => r.json())
      .then((json) => {
        if (active && Array.isArray(json.data)) {
          setRows(json.data);
        }
      })
      .catch(() => {
        if (active) setRows([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [entityType, entityId, limit]);

  return (
    <Card>
      <CardHeader className="py-3">
        <CardTitle className="text-sm font-semibold">{t("timeline.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 pt-0">
        {loading ? (
          <div className="text-xs text-muted-foreground">{t("common.loading")}</div>
        ) : rows.length === 0 ? (
          <div className="text-xs text-muted-foreground">{t("timeline.empty")}</div>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {rows.map((row) => (
              <div key={row.id} className="rounded-md border bg-gray-50/50 px-3 py-2 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono text-[11px]">{row.action}</Badge>
                    <span className="font-medium text-gray-800">
                      {row.actor_name || row.actor_email || row.user_id || t("timeline.system_actor")}
                    </span>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {new Date(row.created_at).toLocaleString()}
                  </span>
                </div>
                {row.details && (
                  <div className="font-mono text-[11px] text-muted-foreground break-all line-clamp-2">
                    {JSON.stringify(row.details)}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
