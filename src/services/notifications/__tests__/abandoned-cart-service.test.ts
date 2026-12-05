import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";

const state = vi.hoisted(() => ({
  reads: [] as unknown[][],
  predicates: [] as SQL[],
  writes: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  enqueue: vi.fn(),
}));

vi.mock("@/services/notifications/email-service", () => ({ enqueueEmail: state.enqueue }));
// These tests exercise the database path; keep them independent of whether DB_HOST is set.
vi.mock("@/config/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/constants")>()),
  IS_DEMO_MODE: false,
}));
vi.mock("@/lib/db", () => {
  const executor = {
    select: () => {
      const rows = state.reads.shift() ?? [];
      const chain = {
        from: () => chain,
        where: (predicate: SQL) => { state.predicates.push(predicate); return chain; },
        limit: () => chain,
        offset: () => chain,
        orderBy: () => chain,
        for: async () => rows,
        then: Promise.resolve(rows).then.bind(Promise.resolve(rows)),
      };
      return chain;
    },
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => { state.writes.push({ table, values }); },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async (predicate: SQL) => {
          state.predicates.push(predicate);
          state.writes.push({ table, values });
        },
      }),
    }),
    transaction: async <T>(work: (tx: unknown) => Promise<T>) => {
      const before = state.writes.length;
      try { return await work(executor); }
      catch (error) { state.writes.splice(before); throw error; }
    },
  };
  return { db: executor };
});

import { listAbandonedCarts, markRecovered, recordAbandonedCart, triggerAbandonedCartCheck } from "../abandoned-cart-service";
import { abandonedCarts } from "@/storage/database/shared/schema";

const snapshot = { user_id: "customer", items: [{ id: "product", quantity: 2 }], total: 12.5 };
const user = { id: "customer", email: "verified@example.com" };
const query = (index: number) => new MySqlDialect().sqlToQuery(state.predicates[index]).sql;

beforeEach(() => {
  state.reads = [];
  state.predicates = [];
  state.writes = [];
  state.enqueue.mockReset().mockResolvedValue({ id: "mail", status: "queued" });
});

describe("abandoned cart snapshots and reminders", () => {
  it("inserts the customer's snapshot and uses the account email", async () => {
    state.reads.push([user], []);
    const result = await recordAbandonedCart(snapshot);
    expect(result.id).toBeTruthy();
    expect(state.writes[0]).toEqual({
      table: abandonedCarts,
      values: expect.objectContaining({ user_id: "customer", email: user.email, items: snapshot.items, total: "12.50" }),
    });
  });

  it("reuses an unchanged snapshot without resetting its abandonment time", async () => {
    state.reads.push([user], [{ id: "cart", items: snapshot.items, total: "12.50" }]);
    expect(await recordAbandonedCart(snapshot)).toEqual({ success: true, id: "cart" });
    expect(state.writes).toHaveLength(0);
  });

  it("updates an existing changed cart instead of inserting another", async () => {
    state.reads.push([user], [{ id: "cart", items: [], total: "1.00" }]);
    await recordAbandonedCart(snapshot);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].values).toMatchObject({ items: snapshot.items, total: "12.50", abandoned_at: expect.any(Date) });
  });

  it.each([{ items: [] }, { items: [{ id: "p", quantity: 1.5 }] }, { items: [{ id: "p", quantity: -1 }] }])("rejects invalid lines $items before writing", async ({ items }) => {
    await expect(recordAbandonedCart({ ...snapshot, items })).rejects.toMatchObject({ status: 400 });
    expect(state.writes).toHaveLength(0);
  });

  it("queues reminders with cart-specific deduplication inside the marker transaction", async () => {
    state.reads.push([{ id: "cart", email: user.email }]);
    expect(await triggerAbandonedCartCheck()).toEqual({ processed: 1 });
    expect(state.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      to: user.email, templateKey: "abandoned_cart", dedupeKey: "abandoned-cart:cart",
    }), expect.objectContaining({ update: expect.any(Function) }));
    expect(state.writes[0].values).toEqual({ notified_at: expect.any(Date) });
    const sql = query(0);
    expect(sql).toContain("recovered_at");
    expect(sql).toContain("notified_at");
    expect(sql).toContain("abandoned_at");
    expect(sql).not.toContain("reminder_sent");
    expect(sql).not.toContain("`abandoned_carts`.`created_at`");
    expect(sql).toContain("NOT EXISTS");
    expect(sql).toContain("order_timeline");
  });

  it("does not advance notification markers if queuing fails", async () => {
    state.reads.push([{ id: "cart", email: user.email }]);
    state.enqueue.mockRejectedValue(new Error("outbox unavailable"));
    await expect(triggerAbandonedCartCheck()).rejects.toThrow("outbox unavailable");
    expect(state.writes).toHaveLength(0);
  });

  it("filters recovered rows using recovered_at and returns the page total", async () => {
    state.reads.push([{ total: 21 }], [{ id: "cart", recovered_at: new Date() }]);
    expect(await listAbandonedCarts({ page: 2, pageSize: 20, recovered: true })).toMatchObject({
      total: 21, page: 2, pageSize: 20, data: [{ id: "cart" }],
    });
    expect(query(0)).toContain("recovered_at");
    expect(query(0)).toContain("IS NOT NULL");
  });

  it("requires an actual paid event after the snapshot when marking recovery", async () => {
    await markRecovered("customer");
    const sql = query(0);
    expect(sql).toContain("order_timeline");
    expect(sql).toContain("payment_status");
    expect(sql).toContain("abandoned_at");
    expect(state.writes[0].values).toEqual({ recovered_at: expect.any(Date) });
  });
});
