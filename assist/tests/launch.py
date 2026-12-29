"""Exercise stock EXEs on a private desktop with an empty local profile, without the test driver."""
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import os
import sqlite3
import subprocess
import time

from bare import close, key, need, wait
from frame import capture, current_desktop


def picture(hwnd, file):
    # Only used on the synthetic trial ledger. Never capture the desktop.
    import ctypes
    import win32gui
    import win32ui
    from PIL import Image
    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
    width, height = right-left, bottom-top
    dc = win32gui.GetWindowDC(hwnd)
    src = win32ui.CreateDCFromHandle(dc)
    dst = src.CreateCompatibleDC()
    bmp = win32ui.CreateBitmap()
    bmp.CreateCompatibleBitmap(src, width, height)
    old = dst.SelectObject(bmp)
    try:
        need(ctypes.windll.user32.PrintWindow(hwnd, dst.GetSafeHdc(), 2), 'PrintWindow')
        image = Image.frombuffer('RGB', (width, height), bmp.GetBitmapBits(True), 'raw', 'BGRX', 0, 1)
        image.save(file)
    finally:
        dst.SelectObject(old)
        win32gui.DeleteObject(bmp.GetHandle())
        dst.DeleteDC()
        src.DeleteDC()
        win32gui.ReleaseDC(hwnd, dc)


def query(file):
    with closing(sqlite3.connect(file.as_uri()+'?mode=ro', uri=True)) as db:
        need(db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'SQLite integrity')
        return db.execute('SELECT amount_cents, category FROM expenses ORDER BY id').fetchall()


def run(home, app, env, tour, again=False, photos=None):
    parent = home/'QuietShift/Ledger-0.9.8'
    exe = app/('体验连续升级.exe' if tour else '简账.exe')
    p = subprocess.Popen([exe], cwd=home, env=env)
    profile = None
    seen = []

    def inspect(v):
        markers = list(profile.glob('cache/.session-*/.quietshift-session'))
        if len(markers) != 1 or not lock.exists():
            return
        live = profile/'cache/current.qsu'
        if v > 1 and (not live.is_file() or live.read_bytes() != (app/f'quietshift/versions/{v}.qsu').read_bytes()):
            return
        pid = int(markers[0].read_text('ascii').split()[1])
        info = capture([pid], lock)
        windows = {r['kind']: r for r in info['windows'] if r['visible']}
        if len(windows) != 2 or not any(w['active'] for w in windows.values()) or not info['blocked']:
            return
        if not windows['ledger']['title'].endswith(f'v{v}'):
            return
        if tour and len(query(db)) < 48:
            return
        return pid, windows

    try:
        profile = wait(p, lambda: next(parent.glob('Tour-*'), None)) if tour else parent/'Ledger'
        lock = profile/'application.db.qs-lock'
        db = profile/'application.db'
        for v in ([1, 2, 3, 4] if tour else [4] if again else [1, 4]):
            pid, windows = wait(p, lambda: inspect(v), 25)
            need(not any(prev[0] == pid for prev in seen), 'Host reused')
            if seen:
                for name in windows:
                    need(windows[name]['rect'] == seen[0][1][name]['rect'], 'Changed geometry')
            time.sleep(.12)
            seen.append((pid, windows))
            print(exe.name, v, pid, windows['ledger']['rect'], windows['memo']['rect'], flush=True)
            if tour:
                need(len(query(db)) == 48 and '三明治' in (profile/'备忘.txt').read_text('utf8'), 'Samples')
                if photos and v in (2, 4):
                    for name, row in windows.items():
                        picture(row['hwnd'], photos/f'{name}{v}.png')
            elif not again and v == 1:
                need(not query(db), 'Empty ledger')
                for code in [ord('4'), ord('2'), 0xbe, ord('8'), ord('0')]:
                    key(windows['ledger']['hwnd'], code)
            else:
                if not again:
                    need(not query(db), 'No speculative save')
                    key(windows['ledger']['hwnd'], 13)
                need(wait(p, lambda: query(db), 3) == [(4280, '餐饮')], 'Saved amount')
        close(seen[-1][1]['ledger']['hwnd'])
        need(p.wait(timeout=15) == 0, 'Launcher exit')
        need(not capture([], lock)['blocked'] and not list(profile.glob('cache/.session-*')), 'Host cleanup')
        need(len(query(db)) == (48 if tour else 1), 'Unexpected entries')
    finally:
        if p.poll() is None and profile:
            for _ in range(40):
                if p.poll() is not None:
                    break
                for marker in profile.glob('cache/.session-*/.quietshift-session'):
                    try:
                        pid = int(marker.read_text('ascii').split()[1])
                        for win in capture([pid], lock)['windows']:
                            if win['visible'] and win['kind'] == 'ledger':
                                close(win['hwnd'])
                    except (IndexError, FileNotFoundError):
                        pass
                time.sleep(.15)
            p.wait(timeout=12)


def main(app, photos):
    need(current_desktop().startswith('LeafTest'), 'Use integration/tests/isolate.py')
    if photos:
        photos.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix='qs-clean-') as tmp:
        home = Path(tmp)
        env = dict(os.environ, PATH=str(Path(os.environ['SystemRoot'])/'System32'), LOCALAPPDATA=tmp, TEMP=tmp, TMP=tmp)
        out = subprocess.check_output([app/'简账.exe', '--self-test'], cwd=home, env=env, timeout=70).decode('utf8')
        record, = [json.loads(s[5:]) for s in out.splitlines() if s.startswith('PASS ')]
        need(record['result']['origin'] == 2 and [v for v, _ in record['history']] == [1, 2, 3, 4], 'Self-test')
        run(home, app, env, True, photos=photos)
        run(home, app, env, False)
        run(home, app, env, False, again=True)
        need(not list(home.glob('qs-ledger-feed-*')) and not list(home.glob('qs-verify-*')), 'Temp files')
        print('PASS physical windows, tour, 42.80 across upgrade and restart, no leftover leases')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--photos', type=Path)
    opts = parser.parse_args()
    main(opts.app.resolve(), opts.photos)
