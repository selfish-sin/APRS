# DESIGN.md · ARPS 视觉系统

> **English summary.** This is the visual system of ARPS. Every visual direction — the desktop web app, the mobile H5, QQ / Feishu cards, the WeChat mini program, design files and decks — follows it. The game feel comes from **structure**, never from decoration. Tokens live in `src/styles/tokens.css` (exported to `design-system/tokens.json` and `design-system/tokens.wxss`), icons in `design-system/icons/`, and the real components in `src/components/`; `pnpm gallery` builds a page showing every component. Before trying a new direction, run the checklist in §12.

这份是 ARPS 的**视觉系统**：长什么样、为什么这样、怎么用。产品和数据的核心设计逻辑在 [`docs/LOGIC.md`](docs/LOGIC.md)。

**所有方向的尝试都照这份做**：网页电脑端、手机 H5、QQ / 飞书里的卡片、微信小程序、设计稿、演示稿。想试一个新方向（新主题、新页面、新平台），先过一遍 §12 的检查清单。

| 东西 | 正本在哪 |
|---|---|
| 设计变量（颜色 · 字号 · 间距 · 圆角 · 动效） | `src/styles/tokens.css`（导出：`design-system/tokens.json` · `design-system/tokens.wxss`，跑 `pnpm design:build` 生成，CI 会查有没有对上） |
| 文字样式 | `src/styles/typography.css` · 字体 `src/styles/fonts.css` |
| 图标 | `src/components/ui/icons`（导出：`design-system/icons/*.svg`） |
| 组件 | `src/components/ui`（基础）· `src/components/app`（任务单、路线等）· `src/components/audit`（盘点和交付物墙） |
| 组件陈列页 | `design-system/gallery/`，`pnpm gallery` 生成一个 HTML，所有组件和状态都在上面 |

---

## 1. 原则

1. **游戏感从结构来，不从装饰来。** 任务单像任务卡（黑卡、大号倒计时、奖励数字），报到像选职业，环节路线像关卡，成长用经验条和等级数字。
   **不用**：循环动画、发光、渐变、撒花、贴纸、拟物材质（木纹、羊皮纸、金属描边、蜡封）、装饰性纹理和图案。
2. **一屏只有一件「现在这件事」用黑卡**，最多 1–2 张。黑色 = 现在、主操作。
3. **靠底色分层，不靠阴影和描边。** 暖沙画布 → 白卡（无边框、大圆角）→ 浅灰块。
4. **状态 = 字 + 颜色 + 图形，三样一起。** 不只靠颜色表达任何意思（色弱、黑白打印、小屏都要看得懂）。
5. **可点的都是胶囊。** 一块区域只有一个主操作。
6. **内容先于装饰。** 用户写的东西（项目名、昵称、意见、文件名）原样显示，不翻译。看项目以图为主：真实缩略图优先；没有图就写「没有图」，不借别的图；示范一律用代码画的占位图，不用真实作品。

## 2. 颜色

只用变量，不在组件里写死色值。新颜色先加进 `tokens.css`，并写清楚它是干什么的。

| 角色 | 变量 | 值 | 用在哪 |
|---|---|---|---|
| 画布 | `--color-canvas` · `--color-canvas-khaki` | `#f4f0e8` · `#e7dcc6` | 页面底色（暖沙）· 少量分区底 |
| 表面 | `--color-surface` · `--color-surface-muted` | `#ffffff` · `#ece7de` | 卡片 · 卡片里的块、锁住的状态 |
| 反色 | `--color-surface-inverse` · `-hover` | `#0d0d0d` · `#2e2e2e` | 黑卡（现在这件事）· 主按钮 |
| 主操作 | `--color-accent-sage` · `-strong` · `-hover` | `#8fa38a` · `#5f7359` · `#50624b` | 鼠尾草绿胶囊：一块区域里那一个最该点的按钮 |
| 点缀 | `--color-accent-sky / mint / peach / lilac / yellow / pink / sand / sky-card` | 浅色 | 计数卡、标签底色；不表示状态 |
| 色调（标签） | `--color-tone-sky / mint / peach / lilac / stone`（`-bg` / `-fg` 成对） | 浅底深字 | 平台小标、分类标签、可接 / 已接 的字色 |
| 头像 | `--avatar-peach / lilac / sand / sage / slate` | 浅色 | 只给人用 |
| 文字 | `--color-text-primary / secondary / disabled / label / nav / on-inverse / on-inverse-secondary` | `#0d0d0d` 起 | 正文 · 次要 · 不可用 · 小标签 · 导航 · 黑卡上的字 |
| 描边 · 焦点 | `--color-border-subtle / strong / on-inverse` · `--color-focus` | 半透明黑 · `#1f6feb` | 只在必须时用；键盘焦点一定要看得见 |
| 状态 | `--color-status-success / warning / danger / info`（各带 `-bg`） | 绿 · 琥珀 · 红 · 蓝 | **只表示状态**（见 §7） |
| 流程图 | `--color-workflow-edge / edge-active / grid` | 半透明黑 | 路线、网格的连线和格线 |

