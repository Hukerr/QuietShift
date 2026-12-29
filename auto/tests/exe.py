"""Open the actual EXE on the isolated Windows desktop and wait without issuing any update command."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import subprocess as sp
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]/'integration/tests'))
from isolate import current_desktop  # noqa: E402


def test(exe):
    if not current_desktop().startswith('LeafTest'):
        raise ValueError('Needs integration/tests/isolate.py')
    with TemporaryDirectory(prefix='qs 干净环境 ') as d:
        work = Path(d)
        env = dict(os.environ, HOME=d, LOCALAPPDATA=d, TEMP=d, TMP=d)
        proc = sp.Popen([exe], env=env, cwd=work)

        def probe(pid, *action):
            return json.loads(sp.check_output([sys.executable, '-B', '-X', 'utf8',
                                               HERE/'window.py', str(pid), *action]))

        def active(version):
            end = time.monotonic()+28
            while time.monotonic() < end and proc.poll() is None:
                time.sleep(.12)
                for marker in work.glob('qs-note-*/user/cache/.session-*/.quietshift-session'):
                    try:
                        if (marker.parents[1]/'current.qsu').exists() != (version == 2):
                            continue
                        pid = int(marker.read_text('ascii').split()[1])
                    except (FileNotFoundError, IndexError):
                        continue
                    for row in probe(pid):
                        if row['active'] and row['visible']:
                            return row
            raise RuntimeError(f'No visible v{version}, process status {proc.poll()}')

        try:
            before = active(1)
            start = time.monotonic()
            probe(before['pid'], 'type', '窗边有阳光。')
            after = active(2)
            elapsed = time.monotonic()-start
            if before['pid'] == after['pid'] or after['rect'] != before['rect'] or elapsed < 6:
                raise RuntimeError((before, after, elapsed))
            probe(after['pid'], 'close')
            if proc.wait(timeout=20) != 0 or list(work.glob('qs-note-*')):
                raise RuntimeError('Exit or temporary data cleanup')
            print('PASS no-argument EXE', before['pid'], '->', after['pid'], round(elapsed,2), 's, same frame, clean exit')
        finally:
            if proc.poll() is None:
                for marker in work.glob('qs-note-*/user/cache/.session-*/.quietshift-session'):
                    pid = int(marker.read_text('ascii').split()[1])
                    if any(w['active'] for w in probe(pid)):
                        probe(pid, 'close')
                try:
                    proc.wait(timeout=6)
                except sp.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=8)


if __name__ == '__main__':
    test(Path(sys.argv[1]).resolve())
