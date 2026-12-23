# ARPS制作进行中 · ARPS In Production

带游戏感的制作组任务板：管理员开项目 → 项目按组（动画 / 视频）套流程模板，拆成「卡 × 环节」的任务格 →
成员报到某个环节，系统自动配一张任务单 → 交上来（链接 + 规范文件名 + 版本号）→ 审核员通过 / 退回 /
自修后通过 → 通过的格子点亮、下游解锁 → 每一步按必要劳动时间记活力点，人有等级和成长。
项目做到一半时，可以按命名规范把已经交了的文件读进来，先自动查、再看图复查（交付物盘点）。

A local-first task board for animation / video production guilds: a *cut × stage* grid, automatic task cards,
review, points by necessary labour time, and an image-first deliverables audit. Chinese / English UI.

> **main 分支就是核心设计逻辑的正本**（The `main` branch is the canonical source of the core design logic）。
> 给 AI 和新加入的人：先读 [`AGENTS.md`](AGENTS.md) → [`docs/LOGIC.md`](docs/LOGIC.md)（核心设计逻辑）→ [`DESIGN.md`](DESIGN.md)（视觉系统）→
> [`src/domain/README.md`](src/domain/README.md)（数据层）→ 需要细节时查 [`docs/SPEC.md`](docs/SPEC.md)（代码里的「SPEC §N」）。

## 下载桌面版 · Download (Windows)

到 GitHub 的 **Releases** 下载 `ARPS制作进行中_x.y.z_x64-setup.exe`，双击安装。第一次打开 Windows 会提示一次「已保护你的电脑」：点「更多信息」→「仍要运行」。
Download `ARPS制作进行中_x.y.z_x64-setup.exe` from **Releases** and double-click it. The first time, Windows warns once: click "More info" → "Run anyway".

- [安装和第一次打开 · Install and first launch](docs/guide/安装和第一次打开.md)
- [怎么用 · How to use](docs/guide/怎么用.md)
- [常见问题 · FAQ](docs/guide/常见问题.md)
- [更新记录 · Changelog](CHANGELOG.md)