### 两套配色（v2.0，SPEC §31.5）

界面只有一套。颜色有两套，二选一，不混用：上表是「ARPS」；默认的「淡色」在 `src/styles/look-light.css`，浅灰白画布、白卡、深橙主按钮、浅橙任务单。

- 淡色只重写颜色变量。圆角、间距、字号、布局、图标、图形都不许跟着配色变。
- 新颜色先加进 `tokens.css`，再在 `look-light.css` 给一个淡色的值；正文和按钮上的字对比度至少 4.5。
- 淡色里「黑卡」是浅橙卡：只在 `.quest` 里换反色变量，卡里开的对话框用回整页的颜色。
- 不在组件里判断现在是哪一套。

## 3. 字

- **中文**：系统字体（苹方 · 冬青黑体 · 微软雅黑 · 思源黑体），`--font-sans`（在 `tokens.css` 里，网页和小程序用同一串）。不连任何外部字体服务（境内要能打开、断网要能用）。
- **数字和拉丁字母**：Outfit 500 / 600，只打包拉丁子集（`src/assets/fonts`，SIL OFL 1.1）。倒计时、活力点、计数、卡号用它。
- **大号环节名**：系统宋体（`--font-serif`），只在报到卡、零日封面这类「像游戏标题」的地方用。
- 中文最小 12px；正文 14px。

| 样式 | 字号 / 行高 | 字重 | 用在哪 |
|---|---|---|---|
| `t-display-48` | 48 / 56 | 700 | 很少用：封面大标题 |
| `t-title-32` | 32 / 40 | 700 | 页面标题 |
| `t-section-24` | 24 / 32 | 700 | 区块标题 |
| `t-heading-18` | 18 / 26 | 500 | 卡片标题 |
| `t-body-14` · `t-body-14m` | 14 / 22 | 400 · 500 | 正文 · 强调正文 |
| `t-caption-12` | 12 / 18 | 400 | 说明、时间 |
| `t-eyebrow-12` | 12 / 16 | 500，字距 0.04em | 卡片上方的小标（拉丁字母大写） |
| `t-num-32` · `t-num-20` | 32 / 40 · 20 / 28 | 600（Outfit） | 大数字：倒计时、活力点、计数 |
| `t-label-11` | 11 / 14 | 500（Outfit） | 拉丁小标签，不强制大写 |
| `t-serif-48` · `t-serif-28` | 48 / 56 · 28 / 36 | 700 · 600（宋体） | 游戏标题感的大名字 |

## 4. 间距 · 圆角 · 布局

- **间距**按 4 的倍数：`--space-0` 2 · `-1` 4 · `-2` 8 · `-3` 12 · `-4` 16 · `-5` 24 · `-6` 32 · `-7` 48 · `-8` 64。
- **圆角**：`--radius-sm` 8（小块）· `-md` 20（中卡、输入框）· `-lg` 32（主卡片）· `-xl` 40 · `-pill`（按钮、标签、状态）。
- **布局**：桌面是左侧栏 + 内容区；手机（375 宽起）是底部标签栏，卡片竖着排。**页面永远不横着滚**，宽表格在自己的卡片里横滚。英文更长，按钮、标签、表头不能溢出或截断。

## 5. 动效

- `--motion-fast` 120ms · `--motion-base` 200ms · `--motion-slow` 320ms，曲线 `--ease-standard`。
- 只做**一次性**的反馈：按下、展开、通过时的小提示。不做循环、呼吸、闪烁、骨架屏闪光。
- 系统开了「减少动态效果」时全部为 0（tokens.css 里已处理）。

## 6. 图标

- 20 × 20，线条图标，颜色跟着文字走（`currentColor`）。文件在 `design-system/icons/`。
- 图标跟着字一起出现；只有图标的按钮要有读屏文字。
- 不用 emoji 当图标。
- 用 `<Icon of="名字" />`。标题前 18，按钮和行里 16，都是次要色；同一种东西到处用同一个图标（命令和图标的对应在 `app/commandIcon.ts`）。
- 旁边已经有图形时，字后面不再写 ✓ ⚠（只有字的地方，比如筛选和表头，照旧带着）。

