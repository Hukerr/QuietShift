"""Install the delivered wheel and compile the sample against the unpacked Rust crate."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
PLATFORMS = HERE.parent
ROOT = PLATFORMS.parent
CRATE = 'quietshift-tauri-0.7.0'
WHEEL = 'quietshift_tk-0.7.0-py3-none-any.whl'
ISO = ROOT / 'integration/tests/isolate.py'
sys.path.insert(0, str(ISO.parent))
from isolate import current_desktop, isolated  # noqa: E402


def check(ok, message):
    if not ok:
        raise ValueError(message)


def exercise_wheel(work):
    check(current_desktop().startswith('LeafTest'), 'Isolate the GUI first')
    site = work / 'wheel'
    script = """import pathlib, sys
site = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(site))
import quietshift_tk as qs
assert qs.__version__ == '0.7.0' and site in pathlib.Path(qs.__file__).parents
class Note:
    def __init__(self, root, host):
        import tkinter as tk
        self.host, self.box = host, tk.Text(root)
        self.box.pack()
    def set_active(self, enabled):
        if enabled: self.box.focus_set()
    def health_check(self): return self.box.winfo_viewable()
    def is_busy(self): return False
    def capture(self): return self.box.get('1.0','end-1c')
    def restore(self, text):
        self.box.delete('1.0', 'end')
        self.box.insert('1.0', text)
    def on_job(self, data):
        if data == 'task': return self.host.tasks.get('example')
        return self.host.active
qs.run(Note)
"""
    boot = json.dumps(dict(version=2, origin=1, tasks=True, idleTime=0))
    cmd = [sys.executable, '-I', '-B', '-u', '-c', script, str(site)]
    p = subprocess.Popen(cmd, cwd=work, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         env=dict(os.environ, QS_NATIVE_BOOT=boot))
    from threading import Timer
    deadline = Timer(20, p.kill)
    deadline.start()
    counter = 0

    def send(**request):
        p.stdin.write(json.dumps(request).encode() + b'\n')
        p.stdin.flush()

    def ask(method, params=None):
        nonlocal counter
        counter += 1
        send(id=counter, method=method, params=params)
        while True:
            raw = p.stdout.readline()
            check(raw, 'Wheel adapter stopped before replying')
            row = json.loads(raw)
            if row.get('event') == 'state':
                check(row['data'] == text, 'Wrong snapshot')
            elif row.get('event') == 'task':
                query = row['data']
                check(query['op'] == 'get' and query['key'] == 'example', 'Task call')
                send(method='task.reply', ticket=query['ticket'], value={'seq': 31})
            else:
                check(row['id'] == counter, 'Unexpected response')
                return row['result']
    try:
        text = '跨进程的信 · 🌙'
        hello = ask('hello', dict(protocol='quietshift/desktop/1'))
        check(hello['pid'] == p.pid and hello['version'] == 2, 'Wheel identity')
        check(ask('restore', {'state': text, 'bounds': None}), 'Restore')
        check(ask('show', {'verifyFocus': True}) and ask('engage') and ask('health'), 'Show/engage/health')
        check(ask('job', 'task') == {'seq': 31}, 'Task future')
        frame = ask('snapshot', dict(afterFocus=True))
        check(frame['state'] == text and not ask('job', 'active'), 'Sealed snapshot')
        check(ask('hide'), 'Hide')
        p.stdin.close()
        check(p.wait(timeout=5) == 0, 'EOF exit')
        print('PASS installed Tk wheel from isolated interpreter, window, Future, freeze and shutdown')
    finally:
        deadline.cancel()
        if p.poll() is None:
            p.kill()
            p.wait()
        p.stdout.close()


def run(work, opts):
    dist = opts.dist.resolve()
    target = opts.target.resolve() if opts.target else work / 'target'
    project = work / 'example/tauri'
    shutil.copytree(PLATFORMS / 'example/tauri', project, ignore=shutil.ignore_patterns('target', 'gen'))
    with tarfile.open(dist / (CRATE + '.crate')) as archive:
        for member in archive:
            path = Path(member.name)
            check(member.isfile() and path.parts[0] == CRATE and '..' not in path.parts, 'Bad path')
            dest = work / 'tauri' / path.relative_to(CRATE)
            check(dest.resolve().is_relative_to(work / 'tauri'), 'Unsafe file')
            dest.parent.mkdir(exist_ok=True, parents=True)
            with dest.open('xb') as f:
                f.write(archive.extractfile(member).read())
    # No workspace adapter is on either search path.
    subprocess.run(['cargo', 'build', '--offline', '--locked', '--release', '--target-dir', target, '-j', '6'],
                   cwd=project, check=True, timeout=900)
    exe = target / 'release/quietshift-weave.exe'
    check(exe.is_file(), 'Expected compiled Tauri application')
    subprocess.run([sys.executable, '-I', '-B', '-m', 'pip', 'install', '--no-index', '--no-cache-dir',
                    '--disable-pip-version-check', '--no-compile', '--no-deps', '--target', work / 'wheel',
                    dist / WHEEL], cwd=work, check=True, timeout=60)
    check(isolated([sys.executable, '-B', '-X', 'utf8', __file__, '--wheel-child', str(work)], timeout=40) == 0,
          'Installed wheel test failed')
    subprocess.run([sys.executable, '-B', '-X', 'utf8', HERE / 'validate.py', '--dist', dist,
                    '--exe', exe, '--report', opts.report.resolve()], check=True, timeout=220)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--wheel-child']:
        exercise_wheel(Path(sys.argv[2]))
    else:
        parser = argparse.ArgumentParser()
        parser.add_argument('--target', type=Path)
        parser.add_argument('--dist', type=Path, default=ROOT / 'dist')
        parser.add_argument('--report', type=Path, required=True)
        with tempfile.TemporaryDirectory(prefix='qs-packaged-') as tmp:
            run(Path(tmp), parser.parse_args())
