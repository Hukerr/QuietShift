"""Smoke-test the shipped entrypoints with ordinary windows and scratch app data."""
import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PROBE = Path(__file__).resolve().parents[2] / "desktop" / "tests" / "probe.py"


def check(condition, task):
    if not condition:
        raise AssertionError(task)


def probe(pid, close=False):
    return json.loads(subprocess.check_output([
        sys.executable, "-B", str(PROBE), str(pid), *(["close"] if close else [])
    ], creationflags=subprocess.CREATE_NO_WINDOW))


def isolated(package, spaced, minimized):
    """Run smoke checks on a dedicated Windows desktop without changing the input desktop."""
    import ctypes as c
    import uuid
    from ctypes import wintypes as w

    user = c.WinDLL("user32", use_last_error=True)
    user.CreateDesktopW.argtypes = [w.LPCWSTR, w.LPCWSTR, c.c_void_p, w.DWORD, w.DWORD, c.c_void_p]
    user.CreateDesktopW.restype = w.HANDLE
    user.CloseDesktop.argtypes = [w.HANDLE]
    user.CloseDesktop.restype = w.BOOL
    info = subprocess.STARTUPINFO()
    info.lpDesktop = "QuietShiftTest" + uuid.uuid4().hex
    rights = 0x0001 | 0x0002 | 0x0040 | 0x0080  # read objects, create windows, enumerate, write objects
    handle = user.CreateDesktopW(info.lpDesktop, None, None, 0, rights, None)
    if not handle:
        raise c.WinError(c.get_last_error())
    try:
        subprocess.run([
            sys.executable, "-u", "-X", "utf8", "-B", str(Path(__file__).resolve()),
            str(package.resolve()), *(["--spaced"] if spaced else []), *(["--minimized"] if minimized else []),
        ], startupinfo=info, check=True)
    finally:
        if not user.CloseDesktop(handle):
            raise c.WinError(c.get_last_error())


def arguments(package, env):
    """Check the shipped binaries at the Node boundary without taking desktop focus."""
    root = Path(env["LOCALAPPDATA"]) / "路径含空格 QuietShift"
    (root / "chat").mkdir(parents=True)
    (root / "runtime").mkdir()
    shutil.copyfile(package / "runtime/node.exe", root / "runtime/node.exe")
    # Record only the arguments and the presence of these three test settings.
    (root / "chat/main.cjs").write_text("""
const fs = require('node:fs');
fs.writeFileSync('entry.json', JSON.stringify({
  args: process.argv.slice(2),
  inherited: ['NODE_OPTIONS', 'QS_CHAT_AI', 'QS_CHAT_HOSTS'].filter(k => k in process.env)
}), { flag: 'wx' });
""", encoding="utf-8")
    settings = dict(env, NODE_OPTIONS="--no-warnings", QS_CHAT_AI="placeholder", QS_CHAT_HOSTS="placeholder")
    for name, demo in [("澄言.exe", False), ("体验自动升级.exe", True)]:
        exe = root / name
        shutil.copyfile(package / name, exe)
        for spaced in [False, True]:
            args = ["--demo", "--ignored", *(["--spaced"] if spaced else [])]
            subprocess.run([exe, *args], cwd=root.parent, env=settings, check=True, timeout=15)
            report = root / "entry.json"
            result = json.loads(report.read_bytes())
            report.unlink()
            expected = ["--demo", *(["--spaced"] if spaced else [])] if demo else []
            check(result == {"args": expected, "inherited": []}, (name, args, result))
            print("Native arguments", name, expected, flush=True)


def minimize(pid):
    import ctypes as c
    windows = probe(pid)
    check(len(windows) == 1, "expected one test window")
    c.windll.user32.ShowWindow(c.c_void_p(windows[0]["hwnd"]), 6)  # SW_MINIMIZE
    check(probe(pid)[0]["minimized"], "test window not minimized")


