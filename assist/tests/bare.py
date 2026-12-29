"""A clean installed CLI, no custom adapter, no driver in the Tk image."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import closing
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from tempfile import TemporaryDirectory
import sqlite3

from frame import GuiInfo, user, current_desktop, capture

user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]


def need(ok, message):
    if not ok:
        raise RuntimeError(message)


def wait(proc, action, timeout=14):
    until = time.monotonic() + timeout
    while time.monotonic() < until and proc.poll() is None:
        try:
            result = action()
            if result:
                return result
        except FileNotFoundError:
            pass
        time.sleep(.05)
    raise TimeoutError(f'No result for {action}, status {proc.poll()}')


def key(window, code):
    tid = user.GetWindowThreadProcessId(window, None)
    gui = GuiInfo(size=c.sizeof(GuiInfo))
    need(user.GetGUIThreadInfo(tid, c.byref(gui)) and gui.active == window and
         (gui.focus == window or user.IsChild(window, gui.focus)), 'No input focus')
    scan = user.MapVirtualKeyW(code, 0)
    for msg, flags in [(0x100, 0), (0x101, 0xc0000000)]:
        need(user.PostMessageW(gui.focus, msg, code, flags | (scan << 16) | 1), 'Message delivery')
    time.sleep(.06)


def close(hwnd):
    need(user.PostMessageW(hwnd, 0x10, 0, 0), 'Close delivery')


def run(root, cli, report):
    need(current_desktop().startswith('LeafTest'), 'Run on a private Windows desktop')
    with TemporaryDirectory(prefix='qs-clean-') as folder:
        home = Path(folder)
        profile = home/'QuietShift/Assist/app-quietshift.assist.ledger'
        db = profile/'application.db'
        lock = str(profile/'application.db.qs-lock')
        feed = root/'quietshift/feed'
        active = feed/'latest.qsu'
        previous = active.read_bytes()
        active.unlink()
        evidence = {'windows': [], 'records': []}
        proc = None

        def current(version):
            markers = list(profile.glob('cache/.session-*/.quietshift-session'))
            if len(markers) != 1:
                return
            tokens = markers[0].read_text('ascii').split()
            if not tokens or tokens[0] != 'quietshift/session/1':
                return
            if version == 2 and (profile/'cache/current.qsu').read_bytes() != previous:
                return
            result = capture([int(tokens[1])], lock)
            rows = [x for x in result['windows'] if x['visible'] and x['active'] and x['title'] == 'Expense Tracker']
            if len(rows) == 1 and result['blocked']:
                return rows[0]

        def rows():
            with closing(sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)) as conn:
                return conn.execute('SELECT amount_cents,category FROM expenses ORDER BY id').fetchall()

        try:
            with (home/'log').open('wb') as log:
                proc = subprocess.Popen([*cli, 'start', root], cwd=home, env=dict(os.environ,
                    LOCALAPPDATA=folder, PYTHONUTF8='1'), stdout=log, stderr=subprocess.STDOUT)
            v1 = wait(proc, lambda: current(1))
            time.sleep(.15)
            for keycode in [ord('2'), ord('3'), 0xbe, ord('6'), ord('0')]:
                key(v1['hwnd'], keycode)
            time.sleep(.2)
            need(not rows(), 'Premature write')
            active.write_bytes(previous)
            v2 = wait(proc, lambda: current(2))
            need(v1['pid'] != v2['pid'] and v1['rect'] == v2['rect'], 'Unexpected handover')
            key(v2['hwnd'], 13)
            data = wait(proc, rows, 4)
            need(data == [(2360, 'Food')], str(data))
            close(v2['hwnd'])
            need(proc.wait(timeout=12) == 0, 'CLI exit')
            need(not capture([], lock)['blocked'], 'Writer lock not released')
            evidence.update(windows=[v1, v2], records=data)
            report.write_text(json.dumps(evidence, indent=2)+'\n', encoding='utf8')
            print('PASS installed CLI', v1['pid'], '->', v2['pid'], data)
        except BaseException:
            if (home/'log').is_file():
                print((home/'log').read_text('utf8', errors='replace'))
            raise
        finally:
            if not active.exists():
                active.write_bytes(previous)
            if proc and proc.poll() is None:
                for marker in profile.glob('cache/.session-*/.quietshift-session'):
                    try:
                        pid = int(marker.read_text('ascii').split()[1])
                        wins = capture([pid], lock)['windows']
                        for row in wins:
                            if row['visible']:
                                close(row['hwnd'])
                        if proc.poll() is None:
                            try:
                                proc.wait(timeout=2)
                            except subprocess.TimeoutExpired:
                                if marker.exists() and capture([pid], lock)['windows']:
                                    import signal
                                    os.kill(pid, signal.SIGTERM)
                    except FileNotFoundError:
                        pass
                proc.wait(timeout=10)


if __name__ == '__main__':
    run(Path(sys.argv[1]), sys.argv[3:], Path(sys.argv[2]))
