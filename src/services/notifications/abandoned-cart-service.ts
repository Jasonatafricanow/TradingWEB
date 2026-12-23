import { and, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { db } from '@/lib/db';
import { ValidationError } from '@/lib/errors';
import { abandonedCarts, emailTemplates, users } from '@/storage/database/shared/schema';
import { enqueueEmail } from './email-service';
import { EMAIL_TEMPLATES, renderEmailTemplate } from './email-messages';

type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

const snapshotSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1).max(36),
    quantity: z.number().int().positive(),
    variant_id: z.string().max(36).nullish(),
    delivery_method: z.string().max(50).nullish(),
  })).min(1).max(100),
  total: z.number().finite().nonnegative().max(99999999.99),
});

export async function recordAbandonedCart(data: { user_id: string; items: unknown; total: unknown }) {
  const parsed = snapshotSchema.safeParse(data);
  if (!parsed.success) throw new ValidationError('Invalid cart snapshot');
  const items = parsed.data.items;
  const total = parsed.data.total.toFixed(2);
  return db.transaction(async (tx) => {
    // Serialize snapshots for one customer, including the first insert.
    const [user] = await tx.select({ id: users.id, email: users.email }).from(users)
      .where(eq(users.id, data.user_id)).limit(1).for('update');
    if (!user) throw new ValidationError('Customer not found');
    const [existing] = await tx.select().from(abandonedCarts)
      .where(and(eq(abandonedCarts.user_id, user.id), isNull(abandonedCarts.recovered_at)))
      .orderBy(desc(abandonedCarts.abandoned_at)).limit(1).for('update');
    if (existing) {
      // Reloading checkout must not postpone an unchanged cart's reminder.
      const previousItems = typeof existing.items === 'string' ? JSON.parse(existing.items) : existing.items;
      if (JSON.stringify(previousItems) !== JSON.stringify(items) || existing.total !== total) {
        await tx.update(abandonedCarts).set({ items, total, abandoned_at: new Date(), email: user.email })
          .where(eq(abandonedCarts.id, existing.id));
      }
      return { success: true, id: existing.id };
    }
    const id = randomUUID();
    await tx.insert(abandonedCarts).values({ id, user_id: user.id, email: user.email, items, total });
    return { success: true, id };
  });
}

/** A paid order is required even when the browser calls the recovery endpoint. */
export async function markRecovered(userId: string, executor: Executor = db) {
  await executor.update(abandonedCarts).set({ recovered_at: new Date() }).where(and(
    eq(abandonedCarts.user_id, userId),
    isNull(abandonedCarts.recovered_at),
    sql`EXISTS (SELECT 1 FROM orders o JOIN order_timeline t ON t.order_id COLLATE utf8mb4_unicode_ci = o.id COLLATE utf8mb4_unicode_ci
      WHERE o.user_id = ${userId} AND o.payment_status = 'paid' AND (o.source IS NULL OR o.source <> 'pos')
      AND t.action = 'paid' AND t.created_at >= ${abandonedCarts.abandoned_at})`,
  ));
}

export async function listAbandonedCarts(options: {
  page?: number; pageSize?: number; search?: string; recovered?: boolean; storeId?: string | null;
} = {}) {
  const page = Number.isFinite(options.page) ? Math.max(1, Math.trunc(options.page!)) : 1;
  const pageSize = Number.isFinite(options.pageSize) ? Math.min(200, Math.max(1, Math.trunc(options.pageSize!))) : 50;
  const { IS_DEMO_MODE } = await import('@/config/constants');
  if (IS_DEMO_MODE) {
    // Demo mode has no database; the in-memory demo store tracks no abandoned carts.
    return { data: [] as (typeof abandonedCarts.$inferSelect)[], total: 0, page, pageSize, error: null };
  }
  const conditions = [];
  if (options.search) {
    const term = `%${options.search}%`;
    conditions.push(sql`(${abandonedCarts.email} LIKE ${term} OR ${abandonedCarts.user_id} LIKE ${term})`);
  }
  if (typeof options.recovered === 'boolean') {
    conditions.push(options.recovered ? sql`${abandonedCarts.recovered_at} IS NOT NULL` : isNull(abandonedCarts.recovered_at));
  }
  if (options.storeId) {
    conditions.push(sql`EXISTS (SELECT 1 FROM orders so WHERE so.user_id = ${abandonedCarts.user_id} AND so.store_id = ${options.storeId})`);
  }
  const where = and(...conditions);
  const [count] = await db.select({ total: sql<number>`COUNT(*)` }).from(abandonedCarts).where(where);
  const data = await db.select().from(abandonedCarts).where(where)
    .orderBy(desc(abandonedCarts.abandoned_at), desc(abandonedCarts.id)).limit(pageSize).offset((page - 1) * pageSize);
  return { data, total: Number(count?.total || 0), page, pageSize, error: null };
}

