//! ARPS 制作工会 · 桌面版外壳：把网页版原样包进来，另外给它读写「工会文件夹」的能力（SPEC §21）。

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .run(tauri::generate_context!())
        .expect("ARPS 制作工会启动失败");
}
