import { db } from '@/lib/db';
import { auditLogs } from '@/storage/database/shared/schema';
import { randomUUID } from 'node:crypto';
import { IS_DEMO_MODE } from '@/config/constants';
import { API_MESSAGES } from '@/lib/api-messages';
import { AppError, ForbiddenError } from '@/lib/errors';
import { AuthError } from '@/services/auth/auth-middleware';

interface MockAuditLog {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string;
  user_id: string;
  details: Record<string, unknown>;
  created_at: string;
}

// 模拟日志数据
const MOCK_LOGS: MockAuditLog[] = [];
function ensureMockSeeded() {
  if (MOCK_LOGS.length > 0) return;
  const actions = ['create', 'update', 'delete', 'login', 'logout'];
  const entities = ['product', 'order', 'category', 'staff', 'coupon', 'settings'];
  for (let i = 0; i < 50; i++) {
    const d = new Date();
    d.setHours(d.getHours() - Math.floor(Math.random() * 72));
    MOCK_LOGS.push({
      id: `log-${i}`,
      action: actions[Math.floor(Math.random() * actions.length)],
      entity_type: entities[Math.floor(Math.random() * entities.length)],
      entity_id: `uuid-${Math.random().toString(36).slice(2, 10)}`,
      user_id: `user-${Math.floor(Math.random() * 4)}`,
      details: { key: `value-${i}` },
      created_at: d.toISOString(),
    });
  }
}

