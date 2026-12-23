import { db } from '@/lib/db';
import type { WithdrawEligibility } from './types';

export const defaultStrategy = {
  name: 'default',
  version: '1.0.0',

  async calculateCommission(order: { id: string; total_amount: number; buyer_id: string }, affiliate: { rate?: string; max_commission?: string }): Promise<number> {
    const rate = parseFloat(affiliate.rate || '0') / 100;
    let commission = parseFloat(String(order.total_amount) || '0') * rate;
    if (affiliate.max_commission) {
      commission = Math.min(commission, parseFloat(affiliate.max_commission));
    }
    return Math.round(commission * 100) / 100;
  },

  // reason is a code the client translates; achieved/required drive the progress bar.
  async checkWithdrawEligibility(affiliateId: string): Promise<WithdrawEligibility> {
    const none = { maxWithdrawable: 0, achieved: 0, required: 0 };
    try {
      const [affRows] = await db.$client.execute('SELECT balance, min_payout FROM affiliates WHERE id = ?', [affiliateId]);
      const affiliate = (affRows as Array<{ balance?: string | null; min_payout?: string | null }>)[0];
      if (!affiliate) return { eligible: false, reason: 'affiliate_not_found', ...none };
      const balance = parseFloat(affiliate.balance || '0');
      const minimum = parseFloat(affiliate.min_payout || '10');
      const amounts = { maxWithdrawable: balance, achieved: balance, required: minimum };
      if (balance < minimum) return { eligible: false, reason: 'min_payout_not_reached', ...amounts };
      return { eligible: true, ...amounts };
    } catch (error) {
      console.warn('[affiliate/default-strategy] checkWithdrawEligibility failed:', error);
      return { eligible: false, reason: 'eligibility_check_failed', ...none };
    }
  },

  async processPayout(affiliateId: string, amount: number): Promise<{ approved: boolean; finalAmount: number; reason?: string }> {
    const eligibility = await this.checkWithdrawEligibility(affiliateId);
    if (!eligibility.eligible) return { approved: false, finalAmount: 0, reason: eligibility.reason };
    const [affRows] = await db.$client.execute('SELECT balance FROM affiliates WHERE id = ?', [affiliateId]);
    const affiliate = (affRows as Array<{ balance?: string | null }>)[0];
    const balance = parseFloat(affiliate.balance || '0');
    const finalAmount = Math.min(amount, balance);
    return { approved: true, finalAmount };
  },

  async processExitSettlement(affiliateId: string): Promise<{ eligible: boolean; finalPayout: number; reason?: string }> {
    try {
      const [affRows] = await db.$client.execute('SELECT balance FROM affiliates WHERE id = ?', [affiliateId]);
      const affiliate = (affRows as Array<{ balance?: string | null }>)[0];
      if (!affiliate) return { eligible: false, finalPayout: 0, reason: 'Affiliate not found' };
      const balance = parseFloat(affiliate.balance || '0');
      if (balance <= 0) return { eligible: true, finalPayout: 0 };
      return { eligible: true, finalPayout: balance };
    } catch (error) {
      console.warn('[affiliate/default-strategy] processExitSettlement failed:', error);
      return { eligible: false, finalPayout: 0, reason: 'Error processing exit' };
    }
  },

  getDashboardExtra(): Record<string, unknown> {
    return {};
  },
};
