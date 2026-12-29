//! Cooperative, single-window adapters. Use with a packaged local frontend.
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{ipc::Channel, LogicalPosition, LogicalSize, Manager, WebviewWindow, WindowEvent};

#[cfg(windows)]
mod focus;

#[cfg(not(windows))]
fn has_focus(w: &WebviewWindow) -> tauri::Result<bool> {
    w.is_focused()
}

#[cfg(windows)]
fn has_focus(w: &WebviewWindow) -> tauri::Result<bool> {
    Ok(w.is_visible()? && focus::owns_input(w.hwnd()?.0))
}

const LIMIT: usize = 1024 * 1024;

struct Session {
    attached: AtomicBool,
    boot: Value,
}

fn emit(data: &Value) -> io::Result<()> {
    let line = serde_json::to_vec(data)?;
    if line.len() > LIMIT {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "QuietShift frame exceeds 1 MiB",
        ));
    }
    let mut output = io::stdout().lock();
    output.write_all(&line)?;
    writeln!(output)?;
    output.flush()
}

#[tauri::command]
fn quietshift_send(window: WebviewWindow, data: Value) -> Result<(), String> {
    if window.label() != "quietshift" {
        return Err("Wrong window".into());
    }
    emit(&data).map_err(|e| e.to_string())
}

fn dispatch(w: &WebviewWindow, msg: &mut Value, boot: &Value) -> tauri::Result<()> {
    if msg["method"] == "task.reply" {
        return Ok(());
    }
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
        "platform": "tauri", "version": boot["version"],"origin":boot["origin"],"tasks":boot["tasks"],"idleTime":boot["idleTime"], "pid": std::process::id(),

        "visible": w.is_visible()?, "focused": has_focus(w)?,
        "minimized": w.is_minimized()?, "maximized": w.is_maximized()?,
        "bounds": {"x":pos.x, "y":pos.y, "width":size.width, "height":size.height,
            "frame":[origin.x,origin.y,outer.width,outer.height,scale]}
    });
    Ok(())
}

#[tauri::command]
fn quietshift_attach(
    window: WebviewWindow,
    pipe: Channel<Value>,
    session: tauri::State<'_, Session>,
) -> Result<(), String> {
    if window.label() != "quietshift" || session.attached.swap(true, Ordering::SeqCst) {
        return Err("Window already attached".into());
    }
    let boot = session.boot.clone();
    std::thread::spawn(move || {
        let mut reader = io::stdin().lock();
        let mut line = Vec::new();
        loop {
            line.clear();
            let Ok(n) = reader
                .by_ref()
                .take(LIMIT as u64 + 2)
                .read_until(b'\n', &mut line)
            else {
                break;
            };
            if n == 0 || n > LIMIT + 1 || line.last() != Some(&b'\n') {
                break;
            }
            let Ok(mut msg) = serde_json::from_slice::<Value>(&line) else {
                break;
            };
            if !msg.is_object() {
                break;
            }
            if let Err(err) = dispatch(&window, &mut msg, &boot) {
                if emit(&json!({"id":msg["id"],"error":err.to_string()})).is_err() {
                    break;
                }
            } else if pipe.send(msg).is_err() {
                break;
            }
        }
        window.app_handle().exit(0);
    });
    Ok(())
}

/// Builder for a single, initially hidden, packaged window. Enable withGlobalTauri
/// and leave app.windows empty. Do not replace the adapter's invoke handler.
pub fn builder(title: &'static str, width: f64, height: f64) -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![quietshift_attach, quietshift_send])
        .setup(move |app| {
            let boot: Value = serde_json::from_str(&std::env::var("QS_NATIVE_BOOT")?)?;
            if !app.webview_windows().is_empty() || !boot["version"].is_u64() {
                return Err("Expected a managed single-window session".into());
            }
            app.manage(Session {
                attached: AtomicBool::new(false),
                boot,
            });
            let w =
                tauri::WebviewWindowBuilder::new(app, "quietshift", tauri::WebviewUrl::default())
                    .title(title)
                    .initialization_script(include_str!("adapter.js"))
                    .on_navigation(|url| {
                        matches!(
                            (url.scheme(), url.host_str()),
                            ("tauri", Some("localhost"))
                                | ("http" | "https", Some("tauri.localhost"))
                        ) && url.port().is_none()
                    })
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                    .inner_size(width, height)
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
}