def session(dir_path, env, demo, spaced=False, minimized=False):
    entry = dir_path / ("体验自动升级.exe" if demo else "澄言.exe")
    env = dict(env)
    if demo:
        # Never send a demo prompt to an inherited external configuration.
        env["QS_CHAT_URL"] = "http://127.0.0.1:1/not-the-model"
    proc = subprocess.Popen([entry, *(["--spaced"] if spaced else [])], cwd=env["LOCALAPPDATA"], env=env)
    data = Path(env["LOCALAPPDATA"]) / "QuietShift"
    old, current = None, None
    live_prefix = ""
    held_trial = False
    folder = None
    visited = []
    released = {}
    try:
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError(f"early exit of {entry.name}, code={proc.returncode}, first={old}, last={current}")
            time.sleep(0.15)
            dirs = list((data / "Chat-Demo").glob("run-*")) if demo else [data / "Chat"]
            if not dirs:
                continue
            folder = dirs[0]
            versions = folder / "versions"
            for marker in versions.glob(".session-*/.quietshift-session"):
                try:
                    pid = int(marker.read_text().split()[-1])
                except (OSError, IndexError, ValueError):
                    continue
                windows = probe(pid)
                if not windows:
                    continue
                if old is None:
                    old = pid
                    if minimized:
                        minimize(pid)
                elif minimized:
                    check(pid == old and windows[0]["minimized"], "upgrade interrupted a minimized window")
                if pid != current:
                    print("Visible PID", pid, "elapsed", round(time.monotonic() - deadline + 90, 2), flush=True)
                current = pid
            if not current:
                continue
            if not demo:
                break
            for file, seen in ((folder / "channel/latest.qsu", released), (versions / "current.qsu", visited)):
                try:
                    with file.open("rb") as handle:
                        header = handle.read(128)[64:].split(b"\n")
                except FileNotFoundError:
                    continue
                check(header[:2] == [b"quietshift/1", b"quietshift.chat.windows.x64"], "wrong component")
                version = int(header[2])
                if file.name == "latest.qsu":
                    seen.setdefault(version, time.monotonic())
                elif not seen or seen[-1] != version:
                    seen.append(version)
            if minimized:
                check(not visited, "version committed while minimized")
            if 4 not in released and not visited:
                continue
            confirmed = current != old and visited[-1:] == [4]
            if minimized and not held_trial and (versions / "trial.qsu").is_file():
                with (versions / "trial.qsu").open("rb") as trial:
                    if trial.read(128)[64:].splitlines()[2] == b"4":
                        markers = list(versions.glob(".session-*/.quietshift-session"))
                        held_trial = len(markers) == 2
            db = sqlite3.connect((folder / "chat.sqlite").as_uri() + "?mode=ro", uri=True)
            try:
                row = db.execute("SELECT body,status,seq FROM messages WHERE role='assistant'").fetchone()
                check(row is not None, "expected automatic local model request")
                if row[1] == "sending":
                    if not live_prefix and (held_trial if minimized else confirmed):
                        print("v4 waiting while minimized" if minimized else "v4 confirmed", row[2], flush=True)
                        live_prefix = row[0]
                elif row[1] == "complete":
                    if minimized:
                        check(held_trial and current == old and probe(old)[0]["minimized"], "missing waiting v4")
                    elif not confirmed:
                        raise AssertionError(f"generation finished before v4 took over, confirmed={visited}, "
                                             f"window={probe(current)}, trial={(versions / 'trial.qsu').exists()}")
                    check(live_prefix and row[0].startswith(live_prefix), "no live prefix in the expected state")
                    check(len(row[0]) > len(live_prefix), "no later token")
                    check(db.execute("SELECT count(*) FROM threads").fetchone()[0] == 2, "threads")
                    check(db.execute("SELECT count(*) FROM files").fetchone()[0] == 1, "attachment")
                    check(db.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "integrity")
                    print("Natural stop", row[2], "chunks", len(row[0]), "characters", flush=True)
                    break
                else:
                    raise RuntimeError(f"unexpected model state {row[1]}")
            finally:
                db.close()
        else:
            raise TimeoutError(f"{entry.name}, released={list(released)}, confirmed={visited}, last={current}")
        if demo:
            check(visited == sorted(set(visited)), "repeated or decreasing commit")
            if spaced:
                check(list(released) == [2, 3, 4], "expected three releases")
                check(released[4] - released[2] > 4, "expected spaced mode")
            print("Spaced" if spaced else "Burst", "confirmed", visited, flush=True)
        print("Native entrypoint", entry.name, old, "->", current, flush=True)
    finally:
        if current and probe(current):
            probe(current, close=True)
        try:
            code = proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            proc.kill()
            raise
        check(code == 0, f"launcher exit {code}")
    check((folder / "chat.sqlite").is_file(), "database missing")
    check(not list((folder / "versions").glob(".session-*")), "leaked host session")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("package", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--spaced", action="store_true", help="Exercise the slow publishing schedule alone")
    mode.add_argument("--minimized", action="store_true", help="Check that a minimized demo defers adoption")
    mode.add_argument("--args-only", action="store_true", help="Test launcher arguments without opening a window")
    parser.add_argument("--isolated", action="store_true", help="Use a separate Windows desktop for smoke checks")
    args = parser.parse_args()
    if args.isolated:
        if args.args_only:
            parser.error("--args-only does not create any windows")
        isolated(args.package, args.spaced, args.minimized)
        sys.exit(0)
    with tempfile.TemporaryDirectory(prefix="qs-launch-") as root:
        env = {k: v for k, v in os.environ.items() if not k.startswith("QS_CHAT_")}
        env["LOCALAPPDATA"] = root
        if args.args_only:
            arguments(args.package.resolve(), env)
        else:
            if not args.spaced and not args.minimized:
                session(args.package.resolve(), env, False)
            session(args.package.resolve(), env, True, args.spaced or args.minimized, args.minimized)
