"""Run both the self-test and the unmodified EXE on a private Windows desktop."""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
HELPERS = HERE.parents[1] / 'integration/tests'
sys.path.insert(0, str(HELPERS))
from isolate import current_desktop  # noqa: E402


def need(value, why):
    if not value:
        raise RuntimeError(why)


def probe(pid, *actions):
    cmd = [sys.executable, '-B', HERE / 'probe.py', str(pid), *actions]
    return json.loads(subprocess.check_output(cmd, env=dict(os.environ, PYTHONPATH=str(HELPERS)), timeout=8))


def run(root, tmp):
    need(current_desktop().startswith('LeafTest'), 'Use isolate.py')
    app = root / '织笺.exe'
    # Do not allow the portable application to rely on the build machine's Python or Node.
    env = dict(os.environ, TEMP=str(tmp), TMP=str(tmp), LOCALAPPDATA=str(tmp),
               PATH=str(Path(os.environ['SystemRoot']) / 'System32'))
    out = subprocess.check_output([app, '--self-test'], cwd=tmp, env=env, timeout=65).decode('utf8')
    checks = [row.split() for row in out.splitlines() if row.startswith('CHECK ')]
    need([r[1:3] for r in checks] == [['2', 'tauri'], ['3', 'python'], ['4', 'tauri']], 'Missing handover')
    print(out, flush=True)
    drawing = '8b5423451b2e1b25beeba6366609cd14a88c5fb01ec540ad7af2ca202fbc99aa'
    finished = [line.split() for line in out.splitlines() if line.startswith('PASS ')]
    need(len({r[3] for r in checks}) == 1 and finished == [['PASS', checks[0][3], drawing]],
         'Worker and drawing')
    need(out.splitlines()[-1].startswith('closed 4 '), 'Self-test did not close version 4')
    need(not list(tmp.glob('quietshift-weave-*')), 'Self-test cleanup')
    start = time.monotonic()
    windows, progress = [], []
    last_seen = {}
    reported = 0
    process = subprocess.Popen([app], cwd=tmp, env=env)
    try:
        while process.poll() is None and time.monotonic()-start < 55 and len(windows) < 4:
            time.sleep(.17)
            # Inspect only our private desktop. A lost native focus and a failed
            # process start are different causes for an update to stay pending.
            if time.monotonic()-start >= reported:
                reported += 1
                if windows:
                    pid = windows[-1]['pid']
                    now = probe(pid)
                    if now != last_seen.get(pid):
                        print('Window at', reported, 's', pid, now, flush=True)
                        last_seen[pid] = now
            for marker in tmp.glob('quietshift-weave-*/cache/.session-*/.quietshift-session'):
                try:
                    raw = marker.read_text(encoding='ascii')
                except FileNotFoundError:
                    continue
                if not raw.startswith('quietshift/session/1 '):
                    continue
                pid = int(raw.split()[1])
                if any(p['pid'] == pid for p in windows):
                    continue
                rows = probe(pid)
                if rows != last_seen.get(pid):
                    print('Candidate at', round(time.monotonic()-start, 1), 's', pid, rows, flush=True)
                    last_seen[pid] = rows
                if len(rows) != 1 or not rows[0]['active'] or not rows[0]['visible']:
                    continue
                v = len(windows) + 1
                cache = marker.parent.parent
                if v > 1:
                    live = cache / 'current.qsu'
                    expected = root / f'quietshift/feed/versions/{v}.qsu'
                    if not live.exists() or live.read_bytes() != expected.read_bytes() or probe(windows[-1]['pid']):
                        continue
                    need(time.monotonic()-start >= 4 * (v-1), 'Unexpected automatic release time')
                    need(all(abs(a-b) <= 2 for a, b in zip(rows[0]['rect'], windows[0]['rect'])), 'Frame drift')
                database = cache.parent / 'events/tasks.sqlite'
                with closing(sqlite3.connect(database.as_uri()+'?mode=ro', uri=True)) as db:
                    result = db.execute('SELECT key, workerPid, seq, state FROM tasks').fetchall()
                if not result or not result[0][1]:
                    continue
                row, = result
                need(row[0] == 'sunset' and row[3] == 'running', 'Wrong task or already stopped')
                need(not progress or row[1] == progress[0][1] and row[2] > progress[-1][2], 'Task reset')
                windows.append(rows[0])
                progress.append(row)
                print('PASS normal EXE', v, rows[0], row, flush=True)
                break
        need(len(windows) == 4, 'Missing windows')
        probe(windows[-1]['pid'], 'close')
        need(process.wait(timeout=15) == 0, 'Normal close')
        need(not list(tmp.glob('quietshift-weave-*')), 'Temporary files remain after close')
    finally:
        if process.poll() is None:
            for win in reversed(windows):
                if probe(win['pid']):
                    probe(win['pid'], 'close')
                    break
            process.wait(timeout=12)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='weave-exe-') as temp:
        run(Path(sys.argv[1]).resolve(), Path(temp))
