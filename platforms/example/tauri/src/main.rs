#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    quietshift_tauri::builder("织笺 · QuietShift", 812., 572.)
        .run(tauri::generate_context!())
        .expect("cannot start Weave");
}
