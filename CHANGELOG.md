# 更新记录 · Changelog

版本号跟着 `package.json` 和 `src-tauri/tauri.conf.json`（读的是同一个）。发布时推一个同名标签（例如 `v1.4.0`）。
Version numbers follow `package.json` (Tauri reads the same one). Release by pushing a matching tag such as `v1.4.0`.

## 1.4.0 · 2026-12

**桌面版 · Desktop app**
- Windows 桌面版（Tauri），安装包约 3 MB，装在当前用户下，不用管理员。· Windows desktop app (Tauri), ~3 MB installer, per-user install.
- 一个工会 = 一个文件夹，像 Obsidian 的库：先选工会文件夹，再登录；文件存在工会文件夹里，整个拷走就能换电脑。· A guild is a folder, like an Obsidian vault.
- 有新版本时程序里提示，一键更新并重开。· In-app update prompt with one-click update.
- 示范工会不用口令，下载下来就能看。· The demo guild needs no passcode.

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
