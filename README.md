<p align="center">
  <img src="docs/screenshots/hero-banner.png" alt="CC记账 V1.0 界面总览" width="100%" />
</p>

<h1 align="center">CC记账 · cc-ledger</h1>

<p align="center">
  <strong>把每一笔钱记清楚，把每一个决定算明白。</strong><br/>
  面向个人、家庭与小团队的 Docker 化多人协作记账系统。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-V1.0.0-1f6f5c?style=flat-square" alt="Version V1.0.0" />
  <img src="https://img.shields.io/badge/Node.js-22-3c873a?style=flat-square" alt="Node.js 22" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square" alt="TypeScript 5" />
  <img src="https://img.shields.io/badge/Docker-ready-2496ed?style=flat-square" alt="Docker" />
  <img src="https://img.shields.io/badge/PWA-offline--ready-5b5bd6?style=flat-square" alt="PWA" />
</p>

---

## 为什么是 CC记账

市面上的记账工具，大多在「记一笔」之后就走到了尽头：账越记越多，却看不清钱去了哪里，也管不住下个月的花销。

**CC记账 V1.0** 把「记一笔」做成一条完整的闭环：

- **记得快** — 三级分类菜单、模板一键带入、连续记账、键盘快捷键，桌面与手机都顺手。
- **算得准** — 六种记录类型 + 整数「分」金额引擎，手续费、折扣、转账、应收应付、余额调整全部有明确规则。
- **看得清** — 趋势、构成、排行、账户消费、净资产曲线与可导出的分类报表，一张图讲清楚。
- **管得住** — 预算五阶段闭环（编制 → 执行 → 预警 → 调整 → 复盘），让预算真正约束支出。
- **对得平** — 账户对账、对账历史、归因与调节项，账实是否相符有据可查。
- **可协作** — 多账本、成员邀请、三级角色权限、操作审计，家庭与小组共用也安心。

---

## 功能亮点

| 模块 | 能做什么 |
|---|---|
| **概览** | 净资产、本月支出 / 收入 / 结余、账户分组余额、对账状态、债权债务一眼掌握 |
| **账单** | 多条件筛选与联动（类型 ↔ 分类 ↔ 附加项）、搜索、按日分组、单笔详情、附件、批量操作、CSV 导出、4 秒撤销 |
| **记一笔** | 支出 / 收入 / 转账 / 应收 / 应付 / 余额调整；实时金额预览；三级分类；模板与快捷入口；保存并继续 |
| **账户与对账** | 12 种账户类型、分组管理、期初余额、归档与恢复、账户互转；对账调解、对账历史、账实归零反馈 |
| **往来** | 借出与欠款独立视图、结清 / 核销、未结清与已结清筛选 |
| **分类与标签** | 支出 / 收入 / 转账分类树、自动分类规则、标签排序与筛选 |
| **模板** | 常用记账模板一键预填，支持从已有账单创建与排序 |
| **周期账单** | 日 / 周 / 月 / 年频率、月末容错、暂停 / 恢复 / 跳过 / 立即生成、生成记录 |
| **分期账单** | 一次支出 + 多期还款排期、手续费两种模式、本金拆分消尾差、提前结清与取消 |
| **预算** | 五阶段闭环；全账本 / 账户 / 成员 / 标签范围预算；预警分级、预留与释放、追加削减、结转、差异分析与复盘 |
| **统计** | 多周期筛选、趋势、周期对比、支出构成、分类排行、工作日 / 成员 / 账户 / 净资产多维分析、报表与钻取 |
| **数据与协作** | CSV / 账单导入（支付宝、微信、银行及本系统导出文件）、回收站 30 天保留、成员邀请与角色、操作日志、多账本切换 |
| **体验与安全** | 浅色 / 深色 / 跟随系统、PWA 可安装与离线外壳、移动端底部导航；argon2id、JWT 轮换、限流、账本级数据隔离、自动备份 |

---

## 界面预览

<p align="center">
  <img src="docs/screenshots/desktop-overview.png" alt="桌面端概览：净资产、本月收支与账户" width="100%" />
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/desktop-transactions.png" alt="账单列表与筛选联动" /></td>
    <td width="50%"><img src="docs/screenshots/desktop-budget.png" alt="预算五阶段闭环" /></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/desktop-stats.png" alt="统计分析：趋势与支出构成" /></td>
    <td><img src="docs/screenshots/desktop-compose.png" alt="记一笔：三级分类与实时金额" /></td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/mobile-overview.png" alt="手机端首页" width="30%" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/mobile-transactions.png" alt="手机端账单" width="30%" />
  &nbsp;&nbsp;
  <img src="docs/screenshots/dark-overview.png" alt="深色主题概览" width="30%" />
