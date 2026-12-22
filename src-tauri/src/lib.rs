//! ARPS 制作进行中 · 桌面版外壳：把网页版原样包进来，另外给它读写「制作组文件夹」的能力（SPEC §21）。

use sha2::{Digest, Sha256};
use std::io::Read;

/// 算一个文件的 SHA-256（一段一段读，几百 MB 的 .clip 也不占内存；只读，不改文件）。
#[tauri::command(async)]
fn hash_file(path: String) -> Result<String, String> {
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![hash_file])
        .run(tauri::generate_context!())
        .expect("ARPS 制作进行中启动失败");
}
