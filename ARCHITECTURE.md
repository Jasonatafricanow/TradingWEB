# TradingWEB architecture (one-page map)

A short map for someone about to change the code: how the layers depend on each other, the contracts
the POS till and the migration bridge rely on, and the mistakes already made once. The longer Chinese
description (data flow, auth, directory roles) is now [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md);
product direction is in [ROADMAP.md](ROADMAP.md); the audit-fix record is in [DEVELOPMENT.md](DEVELOPMENT.md).

Checked against `main` on 2026-12-05.

## 1. Core module dependencies

Next.js App Router, one deployable. Arrows mean "imports" (from the `@/` alias and relative imports).

```mermaid
flowchart TB
  subgraph client["Browser"]
    PAGES["src/app/** pages"] --> COMP["src/components"] & CTX["src/contexts<br/>auth · cart · i18n"]
    CTX --> CA["src/lib/client-api.ts<br/>apiFetch + Bearer token"]
  end
  CA -->|"fetch JSON"| API
  subgraph server["Server only"]
    API["src/app/api/**/route.ts<br/>parse, check auth, call a service"] --> SVC
    SVC["src/services/*<br/>business logic"] --> DB["src/lib/db.ts<br/>mysql2 pool + Drizzle"]
    SVC --> SCHEMA["src/storage/database/shared/schema.ts"]
    DB --> MY[("MySQL 8<br/>migrations: drizzle/*.sql")]
    SVC -. "no DB_HOST and not production" .-> DEMO["src/lib/demo<br/>in-memory demo catalog/orders"]
  end
  POS["TradingWEB-POS till"] -->|"/api/admin/pos/*"| API
  SDB["ShopifyDataBridge"] -->|"/api/admin/import/*"| API
```

| Layer | Owns | Notes |
|---|---|---|
| [`src/app/api/`](src/app/api) | HTTP: parse, authenticate, call one service, map errors | Thin by rule; no business logic here |
| [`src/services/`](src/services) | Orders, payment, inventory, promotions, POS, import, auth, notifications | Server only, never bundled into the browser. Some service folders import each other (`admin` ↔ `orders`, `orders` ↔ `inventory`, `auth` ↔ `admin`) |
| [`src/services/admin/pos-*.ts`](src/services/admin) | Everything the POS till calls: operator sessions, approvals, checkout, idempotency, shifts, refunds, audit outbox | Contracts in [`pos-contracts.ts`](src/services/admin/pos-contracts.ts) (zod, strict) |
| [`src/services/auth/auth-middleware.ts`](src/services/auth/auth-middleware.ts) | `requireUser`, `requireStaffRole`, `withAuth` | JWT + PBKDF2 in [`src/lib/auth-local.ts`](src/lib/auth-local.ts), no external auth provider |
| [`src/lib/`](src/lib) | Shared helpers, DB pool, demo data | Not a pure leaf: some helpers import `services` and `contexts` |
| [`src/storage/database/shared/schema.ts`](src/storage/database/shared/schema.ts) | Drizzle schema | Migrations in [`drizzle/`](drizzle); `supabase/` is history only, never written |

## 2. Interface contracts

**Auth.** `Authorization: Bearer <jwt>`. Staff rights come only from an active staff row bound to the
user's id, never from a matching email. Sessions are bound to a credential version, so a password change
ends old sessions.

