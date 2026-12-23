import { db } from '@/lib/db';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';

function isDuplicateError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number; message?: string } | null;
  if (!err) return false;
  return err.code === 'ER_DUP_ENTRY' || err.errno === 1062 || /duplicate/i.test(err.message || '');
}

export function generateAffiliateCode(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
  const suffix = Math.random().toString(36).substring(2, 4).toUpperCase();
  return clean + suffix;
}

/** 后台手动创建推广者 */
export async function adminCreateAffiliate(input: {
  email: string
  nickname: string
  rate?: number
  status?: 'active' | 'pending'
}) {
  const rateNum = input.rate ?? 5;
  if (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 100) {
    throw new ValidationError('佣金比例必须在 0 到 100 之间');
  }
  const code = generateAffiliateCode(input.nickname);
  const id = randomUUID();
  let userId = `manual-${randomUUID().slice(0, 8)}`;
  try {
    const [matchedUsers] = await db.$client.execute(
      'SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1',
      [input.email.trim().toLowerCase()]
    );
    const matched = (matchedUsers as Array<{ id?: string }>)[0];
    if (matched?.id) {
      userId = String(matched.id);
    }
  } catch (err) {
    console.warn('[affiliate] users lookup failed, using placeholder id:', err);
  }
  const rate = rateNum.toFixed(2);
  const status = input.status || 'active';
  try {
    await db.$client.execute(
      'INSERT INTO affiliates (id, user_id, email, code, nickname, rate, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, userId, input.email, code, input.nickname, rate, status]
    );
  } catch (error) {
    if (isDuplicateError(error)) throw new ConflictError('推广码或邮箱已存在');
    throw error;
  }
  const [rows] = await db.$client.execute('SELECT * FROM affiliates WHERE id = ?', [id]);
  return (rows as Record<string, unknown>[])[0];
}

export async function applyAffiliate(userId: string, nickname: string) {
  try {
    const [existingRows] = await db.$client.execute('SELECT * FROM affiliates WHERE user_id = ? LIMIT 1', [userId]);
    const existing = (existingRows as Record<string, unknown>[])[0];
    if (existing) return existing;

    const code = generateAffiliateCode(nickname);
    const id = randomUUID();
    await db.$client.execute(
      'INSERT INTO affiliates (id, user_id, code, nickname, status) VALUES (?, ?, ?, ?, ?)',
      [id, userId, code, nickname, 'pending']
    );
    const [rows] = await db.$client.execute('SELECT * FROM affiliates WHERE id = ?', [id]);
    return (rows as Record<string, unknown>[])[0];
  } catch (error) {
    if (isDuplicateError(error)) throw new ConflictError('推广码生成冲突，请重试');
    throw error;
  }
}

interface AffiliateRow {
  id: string;
  user_id: string;
  email?: string | null;
  code: string;
  nickname: string;
  rate?: string | null;
  balance?: string | null;
  total_earned?: string | null;
  total_paid?: string | null;
  min_payout?: string | null;
  status: string;
  [key: string]: unknown;
}

export async function getMyAffiliate(userId: string): Promise<AffiliateRow | null> {
  const [rows] = await db.$client.execute('SELECT * FROM affiliates WHERE user_id = ? LIMIT 1', [userId]);
  return (rows as AffiliateRow[])[0] || null;
}

export async function getAffiliateDashboard(affiliateId: string): Promise<Record<string, unknown>> {
  const [[affRows], [refRows]] = await Promise.all([
    db.$client.execute('SELECT * FROM affiliates WHERE id = ?', [affiliateId]),
    db.$client.execute(
      "SELECT id, order_id, kind, commission, rate, status, available_at, created_at FROM referrals WHERE affiliate_id = ? AND kind IN ('commission', 'reversal') ORDER BY created_at DESC, kind ASC",
      [affiliateId],
    ),
  ]);
  const affiliate = (affRows as Record<string, unknown>[])[0];
  const referrals = refRows as Record<string, unknown>[];
  // Sum in cents: a commission and its refund reversals must net to exactly 0.
  const cents = (value: unknown) => Math.round(parseFloat(String(value ?? '0')) * 100);
  const sumCents = (status: string) => referrals.filter((r) => r.status === status).reduce((s, r) => s + cents(r.commission), 0);
  return {
    affiliate,
    // Orders that earned a commission; refund reversals are not extra orders.
    totalReferrals: new Set(referrals.filter((r) => r.kind === 'commission').map((r) => r.order_id)).size,
    pendingCommission: sumCents('pending') / 100,
    approvedCommission: sumCents('approved') / 100,
    referrals: referrals.slice(0, 50),
  };
}

