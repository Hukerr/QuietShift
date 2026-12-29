#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{ipc::Channel, LogicalPosition, LogicalSize, Manager, WebviewWindow, WindowEvent};

const VERSION: u8 = if cfg!(feature = "v4") {
    4
} else if cfg!(feature = "v3") {
    3
} else if cfg!(feature = "v2") {
    2
} else {
    1
};

// An independent pipe for workspace data. A hidden candidate may read a
// consistent page before it has permission to modify anything.
struct Workspace(Mutex<BufReader<File>>);

#[tauri::command]
async fn query(app: tauri::AppHandle, request: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Workspace>();
        let mut stream = state.0.lock().map_err(|_| "无法访问工作区")?;
        let mut line = serde_json::to_vec(&request).map_err(|_| "请求无效")?;
        if line.len() > 1024 * 1024 {
            return Err("请求过大");
        }
        line.push(b'\n');
        stream
            .get_mut()
            .write_all(&line)
            .map_err(|_| "写入工作区失败")?;
        line.clear();
        (&mut *stream)
            .take(2 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .map_err(|_| "工作区已断开")?;
        if line.last() != Some(&b'\n') {
            return Err("工作区响应不完整");
        }
        serde_json::from_slice::<Value>(&line).map_err(|_| "响应无效")
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(str::to_owned)
}
static ATTACHED: AtomicBool = AtomicBool::new(false);
static MAXIMIZE_ON_SHOW: AtomicBool = AtomicBool::new(false);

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
            let zoom = b["maximized"].as_bool().unwrap_or(false);
            MAXIMIZE_ON_SHOW.store(zoom, Ordering::SeqCst);
            if zoom {
                if !w.is_maximized()? {
                    if let (Some(x), Some(y)) = (b["x"].as_f64(), b["y"].as_f64()) {
                        w.set_position(LogicalPosition::new(x + 36.0, y + 36.0))?;
                    }
                }
            } else if let (Some(x), Some(y), Some(width), Some(height)) = (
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
            if MAXIMIZE_ON_SHOW.swap(false, Ordering::SeqCst) {
                w.maximize()?;
            }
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
        "lab": std::env::var_os("QS_CHAT_TEST").is_some(),
        "visible": w.is_visible()?, "focused": w.is_focused()?,
        "minimized": w.is_minimized()?, "maximized": w.is_maximized()?,
        "bounds": {"x":pos.x, "y":pos.y, "width":size.width, "height":size.height, "maximized":w.is_maximized()?,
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
        .invoke_handler(tauri::generate_handler![attach, send_frame, query])
        .setup(|app| {
            let name = std::env::var("QS_CHAT_PIPE")?;
            let mut pipe = OpenOptions::new().read(true).write(true).open(name)?;
            writeln!(pipe, "{}", std::env::var("QS_CHAT_TICKET")?)?;
            app.manage(Workspace(Mutex::new(BufReader::new(pipe))));
            let builder =
                tauri::WebviewWindowBuilder::new(app, "chat", tauri::WebviewUrl::default())
                    .disable_drag_drop_handler()
                    .on_navigation(|url| {
                        url.host_str() == Some("tauri.localhost") || url.scheme() == "tauri"
                    });
            let builder = if std::env::var_os("QS_CHAT_TEST").is_some() {
                builder.initialization_script(include_str!("../../tests/lab.js"))
            } else {
                builder
            };
            #[cfg(feature = "v2")]
            let builder = builder.initialization_script(include_str!("../../features/code.js"));
            #[cfg(feature = "v3")]
            let builder = builder.initialization_script(include_str!("../../features/outline.js"));
            #[cfg(feature = "v4")]
            let builder = builder.initialization_script(include_str!("../../features/find.js"));
            let w = builder
                .title("QuietShift · 澄言")
                .inner_size(1120.0, 756.0)
                .min_inner_size(752.0, 540.0)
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
        .expect("cannot start QuietShift Chat");
}
