#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

fn main() {
    quietshift_tauri::builder("晴笺 · QuietShift", 718., 550.)
        .on_page_load(|window, _| {
            if let Some(main) = window.app_handle().get_webview_window("quietshift") {
                let _ = main.set_maximizable(false);
                let _ = main.set_min_size(Some(tauri::LogicalSize::new(360., 400.)));
            }
        })
        .run(tauri::generate_context!())
        .expect("无法启动晴笺");
}