**少写字**

- 主要的字 14 以上；次要的字（说明、时间、动态、文件名）一律 12。中文不小于 12。
- 「怎么算的 · 为什么」收进标题旁边的 `Hint`（ⓘ）。**会丢东西、不能撤销、涉及隐私、点了有后果的话不收**，直接写在页面上。
- 同一句话、同一个数一屏只写一遍。

## 7. 状态语言（所有端用同一套叫法和图形）

**任务的 7 种状态**（`StatusPill`）

| 状态 | 叫法 | 样子 |
|---|---|---|
| locked | 锁住 | 浅灰底 + 灰字 |
| open | 可接 | 天蓝底 |
| claimed | 已接 | 沙色底 |
| submitted | 待审 | 琥珀（warning） |
| returned | 退回 | 红（danger） |
| passed | 通过 | 绿（success） |
| reclaimed | 收回 | 灰 |

**环节路线的 5 种状态**（`RouteStatusBadge` / `RouteStatusIcon`）

| 状态 | 叫法 | 图形 | 颜色 |
|---|---|---|---|
| locked | 还没到 | 虚线圆 | 灰 |
| ready | 可以开始 | 空心圆 | 蓝（info） |
| active | 进行中 x / y | 半实心圆 | 黑 |
| review | 待验收 | 圆里一个实心点 | 琥珀（warning） |
| done | 已结束 | 实心圆 + 对勾 | 绿（success） |

**交付物的 5 种标记**（`AuditBadge` / `WallTile`）

| 标记 | 叫法 | 图形 | 颜色 |
|---|---|---|---|
| verified | 已核实 ✓ | 对勾 | 绿 |
| pending | 待复查 | 眼睛 | 蓝 |
| nofile | 没文件 | 文件 | 琥珀 |
| issue | 有问题 ⚠ | 三角感叹号 | 红 |
| missing | 缺 | 整格斜线 | 灰 |

**每一版的核对标记**（`CheckBadge`，SPEC §20.6；对照表里一行的归类也用它，多一种「只核了名字」）

| 标记 | 叫法 | 图形 | 颜色 |
|---|---|---|---|
| checked | 已核 | 放大镜 | 蓝（info） |
| matched | 对应上了 | 双勾 | 绿（success） |
| conflict | 对不上 | 不等号 | 红（danger） |
| newer | 有新内容 | 向上箭头 | 琥珀（warning） |
| alone | 没人对应 | 虚线圆 | 灰 |
| nameOnly | 只核了名字（只在对照表里） | 名签 | 石色（tone-stone） |

**核对周期的 3 种状态**（`PeriodStatusBadge`，SPEC §20.5；图形和环节路线同一套）

| 状态 | 叫法 | 图形 | 颜色 |
|---|---|---|---|
| open | 进行中 | 半实心圆 | 黑 |
| waiting | 等对齐 | 圆里一个实心点 | 琥珀（warning） |
| aligned | 已对齐 | 实心圆 + 对勾 | 绿（success） |

**环节类型**：过渡 · 枢纽 · 审核，用小标签写字，不只用形状。

## 8. 组件

真组件都在 `src/components/`，陈列页（`pnpm gallery`）里每个组件的每种状态都摆出来了。做新界面先在这里找；要加新组件，先放进 `src/components`，再放进陈列页，再补到下表。

**基础组件**（`src/components/ui`）

