import { db } from '@/lib/db';
import { and, eq, desc, isNull } from 'drizzle-orm';
import { posOperatorSessions, staff } from '@/storage/database/shared/schema';
import { randomUUID } from 'node:crypto';
import { IS_DEMO_MODE } from '@/config/constants';
import { hashPosPin } from './pos-operator-crypto';
import { planStaffPosUpdate, type StaffPosSnapshot } from './staff-pos-policy';

export interface PublicStaffRecord extends Record<string, unknown> {
  id: string;
  email: string | null;
  pos_pin_configured: boolean;
}

export function toPublicStaff(record: Record<string, unknown>): PublicStaffRecord {
  const {
    pos_pin: _posPin,
    pos_pin_hash,
    pos_pin_failed_attempts: _posPinFailedAttempts,
    pos_pin_last_failed_at: _posPinLastFailedAt,
    pos_pin_locked_until: _posPinLockedUntil,
    ...publicRecord
  } = record;
  void _posPinFailedAttempts;
  void _posPinLastFailedAt;
  void _posPinLockedUntil;
  void _posPin;
  return {
    ...publicRecord,
    id: String(record.id),
    email: typeof record.email === 'string' ? record.email : null,
    pos_pin_configured: typeof pos_pin_hash === 'string' && pos_pin_hash.length > 0,
  };
}

interface StaffRecord {
  id: string; user_id?: string; name: string; email: string; role: string; phone?: string;
  store_id?: string | null; is_active: boolean; last_login_at?: string; created_at: string;
}

const MOCK_STAFF: StaffRecord[] = [
  { id: 'staff-1', user_id: 'demo-user-001', name: '管理员', email: 'admin@globaltrade.com', role: 'admin', phone: '+25884000001', is_active: true, last_login_at: new Date().toISOString(), created_at: new Date(Date.now() - 86400000 * 30).toISOString() },
  { id: 'staff-2', name: '运营小张', email: 'zhang@globaltrade.com', role: 'operator', phone: '+25884000002', is_active: true, last_login_at: new Date(Date.now() - 86400000 * 2).toISOString(), created_at: new Date(Date.now() - 86400000 * 20).toISOString() },
  { id: 'staff-3', name: '客服小李', email: 'li@globaltrade.com', role: 'support', phone: '+25884000003', is_active: true, last_login_at: new Date(Date.now() - 86400000).toISOString(), created_at: new Date(Date.now() - 86400000 * 10).toISOString() },
  { id: 'staff-4', name: '前员工小赵', email: 'zhao@globaltrade.com', role: 'operator', is_active: false, created_at: new Date(Date.now() - 86400000 * 60).toISOString() },
];

export interface StaffInput {
  name: string
  email: string
  role: string
  phone?: string
  user_id?: string
  store_id?: string | null
}

export interface StaffUpdate {
  name?: string
  role?: string
  phone?: string
  user_id?: string | null
  is_active?: boolean
  store_id?: string | null
  pos_enabled?: boolean
  pos_permissions?: string[]
  pos_pin?: string
}

export interface StaffUpdateRepository {
  findSecuritySnapshot(id: string): Promise<(StaffPosSnapshot & Record<string, unknown>) | null>
  update(id: string, values: Record<string, unknown>): Promise<Record<string, unknown>>
  revokeActiveSessions(staffId: string, revokedAt: Date): Promise<void>
}