export async function requestPayout(affiliateId: string, amount: number): Promise<Record<string, unknown> | void> {
  const payoutAmount = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(amount) || payoutAmount <= 0) throw new ValidationError('提现金额无效');
  const payoutCents = Math.round(payoutAmount * 100);
  const connection = await db.$client.getConnection();
  const id = randomUUID();
  const payoutOrderId = 'PAYOUT_' + Date.now();

  try {
    await connection.beginTransaction();
    const [affRows] = await connection.execute(
      'SELECT id, balance, min_payout, status FROM affiliates WHERE id = ? FOR UPDATE',
      [affiliateId]
    );
    const affiliate = (affRows as Record<string, unknown>[])[0];
    if (!affiliate) throw new NotFoundError('推广者不存在');
    if (affiliate.status !== 'active') throw new ValidationError('推广账号未激活');

    const balanceCents = Math.round(parseFloat(String(affiliate.balance || '0')) * 100);
    const minPayoutCents = Math.round(parseFloat(String(affiliate.min_payout ?? '10')) * 100);
    if (payoutCents < minPayoutCents) {
      throw new ValidationError(`最低提现金额为 $${(minPayoutCents / 100).toFixed(2)}`);
    }
    if (balanceCents < payoutCents) throw new ValidationError('余额不足');

    const [updateRes] = await connection.execute(
      'UPDATE affiliates SET balance = ? WHERE id = ? AND status = ?',
      [((balanceCents - payoutCents) / 100).toFixed(2), affiliateId, 'active']
    );
    if ((updateRes as { affectedRows?: number }).affectedRows !== 1) {
      throw new ConflictError('推广账号状态已变更');
    }
    await connection.execute(
      "INSERT INTO referrals (id, affiliate_id, order_id, commission, rate, status, kind) VALUES (?, ?, ?, ?, ?, ?, 'payout')",
      [id, affiliateId, payoutOrderId, payoutAmount.toFixed(2), 0, 'pending']
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const [rows] = await db.$client.execute('SELECT * FROM referrals WHERE id = ?', [id]);
  return (rows as Record<string, unknown>[])[0];
}

export async function listAffiliates() {
  try {
    const [rows] = await db.$client.execute(
      'SELECT a.*, COALESCE(u.email, a.email) AS email FROM affiliates a LEFT JOIN users u ON a.user_id = u.id ORDER BY a.created_at DESC'
    );
    return { data: rows || [], error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function reviewAffiliate(id: string, status: 'active' | 'suspended', adminId: string) {
  const [existingRows] = await db.$client.execute('SELECT id, status FROM affiliates WHERE id = ? LIMIT 1', [id]);
  const existing = (existingRows as Array<{ id: string; status: string }>)[0];
  if (!existing) {
    throw new NotFoundError('推广者不存在');
  }
  if (existing.status === 'deactivated') {
    throw new ConflictError('已注销的推广账号不可重新激活或修改状态');
  }

  const [result] = await db.$client.execute(
    'UPDATE affiliates SET status = ?, approved_by = ?, approved_at = ? WHERE id = ? AND status != ?',
    [status, adminId, status === 'active' ? new Date() : null, id, 'deactivated']
  );
  if ((result as { affectedRows?: number }).affectedRows !== 1) {
    throw new ConflictError('推广账号状态已变更，无法更新');
  }
  const [rows] = await db.$client.execute('SELECT * FROM affiliates WHERE id = ?', [id]);
  return (rows as Record<string, unknown>[])[0];
}

export async function listPayouts(status: string = 'pending') {
  try {
    const allowed = new Set(['pending', 'paid', 'cancelled']);
    if (status === 'all') {
      const [rows] = await db.$client.execute(
        'SELECT r.*, a.nickname, a.nickname AS affiliate_nickname, a.code FROM referrals r LEFT JOIN affiliates a ON r.affiliate_id = a.id WHERE r.order_id LIKE ? ESCAPE ? ORDER BY r.created_at DESC LIMIT 200',
        ['PAYOUT\\_%', '\\']
      );
      return { data: rows || [], error: null };
    }
    const effectiveStatus = allowed.has(status) ? status : 'pending';
    const [rows] = await db.$client.execute(
      'SELECT r.*, a.nickname, a.nickname AS affiliate_nickname, a.code FROM referrals r LEFT JOIN affiliates a ON r.affiliate_id = a.id WHERE r.status = ? AND r.order_id LIKE ? ESCAPE ? ORDER BY r.created_at DESC LIMIT 200',
      [effectiveStatus, 'PAYOUT\\_%', '\\']
    );
    return { data: rows || [], error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function listAffiliateLedger(options: { affiliateId?: string; status?: string; limit?: number } = {}) {
  try {
    const conditions = ["r.kind IN ('commission', 'reversal')"];
    const params: string[] = [];
    if (options.affiliateId) {
      conditions.push('r.affiliate_id = ?');
      params.push(options.affiliateId);
    }
    if (options.status && ['pending', 'approved', 'paid', 'cancelled', 'reversed'].includes(options.status)) {
      conditions.push('r.status = ?');
      params.push(options.status);
    }
    const limit = Math.min(200, Math.max(1, Math.trunc(options.limit || 100)));
    const [rows] = await db.$client.execute(
      `SELECT r.id, r.affiliate_id, r.order_id, r.kind, r.commission, r.rate, r.status, r.available_at, r.created_at,
        a.nickname AS affiliate_nickname, a.code AS affiliate_code,
        o.order_no
       FROM referrals r
       LEFT JOIN affiliates a ON a.id = r.affiliate_id
       LEFT JOIN orders o ON o.id = r.order_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.created_at DESC
       LIMIT ${limit}`,
      params,
    );
    return { data: rows || [], error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export async function approvePayout(id: string) {
  const connection = await db.$client.getConnection();
  try {
    await connection.beginTransaction();
    const [refRows] = await connection.execute(
      'SELECT id, affiliate_id, commission FROM referrals WHERE id = ? AND status = ? AND order_id LIKE ? ESCAPE ? FOR UPDATE',
      [id, 'pending', 'PAYOUT\\_%', '\\']
    );
    const ref = (refRows as Array<{ id: string; affiliate_id: string; commission: string }>)[0];
    if (!ref) {
      throw new ConflictError('提现申请不存在或已处理');
    }

    const paidAt = new Date();
    const [updateRef] = await connection.execute(
      'UPDATE referrals SET status = ?, paid_at = ? WHERE id = ? AND status = ? AND order_id LIKE ? ESCAPE ?',
      ['paid', paidAt, id, 'pending', 'PAYOUT\\_%', '\\']
    );
    if ((updateRef as { affectedRows?: number }).affectedRows !== 1) {
      throw new ConflictError('提现申请不存在或已处理');
    }

    const [affRows] = await connection.execute(
      'SELECT id, total_paid FROM affiliates WHERE id = ? FOR UPDATE',
      [ref.affiliate_id]
    );
    const affiliate = (affRows as Array<{ id: string; total_paid: string | null }>)[0];
    if (affiliate) {
      const currentPaidCents = Math.round(parseFloat(String(affiliate.total_paid || '0')) * 100);
      const payoutCents = Math.round(parseFloat(String(ref.commission || '0')) * 100);
      await connection.execute(
        'UPDATE affiliates SET total_paid = ? WHERE id = ?',
        [((currentPaidCents + payoutCents) / 100).toFixed(2), ref.affiliate_id]
      );
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const [rows] = await db.$client.execute('SELECT * FROM referrals WHERE id = ?', [id]);
  return (rows as Record<string, unknown>[])[0];
}

export async function rejectPayout(id: string) {
  const connection = await db.$client.getConnection();
  try {
    await connection.beginTransaction();
    const [refRows] = await connection.execute(
      'SELECT affiliate_id, commission FROM referrals WHERE id = ? AND status = ? AND order_id LIKE ? ESCAPE ? FOR UPDATE',
      [id, 'pending', 'PAYOUT\\_%', '\\']
    );
    const ref = (refRows as { affiliate_id: string; commission: string }[])[0];
    if (!ref) throw new ConflictError('提现申请不存在或已处理');

    const [affRows] = await connection.execute('SELECT balance FROM affiliates WHERE id = ? FOR UPDATE', [ref.affiliate_id]);
    const affiliate = (affRows as { balance: string }[])[0];
    if (affiliate) {
      const balanceCents = Math.round(parseFloat(affiliate.balance || '0') * 100);
      const refundCents = Math.round(parseFloat(ref.commission || '0') * 100);
      await connection.execute(
        'UPDATE affiliates SET balance = ? WHERE id = ?',
        [((balanceCents + refundCents) / 100).toFixed(2), ref.affiliate_id]
      );
    }
    await connection.execute('UPDATE referrals SET status = ? WHERE id = ?', ['cancelled', id]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const [rows] = await db.$client.execute('SELECT * FROM referrals WHERE id = ?', [id]);
  return (rows as Record<string, unknown>[])[0];
}
