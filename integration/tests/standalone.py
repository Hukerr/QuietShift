"""Before installing any SDK package, start the editor via its own npm script."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

from isolate import current_desktop

HERE = Path(__file__).resolve().parent


def main(app):
    if not current_desktop().startswith('LeafTest') or (app / 'node_modules/quietshift').exists():
        raise RuntimeError('Expected the original editor on a private desktop')
    if json.loads((app / 'package.json').read_bytes())['scripts']['start'] != 'electron .':
        raise RuntimeError('Unexpected standalone command')
    with tempfile.TemporaryDirectory(prefix='Leaf standalone ') as directory:
        env = dict(os.environ, LEAF_FOREGROUND='0', APPDATA=directory, LOCALAPPDATA=directory)

        def probe(pid, action):
            return json.loads(subprocess.check_output(
                [sys.executable, '-B', HERE / 'native.py', str(pid), action], env=env, timeout=5))

        command = [shutil.which('npm.cmd'), 'start', '--', '--user-data-dir=' + directory]
        process = subprocess.Popen(command, cwd=app, env=env)
        try:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline and process.poll() is None:
                windows = probe(process.pid, 'tree')
                if len(windows) == 1 and windows[0]['active']:
                    time.sleep(0.4)
                    window = windows[0]
                    if probe(window['pid'], 'close')[0]['hwnd'] != window['hwnd']:
                        raise RuntimeError('Different standalone window')
                    if process.wait(timeout=10) != 0:
                        raise RuntimeError('Standalone editor failed to close')
                    print('PASS standalone npm start, HWND', window['hwnd'], 'PID', window['pid'], 'and close')
                    return
                time.sleep(0.1)
            raise RuntimeError('No active standalone editor window from npm start')
        finally:
            if process.poll() is None:
                subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], timeout=10)
                process.wait(timeout=10)


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
