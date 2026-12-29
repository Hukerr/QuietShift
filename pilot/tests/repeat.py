"""One-command, local-only Studio integration proof. Use the included synthetic notes only."""
import subprocess
import tempfile
import os
from pathlib import Path
from argparse import ArgumentParser
import sys
import shutil

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(HERE.parent), str(ROOT/'integration/tests')]
from build import APP, validate  # noqa: E402
from isolate import isolated  # noqa: E402


def run(app, folder):
    validate(app)
    if folder.exists():
        raise FileExistsError('Choose an unused output path')
    py = [sys.executable, '-X', 'utf8', '-B']
    env = os.environ.copy()
    env.pop('QUIETSHIFT_SIGNING_KEY', None)
    subprocess.run([*py, HERE/'test_shell.py'], cwd=ROOT, env=env, check=True)
    subprocess.run([*py, ROOT/'studio/build.py', 'deps'], cwd=ROOT, env=env, check=True)
    with tempfile.TemporaryDirectory(prefix='qs-notes-test-') as td:
        home = Path(td)
        baseline = home/'original'
        if isolated([*py, HERE/'original.py', baseline]):
            raise RuntimeError('Baseline tests failed')
        run = home/'run'
        subprocess.run([*py, HERE/'check.py', run, baseline, app/'engine', app/'python/python.exe'],
                       cwd=ROOT, env=env, check=True)
        subprocess.run([*py, HERE/'audit.py', run], cwd=ROOT, check=True)
        folder.mkdir(parents=True)
        stream, = (run/'tasks').glob('*.sse')
        shutil.copyfile(stream, folder/'answer.sse')
        shutil.copyfile(run/'proof.json', folder/'proof.json')
        print('Verified evidence', folder)


if __name__ == '__main__':
    arg = ArgumentParser(description=__doc__)
    arg.add_argument('--app', type=Path, default=ROOT/'dist'/APP)
    arg.add_argument('--out', type=Path, required=True)
    args = arg.parse_args()
    run(args.app.resolve(), args.out.resolve())
