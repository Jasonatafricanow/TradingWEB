# TradingWEB

[![verification](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-EN%20%C2%B7%20%E4%B8%AD%E6%96%87%20%C2%B7%20PT-555)

[English](README.md) | [简体中文](README.zh-CN.md) | [llms.txt](llms.txt)

**统一的线上商城、运营后台与事务级电商权威核心：网页下单、门店断网 POS 收银和 Shopify 导入，全部走同一套订单与库存规则。**

<p align="center">
  <img src="docs/images/tradingweb-demo.gif" width="880" alt="TradingWEB 实机演示：商城商品目录、管理后台数据概览、快捷操作与订单管理">
</p>
<p align="center"><sub>内置演示模式实机录屏（不设 <code>DB_HOST</code> 直接 <code>pnpm dev</code>）：商城目录、后台看板、快捷操作与订单列表——全内存虚构示例数据，零真实店铺信息。</sub></p>

---

## 解决什么痛点

| 割裂式电商与收银系统的常见痛点 | TradingWEB 的工程解法 |
| :--- | :--- |
| **商城、POS 与迁移脚本各自改库导致库存对不上** | **一个权威，四个入口。** 商城、后台、[TradingWEB-POS](https://github.com/Jasonatafricanow/TradingWEB-POS) 与 [ShopifyDataBridge](https://github.com/Jasonatafricanow/ShopifyDataBridge) 统一走 `src/app/api/` → `src/services/`。 |
| **浮点金额误差与并发抢购导致超卖** | **整数最小货币单位 + 行锁事务。** 支付完成、扣库存、核销优惠券与订单时间线在同一个 MySQL 8 事务内原子提交。 |
| **门店断网重传生成重复单或丢单** | **幂等重试 + 离线成交事实回放。** POS 携带 `client_ref` 幂等键；断网售出的单即便期间售罄也照常入账，并生成店长补货核对任务而不拒单（[ADR-0001](docs/adr/ADR-0001-offline-sale-is-a-fact.md)）。 |
| **迁移工具直连数据库写坏线上表** | **接收端主权导入。** `ShopifyDataBridge` 只提交标准信封，由 TradingWEB 幂等接收端基于 `external_source_mappings` 校验并落库。 |

---

## 30 秒本地体验（免配置数据库）

```bash
pnpm install --frozen-lockfile
pnpm dev          # 不设 DB_HOST 即进入内置演示模式，访问 http://localhost:5000
```

接入 MySQL 8 与运行校验套件：

```bash
cp .env.example .env.local   # 填写 DB_* 连接 MySQL；非演示模式需配置 NEXT_PUBLIC_SITE_URL
pnpm validate
pnpm test
pnpm test:e2e
```

---

## 架构与核心能力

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

- **前台商城**：实物、数字商品与咨询服务；多规格与评价；Stripe / PayPal 结账；会员账户与历史订单；多币种展示；英文 / 中文 / 葡萄牙文三语界面。
- **运营后台**：销售、流量与每日简报看板；订单、退款、弃单、钱包、优惠券、促销与分销；多门店/仓库、供应商、采购单、库存与物流；RBAC 角色权限与审计日志。
- **生态对接**：面向 TradingWEB-POS 的全套门店收银/班次/退换货/店长审批接口，以及面向 ShopifyDataBridge 的会话对账导入接收端。

<details>
<summary><strong>高清静态预览（商城前台 &amp; 管理后台）</strong></summary>
<p align="center">
  <img src="docs/images/demo-storefront.jpg" width="49%" alt="商城商品列表（演示模式）">
  <img src="docs/images/demo-admin.jpg" width="49%" alt="后台数据概览（演示模式）">
</p>
</details>

---

## 当前边界与延伸文档

仓库包含单元测试、后台列表浏览器测试与数据库迁移校验；完整的下单到支付端到端测试及公开在线演示仍待交付。内置演示模式不能替代真实 Stripe/PayPal 支付联调。

| 文档 | 内容 |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) & [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md) | 英文一页版模块图与中文完整架构说明 |
| [docs/adr/ADR-0001-offline-sale-is-a-fact.md](docs/adr/ADR-0001-offline-sale-is-a-fact.md) | 为什么离线 POS 订单作为事实回放而非拒单 |
| [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) | 实现指南、实验模块与部署目标 |
| [DEPLOYMENT.md](DEPLOYMENT.md) | PM2 + nginx 零停机 `releases/<buildId>` 软链发布、定时任务与限流配置 |
| [CHANGELOG.md](CHANGELOG.md) & [PROJECT-HISTORY.md](PROJECT-HISTORY.md) | 鉴权/支付加固历史与项目演进脉络 |

Next.js 16 · React 19 · TypeScript · Tailwind CSS 4 · Drizzle ORM · MySQL 8 · Stripe · PayPal · Vitest · Playwright · MIT 许可（[LICENSE](LICENSE)）
