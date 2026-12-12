# TradingWEB

[![verification](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/TradingWEB/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8-4479A1?logo=mysql&logoColor=white)
![i18n](https://img.shields.io/badge/i18n-EN%20%C2%B7%20%E4%B8%AD%E6%96%87%20%C2%B7%20PT-555)

[English](README.md) | [简体中文](README.zh-CN.md)

**线上商城与运营后台：网页订单、门店 POS 收银和 Shopify 导入都走同一套订单与库存规则。**

- **一个权威，四个入口。** 商城、后台、[POS 应用](https://github.com/Jasonatafricanow/TradingWEB-POS)和 [Shopify 迁移工具](https://github.com/Jasonatafricanow/ShopifyDataBridge)都通过同一层服务端业务逻辑写入。
- **金额和库存走事务。** 金额用整数最小货币单位，分配库存时锁行；支付完成、扣库存、核销优惠券、写订单时间线在同一事务内完成。
- **重试靠契约保证安全。** POS 订单带 `client_ref` 幂等键，导入走幂等接收端，重试只会重复意图，不会多出一张订单。

<p align="center">
  <img src="docs/images/demo-storefront.jpg" width="49%" alt="商城商品列表（演示模式）">
  <img src="docs/images/demo-admin.jpg" width="49%" alt="后台数据概览（演示模式）">
</p>
<p align="center"><sub>内置演示模式下的商城与后台（不设 <code>DB_HOST</code> 直接 <code>pnpm dev</code>）：示例商品和虚构订单只在内存中，没有真实店铺数据。</sub></p>

```bash
pnpm install --frozen-lockfile
pnpm dev          # 不设 DB_HOST 即进入内置演示模式，访问 http://localhost:5000
```

## 架构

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

`src/app/api/` 下的 API 路由只做 HTTP 解析、权限校验和调用 `src/services/`，业务逻辑不会打包进浏览器。早期版本基于 Supabase/PostgreSQL，后来统一到 MySQL + Drizzle，模块依赖、接口约定和已踩坑点见 [ARCHITECTURE.md](ARCHITECTURE.md)（英文一页版），中文详版见 [docs/ARCHITECTURE.zh-CN.md](docs/ARCHITECTURE.zh-CN.md)。

## 功能

**商城**：实物商品、数字商品和咨询服务；商品规格与评价；购物车和 Stripe、PayPal 结账；会员账户、地址和订单记录；多币种展示；英文、中文、葡萄牙文界面。

**后台**：销售、流量和每日简报看板；订单、退款、支付方式和弃单；商品、分类、商品类型和推荐；客户、会员、钱包、优惠券、促销和分销；门店、仓库、供应商、采购单、库存和发货；媒体、邮件模板、重定向、员工角色权限和审计日志。

**对接**：给 TradingWEB-POS 用的 POS 接口（商品目录、结账、班次、退款、换货、采购单、店长审批）；给 ShopifyDataBridge 用的导入接收端，带会话对账。

## 值得看的实现

- 金额按整数最小货币单位计算，分配库存时锁定相关行。
- 支付完成、扣库存、核销优惠券、写订单时间线在同一事务内完成。
- POS 重试和数据迁移都通过服务端契约写入。
- POS 断网时卖出的单，即使期间库存被卖光也照常入账；差额变成一条给店长的待办，而不是被拒掉的订单（[ADR-0001](docs/adr/ADR-0001-offline-sale-is-a-fact.md)，英文）。

详见[实现说明](docs/IMPLEMENTATION.md)、[源码与测试](src)、[变更记录](CHANGELOG.md)及[项目沿革](PROJECT-HISTORY.md)（英文）。鉴权和支付修复的历史放在变更记录中。

## 技术栈

Next.js 16（App Router）· React 19 · TypeScript · Tailwind CSS 4 · Drizzle ORM · MySQL 8 · 自建 JWT 鉴权（PBKDF2 密码哈希）· Stripe · PayPal · Vitest · Playwright

## 运行与验证

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # 填 DB_* 连接 MySQL；DB_HOST 留空则为演示模式
pnpm dev
pnpm validate
pnpm test
pnpm test:e2e
```

数据库和支付配置请按仓库部署说明设置。本地模拟运行不能替代支付集成测试。非演示模式的密码重置需要明确设置 `NEXT_PUBLIC_SITE_URL`。

## 部署

文档里的生产方案是自托管 Node.js 进程，用 PM2 管理、nginx 反代：本地构建，每次发布放进独立的 `releases/<buildId>` 目录，用 `current` 软链切换版本，不停机。数据库迁移、定时任务（线下订单过期、每日简报、邮件发件箱、分销佣金入账）和 nginx 限流见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 当前证据与待办

已有单元测试、后台列表浏览器测试和数据库迁移检查。完整的下单到支付端到端测试和公开在线演示仍待交付。上方截图来自本地演示模式（未配置数据库且非 production），商品目录和订单都是内存里的示例数据。部署方式和实验性业务模块见[实现说明](docs/IMPLEMENTATION.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。
