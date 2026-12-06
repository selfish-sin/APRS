# 第三方声明 · Third-party notices

ARPS制作工会 自己的代码以 GPL-3.0 发布（见 [LICENSE](LICENSE)）。程序里还用到下面这些别人的软件和字体，它们各自的许可证照旧有效。
ARPS Production Guild's own code is released under GPL-3.0 (see [LICENSE](LICENSE)). It also includes the following third-party software and fonts under their own licenses.

| 名字 · Name | 用来做什么 · Used for | 许可证 · License |
|---|---|---|
| [SheetJS Community Edition](https://sheetjs.com/)（xlsx 0.20.3，`vendor/`） | 读写 Excel / CSV 表格 · reading and writing spreadsheets | Apache-2.0 |
| [React](https://react.dev/) / React DOM | 界面 · UI | MIT |
| [Tauri](https://tauri.app/)（`@tauri-apps/*`，Rust crates `tauri`、`tauri-plugin-*`） | 桌面版外壳、读写文件夹、自动更新 · desktop shell, folders, updates | MIT OR Apache-2.0 |
| [Outfit](https://github.com/Outfitio/Outfit-Fonts)（`src/assets/fonts/`） | 拉丁字母的字体 · Latin typeface | SIL Open Font License 1.1（见 `src/assets/fonts/OFL-Outfit.txt`） |
| Rust 标准库和 Tauri 依赖的其他 crates · Rust std and other crates pulled in by Tauri | 桌面版程序 · desktop binary | 大多是 MIT 或 Apache-2.0 · mostly MIT or Apache-2.0（`cd src-tauri && cargo tree` 可以列全） |

Clip Studio Paint（CSP）是 CELSYS 的产品。ARPS 只读 `.clip` 文件里的图层和时间轴来预览，不包含 CSP 的任何代码，和 CELSYS 没有关系。
Clip Studio Paint (CSP) is a product of CELSYS. ARPS only reads layers and the timeline from `.clip` files for preview; it contains no CSP code and is not affiliated with CELSYS.

Apache-2.0 的全文：https://www.apache.org/licenses/LICENSE-2.0 · MIT：https://opensource.org/license/mit