function posPermissions(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

export async function applyStaffUpdate(
  id: string,
  input: StaffUpdate,
  repository: StaffUpdateRepository,
  now: Date = new Date(),
): Promise<PublicStaffRecord> {
  const current = await repository.findSecuritySnapshot(id);
  if (!current) throw new Error('Staff not found');

  const values: Record<string, unknown> = {};
  for (const field of ['name', 'role', 'phone'] as const) {
    if (input[field] !== undefined && input[field] !== current[field]) {
      values[field] = input[field];
    }
  }
  const userBindingChanged = input.user_id !== undefined && input.user_id !== (current.user_id ?? null);
  if (userBindingChanged) {
    values.user_id = input.user_id;
  }

  const security = planStaffPosUpdate(current, input, hashPosPin);
  Object.assign(values, security.values);
  const updated = Object.keys(values).length > 0
    ? await repository.update(id, values)
    : current;

  if (security.revokeSessions || userBindingChanged) {
    await repository.revokeActiveSessions(id, now);
  }
  return toPublicStaff(updated);
}

type StaffDatabase = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function resolveExplicitStaffUserId(
  database: typeof db,
  input: Pick<StaffInput, 'email' | 'user_id'> & { excludeStaffId?: string },
): Promise<string | null> {
  const requestedUserId = input.user_id?.trim() || null;
  if (!requestedUserId) return null;

  const [rows] = await database.$client.execute(
    'SELECT id, email, is_active FROM users WHERE id = ? LIMIT 1',
    [requestedUserId],
  );
  const user = (rows as { id: string; email: string; is_active: boolean | number }[])[0];
  if (!user) throw new Error('绑定用户不存在');
  if (!Boolean(user.is_active)) throw new Error('绑定用户已禁用');
  if (user.email.trim().toLowerCase() !== input.email.trim().toLowerCase()) {
    throw new Error('员工邮箱必须与绑定用户邮箱一致');
  }
  const [boundRows] = await database.$client.execute(
    'SELECT id, user_id FROM staff WHERE user_id = ? LIMIT 1',
    [user.id],
  );
  const existingStaff = (boundRows as { id?: string; user_id?: string | null }[])[0];
  if (existingStaff && existingStaff.user_id === user.id && existingStaff.id !== input.excludeStaffId) {
    throw new Error('该用户账号已绑定其他员工');
  }
  return user.id;
}

export async function lookupUserByEmail(email: string): Promise<{
  id: string;
  email: string;
  name: string | null;
  is_active: boolean;
} | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return null;
  if (IS_DEMO_MODE) {
    const match = MOCK_STAFF.find((s) => s.email.toLowerCase() === normalized && s.user_id);
    if (!match?.user_id) return null;
    return { id: match.user_id, email: match.email, name: match.name, is_active: match.is_active };
  }
  const [rows] = await db.$client.execute(
    'SELECT id, email, name, is_active FROM users WHERE LOWER(email) = ? LIMIT 1',
    [normalized],
  );
  const user = (rows as { id: string; email: string; name: string | null; is_active: boolean | number }[])[0];
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? null,
    is_active: Boolean(user.is_active),
  };
}

function databaseRepository(database: StaffDatabase): StaffUpdateRepository {
  return {
    async findSecuritySnapshot(id) {
      const [record] = await database.select().from(staff).where(eq(staff.id, id)).limit(1);
      if (!record) return null;
      return {
        ...(record as unknown as Record<string, unknown>),
        store_id: record.store_id,
        is_active: record.is_active,
        pos_enabled: record.pos_enabled,
        pos_permissions: posPermissions(record.pos_permissions),
      };
    },
    async update(id, values) {
      await database.update(staff).set(values).where(eq(staff.id, id));
      const [record] = await database.select().from(staff).where(eq(staff.id, id)).limit(1);
      if (!record) throw new Error('Staff not found');
      return record as unknown as Record<string, unknown>;
    },
    async revokeActiveSessions(staffId, revokedAt) {
      await database.update(posOperatorSessions).set({ revoked_at: revokedAt }).where(and(
        eq(posOperatorSessions.staff_id, staffId),
        isNull(posOperatorSessions.revoked_at),
      ));
    },
  };
}

export async function listStaff(storeId?: string | null) {
  try {
    if (IS_DEMO_MODE) {
      const items = storeId
        ? MOCK_STAFF.filter((item) => item.store_id === storeId)
        : MOCK_STAFF;
      return { data: items.map((item) => toPublicStaff(item as unknown as Record<string, unknown>)), error: null };
    }
    const baseQuery = db.select().from(staff);
    const data = storeId
      ? await baseQuery.where(eq(staff.store_id, storeId)).orderBy(desc(staff.created_at))
      : await baseQuery.orderBy(desc(staff.created_at));
    return { data: (data || []).map((item) => toPublicStaff(item as unknown as Record<string, unknown>)), error: null };
  } catch (error) {
    if (IS_DEMO_MODE) {
      const items = storeId
        ? MOCK_STAFF.filter((item) => item.store_id === storeId)
        : MOCK_STAFF;
      return { data: items.map((item) => toPublicStaff(item as unknown as Record<string, unknown>)), error: null };
    }
    return { data: [], error };
  }
}

