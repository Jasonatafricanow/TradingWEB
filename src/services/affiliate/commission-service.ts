import { db } from '@/lib/db';
import { getActiveStrategy } from '@/services/affiliate/strategies';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { randomUUID } from 'node:crypto';

export const commissionService = {
  checkEligibility(affiliateId: string) {
    return getActiveStrategy().checkWithdrawEligibility(affiliateId);
  },
  async requestPayout(affiliateId: string, amount: number) {
    const payoutAmount = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(amount) || payoutAmount <= 0) {
      throw new ValidationError('提现金额无效');
    }

    const connection = await db.$client.getConnection();
    try {
      await connection.beginTransaction();
      const [affRows] = await connection.execute(
        'SELECT id, balance, min_payout, status FROM affiliates WHERE id = ? FOR UPDATE',
        [affiliateId]
      );
      const affiliate = (affRows as Record<string, unknown>[])[0];
      if (!affiliate) throw new NotFoundError('推广者不存在');
      if (affiliate.status !== 'active') throw new ConflictError('推广账号未激活');

      const balanceCents = Math.round(parseFloat(String(affiliate.balance ?? '0')) * 100);
      const minPayoutCents = Math.round(parseFloat(String(affiliate.min_payout ?? '10')) * 100);
      const requestedCents = Math.round(payoutAmount * 100);

      if (balanceCents < minPayoutCents || requestedCents < minPayoutCents) {
        await connection.rollback();
        return { approved: false, finalAmount: 0, reason: 'min_payout_not_reached' };
      }
      if (balanceCents < requestedCents) {
        await connection.rollback();
        return { approved: false, finalAmount: 0, reason: 'insufficient_balance' };
      }

      const finalAmount = requestedCents / 100;
      const newBalance = ((balanceCents - requestedCents) / 100).toFixed(2);
      const [updateRes] = await connection.execute(
        'UPDATE affiliates SET balance = ? WHERE id = ? AND status = ?',
        [newBalance, affiliateId, 'active']
      );
      if ((updateRes as { affectedRows?: number }).affectedRows !== 1) {
        throw new ConflictError('推广账号状态已变更');
      }

      const refId = randomUUID();
      await connection.execute(
        "INSERT INTO referrals (id, affiliate_id, order_id, commission, rate, status, kind) VALUES (?, ?, ?, ?, ?, ?, 'payout')",
        [refId, affiliateId, 'PAYOUT_' + Date.now(), finalAmount.toFixed(2), 0, 'pending']
      );
      await connection.commit();
      return { approved: true, finalAmount };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  },
  async processExit(affiliateId: string) {
    const connection = await db.$client.getConnection();
    try {
      await connection.beginTransaction();
      const [affRows] = await connection.execute(
        'SELECT id, balance, status, total_paid FROM affiliates WHERE id = ? FOR UPDATE',
        [affiliateId]
      );
      const affiliate = (affRows as Record<string, unknown>[])[0];
      if (!affiliate) {
        throw new NotFoundError('Affiliate not found');
      }
      if (affiliate.status !== 'active') {
        throw new ConflictError(
          affiliate.status === 'deactivated'
            ? 'Already deactivated'
            : 'Affiliate account is not active'
        );
      }

      const lockedBalanceCents = Math.max(
        0,
        Math.round(parseFloat(String(affiliate.balance ?? '0')) * 100)
      );
      const lockedTotalPaidCents = Math.max(
        0,
        Math.round(parseFloat(String(affiliate.total_paid ?? '0')) * 100)
      );

      // Consult active strategy, but never allow payout to exceed the row-locked balance
      const strategy = getActiveStrategy();
      const settlement = await strategy.processExitSettlement(affiliateId);
      if (!settlement.eligible) {
        await connection.rollback();
        return settlement;
      }

      const strategyPayoutCents = Math.max(0, Math.round((Number(settlement.finalPayout) || 0) * 100));
      const finalPayoutCents = Math.min(strategyPayoutCents, lockedBalanceCents);
      const finalPayout = finalPayoutCents / 100;
      const newTotalPaid = ((lockedTotalPaidCents + finalPayoutCents) / 100).toFixed(2);
      const now = new Date();

      const [updateRes] = await connection.execute(
        'UPDATE affiliates SET status = ?, balance = ?, total_paid = ?, exit_settlement = ?, exit_settled_at = ?, deactivated_at = ? WHERE id = ? AND status = ?',
        ['deactivated', '0.00', newTotalPaid, finalPayout.toFixed(2), now, now, affiliateId, 'active']
      );
      if ((updateRes as { affectedRows?: number }).affectedRows !== 1) {
        throw new ConflictError('Affiliate exit already processed');
      }

      if (finalPayoutCents > 0) {
        const refId = randomUUID();
        await connection.execute(
          "INSERT INTO referrals (id, affiliate_id, order_id, commission, rate, status, paid_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'payout')",
          [refId, affiliateId, 'EXIT_' + Date.now(), finalPayout.toFixed(2), 0, 'paid', now]
        );
      }

      await connection.commit();
      return { ...settlement, eligible: true, finalPayout };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  },
  getExtra(affiliateId: string) {
    return getActiveStrategy().getDashboardExtra(affiliateId);
  },
};
