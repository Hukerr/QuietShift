#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{ipc::Channel, LogicalPosition, LogicalSize, Manager, WebviewWindow, WindowEvent};

const VERSION: u8 = if cfg!(feature = "second") { 2 } else { 1 };
static ATTACHED: AtomicBool = AtomicBool::new(false);

fn emit(data: &Value) -> io::Result<()> {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, data)?;
    writeln!(output)?;
    output.flush()
}

#[tauri::command]
fn send_frame(data: Value) -> Result<(), String> {
    emit(&data).map_err(|e| e.to_string())
}

fn dispatch(w: &WebviewWindow, msg: &mut Value) -> tauri::Result<()> {
    match msg["method"].as_str() {
        Some("restore") => {
            let b = &msg["params"]["bounds"];
            if let (Some(x), Some(y), Some(width), Some(height)) = (
                b["x"].as_f64(),
                b["y"].as_f64(),
                b["width"].as_f64(),
                b["height"].as_f64(),
            ) {
                let mut origin = LogicalPosition::new(x, y);
                let mut target = LogicalSize::new(width, height);
                // Keep sub-DIP precision when both windows expose physical pixels.
                if let Some(frame) = b["frame"].as_array().filter(|v| v.len() == 5) {
                    let scale = w.scale_factor()?;
                    if frame[4].as_f64() == Some(scale) {
                        if let (Some(px), Some(py), Some(pw), Some(ph)) = (
                            frame[0].as_f64(),
                            frame[1].as_f64(),
                            frame[2].as_f64(),
                            frame[3].as_f64(),
                        ) {
                            origin = LogicalPosition::new(px / scale, py / scale);
                            target = LogicalSize::new(pw / scale, ph / scale);
                        }
                    }
                }
                w.set_position(origin)?;
                let scale = w.scale_factor()?;
                let outer = w.outer_size()?.to_logical::<f64>(scale);
                let client = w.inner_size()?.to_logical::<f64>(scale);
                w.set_size(LogicalSize::new(
                    (target.width - outer.width + client.width).max(1.0),
                    (target.height - outer.height + client.height).max(1.0),
                ))?;
            }
        }
        Some("show") => {
            w.show()?;
            w.set_focus()?;
        }
        Some("hide") => w.hide()?,
        _ => (),
    }
    let scale = w.scale_factor()?;
    let origin = w.outer_position()?;
    let outer = w.outer_size()?;
    let pos = origin.to_logical::<i32>(scale);
    let size = outer.to_logical::<u32>(scale);
    msg["native"] = json!({
        "platform": "Tauri", "version": VERSION, "pid": std::process::id(),
        "lab": std::env::var_os("QS_NOTES_TEST").is_some(),
        "visible": w.is_visible()?, "focused": w.is_focused()?,
        "minimized": w.is_minimized()?, "maximized": w.is_maximized()?,
        "bounds": {"x":pos.x, "y":pos.y, "width":size.width, "height":size.height,
            "frame":[origin.x,origin.y,outer.width,outer.height,scale]}
    });
    Ok(())
}

#[tauri::command]
fn attach(window: WebviewWindow, pipe: Channel<Value>) {
    if ATTACHED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            let Ok(mut msg) = serde_json::from_str::<Value>(&line) else {
                break;
            };
            if let Err(err) = dispatch(&window, &mut msg) {
                if emit(&json!({"id":msg["id"],"error":err.to_string()})).is_err() {
                    break;
                }
            } else if pipe.send(msg).is_err() {
                break;
            }
        }
        window.app_handle().exit(0);
    });
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![attach, send_frame])
        .setup(|app| {
            let builder =
                tauri::WebviewWindowBuilder::new(app, "notes", tauri::WebviewUrl::default());
            #[cfg(feature = "second")]
            let builder =
                builder.initialization_script(include_str!("../../../features/statistics.js"));
            let w = builder
                .title("QuietShift · 随手笺")
                .inner_size(860.0, 648.0)
                .min_inner_size(620.0, 450.0)
                .center()
                .visible(false)
                .focused(false)
                .data_directory(std::env::current_dir()?.join("profile"))
                .build()?;
            w.on_window_event(|e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = emit(&json!({"event":"quit"}));
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("cannot start QuietShift Notes");
}
