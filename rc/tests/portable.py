"""Both Windows launchers, a real Studio deploy and a recoverable pair of Tk windows."""
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import hashlib
import json
import os
import sqlite3
import subprocess as sp
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'assist/tests'))
from bare import need, wait, close  # noqa: E402
from frame import capture, current_desktop  # noqa: E402


def rows(db):
    with closing(sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)) as con:
        need(con.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'Database consistency')
        return con.execute('SELECT * FROM expenses ORDER BY id').fetchall()


def run(app, temp, manual):
    need(current_desktop().startswith('LeafTest'), 'Run on an isolated Windows desktop only')
    env = dict(os.environ, TEMP=str(temp), TMP=str(temp), LOCALAPPDATA=str(temp),
               PATH=str(Path(os.environ['SystemRoot'])/'System32'))
    for name in ['QS_FEED_ORIGIN', 'QS_TLS_CERT', 'QS_FEED_BIND', 'QS_TLS_KEY', 'NODE_PATH', 'NODE_OPTIONS']:
        env.pop(name, None)

    def cmd(*args):
        out = sp.check_output([app/'qs.cmd', *args], cwd=temp, env=env, timeout=24)
        return out.decode('utf8').strip()

    def cli(*args):
        return json.loads(cmd(*args))

    need(cmd('--version') == '1.0.0-rc.1', 'CLI')
    manager = sp.Popen([app/'QuietShift Studio.exe', '--no-browser'], env=env, cwd=temp)
    session = temp/'QuietShift/RC1/operator.session.json'
    try:
        wait(manager, session.exists, 20)
        need(cli('stop')['ok'] and manager.wait(timeout=10) == 0, 'Management process')
        need(not session.exists(), 'Session cleanup')
    finally:
        if session.exists() and manager.poll() is None:
            cli('stop')
            manager.wait(timeout=10)
    print('PASS qs.cmd and QuietShift Studio.exe', flush=True)
    demo = sp.Popen([app/'体验发布.exe', '--no-browser'], cwd=temp, env=env)
    profiles = temp/'QuietShift/RC1-Demo'
    app_id = 'quietshift.demo.ledger'
    seen = []

    def view(version):
        markers = list(device.glob('cache/.session-*/.quietshift-session'))
        if len(markers) != 1 or not lock.exists() or not memo.exists():
            return
        if version > 1 and not (device/'cache/current.qsu').exists():
            return
        pid = int(markers[0].read_text('ascii').split()[1])
        ui = capture([pid], lock)
        both = {w['kind']: w for w in ui['windows'] if w['visible']}
        if len(both) == 2 and ui['blocked'] and any(w['active'] for w in both.values()) and (
                both['ledger']['title'].endswith('v'+str(version)) and len(rows(db)) == 48):
            return pid, both

    def state():
        return cli('status', app_id, '--session', session)

    def inspect(n):
        def ready():
            result = view(n)
            if not result:
                return
            if n > 1 and state()['stats']['success'] < n-1:
                return
            return result

        pid, windows = wait(demo, ready, 25)
        need(all(r[0] != pid for r in seen), 'Host PID unchanged')
        if seen:
            need(all(windows[k]['rect'] == seen[0][1][k]['rect'] for k in windows), 'Changed geometry')
        seen.append((pid, windows))
        conf = cli('inspect', device)
        need(conf['confirmed'] == n and conf['registered'] and conf['report'], 'Installation status')
        blob = device/('base/base.qsu' if n == 1 else 'cache/current.qsu')
        status = state()
        need(hashlib.sha256(blob.read_bytes()).hexdigest() == status['history'][0]['hash'], 'Signature mismatch')
        print('PASS v', n, pid, 'visible ledger and memo', status['stats']['success'], 'reported', flush=True)

    try:
        profile = wait(demo, lambda: next(profiles.glob('run-*'), None), 22)
        session = profile/'demo.session.json'
        device = profile/'device'
        db = device/'data/application.db'
        lock = device/'data/application.db.qs-lock'
        memo = device/'data/备忘.txt'
        inspect(1)
        original = rows(db), memo.read_bytes()
        need('三明治' in memo.read_text('utf8'), 'Missing test draft')
        if manual:
            print('READY choose 02 in the browser', flush=True)
            wait(demo, lambda: state()['version'] == 2, 100)
        else:
            artifact = app/'示例更新/02-分类小计.qsrelease'
            need(cli('publish', artifact, '--session', session, '--title', '分类小计')['signatureVerified'], 'v2')
        inspect(2)
        record = cli('rollback', app_id, '--from', '1', '--title', '退回总览', '--session', session)
        need(record['version'] == 3, 'Reissue')
        inspect(3)
        need(state()['history'][0]['fromVersion'] == 1, 'Content')
        need((rows(db), memo.read_bytes()) == original, 'Changed data')
        close(seen[-1][1]['ledger']['hwnd'])
        need(demo.wait(timeout=16) == 0, 'EXE error')
        need(not capture([], lock)['blocked'] and not session.exists(), 'Leaked locks')
        need(not list(device.glob('cache/.session-*')), 'Leaked host directory')
        print('PASS real, driver-free portable EXE, 48 rows, memo, health receipts, rollback and clean stop')
    finally:
        if demo.poll() is None:
            for _ in range(45):
                if demo.poll() is not None:
                    break
                for flag in profiles.glob('run-*/device/cache/.session-*/.quietshift-session'):
                    try:
                        pid = int(flag.read_text('ascii').split()[1])
                        for w in capture([pid], flag.parents[2]/'data/application.db.qs-lock')['windows']:
                            if w['visible'] and w['kind'] == 'ledger':
                                close(w['hwnd'])
                    except (OSError, IndexError):
                        pass
                time.sleep(.15)
            demo.wait(timeout=15)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path)
    parser.add_argument('--manual', type=Path)
    args = parser.parse_args()
    if args.manual:
        args.manual.mkdir(parents=True)
        run(args.app.resolve(), args.manual.resolve(), True)
    else:
        with TemporaryDirectory(prefix='rc-trial-') as root:
            run(args.app.resolve(), Path(root), False)
