# 更新记录 · Changelog

版本号跟着 `package.json` 和 `src-tauri/tauri.conf.json`（读的是同一个）。发布时推一个同名标签（例如 `v1.5.0`）。
Version numbers follow `package.json` (Tauri reads the same one). Release by pushing a matching tag such as `v1.5.0`.

## 2.0.0 · 2026-12（试验版 · Trial）

**合并「帧间」· Merged with FrameBetween**
- 悬赏板：现在能接的都列出来，看得到价钱、活力点和大概几小时，自己挑。· Bounty board: see every open task with its pay, points and rough hours, and pick your own.
- 新项目默认先审核，也能选「交了就生效」：一交上去就记活力点和应付，下一环节马上能接。负责人之后复看，不对就打回，后面的先收回。· New projects are reviewed first by default. You can also pick "counts right away" for a project: points and pay are recorded on hand-in and the next stage opens. Reviewers check later and can send work back.
- 两种交稿方式的统计同一套算法，「待审」的数包括还没复看的。· Both hand-in modes use the same statistics; "to review" includes work still to be checked.
- 负责人拿不准时能提疑问，稿子照样算数。· Reviewers can ask a question while the work still counts.
- 钱和活力点分开记：环节单价、项目预算、应付（待确认、已确认、已付）。只记账，不付款。· Money and points are kept separately: stage prices, project budget and payables. Bookkeeping only.
- 上层画稿：接了的人能看到同一卡更早各环节交的每一版，先签收。原文件留在画师自己的设备上，服务器只记文件名、校验码和小预览图；管理员可以把服务器设成收原文件。· Upstream artwork: whoever takes a stage sees every earlier hand-in of that cut and marks it received. Originals stay on the artists' own devices; the server records only names, checksums and small previews, unless it is set up to collect originals.
- 交分镜时能填每场几个镜头，镜头自动加上。· Enter the cuts per scene when handing in a storyboard, and the cuts are added.
- 两套配色：淡色（默认）和 ARPS 原来的。只换颜色，布局一样。· Two color sets: Light (default) and the original ARPS colors. Only colors change.
- 任务单里的对话框，次要按钮以前是白字白底，看得见了。· Fixed white-on-white buttons in dialogs opened from a task card.

## 1.9.0 · 2026-12

**专业流程 · Professional pipeline**
- 新模板「动画 · 专业流程」：从剧本、设定、分镜、Layout 到原画、上色、合成、剪辑、音乐，25 个环节。· New template with 25 stages, from script and design through key animation, coloring, compositing, editing and music.
- 开工前每个项目自己排流程：用不上的环节关掉，缺的加上，谁等谁也能改。· Before starting, set up each project's own pipeline: turn stages off, add your own, and change what waits for what.
- 开工以后也能从现成的环节里插一个，或者改一个环节等谁。空着的职位能拿掉。· After starting, insert ready-made stages or change what a stage waits for. Empty positions can be removed.
- 服务器：有人开着网页时，重启也只要几秒。· Server: restarting takes seconds even while people have the site open.

## 1.8.0 · 2026-12

**登录 · Signing in**
- 账号就是昵称，和 QQ 名一样；第一次的密码是邀请码，进来以后在「我的」里换成自己的。· Your nickname (same as your QQ name) is your account. Your invite code is your first password; change it on your own page.
- 登录过的邀请码不再过期，换手机、换电脑还能用它登录。忘了密码，管理员发一个新的。· Once used, an invite code keeps working as your password on any device. If you forget your password, an admin sends a new code.
- 昵称只有管理员能改。· Only admins can change nicknames.
- 已经登录着的人不用重新登录，先在「我的」里设一个密码。· If you're already signed in, you stay signed in. Set a password on your own page.

## 1.7.0 · 2026-12

**界面更轻 · A lighter interface**
- 导航、标题、按钮、数字格、动态和时间线都配了线条图标，扫一眼能找到。· Navigation, headings, buttons, number tiles and activity lists now have line icons.
- 「怎么算的 · 为什么」这类说明收进标题旁边的 ⓘ，指上去或点一下就看到；会丢东西、不能撤销、涉及隐私的话照旧直接写着。· How-and-why explanations moved into an ⓘ next to the title. Warnings about losing data, permanent actions and privacy stay on the page.
- 次要文字统一 12 号；重复的字和符号去掉。· Secondary text is 12px throughout, and repeated words and symbols are gone.