interface AuditEntry {
  userId?: string | null
  action: string
  entityType?: string
  entityId?: string
  details?: unknown
  ipAddress?: string | null
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Writes an audit row. Pass the business transaction so the audit commits
 * (or rolls back) with the change it describes; a failure then fails the
 * change, which is intended for financial and permission actions.
 */
export async function logAction(params: AuditEntry, executor: typeof db | DbTx = db) {
  const id = randomUUID();
  await executor.insert(auditLogs).values({
    id,
    user_id: params.userId || null,
    action: params.action,
    entity_type: params.entityType || null,
    entity_id: params.entityId || null,
    details: params.details || null,
    ip_address: params.ipAddress || null,
  });
}

/** For actions already committed elsewhere: never turns a done change into an error. */
export async function logActionSafely(params: AuditEntry) {
  if (IS_DEMO_MODE) return;
  try {
    await logAction(params);
  } catch (error) {
    console.error('[audit] failed to record', params.action, error);
  }
}

const GLOBAL_GOVERNANCE_ENTITY_TYPES = new Set([
  'staff',
  'role',
  'site_settings',
  'settings',
  'store',
]);

export async function listAuditLogs(opts?: {
  search?: string
  action?: string
  entityType?: string
  entityId?: string
  page?: number
  limit?: number
  allowedStoreId?: string | null
}) {
  const page = opts?.page || 1;
  const limit = opts?.limit || 50;
  const offset = (page - 1) * limit;

  try {
    const allowedStoreId = opts?.allowedStoreId ?? null;
    if (allowedStoreId && opts?.entityType && GLOBAL_GOVERNANCE_ENTITY_TYPES.has(opts.entityType)) {
      throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
    }

    if (IS_DEMO_MODE) {
      ensureMockSeeded();
      let filtered = [...MOCK_LOGS];

      if (allowedStoreId) {
        filtered = filtered.filter((l) => !GLOBAL_GOVERNANCE_ENTITY_TYPES.has(String(l.entity_type || '')));
      }
      if (opts?.search) {
        const q = opts.search.toLowerCase();
        filtered = filtered.filter((l) =>
          l.action.toLowerCase().includes(q) ||
          (l.entity_type || '').toLowerCase().includes(q) ||
          (l.entity_id || '').toLowerCase().includes(q) ||
          (l.user_id || '').toLowerCase().includes(q)
        );
      }
      if (opts?.action && opts.action !== 'all') {
        filtered = filtered.filter((l) => l.action === opts.action);
      }
      if (opts?.entityType && opts.entityType !== 'all') {
        filtered = filtered.filter((l) => l.entity_type === opts.entityType);
      }
      if (opts?.entityId) {
        filtered = filtered.filter((l) => l.entity_id === opts.entityId);
      }

      const total = filtered.length;
      filtered.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      const data = filtered.slice(offset, offset + limit);

      return { data, total, page, limit, error: null };
    }

    if (allowedStoreId && opts?.entityId) {
      if (opts.entityType === 'purchase_order') {
        const [poRows] = await db.$client.execute(
          'SELECT store_id FROM pos_purchase_orders WHERE id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (poRows as Array<{ store_id?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      } else if (opts.entityType === 'order') {
        const [orderRows] = await db.$client.execute(
          'SELECT store_id FROM orders WHERE id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (orderRows as Array<{ store_id?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      } else if (opts.entityType === 'admin_task') {
        const [taskRows] = await db.$client.execute(
          'SELECT store_id, task_type FROM admin_tasks WHERE id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (taskRows as Array<{ store_id?: string | null; task_type?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId && !(row.store_id == null && row.task_type === 'missing_info')) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      } else if (opts.entityType === 'inventory') {
        const [invRows] = await db.$client.execute(
          'SELECT store_id FROM inventory WHERE id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (invRows as Array<{ store_id?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      } else if (opts.entityType === 'shift') {
        const [shiftRows] = await db.$client.execute(
          'SELECT store_id FROM pos_shifts WHERE id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (shiftRows as Array<{ store_id?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      } else if (opts.entityType === 'exchange') {
        const [exchangeRows] = await db.$client.execute(
          'SELECT store_id FROM pos_exchanges WHERE id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (exchangeRows as Array<{ store_id?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      } else if (opts.entityType === 'refund') {
        const [refundRows] = await db.$client.execute(
          'SELECT o.store_id FROM refunds r INNER JOIN orders o ON o.id = r.order_id WHERE r.id = ? LIMIT 1',
          [opts.entityId],
        );
        const row = (refundRows as Array<{ store_id?: string | null }>)[0];
        if (row && row.store_id !== allowedStoreId) {
          throw new ForbiddenError(API_MESSAGES.storeAccessDenied);
        }
      }
    }

    // Production mode
    const whereParts: string[] = [];
    const params: Array<string | number> = [];

    if (allowedStoreId) {
      whereParts.push(`(
        (a.entity_type = 'purchase_order' AND EXISTS (
          SELECT 1 FROM pos_purchase_orders po
          WHERE po.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
            AND po.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'order' AND EXISTS (
          SELECT 1 FROM orders o
          WHERE o.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
            AND o.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'admin_task' AND EXISTS (
          SELECT 1 FROM admin_tasks t
          WHERE t.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
            AND (t.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci OR (t.store_id IS NULL AND t.task_type = 'missing_info'))
        ))
        OR (a.entity_type = 'inventory' AND EXISTS (
          SELECT 1 FROM inventory inv
          WHERE inv.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
            AND inv.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'purchase_receipt' AND EXISTS (
          SELECT 1 FROM pos_purchase_receipts pr
          INNER JOIN pos_purchase_orders po ON po.id COLLATE utf8mb4_unicode_ci = pr.purchase_order_id COLLATE utf8mb4_unicode_ci
          WHERE pr.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
            AND po.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'supplier' AND a.action LIKE 'supplier_invoice.%' AND EXISTS (
          SELECT 1 FROM pos_purchase_orders po
          WHERE po.id COLLATE utf8mb4_unicode_ci = JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.purchase_order_id')) COLLATE utf8mb4_unicode_ci
            AND po.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'supplier_invoice' AND EXISTS (
          SELECT 1 FROM supplier_invoices si
          INNER JOIN pos_purchase_orders po ON po.id COLLATE utf8mb4_unicode_ci = si.purchase_order_id COLLATE utf8mb4_unicode_ci
          WHERE si.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
            AND po.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'shift' AND (
          JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.store_id')) COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
          OR EXISTS (
            SELECT 1 FROM pos_shifts sh
            WHERE sh.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
              AND sh.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
          )
        ))
        OR (a.entity_type = 'exchange' AND (
          JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.store_id')) COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
          OR EXISTS (
            SELECT 1 FROM pos_exchanges ex
            WHERE ex.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
              AND ex.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
          )
        ))
        OR (a.entity_type = 'refund' AND (
          JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.store_id')) COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
          OR EXISTS (
            SELECT 1 FROM refunds r
            INNER JOIN orders o ON o.id COLLATE utf8mb4_unicode_ci = r.order_id COLLATE utf8mb4_unicode_ci
            WHERE r.id COLLATE utf8mb4_unicode_ci = a.entity_id COLLATE utf8mb4_unicode_ci
              AND o.store_id COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
          )
        ))
        OR (a.entity_type = 'inventory_adjustment' AND (
          JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.store_id')) COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (a.entity_type = 'pos_telemetry' AND (
          JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.store_id')) COLLATE utf8mb4_unicode_ci = ? COLLATE utf8mb4_unicode_ci
        ))
        OR (
          COALESCE(a.entity_type, '') NOT IN (
            'purchase_order', 'order', 'admin_task', 'inventory', 'purchase_receipt', 'supplier_invoice',
            'shift', 'exchange', 'refund', 'inventory_adjustment', 'pos_telemetry',
            'staff', 'role', 'site_settings', 'settings', 'store'
          )
          AND NOT (a.entity_type = 'supplier' AND a.action LIKE 'supplier_invoice.%')
        )
      )`);
      params.push(
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
        allowedStoreId,
      );
    }

    if (opts?.search) {
      const q = `%${opts.search}%`;
      whereParts.push('(a.action LIKE ? OR a.entity_type LIKE ? OR a.entity_id LIKE ? OR a.user_id LIKE ?)');
      params.push(q, q, q, q);
    }
    if (opts?.action && opts.action !== 'all') {
      const genericVerbs = new Set(['create', 'update', 'delete', 'login', 'logout']);
      if (genericVerbs.has(opts.action)) {
        whereParts.push('(a.action = ? OR a.action LIKE ? OR a.action LIKE ? OR a.action LIKE ?)');
        params.push(opts.action, `%.${opts.action}`, `%.${opts.action}_%`, `${opts.action}_%`);
      } else {
        whereParts.push('a.action = ?');
        params.push(opts.action);
      }
    }
    if (opts?.entityType && opts.entityType !== 'all') {
      if (opts.entityType === 'settings') {
        whereParts.push("a.entity_type IN ('settings', 'site_settings')");
      } else {
        whereParts.push('a.entity_type = ?');
        params.push(opts.entityType);
      }
    }
    if (opts?.entityId) {
      if (opts.entityType === 'product') {
        whereParts.push("(a.entity_id = ? OR JSON_CONTAINS(a.details, JSON_QUOTE(?), '$.product_ids'))");
        params.push(opts.entityId, opts.entityId);
      } else {
        whereParts.push('a.entity_id = ?');
        params.push(opts.entityId);
      }
    }

    const whereSql = whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';

    const [countRows] = await db.$client.execute(
      `SELECT COUNT(*) AS total FROM audit_logs a${whereSql}`,
      params,
    );
    const total = Number((countRows as Array<{ total?: number | string }>)[0]?.total || 0);

    const [rows] = await db.$client.execute(
      `SELECT a.* FROM audit_logs a${whereSql} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      [...params, String(limit), String(offset)],
    );

    const auditRows = (rows as Array<Record<string, unknown>>) || [];
    const actorIds = Array.from(
      new Set(auditRows.map((r) => (r.user_id ? String(r.user_id) : "")).filter(Boolean)),
    );

    const actorMap = new Map<string, { name: string | null; email: string | null }>();
    if (actorIds.length > 0) {
      const ph = actorIds.map(() => "?").join(", ");
      const [[staffRows], [userRows]] = await Promise.all([
        db.$client.execute(
          `SELECT id, user_id, name, email FROM staff WHERE id IN (${ph}) OR user_id IN (${ph})`,
          [...actorIds, ...actorIds],
        ),
        db.$client.execute(
          `SELECT id, name, email FROM users WHERE id IN (${ph})`,
          actorIds,
        ),
      ]);
      for (const u of (userRows as Array<{ id: string; name: string | null; email: string | null }>) || []) {
        actorMap.set(u.id, { name: u.name, email: u.email });
      }
      for (const s of (staffRows as Array<{ id: string; user_id: string | null; name: string | null; email: string | null }>) || []) {
        actorMap.set(s.id, { name: s.name, email: s.email });
        if (s.user_id) actorMap.set(s.user_id, { name: s.name, email: s.email });
      }
    }

    const data = auditRows.map((row) => {
      const uid = row.user_id ? String(row.user_id) : "";
      const actor = uid ? actorMap.get(uid) : undefined;
      return {
        ...row,
        actor_name: actor?.name ?? null,
        actor_email: actor?.email ?? null,
      };
    });

    return { data, total, page, limit, error: null };
  } catch (error) {
    if (error instanceof AppError || error instanceof AuthError) {
      throw error;
    }
    // Fallback to demo mock on DB error
    if (IS_DEMO_MODE) {
      ensureMockSeeded();
      return { data: MOCK_LOGS.slice(offset, offset + limit), total: MOCK_LOGS.length, page, limit, error: null };
    }
    return { data: [], total: 0, page, limit, error };
  }
}
