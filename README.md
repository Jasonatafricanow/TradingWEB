# TradingWEB

[![verification](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-EN%20%C2%B7%20%E4%B8%AD%E6%96%87%20%C2%B7%20PT-555)

[English](README.md) | [简体中文](README.zh-CN.md) | [llms.txt](llms.txt)

**A unified storefront, back-office ERP, and transactional commerce authority where web checkout, offline POS sales, and Shopify CSV imports all obey one set of order and inventory rules.**

<p align="center">
  <img src="docs/images/tradingweb-demo.gif" width="880" alt="TradingWEB live demo: storefront catalog, admin overview, demo orders, and order management">
</p>
<p align="center"><sub>Live capture in built-in demo mode (<code>pnpm dev</code> with no <code>DB_HOST</code>): storefront catalog, admin KPI dashboard, quick actions, and orders — 100% fictional in-memory catalog, zero real store data.</sub></p>

---

## Why TradingWEB

| Pain Point in Fragmented Commerce Stacks | What TradingWEB Enforces |
| :--- | :--- |
| **Storefront, POS, and import scripts diverge on stock & totals** | **One authority, four clients.** Storefront, admin, [TradingWEB-POS](https://github.com/Jasonatafricanow/TradingWEB-POS), and [ShopifyDataBridge](https://github.com/Jasonatafricanow/ShopifyDataBridge) all mutate through one thin `src/app/api/` → `src/services/` boundary. |
| **Floating-point rounding & race conditions oversell stock** | **Transactional money & row-locked inventory.** Integer minor currency units; payment completion, stock deduction, coupon redemption, and timeline writes commit in one MySQL 8 transaction. |
| **Unreliable store Wi-Fi creates duplicate orders or lost sales** | **Idempotent retries & offline-fact replay.** POS carries `client_ref` keys; offline sales are recorded even if stock sold out meanwhile, opening a manager shortfall task instead of dropping revenue ([ADR-0001](docs/adr/ADR-0001-offline-sale-is-a-fact.md)). |
| **Migration tools corrupt live tables directly** | **Receiver-owned imports.** `ShopifyDataBridge` posts standard envelopes to TradingWEB's idempotent receiver with `external_source_mappings` reconciliation. |

---

## 30-Second Quickstart (Built-In Demo Mode)

Explore the full storefront and admin dashboard locally with zero database setup:

```bash
pnpm install --frozen-lockfile
pnpm dev          # leave DB_HOST empty -> built-in demo mode at http://localhost:5000
```

Connect MySQL 8 and run verification gates:

```bash
cp .env.example .env.local   # configure DB_* for MySQL; set NEXT_PUBLIC_SITE_URL outside demo
pnpm validate
pnpm test
pnpm test:e2e
```

---

## Architecture & Feature Highlights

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

- **Storefront**: Physical goods, digital goods, and consulting services; variants & reviews; Stripe & PayPal checkout; member accounts & order history; multi-currency display; EN / 中文 / PT UI.
- **Back Office**: Sales, traffic & daily briefing dashboards; orders, refunds, abandoned carts, wallets, coupons, promotions & affiliates; multi-store warehouses, suppliers, purchase orders, inventory & shipments; RBAC roles & audit logs.
- **Ecosystem Integrations**: Full POS API (catalog, checkout, shifts, refunds, exchanges, purchase orders, manager approvals) and idempotent Shopify import receiver.

<details>
<summary><strong>Static Storefront & Admin Previews (High-Res)</strong></summary>
<p align="center">
  <img src="docs/images/demo-storefront.jpg" width="49%" alt="Storefront product list (demo mode)">
  <img src="docs/images/demo-admin.jpg" width="49%" alt="Admin dashboard (demo mode)">
</p>
</details>

---

## Honest Scope & Documentation

Includes unit tests, admin-list browser tests, and database migration checks; a full checkout-to-payment browser test and public hosted demo remain open. Built-in demo mode is non-production and does not substitute for live Stripe/PayPal integration testing.

| Document | Contents |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) & [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md) | One-page module map, Drizzle/MySQL consolidation, and Chinese deep architecture |
| [docs/adr/ADR-0001-offline-sale-is-a-fact.md](docs/adr/ADR-0001-offline-sale-is-a-fact.md) | Why offline POS sales replay as facts with reconciliation tasks |
| [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) | Implementation guide, experimental modules, and deployment targets |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Self-hosted PM2 + nginx zero-downtime `releases/<buildId>` symlink deployment & cron jobs (Chinese) |
| [CHANGELOG.md](CHANGELOG.md) & [PROJECT-HISTORY.md](PROJECT-HISTORY.md) | Auth/payment hardening history and project lineage |

Next.js 16 · React 19 · TypeScript · Tailwind CSS 4 · Drizzle ORM · MySQL 8 · Stripe · PayPal · Vitest · Playwright · MIT License ([LICENSE](LICENSE))
