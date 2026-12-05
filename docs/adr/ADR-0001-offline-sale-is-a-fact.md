# ADR-0001 — An offline POS sale is a fact, not a request

- Status: **ACCEPTED** (server side in this repository; client side in TradingWEB-POS)
- Date: 2026-12-05
- Applies to: `POST /api/admin/pos/checkout`, `allocateInventory`, admin tasks

## Context

TradingWEB-POS keeps selling when it cannot reach the server: it prints the receipt, takes the money,
hands over the goods and queues the order with its idempotency key. When the network returns, the till
replays the queued order through the normal checkout endpoint.

Checkout treated that replay like any counter sale. If stock no longer covered it (another till or the
web shop sold the last units meanwhile), `allocateInventory` threw `INSUFFICIENT_INVENTORY`, the whole
transaction rolled back, and the server answered 409. The till classified every non-retryable 4xx as
`blocked`; the only way out was a manager-approved delete. Result: cash in the drawer, goods out of the
door, and **no order and no payment in the books**.

Fail-closed is right for a counter sale: the cashier sees the error before taking money. It is wrong for
a replay, because the physical world already committed. The digital stock count is a projection of that
world; when the projection disagrees, the projection is what needs fixing.

This was found in a design review ("what happens when an offline sale hits oversell?") by reading the
code path end to end, not in production.

## Decision

1. **The contract says which kind of request it is.** Checkout accepts optional
   `origin: "counter" | "offline_replay"` and `occurred_at` (required with, and only allowed with,
   `offline_replay`; at most 5 minutes ahead of the server clock). Devices that send neither keep the
   counter behaviour, so old tills are unaffected.
2. **Delivery metadata is not part of the sale.** `origin` and `occurred_at` are stripped before the
   request hash. A first attempt that timed out (and may have committed) and its later replay carry the
   same idempotency key and hash identically, so the replay returns the stored order instead of
   `IDEMPOTENCY_KEY_REUSED`.
3. **An offline replay is never rejected for stock.** `allocateInventory({ allowShortfall: true })` takes
   what is available as usual, then puts the missing units on the preferred row (the store's own row
   first), which goes negative. The allocation is saved like any other, so a later refund restores the
   same row. Order, items, payments, ledger and timeline commit in the same transaction as before.
4. **Every shortfall becomes work for a person.** For each oversold line the checkout opens a
   high-priority admin task of type `inventory_shortfall` (one per order and SKU) with the order number,
   SKU, sold and missing quantity, when the sale happened and who sold it. It also flags the rare case
   where no inventory row existed to go negative. The manager resolves it in Admin → Tasks by one of:
   restock or transfer, adjust an unshipped online order (delay, partial refund, cancel), or write off
   after a count. Nothing is refunded or cancelled automatically.
5. **Counter sales and online orders still fail closed.** A negative row lowers `available`, so the
   storefront and the counter show the item as out of stock sooner. Only the replay entry point is
   relaxed.

## Consequences

- An oversold offline sale is now in revenue, the shift report and the audit outbox (`origin`,
  `occurred_at`, `shortfalls`), plus a task that says exactly what to reconcile.
- A cashier with checkout permission could mark a counter sale as `offline_replay` to bypass the stock
  check. Every such sale is attributed to the operator, audited and opens a task, so abuse is visible
  but not prevented. A device-signed replay token would close this; not built yet.
- Inventory can now be negative. Code that assumed `stock >= 0` only for display is unaffected;
  availability sums already handled it.

## Not solved here (the till keeps these as "needs reconciliation", never silently dropped)

- **Price changed while offline** (`PRICING_CHANGED`, `PRICING_VERSION_CHANGED`): the server still
  refuses. Accepting the till's price needs a price-snapshot and variance-approval design.
- **Discount above the unapproved limit**: approval tokens cannot be issued offline.
- **Replay by a different cashier** (`OPERATOR_MISMATCH`): the till waits until the seller signs in.
- `created_at` is the server's receive time; `occurred_at` is in the timeline and audit payload but
  reports still bucket by `created_at`.

## Verification

`src/services/admin/__tests__/pos-offline-replay.test.ts` (10 tests): contract rules, counter sale still
rolls back, oversold replay recorded with payment and negative stock plus one task, no task when stock
sufficed, missing ledger row flagged, timed-out attempt and replay hash identically, future
`occurred_at` rejected, refund after an oversold sale restores the negative row. Full suite: 852 tests
pass, `tsc` clean.