## 1.6.1 · 2026-12

**修正和加固 · Fixes and hardening**
- 断网断得不干脆、或者把电脑时间往回调以后，不会再悄悄停止报告。· Reporting no longer stops silently after a half-dropped connection or after the clock is set back.
- 导入备份时文件夹正好写不进去，再写时不会把旧步骤合回来；写不进去的提醒也不会被盖掉。· If the folder can't be written during an import, the retry no longer mixes old steps back in, and the warning stays visible.
- 标「定稿」时软件正好在存，不会马上显示「定稿以后又改过」。· Marking a file Final while it is being saved no longer flags it as changed right away.
- 中文多的内容一批太大、一直交不上去的问题修好了。· Large batches of Chinese text no longer get stuck.
- 服务器：一台电脑交来的内容再多、再乱，也不会卡住别人；加了防嵌套和防外来脚本的安全头；试邀请码的次数限制绕不过去。· Server: one computer's data can no longer hold up everyone else; added security headers; the limit on guessing invite codes can't be bypassed.

## 1.6.0 · 2026-12

**连接服务器 · Connect to server**
- 桌面版能连服务器：网页上看得到每台电脑的本地版本、正在发生什么、和制作组版本差在哪。只看，不改任何一边。· The desktop app can connect to the server. The website shows each computer's local version, what's happening on it and how it differs from the crew version. View only.
- 正在画的文件标「进行中 / 定稿」；定稿以后又改过会标出来。画稿不上传，服务器只记文件名、大小、时间和哈希。· Mark files Work in progress or Final; changes after Final are flagged. Artwork is never uploaded, only its name, size, time and hash.
- 自查和自动排错：能修的自己修，出错的一页不会让整个程序白屏，管理员能看到记下来的错。· Self-checks and automatic problem reports; one broken page no longer blanks the app.
- 时限只供参考，超时不再自动收回（管理员能打开）。· Time limits are for reference; overdue tasks are no longer taken back unless an admin turns that on.
- 服务器每天自动备份。· The server backs itself up daily.

## 1.5.4 · 2026-12

**改名 · New name**
- 「ARPS制作工会」改叫「**ARPS制作进行中**」，软件里的「工会」一律改叫「制作组」。· The app is now **ARPS In Production** (it was "ARPS Production Guild"), and a "guild" is now a "crew".
- 以前的文件夹照常打开、照常几个人共用，里面的 `ARPS工会.json` 不改名（旧版只认这个名字）。新建的文件夹里叫 `ARPS制作组.json`，1.5.3 和更早的版本打不开，要一起用的人都要装 1.5.4。· Existing folders keep working and keep their file name. New folders use `ARPS制作组.json`, which 1.5.3 and earlier can't open.
- 装 1.5.4 时会顺手把旧名字的程序和图标收掉，数据不动。旧程序正开着就先留着。· The installer removes the old app and its shortcuts and leaves your data alone, unless the old app is still running.

## 1.5.3 · 2026-12

**律表 · 对账 · Timesheet from .clip**
- 卡页多了「律表 · 对账」：读 .clip 里每层几张、哪一帧换哪张、多少秒，跟卡表比，对不上的标出来；管理员能一键按文件改卡表。· The cut page reads cel counts, timing and length from a .clip and compares them with the cut sheet; admins can update the sheet from the file.
- 只算显示着的 A/B 这种层；隐藏的旧版本（修 / 資料夾 1 这类）分组列出来，跟现行版比时间点，不计张数；上色 · 监修这类层只列出来。· Only visible letter layers count; hidden older versions are listed and compared, not counted.
- 律表能导出 Excel。· Export the timesheet to Excel.

## 1.5.2 · 2026-12

**特殊需求 · 应急 · Special requirements**
- 项目和每一卡上能一条条记紧急改版、私聊 / 电话里的临时要求：附分镜和参考图、标紧急、记从哪来的、标处理好了。所有成员都能记。· Log rush revisions and last-minute requests on a project or a cut, with storyboard frames, an urgent flag and where it came from. Any member can add one.
- 没处理好的显示在项目页、卡页、接活的任务卡和任务详情上，紧急的标红排前面。· Open entries show on the project page, cut page, task cards and task details, urgent ones first.