**POS checkout** (`POST /api/admin/pos/checkout`, [route](src/app/api/admin/pos/checkout/route.ts)).
Needs a POS account token **and** an operator session; `store_id`/`staff_id` must match that session
(`403 OPERATOR_MISMATCH`). Full field list in TradingWEB-POS
[docs/BACKEND_API.md](https://github.com/Jasonatafricanow/TradingWEB-POS/blob/main/docs/BACKEND_API.md).

| Rule | Behaviour |
|---|---|
| Idempotency | `idempotency_key` + SHA-256 of the normalized request. Same key and hash → the stored order again; same key, different hash → `409 IDEMPOTENCY_KEY_REUSED` ([`pos-idempotency-service.ts`](src/services/admin/pos-idempotency-service.ts)). |
| Prices | The server reads authoritative prices; the client's `pricing_preview` is only drift detection → `409 PRICING_CHANGED` with the new amounts, no order. |
| Counter sale | Stock short → `409 INSUFFICIENT_INVENTORY`, nothing written. |
| Offline replay | `origin: "offline_replay"` + `occurred_at` (only together). Never refused for stock: stock on the store's own row may go negative and an `inventory_shortfall` admin task is opened in the same transaction. Both fields are excluded from the request hash ([ADR-0001](docs/adr/ADR-0001-offline-sale-is-a-fact.md)). |
| Atomicity | Order, items, payments, inventory ledger and timeline commit in one transaction. |

**Payment.** Provider callbacks and webhooks ([`src/app/api/payment/`](src/app/api/payment)) are external
events that reconcile state. Finalization commits order state, inventory allocation, coupon use, payment
ledger and timeline together; a confirmed external payment that cannot be finalized locally becomes
`payment_conflict` instead of looking paid.

**Migration.** ShopifyDataBridge only sends. TradingWEB owns validation, reference resolution,
idempotency, import sessions and writes (`/api/admin/import/*`).

## 3. Pitfalls already hit

| What went wrong | Fix / record | Guard now |
|---|---|---|
| An offline sale replayed after another channel sold the last units was refused with 409; the till parked it and the only exit was a manager delete. Cash taken, goods gone, no order in the books. | [#17](https://github.com/Jasonatafricanow/TradingWEB/pull/17), [ADR-0001](docs/adr/ADR-0001-offline-sale-is-a-fact.md); client side TradingWEB-POS [#9](https://github.com/Jasonatafricanow/TradingWEB-POS/pull/9). | [`pos-offline-replay.test.ts`](src/services/admin/__tests__/pos-offline-replay.test.ts) |
| First version of that fix said either side could ship first. Wrong: a till upgraded before the server drops its parked oversold sales into `needs_reconcile`, and each needs a manual retry. Caught by the owner's review, not by the agent reviews. | ADR-0001 "Rollout". | **Deploy the server before the POS client.** |
| Staff privileges could be granted by matching email; payment finalization could leave half-applied state. | [#3](https://github.com/Jasonatafricanow/TradingWEB/pull/3): staff bound by `user_id` only; one-transaction finalizer + `payment_conflict`. | Auth and payment tests in `src/services/**/__tests__` |
| Google login accepted unverified emails, which could bind to an existing staff account; sessions survived a password change; Next.js had two critical RCE advisories. | [#9](https://github.com/Jasonatafricanow/TradingWEB/pull/9): `email_verified` required, token bound to `pwdv`, dependency upgrades. | `pnpm audit --prod` at 0 critical / 0 high when merged |
| `JWT_SECRET` was read at module import, so `next build` needed a production secret. | [#7](https://github.com/Jasonatafricanow/TradingWEB/pull/7): read at runtime; still fails closed in production when missing. | — |
| Any failure of `/api/auth/me` (network blip, aborted request, 5xx) logged the user out. | [#10](https://github.com/Jasonatafricanow/TradingWEB/pull/10): only 401/403 clear the token (`isSessionRejected` in [`src/lib/session-check.ts`](src/lib/session-check.ts)). | Unit tests for `isSessionRejected` |
| Password reset fell back to a hard-coded production host when `NEXT_PUBLIC_SITE_URL` was missing. | [#11](https://github.com/Jasonatafricanow/TradingWEB/pull/11): fail closed. | Auth-policy suite now in the default test run |
| The storefront showed invented numbers (fixed 4.8 rating, made-up customer counts). | [#12](https://github.com/Jasonatafricanow/TradingWEB/pull/12): only real data or nothing. | — |
| Tests passed locally but failed in CI because CI sets `DB_HOST`, which takes routes out of demo mode; a rewrite had dropped a no-DB path that E2E (no MySQL) relies on. | [#15](https://github.com/Jasonatafricanow/TradingWEB/pull/15). | When touching a service, keep both the DB path and the demo path working. |

## 4. Rules a change must keep

- Business logic lives in `src/services/`; API routes stay thin; the browser never talks to the database.
- Storefront, admin, POS and migration converge on one data model; no client becomes a second source
  of truth.
- A retry must not repeat a business effect: idempotency keys on every POS write.
- Counter sales and online orders fail closed on stock; only `offline_replay` is relaxed, and every
  shortfall becomes a task for a person.
- Schema changes go through a new `drizzle/*.sql` migration.

Known gaps (from ADR-0001): a price change while offline still needs a back-office entry; a cashier can
send `offline_replay` from a live till (audited, not prevented); replayed sales are reported under the
server's `created_at`, not `occurred_at`.

## 中文说明

本文是英文一页版架构地图：分层依赖、POS 结账和支付等接口约定、已经踩过的坑（含 PR 链接）。原来的中文
架构说明完整保留在 [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md)。最重要的一条运维约定：
**先升级 TradingWEB 服务端，再升级 POS 收银端**。