| 组件 | 代码路径 | 变体 / 状态 | 用途 |
|---|---|---|---|
| Button | `ui/Button.tsx` | `Style` Primary（默认）/ Secondary / Ghost / Accent · `Size` Medium / Small · `Icon?` 图标名 · `State` Default / Hover / Disabled（陈列页用） | 动作。Primary 黑底 = 主动作；Accent 鼠尾草绿 = 确认（例「交」）；Secondary 描边；Ghost 只有字 |
| Icon | `ui/icons` | `of` 图标名（52 个）· `size` | 按名字取图标 |
| Hint | `ui/Hint.tsx` | 收起 / 指上去 / 点开 · 靠近屏幕底时往上弹 · Esc 或点别处收起 | 标题旁边的 ⓘ，收「怎么算的 · 为什么」（§6） |
| Chip | `ui/Chip.tsx` | `Tone` Neutral / Selected / Sky / Mint / Peach / Lilac / Stone · `Dot` · `aria-pressed` 为真时显示选中 | 筛选、开关、小标签；「中 / EN」切换也是它 |
| StatusPill | `ui/StatusPill.tsx` | `Status` 7 种任务状态（§7）· `Label?` 换字（例「待审 v03」） | 任务状态：字 + 颜色 + 圆点 |
| Avatar | `ui/Avatar.tsx` | `Size` 20 / 28 / 40 / 64 · `Tone` Peach / Lilac / Sand / Sage / Slate / Neutral | 人的头像；五种颜色只给人，Neutral 给不是人的 |
| AvatarStack | `ui/AvatarStack.tsx` | 最多几个头像 + 「+N」 | 一排重叠的头像 |
| AvatarTile | `ui/AvatarTile.tsx` | 56px 黑底大方块 | 大号身份块（备用） |
| IdentityPill | `ui/IdentityPill.tsx` | 名字 · 身份 · 颜色 · 可切换的身份列表；键盘 ↑ ↓ Enter Esc，选了先确认 | 侧栏里的「我是谁」，同一台设备上切换身份 |
| Input | `ui/Input.tsx` | `Type` 单行 / 多行 / 数字 · `State` 默认 / 焦点 / 出错 / 禁用 / 只读 · 标签和提示可开关 | 表单字段 |
| Menu | `ui/Menu.tsx` | 选项列表（可带右侧说明）· 键盘 ↑ ↓ Enter Esc | 从几个里选一个（排序、筛选） |
| EmptyState | `ui/EmptyState.tsx` | `Size` 标准 / 紧凑 · 可带一个动作 | 列表是空的时候说一句，给一个去处 |
| Toast | `ui/Toast.tsx` | `Tone` Neutral / Success / Error · 可带一个动作 · 5 秒自动关，悬停或聚焦时暂停 | 做完一件事的短提示 |
| 图标 | `ui/icons` | 20 × 20，`currentColor` | 见 §6 |

**游戏感的部件**（`src/components/app`）

| 组件 | 代码路径 | 变体 / 状态 | 用途 |
|---|---|---|---|
| QuestCard | `app/quest.tsx` | 状态胶囊 · 大号倒计时（6 小时以内变色）· 工作量 / 工时 / 奖励 · 退回意见 · 要补 · 收什么 / 交到哪 / 文件名 · 动作 交 / 改好了再交 / 提问 / 放弃 | 黑色任务单，「现在这件事」；一屏最多一两张 |
| XpBar | `app/bits.tsx` | 完整 / `compact`（只要条） | 经验条：这一级走了多少 |
| Level | `app/bits.tsx` | 「Lv N」 | 等级 |
| Stat | `app/bits.tsx` | 一个数字 + 一行小字 | 计数块 |
| Tag | `app/bits.tsx` | 默认 / danger / warning / success / info / inverse / lilac / sky | 行内小提醒（缺人、退回 1、快超时……） |
| SyncStrip | `app/sync.tsx` | 已同步（实心圆 + 对勾 · 绿）/ 还有 N 步（半实心圆 · 蓝）/ 离线（虚线圆 · 灰）/ 被拒（三角感叹号 · 红，带原因和「知道了」） | 服务器模式页面顶上的同步状态（SPEC §19.5） |

**环节路线**（`src/components/app/route.tsx`）

| 组件 | 变体 / 状态 | 用途 |
|---|---|---|
| RouteStatusBadge | 5 种环节状态（§7）· 进行中带「x / y」· `plain`（不带底色，路线行里用） | 环节状态：字 + 颜色 + 图形 |
| RouteStatusIcon | 5 种图形 · `size` | 只要图形的地方 |
| RouteLegend | — | 五种状态的图例 |
| RouteBar | 通过 / 待审 / 在做 / 可接，剩下的算锁住 | 一个环节的进度条 |
| PeopleStack | 最多 5 个头像 + 「+N」· 没人时「缺人」（红）或「还没人」 | 在这个环节做事的人 |

**盘点和交付物墙**（`src/components/audit/parts.tsx`）

| 组件 | 变体 / 状态 | 用途 |
|---|---|---|
| AuditBadge | 5 种交付物标记（§7）· `compact`（只有图形，名字放在提示和读屏文字里） | 格子右上角的状态小标 |
| MarkIcon | 5 种图形：✓ · 眼睛 · 文件 · 三角 · 斜线 | 只要图形的地方 |
| Hatch | 铺满的斜线 | 「缺」的格子 |
| Thumb | 有图 / 只有名字 / 不在这台设备上 / 没有图 | 缩略图和它的占位；每一版只显示自己的图 |
| WallTile | 尺寸 s / m / l · 显示 A 层的图 · 状态取各层里最差的 · 每层一个小点（「A · B」）· 版本号 · 可带这一版的核对标记（左上角，`check`） | 交付物墙上的一格 |

