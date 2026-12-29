#![windows_subsystem = "windows"]
use std::io;
use std::os::windows::process::CommandExt;
use std::process::Command;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
}

fn main() {
    if let Err(e) = launch() {
        let title = "QuietShift · 晴笺\0".encode_utf16().collect::<Vec<_>>();
        let text = format!(
            "请完整解压后启动，并确认已安装 Microsoft Edge WebView2。\n\n{e}\0"
        ).encode_utf16().collect::<Vec<_>>();
        unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x10) };
        std::process::exit(1);
    }
}

fn launch() -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let home = exe.parent().unwrap();
    let runner = if home.join("run.cjs").is_file() {
        home.to_owned()
    } else {
        home.join("dist/QuietShift-Auto-win-x64")
    };
    let output = Command::new(runner.join("runtime/node.exe"))
        .current_dir(&runner)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .creation_flags(0x08000000)
        .arg("run.cjs")
        .output()?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr);
        return Err(io::Error::other(reason.chars().take(400).collect::<String>()));
    }
    Ok(())
}