export async function getStaffById(id: string) {
  try {
    if (IS_DEMO_MODE) {
      const item = MOCK_STAFF.find((s) => s.id === id);
      return item ? toPublicStaff(item as unknown as Record<string, unknown>) : null;
    }
    const [data] = await db.select().from(staff).where(eq(staff.id, id)).limit(1);
    return data ? toPublicStaff(data as unknown as Record<string, unknown>) : null;
  } catch (error) {
    throw error;
  }
}

export async function createStaff(input: StaffInput) {
  try {
    if (IS_DEMO_MODE) {
      const newStaff: StaffRecord = { id: `staff-${Date.now()}`, ...input, is_active: true, created_at: new Date().toISOString() };
      MOCK_STAFF.unshift(newStaff);
      return toPublicStaff(newStaff as unknown as Record<string, unknown>);
    }
    const [existing] = await db.select({ id: staff.id }).from(staff)
      .where(eq(staff.email, input.email)).limit(1);
    if (existing) throw new Error('该邮箱已被注册为员工');

    const id = randomUUID();
    // Security boundary: staff identity is never inferred from email.
    // A staff row is unbound unless an administrator explicitly supplies
    // an existing active user_id whose email matches this staff record.
    const userId = await resolveExplicitStaffUserId(db, input);

    await db.insert(staff).values({
      id,
      name: input.name,
      email: input.email,
      role: input.role || 'support',
      phone: input.phone || null,
      user_id: userId,
      store_id: input.store_id ?? null,
    });
    const [data] = await db.select().from(staff).where(eq(staff.id, id)).limit(1);
    return data ? toPublicStaff(data as unknown as Record<string, unknown>) : null;
  } catch (error) {
    throw error;
  }
}

export async function updateStaff(id: string, input: StaffUpdate) {
  try {
    if (IS_DEMO_MODE) {
      const repository: StaffUpdateRepository = {
        async findSecuritySnapshot(staffId) {
          const item = MOCK_STAFF.find((entry) => entry.id === staffId);
          if (!item) return null;
          const record = item as unknown as Record<string, unknown>;
          return {
            ...record,
            store_id: typeof record.store_id === 'string' ? record.store_id : null,
            is_active: record.is_active !== false,
            pos_enabled: record.pos_enabled === true,
            pos_permissions: posPermissions(record.pos_permissions),
          };
        },
        async update(staffId, values) {
          const item = MOCK_STAFF.find((entry) => entry.id === staffId);
          if (!item) throw new Error('Staff not found');
          Object.assign(item, values);
          return item as unknown as Record<string, unknown>;
        },
        async revokeActiveSessions() {},
      };
      return applyStaffUpdate(id, input, repository);
    }
    let normalizedInput = input;
    if (input.user_id !== undefined && input.user_id !== null) {
      const [targetRow] = await db.select({ email: staff.email }).from(staff).where(eq(staff.id, id)).limit(1);
      if (!targetRow) throw new Error('Staff not found');
      const resolvedUserId = await resolveExplicitStaffUserId(db, {
        email: targetRow.email,
        user_id: input.user_id,
        excludeStaffId: id,
      });
      normalizedInput = { ...input, user_id: resolvedUserId };
    }
    return await db.transaction(async (tx) => applyStaffUpdate(id, normalizedInput, databaseRepository(tx)));
  } catch (error) {
    throw error;
  }
}

export async function deleteStaff(id: string) {
  try {
    if (IS_DEMO_MODE) {
      const idx = MOCK_STAFF.findIndex((s) => s.id === id);
      if (idx !== -1) MOCK_STAFF.splice(idx, 1);
      return;
    }
    await db.transaction(async (tx) => {
      await tx.update(posOperatorSessions).set({ revoked_at: new Date() }).where(and(
        eq(posOperatorSessions.staff_id, id),
        isNull(posOperatorSessions.revoked_at),
      ));
      await tx.delete(staff).where(eq(staff.id, id));
    });
  } catch (error) {
    throw error;
  }
}