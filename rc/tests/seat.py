"""One independent Windows desktop per actual qs start invocation. Only use our own app's HWND."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time
import traceback

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'assist/tests'))
from bare import key, close, need  # noqa: E402
from frame import capture, current_desktop  # noqa: E402


def run(folder, node, cli):
    desktop = current_desktop()
    need(desktop.startswith('LeafTest'), 'Isolated Win32 desktop required')
    profile = folder/'client'
    db = profile/'data/application.db'
    lock = str(db)+'.qs-lock'
    log = folder/'log'
    with log.open('wb') as handle:
        proc = subprocess.Popen([node, cli, 'start', profile, '--interval', '360'], cwd=folder,
                                stdout=handle, stderr=subprocess.STDOUT)

    def rows():
        with closing(sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)) as conn:
            return [r[0] for r in conn.execute('SELECT amount_cents FROM expenses ORDER BY id')]

    def phase():
        frames = []
        for line in log.read_text('utf8', errors='replace').splitlines():
            try:
                values = json.loads(line)
                if 'phase' in values:
                    frames.append(values)
            except ValueError:
                pass
        return frames[-1] if frames else {}

    def window():
        frame = phase()
        if not (frame.get('pid') and db.exists() and Path(lock).exists()):
            return None
        pid = frame['pid']
        result = capture([pid], lock)
        choices = [w for w in result['windows'] if w['visible'] and w['active']]
        if len(choices) != 1 or not result['blocked']:
            return None
        win = choices[0]
        qsu = profile/('base/base.qsu' if frame['version'] == 1 else
                       'cache/trial.qsu' if frame['phase'] == 'observing' else 'cache/current.qsu')
        if not qsu.exists():
            return None
        return dict(**frame, hwnd=win['hwnd'], rect=win['rect'], title=win['title'], active=win['active'],
                    leased=True, supervisor=proc.pid, desktop=hashlib.sha256(desktop.encode()).hexdigest()[:16],
                    signed=hashlib.sha256(qsu.read_bytes()).hexdigest(), rows=rows())

    def wait(action):
        end = time.monotonic()+18
        while proc.poll() is None and time.monotonic() < end:
            result = action()
            if result:
                return result
            time.sleep(.03)
        raise RuntimeError(f'No matching window {proc.poll()}, phase {phase()}')

    def apply(command):
        def match():
            f = phase()
            if f.get('phase') == command.get('phase', 'idle') and f.get('version') == command['version']:
                return window()
        obj = wait(match)
        hwnd = obj['hwnd']
        if 'draft' in command:
            time.sleep(.15)
            for ch in command['draft']:
                key(hwnd, 0xbe if ch == '.' else ord(ch))
            time.sleep(.15)
            need(rows() == obj['rows'], 'Draft committed early')
        if 'commit' in command:
            key(hwnd, 13)
            wait(lambda: rows() == command['commit'])
            obj['rows'] = rows()
        if command.get('kill'):
            need(obj['phase'] == 'observing' and obj['version'] == 3 and phase()['pid'] == obj['pid'],
                 'Only terminate our live test trial')
            os.kill(obj['pid'], signal.SIGTERM)
        if command.get('exit'):
            close(hwnd)
            need(proc.wait(timeout=14) == 0, 'Client termination')
            need(not capture([], lock)['blocked'], 'Writer lease not released')
        return obj

    try:
        seq = 0
        end = time.monotonic() + 125
        while time.monotonic() < end:
            request = folder/f'in-{seq}'
            if (folder/'cancel').exists():
                return
            if not request.exists():
                if proc.poll() is not None:
                    raise RuntimeError('Supervisor exit '+str(proc.returncode))
                time.sleep(.02)
                continue
            msg = json.loads(request.read_bytes())
            result = apply(msg)
            tmp = folder/'todo'
            tmp.write_text(json.dumps(result), encoding='utf8')
            tmp.rename(folder/f'out-{seq}')
            if msg.get('exit'):
                return
            seq += 1
        raise TimeoutError('Coordinator timeout')
    except Exception:
        (folder/'failed').write_text(traceback.format_exc(), encoding='utf8')
        raise
    finally:
        if proc.poll() is None:
            try:
                obj = window()
                if obj:
                    close(obj['hwnd'])
                    proc.wait(timeout=6)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                pass
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


if __name__ == '__main__':
    run(Path(sys.argv[1]), *sys.argv[2:])
