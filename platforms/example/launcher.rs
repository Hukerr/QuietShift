#![windows_subsystem = "windows"]

use std::io::{self, Write};
use std::os::windows::process::CommandExt;
use std::process::Command;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
}

fn run(test: bool) -> io::Result<()> {
    let path = std::env::current_exe()?;
    let root = path.parent().unwrap();
    let mut cmd = Command::new(root.join("runtime/node.exe"));
    cmd.current_dir(root)
        .arg("start.cjs")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .creation_flags(0x08000000);
    if test {
        cmd.arg("--self-test");
    }
    let out = cmd.output()?;
    if !out.status.success() {
        let message = String::from_utf8_lossy(&out.stderr);
        return Err(io::Error::other(
            message.chars().take(800).collect::<String>(),
        ));
    }
    if test {
        io::stdout().write_all(&out.stdout)?;
    }
    Ok(())
}

fn main() {
    let test = std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--self-test");
    if let Err(error) = run(test) {
        if test {
            eprintln!("{error}");
        } else {
            let title: Vec<u16> = "织笺 · 升级体验\0".encode_utf16().collect();
            let message: Vec<u16> = format!("无法运行演示。请先完整解压体验包。\n\n{error}\0")
                .encode_utf16()
                .collect();
            unsafe { MessageBoxW(0, message.as_ptr(), title.as_ptr(), 0x10) };
        }
        std::process::exit(1);
    }
}
