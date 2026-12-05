# TradingWEB

[![verification](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-EN%20%C2%B7%20%E4%B8%AD%E6%96%87%20%C2%B7%20PT-555)

[English](README.md) | [简体中文](README.zh-CN.md)

**A storefront and operations backend where web orders, in-store POS sales and Shopify imports all go through one set of order and inventory rules.**

- **One authority, four clients.** Storefront, admin, the [POS app](https://github.com/Jasonatafricanow/TradingWEB-POS) and the [Shopify migration tool](https://github.com/Jasonatafricanow/ShopifyDataBridge) all write through the same server-side services.
- **Money and stock are transactional.** Integer minor units, row locks on inventory allocation, and payment completion, stock deduction, coupon redemption and timeline writes in one transaction.
- **Retries are safe by contract.** POS sales carry a `client_ref` idempotency key and imports go through an idempotent receiver, so a retry repeats intent instead of creating a second order.

<p align="center">
  <img src="docs/images/demo-storefront.jpg" width="49%" alt="Storefront product list (demo mode)">
  <img src="docs/images/demo-admin.jpg" width="49%" alt="Admin dashboard (demo mode)">
</p>
<p align="center"><sub>Storefront and admin dashboard in the built-in demo mode (<code>pnpm dev</code> with no <code>DB_HOST</code>): sample catalog and fictional orders held in memory, no real store data.</sub></p>

```bash
pnpm install --frozen-lockfile
pnpm dev          # no DB_HOST set -> built-in demo mode at http://localhost:5000
```

## Architecture

```mermaid
flowchart LR
  SF["Storefront"] --> API
  AD["Admin back office"] --> API
  POS["TradingWEB-POS<br/>offline retries"] --> API
  MIG["ShopifyDataBridge<br/>CSV imports"] --> API
  API["Next.js API routes<br/>thin HTTP layer"] --> SV["services/<br/>one set of order and inventory rules"]
  SV --> TX["one transaction: payment completion,<br/>stock deduction, coupon redemption,<br/>timeline write"]
  TX --> DB[("MySQL 8 via Drizzle<br/>integer minor units,<br/>row locks on allocation")]
```

API routes in `src/app/api/` only parse HTTP, check permissions and call `src/services/`; business logic never ships to the browser. Earlier versions ran on Supabase/PostgreSQL; the data layer was consolidated onto MySQL + Drizzle (one-page map with module dependencies, contracts and known pitfalls: [ARCHITECTURE.md](ARCHITECTURE.md); longer Chinese description: [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md)).

## Features

**Storefront**: physical goods, digital goods and consulting services; product variants and reviews; cart and checkout with Stripe and PayPal; member accounts, addresses and order history; multi-currency display; English, Chinese and Portuguese UI.

**Back office**: sales, traffic and daily briefing dashboards; orders, refunds, payment methods and abandoned carts; products, categories, product types and recommendations; customers, memberships, wallets, coupons, promotions and affiliates; stores, warehouses, suppliers, purchase orders, inventory and shipments; media, email templates, redirects, staff roles and permissions, and audit logs.

**Integrations**: POS API (catalog, checkout, shifts, refunds, exchanges, purchase orders, manager approvals) for TradingWEB-POS; an import receiver with session reconciliation for ShopifyDataBridge.

## What to inspect

- Money is calculated in integer minor units; inventory allocation locks affected rows.
- Payment completion, stock deduction, coupon redemption and timeline writes share a transaction.
- POS retries and migration imports enter through server-owned contracts.
- A POS sale made offline is recorded even if stock ran out meanwhile; the shortfall becomes a task for a manager instead of a rejected order ([ADR-0001](docs/adr/ADR-0001-offline-sale-is-a-fact.md)).

See [the implementation guide](docs/IMPLEMENTATION.md), [tests](src), [change history](CHANGELOG.md) and [project lineage](PROJECT-HISTORY.md). Authentication and payment hardening details are recorded in the change history.

## Tech stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Drizzle ORM · MySQL 8 · self-built JWT auth with PBKDF2 password hashing · Stripe · PayPal · Vitest · Playwright

## Run and verify

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # set DB_* to use MySQL; leave DB_HOST empty for demo mode
pnpm dev
pnpm validate
pnpm test
pnpm test:e2e
```

Use the checked-in deployment/configuration instructions for database and payment setup. A local mock/demo run is not a payment integration test. Non-demo password reset requires an explicit `NEXT_PUBLIC_SITE_URL`.

## Deployment

The documented production setup is a self-hosted Node.js process under PM2 behind nginx: builds happen locally, each release goes into its own `releases/<buildId>` directory, and a `current` symlink switches versions without downtime. Database migrations, cron jobs (offline-order expiry, daily briefing, email outbox, affiliate commissions) and nginx rate limiting are covered in [DEPLOYMENT.md](DEPLOYMENT.md) (in Chinese).

## Evidence and next steps

The repository includes unit tests, admin-list browser tests and database migration checks. A complete checkout-to-payment browser test and a public hosted demo remain to be delivered. The screenshots above come from the local demo mode (no database configured, non-production), which serves a sample catalog and fictional orders from memory. Deployment targets and experimental business modules are documented in the [implementation guide](docs/IMPLEMENTATION.md).

## License

MIT — see [LICENSE](LICENSE).
