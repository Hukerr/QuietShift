//! Synchronous worker-thread bridge for an unprivileged Windows application.
//! Requires serde_json 1 and sha2 0.10. Keep project-specific validation in Rust.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn invoke(dir: &Path, args: &[&str], manifest: &[u8]) -> io::Result<Value> {
    if !dir.is_absolute() {
        return Err(io::Error::other("invalid bridge arguments"));
    }
    let bin = if cfg!(windows) { "node.exe" } else { "node" };
    let mut command = Command::new(dir.join("runtime").join(bin));
    command
        .current_dir(dir)
        .arg(dir.join("start.cjs"))
        .args(args)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for name in [
        "SystemRoot",
        "SystemDrive",
        "USERPROFILE",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "HOME",
        "LANG",
    ] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn()?;
    let mut input = child.stdin.take().expect("piped stdin");
    let data = manifest.to_vec();
    let writer = std::thread::spawn(move || input.write_all(&data));
    let end = Instant::now() + Duration::from_secs(30);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(40)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(io::Error::other("QuietShift timeout"));
            }
        }
    };
    writer
        .join()
        .map_err(|_| io::Error::other("stdin failed"))??;
    if !status.success() {
        return Err(io::Error::other("QuietShift bridge unavailable"));
    }
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .expect("piped stdout")
        .take(8193)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 8192 {
        return Err(io::Error::other("QuietShift response too large"));
    }
    Ok(serde_json::from_slice(&bytes)?)
}

/// Schedule this independently of app updates, including HTTP 304 and offline checks.
pub fn refresh_sdk(dir: &Path) -> io::Result<Value> {
    let status = invoke(dir, &["sdk", "check"], &[])?;
    if !status["enabled"].is_boolean()
        || ["policy", "active", "bundled"]
            .iter()
            .any(|key| status[*key].as_str().unwrap_or_default().is_empty())
    {
        return Err(io::Error::other("invalid SDK status"));
    }
    Ok(status)
}

pub fn inspect(dir: &Path, id: &str, current: &str, manifest: &[u8]) -> io::Result<Value> {
    if manifest.is_empty() || manifest.len() > 16 << 20 {
        return Err(io::Error::other("invalid bridge arguments"));
    }
    let offer = invoke(dir, &["native", current, "--stdin"], manifest)?;
    if offer["format"] != "quietshift/offer/1"
        || offer["id"] != id
        || offer["digest"] != format!("{:x}", Sha256::digest(manifest))
        || offer["sdk"].as_str().unwrap_or_default().is_empty()
        || offer["version"].as_u64().unwrap_or(0) == 0
        || !matches!(offer["status"].as_str(), Some("available" | "unchanged"))
    {
        return Err(io::Error::other("invalid QuietShift response"));
    }
    Ok(offer)
}
