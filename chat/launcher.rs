#![windows_subsystem = "windows"]

use std::io;
use std::os::windows::process::CommandExt;
use std::process::Command;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
}

fn launch() -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().unwrap();
    let mut cmd = Command::new(dir.join("runtime/node.exe"));
    cmd.current_dir(dir)
        .arg("chat/main.cjs")
        .env_remove("QS_CHAT_AI")
        .env_remove("QS_CHAT_HOSTS")
        .env_remove("NODE_OPTIONS")
        .creation_flags(0x08000000); // CREATE_NO_WINDOW
    if cfg!(showcase) {
        cmd.arg("--demo");
        if std::env::args_os().skip(1).any(|arg| arg == "--spaced") {
            cmd.arg("--spaced");
        }
    }
    let output = cmd.output()?;
    if !output.status.success() {
        let msg = String::from_utf8_lossy(&output.stderr);
        return Err(io::Error::other(msg.chars().take(600).collect::<String>()));
    }
    Ok(())
}

fn main() {
    if let Err(error) = launch() {
        let title: Vec<u16> = "QuietShift · 澄言\0".encode_utf16().collect();
        let text: Vec<u16> =
            format!("无法打开工作区。请确认程序已完整解压并且没有重复启动。\n\n{error}\0")
                .encode_utf16()
                .collect();
        unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x10) };
        std::process::exit(1);
    }
}
