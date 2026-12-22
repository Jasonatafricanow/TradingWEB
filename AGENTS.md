# AGENTS.md — TradingWEB

## Untrusted Boundaries (Parse & Fail Closed Here)
- **HTTP API routes** (`src/app/api/**`): thin layer only (parse, authenticate, call one service, map error); never put business logic in routes.
- **POS till receiver** (`/api/admin/pos/*`): strict Zod contracts in `src/services/admin/pos-contracts.ts`; requires account JWT + operator session + `idempotency_key`.
- **ShopifyDataBridge import receiver** (`/api/admin/import/*`): TradingWEB owns validation, reference resolution, sessions, and writes.
- **Payment webhooks & callbacks** (`src/app/api/payment/**`, Stripe): verify signatures; commit finalization atomically or record `payment_conflict`.
- **MySQL / Drizzle reads** (`src/lib/db.ts`): validate persisted/legacy shapes at service boundaries.

## Single Sources of Truth (SSOT) & Isolation
- **Schema & migrations**: `src/storage/database/shared/schema.ts` + new `drizzle/*.sql` (`supabase/` is historical only, never written).
- **Demo isolation**: `IS_DEMO_MODE` (`resolveIsDemoMode` in `src/config/constants.ts`) is **always false in `production`**; keep both DB and no-DB demo paths working for CI E2E.
- **Auth & stock invariants**: staff rights bind to `user_id` + `pwdv` (`src/services/auth/auth-middleware.ts`), never email; counter sales fail closed on stock, only `offline_replay` creates `inventory_shortfall` tasks (ADR-0001 — always deploy TradingWEB before POS tills).
- **i18n & lint baselines**: `scripts/i18n-baseline.json` (`i18n:check`) and `scripts/eslint-baseline.json` (`lint:baseline`) are strictly monotonic.

## Testing & Density Law
- **Zero new source-grep unit tests**: write behavioral/contract tests against real service/DB/HTTP boundaries; never mock internal helpers or weaken assertions.
- **Bugfix / refactor PRs**: scrutinize Net LOC (prefer net deletion); strip redundant wrappers and core-domain try-catch armor.
- **New features**: keep layers minimal, zero new `any`, `no-empty`, `no-useless-catch`, or ESLint warnings.
- Verify before committing: `pnpm test && pnpm test:node && pnpm ts-check && pnpm lint:baseline && pnpm i18n:check`.