许可证 · License：[GPL-3.0](LICENSE)。第三方 · Third party：[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 怎么跑

```bash
pnpm install
pnpm dev            # http://localhost:5173 （hash 路由：#/hall、#/project/<id> …）
pnpm typecheck
pnpm test           # 数据层 + 存储 + 同步 + 口令 + 服务器（Vitest）
pnpm build          # → dist/：静态站，Vercel 直接托管；带 manifest.webmanifest + service worker（断网能开）
pnpm build:single   # → dist-single/index.html：一个文件，JS / CSS 全部内联，用来发预览
pnpm build:desktop  # → dist-desktop/：桌面版的网页部分（没有 service worker）
pnpm tauri dev      # 桌面版开发（要装 Rust）；pnpm tauri build 在 Windows 上打安装包（SPEC §21）
pnpm preview        # 在 4173 端口看 dist
pnpm smoke          # Playwright 冒烟 + 端到端（先 pnpm build；单文件那项要先 pnpm build:single）；人工核对那项顺手截图到 artifacts/hitl/
pnpm shots          # 主要页面的截图 → artifacts/shots/（不进仓库）
pnpm server:build   # → dist-server/：服务器（esbuild 打包，SPEC §19）
pnpm server:dev     # 本机开发用的服务器 http://localhost:8787（先 pnpm build）
pnpm server:e2e     # 服务器端到端：H5 375 · 电脑端 · 离线 · 冲突 · English · 空闲内存（先 pnpm build && pnpm server:build）
```

示范制作组从 v1.4 起不用口令，冒烟不再需要口令环境变量（设了 `ARPS_PASS_ADMIN` / `ARPS_PASS_MEMBER` 也照样能用）。
机器上已经装好 Chromium 时不用 `playwright install`；找不到浏览器可以设 `SMOKE_CHROMIUM_PATH`。

## 账号

示范制作组预建两个账号：`admin`（制作组管理员 = 编的「白鹭」）和 `member01`（成员 01 = 编的「木星」，中割）。从 v1.4 起示范制作组**不用口令**，点账号就进（SPEC §21）；自己建的制作组照旧要口令。
仓库里只有 `src/data/accounts.public.json` 的 salt 和 `sha256(salt + ":" + 口令)`，口令原文不在任何文件里。
这是这台设备上的**软锁**（同一台设备上换人要输口令），不是联网登录：数据在浏览器里，懂技术的人能绕过。
管理员在「管理 → 成员和账号」里改自己的口令、给新成员建账号、重置别人的口令（同样只存哈希）。

## 结构

| 目录 | 内容 |
|---|---|
| `src/domain/` | 数据层：表（`model.ts`）· 流程模板（`templates.ts`，纯数据）· 命令（`commands/*`）· 查询（`queries.ts`）· 连线推进（`flow.ts`）· 计分和等级（`rules.ts`）· 文件名规范（`naming.ts`）· 时钟 / 排序 / id / apply / dispatch / replay / 完整性（骨架）。说明见 `src/domain/README.md` |
| `src/data/` | 示范制作组（`demo.ts`：从空世界一步一步跑命令建出来；项目真、人员编）· 示范盘点和占位缩略图 · 两个账号的 salt + 哈希 |
| `src/lib/` | store（打开制作组、登录、存、导出导入、超时收回）· 存储（`arps:` 键、信封升级）· 桥接（`link/`，桌面版连服务器）· 口令（WebCrypto + 纯 JS 备用）· hash 路由 · `sync/`（SyncAdapter：本机 + HTTP） |
| `src/pages/` | P1 进门 · 登录 · P2 大厅 · P3 报到 · P4 项目 · P5 项目页（环节路线 · 交付物墙 · 排期 · 资料库 · 动态 · 档案 · 盘点）· 环节页 · 开局向导 · P6 卡详情 · P7 审核台 · P8 管理 · P9 成员 · P10 备份 |
| `src/components/` | `ui/`（基础组件）、`storage/`（本机存储和备份）· `app/`（任务单黑卡、关卡地图、网格、时间线、外壳…） |
| `src/lib/audit/` | 盘点用的读取器：.clip（尾部 SQLite 块里的预览图）· 只读 SQLite · zip 目录 · psd 缩略图 |
| `docs/` | `LOGIC.md` 核心设计逻辑 · `SPEC.md` 完整规格 |
| `DESIGN.md` · `design-system/` | 视觉系统：原则、变量、状态、组件；导出的 `tokens.json` · `tokens.wxss`（小程序）· 图标 SVG；组件陈列页（`pnpm gallery`） |
| `src/i18n/` | 中文 / English 词典（`zh.ts` · `en.ts` · `ns/*`）、`useI18n()`、「中 / EN」切换（§16） |
| `server/` | 服务器（SPEC §19）：`node:sqlite` + `node:http`，不用框架；命令和重放直接用 `src/domain`。`app.ts`（接口）· `guilds.ts`（日志 + 快照 · 一个制作组一次一条）· `auth.ts`（邀请码 · 会话 · 深链）· `passwords.ts`（密码）· `cli.ts`（init / import / account / invite / backup）· `bot/qq/`（QQ 机器人）· `__tests__/` |
| `src/lib/server/` · `src/h5/` | 服务器模式的客户端（同步：乐观执行 + 待上传队列，IndexedDB）· 手机 H5（`h5.html`：我的任务 · 交一版 · 收到的意见） |
| `deploy/` | 部署的例子（Caddy · nginx · systemd · 备份 · `ssh-deploy.sh`）和「部署（服务器待定）」说明 |
| `tests/server/` | Playwright：服务器端到端（`playwright.server.config.ts`） |
| `tests/smoke/` | Playwright：每页打开 0 报错（三套设置）· 端到端主流程 · 断网 · 单文件 · English 每页扫汉字 · 设计稿里的 7 处界面（`ports.spec.ts`）· 交付物盘点（`audit.spec.ts`）· 人工核对（`hitl.spec.ts`：两个浏览器环境当两个检查员，假时钟定在 2026-W45；截图到 `artifacts/hitl/`） |

## 新依赖

| 依赖 | 为什么 |
|---|---|
| `vite`、`@vitejs/plugin-react` | 要静态、能装到桌面 / 手机、能打成一个 HTML |
| `vite-plugin-singlefile` | `pnpm build:single` 把 JS 和 CSS 内联进一个 `index.html`，用来发预览（没有服务器、没有别的文件也能打开） |

| `xlsx`（SheetJS CE **0.20.3**，`vendor/xlsx-0.20.3.tgz`） | 表格预览 / 检查（§15.2）和导出汇报（§15.3）。理由见下 |
| `esbuild` 0.21.5（开发依赖） | 把 `server/` 和它用到的 `src/domain` 打成 `dist-server/main.js` · `cli.js`（`pnpm server:build`）：服务器上不用装 `node_modules`、不用 TypeScript 运行时，传两个文件就能跑。vite 自己就带 esbuild，版本和它对齐，没多下载别的。服务器本身**没有**运行时依赖：数据库用 Node 22 自带的 `node:sqlite`，HTTP 用 `node:http` |


### 表格库为什么选 SheetJS CE 0.20.3

- 维护中（官方在 cdn.sheetjs.com 发版，0.20.3 是现在的最新版），一个库就能在浏览器里**读** .xlsx / .xls / .csv（公式和算好的值、合并单元格、列宽都读得出来）、**写** .xlsx。ExcelJS 读不了 .xls；read-excel-file / write-excel-file 读不出公式和合并。
- **不用 npm 上的 `xlsx@0.18.5`**：它有已知漏洞（CVE-2023-30533 原型污染、CVE-2024-22363 ReDoS），SheetJS 之后不再往 npm 发版。0.20.3 已修。
- 不从 CDN 加载：官方 tarball 放在 `vendor/xlsx-0.20.3.tgz`（sha256 `8dc73fc3…b99fe8`），`pnpm install` 从本地装，打进程序。
- 普通构建里按需加载：打开表格或导出汇报时才下载 `assets/xlsx-*.js`（约 500 KB，gzip 约 163 KB）；单文件版里内联，**单文件版因此大了约 500 KB（gzip 约 163 KB）**。
- 社区版写文件时不写单元格样式：导出汇报的颜色（计划 / 实际 / 超出）和冻结表头由 `src/lib/sheets/write.ts` 在写好的 .xlsx（zip）里补进 `styles.xml` 和各表的 xml，用的是同一个库自带的 zip（`XLSX.CFB`）。

## 中文 / English（§16）

- 界面文字都在词典里：`src/i18n/zh.ts` 和 `src/i18n/en.ts`，按页面分到 `src/i18n/ns/*.ts`（每个文件导出 `zh` 和 `en`，英文那份的类型是 `Shape<typeof zh>`，少一个键就编译不过）；`src/i18n/i18n.test.ts` 再查一遍两边的键和占位符一样。
- 第一次打开按浏览器语言（`zh*` → 中文，别的 → English）；右上角 / 侧栏底部「中 / EN」切换，记在这台设备（`arps:lang`）也记在账号上（`account.set_lang`）。
- 数据层不拼句子：命令被拒返回 `code + key + params`（`src/domain/errors.ts`），时间线和提示是 `Phrase`（`src/domain/text.ts`），界面按语言拼。流程模板的环节名和位置名有两种说法；管理员自己起的名字、成员写的内容不翻，界面里包在 `<U>` / `data-uc` 里。
- 日期、数字、复数按语言（`10月23日 周五` / `Fri, Oct 23`，`1 task` / `2 tasks`）；导出汇报的表头和文件名跟着界面语言。
- 冒烟 `tests/smoke/i18n.spec.ts`：English 下每一页扫可见文字，除了 `data-uc` 和「中」按钮以外不能有汉字；切换刷新保持；被拒的原因两种语言都对；375 宽不横着滚。

## 服务器（SPEC §19）

一台自建服务器做唯一正本；电脑端、手机 H5、QQ 机器人都是同一套命令的客户端。断网能用，联网同步。

- **一个进程、一个端口**：`node dist-server/main.js`（Node ≥ 22.13）。页面也由它出：手机 H5 在 `/`，电脑端在 `/app/`；接口 `/api`，机器人回调 `/bot/qq`，深链 `/t/…`。配置全走环境变量，见 `.env.example`（只有占位）。
- **正式和测试都要 HTTPS**：Node 自己用证书开（`TLS_CERT_FILE` / `TLS_KEY_FILE`，续期后自己重新读）、或者放在 HTTPS 反向代理后面（`TRUST_PROXY=1`）。对外的 `http://` 不启动；只有本机开发 / SSH 隧道能用 `http://localhost`。
- **数据**：一个 SQLite 文件（`DATA_DIR/arps.sqlite`，WAL）存日志、快照、邀请码（只存哈希）、会话、平台绑定；缩略图在 `DATA_DIR/files/`，画稿原文件在 `DATA_DIR/artwork/`（SPEC §31.4）。启动时从最近的快照 + 之后的日志重建。
- **登录**：账号是昵称（和 QQ 名一样），第一个密码是管理员发的邀请码（7 天内要登录一次），进来以后自己换（SPEC §19.10）→ 浏览器拿到 HttpOnly 会话。第一个管理员用 `cli init`，或者空服务器上配一次性的 `SETUP_TOKEN`。能「退出所有设备」；管理员能重置一个人的登录、停用成员（手上的任务回到可接）。
- **电脑端**：从 `/app/` 打开就是服务器模式（本机模式不变）：命令先在本地跑、进待上传队列，交给服务器重跑；被拒的撤回、在顶上的同步状态条里说原因。管理页多「邀请成员」「QQ 群」。
- **手机 H5**：绑定 · 我的任务 · 交一版（.clip / 图片在手机上读出预览图，预览图先传，勾了就接着传原文件）· 收到的意见。不靠 service worker 也能离线排队。
- **QQ 机器人**：群里 @ 或单聊：我的 · 待审 · 进度 · 绑定 · 帮助；Ed25519 验签（出处写在 `server/bot/qq/signature.ts`）；主动推送默认关。
- **命令行**：`node dist-server/cli.js init | import <备份.json> | invite --member <昵称> | invite --role member | backup <目录> | list`。
- **部署**：服务器还没定，见 [`deploy/部署（服务器待定）.md`](deploy/部署（服务器待定）.md)；`deploy/` 里都是例子。

```bash
pnpm build && pnpm server:build
DATA_DIR=./data-dev node dist-server/cli.js import <导出的备份.json>     # 或 init --name … --admin …
DATA_DIR=./data-dev node dist-server/cli.js invite --member <昵称>
pnpm server:dev                                                          # http://localhost:8787/app/ · http://localhost:8787/
```

## 网页 + 本地

- 本地：整站静态，数据存在浏览器（每个制作组一个键 `arps:w:<id>`，格式 `arps-guild-world` v1）。装到主屏幕以后断网能开。
- 网页：同一份 `dist/` 部署到 Vercel（`vercel.json`）是本机模式（数据在各自的浏览器里）。要多人共用一份数据，用上面的服务器：
  `src/lib/sync` 的 `HttpSyncAdapter` 说的就是服务器的接口（`POST /api/commands` · `GET /api/journal?after=N`）。

---

<sub><sup>designed with AI, including Claude Opus 5.5 — for art's future.</sup></sub>