/** Queue once per cart, atomically with the marker. Delivery belongs to the email outbox. */
export async function triggerAbandonedCartCheck() {
  return db.transaction(async (tx) => {
    const now = Date.now();
    const carts = await tx.select().from(abandonedCarts).where(and(
      isNull(abandonedCarts.recovered_at), isNull(abandonedCarts.notified_at),
      lte(abandonedCarts.abandoned_at, new Date(now - 2 * 3600000)),
      gte(abandonedCarts.abandoned_at, new Date(now - 72 * 3600000)),
      sql`${abandonedCarts.email} IS NOT NULL AND ${abandonedCarts.email} <> ''`,
      // Suppress reminders even if a prior best-effort recovery marker failed.
      sql`NOT EXISTS (SELECT 1 FROM orders o JOIN order_timeline t ON t.order_id COLLATE utf8mb4_unicode_ci = o.id COLLATE utf8mb4_unicode_ci
        WHERE o.user_id COLLATE utf8mb4_unicode_ci = ${abandonedCarts.user_id} COLLATE utf8mb4_unicode_ci AND o.payment_status = 'paid'
        AND (o.source IS NULL OR o.source <> 'pos')
        AND t.action = 'paid' AND t.created_at >= ${abandonedCarts.abandoned_at})`,
    )).orderBy(abandonedCarts.abandoned_at).limit(50).for('update');
    const fallbackTemplate = EMAIL_TEMPLATES.abandonedCart;
    let subject: string = fallbackTemplate.subject;
    let body: string = fallbackTemplate.body;
    let contentType: 'text' | 'html' | undefined;

    if (carts.length > 0) {
      try {
        const [dbTemplate] = await tx
          .select({
            subject: emailTemplates.subject,
            body_html: emailTemplates.body_html,
          })
          .from(emailTemplates)
          .where(and(eq(emailTemplates.key, fallbackTemplate.key), eq(emailTemplates.is_active, true)))
          .limit(1);
        if (dbTemplate?.subject && dbTemplate?.body_html) {
          subject = dbTemplate.subject;
          body = dbTemplate.body_html;
          contentType = 'html';
        }
      } catch (err) {
        console.warn('[abandoned-cart] email_templates lookup failed, using fallback template:', err);
      }
    }

    for (const cart of carts) {
      const parsedItems = Array.isArray(cart.items) ? cart.items : [];
      const vars = {
        email: cart.email || '',
        total: cart.total ?? '0.00',
        amount: cart.total ?? '0.00',
        items_count: parsedItems.length,
        cart_id: cart.id,
      };
      await enqueueEmail({
        to: cart.email!,
        subject: renderEmailTemplate(subject, vars),
        body: renderEmailTemplate(body, vars, { escapeHtml: contentType === 'html' }),
        ...(contentType ? { contentType } : {}),
        templateKey: fallbackTemplate.key,
        dedupeKey: `abandoned-cart:${cart.id}`,
      }, tx);
      await tx.update(abandonedCarts).set({ notified_at: new Date(now) }).where(eq(abandonedCarts.id, cart.id));
    }
    return { processed: carts.length };
  });
}
