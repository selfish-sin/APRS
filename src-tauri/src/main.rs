// 发行版在 Windows 上不弹黑色命令行窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    arps_guild_lib::run()
}