**人工核对**（`src/components/check/parts.tsx`，SPEC §20）

| 组件 | 变体 / 状态 | 用途 |
|---|---|---|
| CheckBadge | 5 种核对标记 + 「只核了名字」（§7）· `compact`（只有图形，名字在提示和读屏文字里） | 卡详情、交付物墙、看图器里每一版的核对标记；对照表里一行的归类 |
| CheckIcon | 6 种图形：放大镜 · 双勾 · 不等号 · 向上箭头 · 虚线圆 · 名签 | 只要图形的地方 |
| PeriodStatusBadge | 进行中 · 等对齐 · 已对齐（§7） | 核对周期列表、对照表的头上 |

还没做到的（以后改）：`Input` 和 `EmptyState` 的属性取值是中文，`Input` 里「自动换算：」「cm」、`IdentityPill` 的确认框文字还没进词典；示范缩略图里的「示范」两个字是图片内容，English 下也是中文。

## 9. 常用的版式

- **任务单（黑卡）**：上方小标（项目 · 卡 · 环节）→ 标题 → 右上大号倒计时 → 三块数字（工作量 · 必要劳动时间 · 奖励活力点）→ 收什么 · 交到哪 · 文件名 → 动作（交 · 放弃 · 提问）。一屏一张。
- **环节路线**：一行一个环节：编号 · 名字 + 类型 · 状态 · 进度条 · 人 · 计划 vs 实际 · 提醒 · 缩略图条。已经结束的段折叠成一行，「现在」那一行高亮。
- **交付物墙**：一行一卡，一列一个有画面的环节；每格是最新一版的缩略图，右上角是交付物标记，缺的整格画斜线；格子大小分小 / 中 / 大。
- **复查一条**：大缩略图 + 同一卡上一个有图的环节并排 → 文件名切成段，有问题的那段标出来 → 一句话问题 → 系统里现在记的 · 建议归属 → 确认 / 不对 / 改归属 / 跳过。
- **步骤条**：开局向导、盘点都用同一种：做完的打勾、当前的反色、没到的空心。
- **看 / 改分块卡**：默认是「看」，右上「改」只让这一块变成表单，存 / 取消。
- **等我处理**：按种类分组，每条带它自己的直接动作。

## 10. 文字

- 简单直白，写给做事的人；按钮写清楚点了会发生什么（「交一版」「验收这个环节」）。
- 所有界面文字进中英词典（`src/i18n`），页面里不写死。
- 报错说清楚哪里不对、怎么改，不道歉、不含糊。

## 11. 各个平台怎么落地

| 平台 | 怎么用这套系统 |
|---|---|
| 网页 · 电脑端 | 直接用 CSS 变量和 `src/components` 里的组件 |
| 手机 H5 | 同一个前端工程、同一套 CSS 和组件，只是入口更轻 |
| 微信小程序 | 在 `app.wxss` 里引入 `design-system/tokens.wxss`，组件照 §8 同名同状态重做外观。现在的小程序外观是早期另一套尝试（深色木质、羊皮纸、金色描边、蜡封、渐变和闪光动画），不符合 §1，接服务端时一起换成这套。委托、告示栏、悬赏等级这类游戏用词可以保留在文案和结构里 |
| QQ / 飞书 / Lark 卡片 | 平台卡片样式有限：用文字 + §7 的状态叫法 + 按钮；不把界面截成图片发 |
| 设计稿 · 演示稿 | 用同名的变量和组件；状态照 §7；示范图用占位图 |

## 12. 新方向检查清单

任何新方向（新主题、新页面、新平台、新的设计稿方向）合进 main 之前都要过：

1. 颜色、字号、间距、圆角、动效**只用 tokens**；新加的值先进 `tokens.css` 并写用途，再跑 `pnpm design:build`。
2. 状态用 §7 的**同一套叫法和图形**，字 + 颜色 + 图形三样都有。
3. 一屏的黑卡不超过 1–2 张；一块区域只有一个主操作。
4. 没有 §1 列出的装饰（循环动画、发光、渐变、撒花、贴纸、拟物材质）。
5. 375 宽不横滚；中文、英文都不溢出、不截断。
6. 真实缩略图优先；示范不用真实作品；没有图就写「没有图」。
7. 新组件放进 `src/components`、陈列页和 §8。
8. 有意不一样的方向（比如一张活动海报）标「实验」，不进 main 的组件库。
