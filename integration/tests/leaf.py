"""Exercise the portable launcher with no arguments inside an isolated desktop."""
from contextlib import closing
import json
import sqlite3
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from isolate import current_desktop

HERE = Path(__file__).resolve().parent


def need(ok, text):
    if not ok:
        raise RuntimeError(text)


def probe(pid, *actions):
    cmd = [sys.executable, '-B', HERE / 'native.py', str(pid), *actions]
    return json.loads(subprocess.check_output(cmd, timeout=5, env=dict(os.environ, LEAF_FOREGROUND='0')))


def test(root, tmp):
    need(current_desktop().startswith('LeafTest'), 'Run via isolate.py')
    env = dict(os.environ, TEMP=str(tmp), TMP=str(tmp), LOCALAPPDATA=str(tmp), LEAF_FOREGROUND='0')
    database = tmp / 'QuietShift/Leaf-0.6.0/jobs/tasks.sqlite'

    def read_task():
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as db:
            row, = db.execute('SELECT key,workerPid,seq,state,result FROM tasks').fetchall()
            return row
    process = subprocess.Popen([root / '折页.exe'], cwd=tmp, env=env)
    start = time.monotonic()
    windows = []
    try:
        while time.monotonic() - start < 65 and process.poll() is None and len(windows) < 4:
            time.sleep(0.22)
            for marker in tmp.glob('quietshift-leaf-*/cache/.session-*/.quietshift-session'):
                try:
                    content = marker.read_text(encoding='ascii')
                except FileNotFoundError:
                    continue
                if not content.startswith('quietshift/session/1 '):
                    continue
                pid = int(content.split()[1])
                if windows and windows[-1]['pid'] == pid:
                    continue
                rows = probe(pid)
                if len(rows) != 1 or not rows[0]['active']:
                    continue
                version = len(windows) + 1
                if version > 1:
                    cache = marker.parent.parent / 'current.qsu'
                    if not cache.is_file() or cache.read_bytes() != (root / f'versions/{version}.qsu').read_bytes():
                        continue
                    prev = windows[-1]
                    need(time.monotonic() - start >= 6, 'Normal entrypoint offered the update too early')
                    need(prev['hwnd'] != rows[0]['hwnd'] and prev['rect'] == rows[0]['rect'], 'Geometry')
                    need(not probe(prev['pid']), 'Old window still visible')
                windows.append(rows[0])
                print('PASS native v', version, 'PID', pid, 'HWND', rows[0]['hwnd'], rows[0]['rect'], flush=True)
                break
        need(len(windows) == 4, 'Expected four active editor processes in sequence')
        key, worker, seq, state, _ = read_task()
        need(state == 'running' and 0 < seq < 90, 'Expected a live original task')
        probe(windows[-1]['pid'], 'close')
        need(process.wait(timeout=12) == 0, 'Launcher did not exit cleanly')
        need(not list(tmp.glob('quietshift-leaf-*')), 'Session cleanup')
        time.sleep(1.3)
        need(read_task()[2] > seq, 'No progress after manually closing EXE')
        process = subprocess.Popen([root / '折页.exe'], cwd=tmp, env=env)
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            live = [w for w in json.loads(subprocess.check_output(
                [sys.executable, '-B', HERE / 'native.py', str(process.pid), 'tree'], timeout=5, env=env))
                    if w['active']]
            if live:
                windows.append(live[0])
                break
            time.sleep(0.15)
        need(len(windows) == 5, 'Missing new window')
        while time.monotonic() < deadline and read_task()[3] == 'running':
            time.sleep(0.2)
        name, pid, end, state, data = read_task()
        need((name, pid, state) == (key, worker, 'completed') and end > 90, 'Changed task on reopen')
        need(json.loads(data)['bytes'] > 150000, 'Missing encoded image')
        # While the same task finishes, a new round of editor handovers may start.
        for _ in range(25):
            rows = json.loads(subprocess.check_output(
                [sys.executable, '-B', HERE / 'native.py', str(process.pid), 'tree'], timeout=5, env=env))
            if len(rows) == 1 and rows[0]['active']:
                windows.append(rows[0])
                probe(rows[0]['pid'], 'close')
                break
            time.sleep(0.2)
        need(process.wait(timeout=12) == 0 and not list(tmp.glob('quietshift-leaf-*')), 'Reopened app cleanup')
        print('PASS normal Leaf EXE, commits 2, 3, 4, close, restart, one job', worker, seq, '->', end)
    finally:
        if process.poll() is None:
            for row in reversed(windows):
                if probe(row['pid']):
                    probe(row['pid'], 'close')
                    break
            process.wait(timeout=12)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='leaf-normal-') as temp:
        test(Path(sys.argv[1]).resolve(), Path(temp))
