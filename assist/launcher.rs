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
        .arg("ledger.cjs")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .creation_flags(0x08000000);
    let flags = std::env::args_os().skip(1).collect::<Vec<_>>();
    if test {
        cmd.arg("--self-test");
    } else {
        if cfg!(tour) || flags.iter().any(|f| f == "--tour") {
            cmd.arg("--tour");
        }
        if flags.iter().any(|f| f == "--notify") {
            cmd.arg("--notify");
        }
    }
    let output = cmd.output()?;
    if !output.status.success() {
        let text = String::from_utf8_lossy(&output.stderr);
        return Err(io::Error::other(text.chars().take(800).collect::<String>()));
    }
    if test {
        io::stdout().write_all(&output.stdout)?;
    }
    Ok(())
}

fn main() {
    let test = std::env::args_os().nth(1).is_some_and(|a| a == "--self-test");
    if let Err(e) = run(test) {
        if test {
            eprintln!("{e}");
        } else {
            let title = "简账 · QuietShift\0".encode_utf16().collect::<Vec<_>>();
            let body = format!("无法运行简账，请完整解压后打开，并检查同一账本是否已打开。\n\n{e}\0")
                .encode_utf16().collect::<Vec<_>>();
            unsafe { MessageBoxW(0, body.as_ptr(), title.as_ptr(), 0x10) };
        }
        std::process::exit(1);
    }
}