</p>

---

## 适用场景

- **个人日常记账**：工资、房租、餐饮、通勤，快速记录并看清每月钱花在哪。
- **家庭共同账本**：夫妻或家庭成员共同记账，各自记的账自动汇总，责任清晰。
- **小团队 / 工作室**：多人协作、角色分级、操作留痕，适合小规模经营收支管理。
- **有预算目标的你**：想管住月度开销、控制某类消费，用五阶段预算闭环持续复盘。
- **常与「借出 / 欠款」打交道的人**：应收应付单独记账、结清核销，往来一目了然。
- **重视数据自主的人**：数据完全落在自己的服务器上，SQLite 单文件 + 附件目录，随时备份迁移。

> 不替代专业会计软件：V1.0 面向个人与团队的日常收支、预算、往来管理，不含复式记账、税务申报与证券投资组合估值。

---

## 快速开始

### 方式一：Docker 镜像（推荐）

```bash
# 1. 准备配置
cp .env.docker.example .env
#    编辑 .env：填写 JWT_SECRET 与 PUBLIC_BASE_URL

# 2. 拉取镜像并启动
docker compose pull
docker compose up -d

# 3. 打开浏览器
#    http://<服务器IP>:3000
```

镜像来源：`ghcr.io/shayi/cc-ledger:latest`（固定版本用 `:v1.0.0`）。完整参数、数据卷权限、反代与备份恢复见 [docs/04-部署运维.md](docs/04-部署运维.md)。

> 如果所用容器管理面板不支持 `.env` 插值，可直接使用根目录的 [`docker-compose.simple.yml`](docker-compose.simple.yml)，改好 `JWT_SECRET` 与 `PUBLIC_BASE_URL` 两处即可部署。

### 方式二：本地开发

```bash
npm install
cp .env.example .env          # 填入 JWT_SECRET
npm run db:migrate
npm run dev                   # http://localhost:3000
```

- 首次进入登录页，点击「创建账号」即可开始；新用户会自动获得一个预置好分类与虚拟账户的默认账本。
- 健康检查：`GET /healthz`，返回版本、迁移数、WAL 状态与调度信息。

### 常用命令

| 命令 | 说明 |
|---|---|
| `npm run dev` | 开发模式（tsx watch） |
| `npm run build` / `npm start` | 编译 TypeScript / 生产启动 |
| `npm run db:migrate` | 执行数据库迁移 |
| `npm run typecheck` | 类型检查 |
| `npm test` | 单元与集成测试（Vitest） |
| `npm run verify` | 完整验证链：静态闸门 + 测试 + 冒烟 |

---

## 技术栈

`Node.js 22` · `TypeScript 5` · `Fastify 5` · `Drizzle ORM` · `better-sqlite3 (SQLite WAL)` · `Zod` · `node-cron` · `原生 ES Module 前端` · `PWA`

- **零构建前端**：`public/` 原生 ES Module，部署即用，不依赖前端打包链。
- **单文件数据库**：SQLite + WAL，金额全部以整数「分」存储，事务保证账务一致。
- **容器友好**：多阶段构建、非 root 运行、健康检查、优雅退出、每日自动备份与磁盘余量检查。

---

## 文档

| 文档 | 内容 |
|---|---|
| [docs/01-产品概述.md](docs/01-产品概述.md) | 产品定位、目标用户、适用场景与边界 |
| [docs/02-功能亮点.md](docs/02-功能亮点.md) | 全模块能力与关键业务规则 |
| [docs/03-使用说明.md](docs/03-使用说明.md) | 从注册到预算、统计、对账、协作的完整上手路径 |
| [docs/04-部署运维.md](docs/04-部署运维.md) | Docker 部署、环境变量、备份恢复、升级与监控 |
| [docs/05-架构与安全.md](docs/05-架构与安全.md) | 架构设计、数据模型、安全机制与开发约定 |
| [docs/06-展示与文案.md](docs/06-展示与文案.md) | 截图规范、展示文案与发布物料清单 |
| [docs/07-V1.0-发布说明.md](docs/07-V1.0-发布说明.md) | V1.0 正式发行说明 |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更记录 |

---

## 版本

当前版本：**V1.0.0**（首个正式发行版，2026-12-20）。完整发布说明见 [docs/07-V1.0-发布说明.md](docs/07-V1.0-发布说明.md)。

<p align="center"><sub>CC记账 · 认真对待每一笔记录</sub></p>
