"""Reproducible local pilot build. Every version goes through the public assist CLI."""
from pathlib import Path
import argparse
import json
import os
import subprocess
import sys
from tempfile import TemporaryDirectory
import shutil

from upstream import HERE, check, extract, files, LICENSE

APPID = 'quietshift.assist.ledger'
EDITION = HERE/'ledger'
BASE = HERE.parent/'dist/QuietShift-Pilot-0.9.5-win-x64'
HOOK = '    from hook import attach\n    attach(root, session)\n'


def command(*args, python=sys.executable, installed=False):
    env = dict(os.environ)
    env.pop('PYTHONPATH', None)
    completed = subprocess.run([python, '-B', '-X', 'utf8', *(['-I'] if installed else []), '-m',
                                'quietshift_assist', *args], cwd=HERE, env=env,
                               stdout=subprocess.PIPE, encoding='utf8', check=True, timeout=50)
    return completed.stdout


def initialize(folder, root, run):
    source = extract(folder)
    report = json.loads(run('scan', source, '--json'))
    check(report['ready'] and len(report['files']) == 6, 'Unexpected upstream scan')
    run('init', source, '--id', APPID, '--out', root)
    check(json.loads((root/'assessment.json').read_bytes()) == report, 'Scan result not reproducible')
    for name, raw in files().items():
        check((root/'image/expense_tracker'/name).read_bytes() == raw, 'Changed source file')
    shutil.copyfile(LICENSE, root/'LICENSE-Expense-Tracker.txt')


def prepare(root, *, instrument=False, bare=False, run=command):
    if root.exists():
        raise FileExistsError(root)
    with TemporaryDirectory(prefix='qs-build-ledger-') as folder:
        folder = Path(folder)
        initialize(folder, root, run)
        image = root/'image'
        key = folder/'local.pem'
        def release(op, *args):
            return run(op, root, *args, '--key', key)
        if not bare:
            for name in ['desk.py', 'hook.py']:
                shutil.copyfile(EDITION/name, image/name)
            injection = HOOK
            if instrument:
                shutil.copyfile(HERE/'tests/drive.py', image/'drive.py')
                injection += '    from drive import connect\n    connect(root, session)\n'
            adapter = image/'adapter.py'
            text = adapter.read_text('utf8')
            check(text.count('    session.refresh = root.refresh') == 1, 'Unexpected generator output')
            adapter.write_text(text.replace('    session.refresh = root.refresh', injection +
                                            '    session.refresh = root.refresh'), encoding='utf8', newline='\n')
            shutil.copyfile(EDITION/'1.py', image/'edition.py')
        release('build')
        print('Generated', 'unmodified code' if bare else 'extended ledger', 'v1')
        if bare:
            release('publish')
        else:
            for n in (2, 3):
                shutil.copyfile(EDITION/f'{n}.py', image/'edition.py')
                release('publish')
            release('rollback', '2')
        info = json.loads(run('history', root))
        check(info['live'] == (2 if bare else 4), 'Missing release')
        print('Verified signed history through v' + str(info['live']))
        return info


if __name__ == '__main__':
    arg = argparse.ArgumentParser(description=__doc__)
    arg.add_argument('out', type=Path)
    arg.add_argument('--bare', action='store_true')
    arg.add_argument('--instrument', action='store_true')
    options = arg.parse_args()
    prepare(options.out.resolve(), instrument=options.instrument, bare=options.bare)
