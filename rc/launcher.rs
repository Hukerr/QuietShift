#![windows_subsystem = "windows"]

use std::io;
use std::os::windows::process::CommandExt;
use std::process::Command;

#[link(name = "user32")]
extern "system" {
    fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
}

fn run(quiet: bool) -> io::Result<()> {
    let exe = std::env::current_exe()?;
    let home = exe.parent().unwrap();
    let mut command = Command::new(home.join("runtime/node.exe"));
    command
        .current_dir(home)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .creation_flags(0x08000000);
    if cfg!(demo) {
        command.arg("demo.cjs");
        if quiet {
            command.arg("--no-browser");
        }
    } else {
        command.args(["rc/cli.cjs", "studio"]);
        if !quiet {
            command.arg("--open");
        }
    }
    let output = command.output()?;
    if !output.status.success() {
        let text = String::from_utf8_lossy(&output.stderr);
        return Err(io::Error::other(text.chars().take(500).collect::<String>()));
    }
    Ok(())
}

fn main() {
    let quiet = std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--no-browser");
    if let Err(e) = run(quiet) {
        if quiet {
            eprintln!("{e}");
        } else {
            let caption = "QuietShift Studio RC1\0".encode_utf16().collect::<Vec<_>>();
            let body = format!("请检查是否已完整解压、端口是否空闲，或程序是否已启动。\n\n{e}\0")
                .encode_utf16()
                .collect::<Vec<_>>();
            unsafe { MessageBoxW(0, body.as_ptr(), caption.as_ptr(), 0x10) };
        }
        std::process::exit(1);
    }
}
