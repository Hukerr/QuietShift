"""Black-box the two unmodified Windows entry points. Use an isolated desktop and user directory."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import os
import time
import tempfile
import sys
import sqlite3
import subprocess
import json
from contextlib import closing

from frame import current_desktop, capture, user


def need(ok, what):
    if not ok:
        raise RuntimeError(what)


def query(database, sql):
    with closing(sqlite3.connect(database.as_uri()+'?mode=ro', uri=True, timeout=2)) as conn:
        return conn.execute(sql).fetchall()


def inspect(profile, tour, expected, app):
    lock = profile/'library/writer.lock'
    markers = list(profile.glob('cache-*/.session-*/.quietshift-session'))
    if len(markers) != 1 or not lock.is_file():
        return
    marker, = markers
    cache = marker.parent.parent
    if expected > 1 and (not (cache/'current.qsu').is_file() or
                         (cache/'current.qsu').read_bytes() != (app/f'quietshift/versions/{expected}.qsu').read_bytes()):
        return
    if expected == 1 and (cache/'current.qsu').is_file():
        return
    signature = marker.read_text('ascii').split()
    if not signature:
        return
    need(signature[0] == 'quietshift/session/1', 'Host marker')
    pid = int(signature[1])
    captured = capture([pid], str(lock))
    live = {r['kind']: r for r in captured['windows'] if r['visible']}
    if len(live) != 1 + tour or not any(r['active'] for r in live.values()):
        return
    need(captured['blocked'] == 32 and 'note' in live, 'Writer or main window missing')
    title = c.create_unicode_buffer(260)
    user.GetWindowTextW(live['note']['hwnd'], title, len(title))
    need(title.value.endswith(f'v{expected}'), 'Wrong window title')
    rows = query(profile/'tasks/tasks.sqlite', 'select type,workerPid,seq,state from tasks order by type')
    if tour and (len(rows) < 2 or any(r[2] == 0 for r in rows)):
        return
    if tour:
        need(live['assistant'] and [r[0] for r in rows] == ['chat', 'file'] and rows[0][1] == rows[1][1],
             'Expected both tasks')
    else:
        need(not rows, 'Started demo in private notebook')
    return pid, live, rows


def close(hwnd):
    user.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
    need(user.PostMessageW(hwnd, 0x10, 0, 0), 'WM_CLOSE failed')


def launch(app, home, env, tour, again=False):
    command = app/('体验连续升级.exe' if tour else '拾页.exe')
    process = subprocess.Popen([command], cwd=home, env=env)
    parent = home/'QuietShift/Pilot-0.9.5'
    profile = None
    hosts = []
    deadline = time.monotonic() + 90
    try:
        for v in ([5] if again else range(1, 6)):
            while process.poll() is None and time.monotonic() < deadline:
                time.sleep(.12)
                if profile is None:
                    profile = next(parent.glob('Tour-*'), None) if tour else parent/'Notebook'
                if profile:
                    try:
                        row = inspect(profile, tour, v, app)
                    except FileNotFoundError:
                        continue
                    if row:
                        print('Tour' if tour else 'Notebook', v, row[0], row[2], flush=True)
                        need(all(r[0] != row[0] for r in hosts), 'Reused host')
                        if hosts:
                            for key in row[1]:
                                need(hosts[0][1][key]['rect'] == row[1][key]['rect'], 'Window drift')
                        hosts.append(row)
                        break
            else:
                raise RuntimeError(f'No visible version {v} for {command}, exit {process.poll()}')
        if tour:
            need(len({r[2][0][1] for r in hosts}) == 1, 'Changed worker')
            while time.monotonic() < deadline:
                rows = query(profile/'tasks/tasks.sqlite', 'select state from tasks')
                if all(s == 'completed' for s, in rows):
                    break
                time.sleep(.1)
            else:
                raise RuntimeError('Incomplete tasks')
            notes = query(profile/'library/notes.sqlite3', 'select title,content from notes')
            need(len(notes) == 1 and notes[0][0] == '在版本之间，继续写下去' and '海边手记' in notes[0][1], 'Guide')
        close(hosts[-1][1]['note']['hwnd'])
        need(process.wait(timeout=16) == 0, 'Window did not exit')
        need(capture([], str(profile/'library/writer.lock'))['blocked'] == 0, 'Writer not released')
        need(not list(profile.glob('cache-*/.session-*')), 'Host tree still present')
        need(query(profile/'library/notes.sqlite3', 'PRAGMA integrity_check') == [('ok',)], 'Invalid library')
        if tour:
            need(not list((profile/'tasks').glob('*.bin')), 'Generated transfer files left over')
    finally:
        if process.poll() is None and profile is not None:
            for _ in range(40):
                if process.poll() is not None:
                    break
                for marker in profile.glob('cache-*/.session-*/.quietshift-session'):
                    try:
                        pid = int(marker.read_text('ascii').split()[1])
                        for win in capture([pid], str(profile/'library/writer.lock'))['windows']:
                            if win['visible'] and win['kind'] == 'note':
                                close(win['hwnd'])
                    except (FileNotFoundError, IndexError):
                        continue
                time.sleep(.18)
            process.wait(timeout=10)


def main(app):
    need(current_desktop().startswith('LeafTest'), 'Use integration/tests/isolate.py')
    with tempfile.TemporaryDirectory(prefix='qs-check-') as src:
        tmp = Path(src)
        env = dict(os.environ, PATH=str(Path(os.environ['SystemRoot'])/'System32'), LOCALAPPDATA=src, TEMP=src, TMP=src)
        if '--self-test' in sys.argv:
            out = subprocess.check_output([app/'拾页.exe', '--self-test'], cwd=tmp, env=env, timeout=100).decode('utf8')
            result, = [json.loads(s[5:]) for s in out.splitlines() if s.startswith('PASS ')]
            need(result['origin'] == 3 and [v for v, _ in result['history']] == [1, 2, 3, 4, 5], 'Self-test')
            need(not list(tmp.glob('qs-pilot-*')), 'Self-test directory')
            print('SELF', result, flush=True)
        else:
            launch(app, tmp, env, True)
            launch(app, tmp, env, False)
            launch(app, tmp, env, False, True)
        need(not list(tmp.glob('qs-feed-*')), 'Feed cleanup')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
