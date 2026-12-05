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
   `offline_replay`). Exchanges cannot carry the marker.
2. **Delivery metadata is not part of the sale.** `origin` and `occurred_at` are stripped before the
   request hash. A first attempt that timed out (and may have committed) and its later replay carry the
   same idempotency key and hash identically, so the replay returns the stored order instead of
   `IDEMPOTENCY_KEY_REUSED`.
3. **An offline replay is never rejected for stock.** `allocateInventory({ allowShortfall: true })` takes
   what positive rows hold as usual, then books the missing units on **the store's own row** (created at
   0 if the store had none), never on a shared warehouse row that online orders draw from. That row goes
   negative and the allocation is saved like any other, so a refund with restock returns the units to it.
   Order, items, payments, ledger and timeline commit in the same transaction as before.
4. **Every shortfall becomes work for a person.** The shortfall is measured the way a counter sale is
   checked: `sold − max(0, net available)`, counting rows that are already negative. For each oversold
   product/variant (lines of the same item are summed) the checkout opens one high-priority admin task of
   type `inventory_shortfall` with the order number, SKU, sold and missing quantity, when the sale
   happened, who sold it, and whether the goods were handed over (`in_store`) or are still owed
   (`pickup` / `ship`). The task is written inside the sale transaction on purpose: a recorded oversell
   without its task would be invisible. The manager resolves it in Admin → Tasks: restock or transfer,
   adjust an unshipped online order (delay, partial refund, cancel), or write off after a count. A
   negative row can be corrected upward in steps through the normal inventory adjustment. Nothing is
   refunded or cancelled automatically.
5. **The device clock is metadata, not a reason to refuse.** `occurred_at` later than server time plus 5
   minutes is clamped to server time and flagged (`device_clock_ahead`) in the task, timeline and audit
   payload, instead of rejecting a real sale.
6. **Counter sales and online orders still fail closed.** A negative row lowers net availability, so the
   storefront and the counter show the item as out of stock sooner. Only the replay entry point is
   relaxed.

## Rollout

**Server first, then tills.** Both orders are safe for new sales, but only this one is safe for the
backlog:

- On upgrade, a till (TradingWEB-POS queue v3) moves sales the old version parked as oversold back to
  `pending` and replays them at once. If the server is already upgraded, they are booked as facts and
  open `inventory_shortfall` tasks with no one touching the till.
- If the till upgrades first, that replay meets the old server: it falls back to a plain request, is
  refused for stock again, and lands in `needs_reconcile`. Sync-all skips that state on purpose, so even
  after the server upgrades, staff must retry each of those sales by hand.

Compatibility in either order: an old till never sends the new fields and keeps the counter behaviour,
so its oversold replays are still refused until it upgrades. A new till talking to an old server gets
400 `CHECKOUT_REQUEST_INVALID` ("Unrecognized key") and retries once without the fields, so its sales
still sync wherever stock covers them.

The ordering mistake ("either side can ship first") was in the first version of this PR and was caught
by the owner's review, not by the agent reviews.

## Consequences

- An oversold offline sale is now in revenue and the audit outbox (`origin`, `occurred_at`,
  `reported_occurred_at`, `device_clock_ahead`, `shortfalls`), plus a task that says exactly what to
  reconcile.
- **Accepted risk:** a cashier with checkout permission could send `offline_replay` from a live till
  to bypass the stock check (for example after a counter attempt was refused). Every such sale is
  attributed to the operator, audited and opens a task, so abuse is visible but not prevented. Closing it
  needs a separate operator permission or a device-signed replay token; not built.
- Inventory can now be negative on a store's own row. Catalog, storefront and admin availability already
  sum rows, and low-stock sync treats negative rows as urgent.

## Not solved here (the till keeps these as `needs_reconcile`, never silently dropped)

- **Price changed while offline** (`PRICING_CHANGED`): the server still refuses, and a retry cannot
  clear it because the queued request (with its price preview) is frozen and HMAC-checked. Today the
  sale has to be entered in the back office and the queued copy deleted with manager approval. A
  price-snapshot and variance-approval path is the follow-up.
- **Discount above the unapproved limit**: approval tokens cannot be issued offline.
- **Replay by a different cashier** (`OPERATOR_MISMATCH`): the till keeps it pending until the seller
  signs in; sync-all will keep attempting it meanwhile.
- **Shift and date**: `created_at` and the shift are the server's at replay time. The till counted the
  sale in the shift where it happened, so both shifts' cash reconciliation can drift by that sale.
  `occurred_at` is in the timeline, task and audit payload; reports still bucket by `created_at`.

## Verification

- `src/services/admin/__tests__/pos-offline-replay.test.ts` (14 tests): contract rules; counter sale
  still rolls back; oversold replay recorded with payment, negative stock and one task; no task when
  stock sufficed; shortfall goes on a new store row instead of the warehouse row; net-stock shortfall with
  an already-negative row; one task for several lines of one item; pickup marked as goods owed;
  timed-out attempt and replay hash identically; fast device clock clamped and flagged; refunds restore
  the negative row (including a newly created one).
- `pos-inventory-service.test.ts`: upward correction of a negative row.
- Full suite 856 tests pass, `tsc` clean. Client side: TradingWEB-POS tests for replay body, old-server
  fallback, replay classification and the persisted-queue migration.
- Two rounds of independent review by agents that had not seen the change. Round 1 found, among others:
  a new till would dead-end against an old server; the shortfall could land on the shared warehouse row
  or go unrecorded when no row existed; shortfall was measured on positive rows only; two lines of the
  same item overwrote each other's task; a fast device clock turned a sale into a permanent rejection.
  Round 2 found nothing blocking. It found: sales an older till had parked as oversold would wait for
  a manual retry after upgrading (now requeued automatically); the old-server fallback could also fire
  on a new server's malformed `occurred_at` (now only on "Unrecognized key"); the store-delete guard
  ignored negative stock rows (now any non-zero row blocks it); a wrong test count in this ADR.
  All were fixed in this branch. Not covered by tests: two concurrent oversold replays creating the
  same store row against a real MySQL (the unique scope index is what makes it safe).