## 1.5.1 · 2026-12

**盘点 · Audits**
- 所有成员都能盘点、查漏补缺；自己的盘点自己改，管理员 · 审核员能改任何人的。成员做完「交给管理员写回」，能撤回。· Every member can run an audit; members hand theirs to an admin to write back.
- 冲突层：几个人盘到同一格、做法或文件不同，或者这次开始后别人已经写回过这一格，写回前一格一格选「用这次的 · 这格不写」。· Cells that clash with another audit must be settled one by one before writing back.

**共用文件夹 · Shared folder**
- 制作组文件夹放在同步盘里几个人一起用：写之前先合进别人刚存的步骤，每 5 秒看一眼文件夹，同步盘的冲突副本自动合进来。谁登录着只记在自己电脑上。· A crew folder on a sync drive can be shared: saves merge in others' steps first, the app checks the folder every 5 s, and sync-drive conflict copies are merged in. Login stays per computer.

## 1.5.0 · 2026-12

**人员 · People**
- 成员有了工种（照动画制作的常见分工，第一个是主工种），和权限分开；成员名单能按统筹 / 前期 / 中期 / 后期筛。· Members have crafts (main craft first), separate from permissions; filter the member list by craft group.
- 成员主页多了：手上的任务、参与的项目（在人员表里的职位）、登记的工时。· Member pages show tasks in hand, projects with positions, and logged hours.

**文件 · Files**
- 每个文件可以写标注、来源（本机 / 飞书 / QQ / 微信 / 网盘……）和大概的位置；桌面版选文件自动记下完整路径。· Files carry a note, a source and a rough location; the desktop app records the full path.
- .clip 放进来时读出 CSP 记的累计作画时间。· .clip files record CSP's drawing time.

**工期 · Hours**
- 任务上登记工时；项目的「工期登记核实」把估算、登记、软件时间、核实放一张表，对不上的标出来，审核员核实。· Log hours on tasks; the project's Hours check tab compares estimate, logged, software and confirmed hours and flags mismatches.

**进度简报 · Progress brief**
- 到哪一段、正在做的环节、最后登记的日子；能复制成文字或导出 Excel，也能一次导出全部项目。· Phase, stages in progress and last entry date; copy as text or export to Excel, for one project or all.
- 桌面版导出文件时弹「另存为」。· The desktop app asks where to save exports.

## 1.4.0 · 2026-12

**桌面版 · Desktop app**
- Windows 桌面版（Tauri），安装包约 3 MB，装在当前用户下，不用管理员。· Windows desktop app (Tauri), ~3 MB installer, per-user install.
- 一个制作组 = 一个文件夹，像 Obsidian 的库：先选制作组文件夹，再登录；文件存在制作组文件夹里，整个拷走就能换电脑。· A crew is a folder, like an Obsidian vault.
- 有新版本时程序里提示，一键更新并重开。· In-app update prompt with one-click update.
- 示范制作组不用口令，下载下来就能看。· The demo crew needs no passcode.

**试播 · Playback**
- 直接读 CSP 的 `.clip`，按时间轴一帧一帧播放（空格、← →、拖进度条），不用导出 mp4。· Plays CSP `.clip` animation frame by frame without exporting.

**开源 · Open source**
- GPL-3.0；加了第三方声明、双语的安装说明、怎么用、常见问题。· GPL-3.0, third-party notices, bilingual install guide, how-to and FAQ.

## 1.3 · 2026-11-01
- 人工核对版：核对周期、核对文件（.json + .md 简报）、核对码、对照表、拍板 / 留着 / 撤销（SPEC §20）。

## 1.2 · 2026-10-30
- 服务器 · 手机 H5 · QQ 机器人（SPEC §19，代码在，这一版不开）。

## 1.1 · 2026-10-24
- 项目按环节分层 · 开局向导（§17）；交付物盘点（§18）。

## 1.0 · 2026-10-24
- 第一版：任务板、资料库、零日与改项目、链接检查、表格预览、导出汇报、中文 / English。
