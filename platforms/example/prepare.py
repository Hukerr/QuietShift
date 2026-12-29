"""Publish v1 Python, v2 Tauri, v3 Python, v4 reissued v2. Use only an empty project."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent


def publish(project: Path, exe: Path, keys: Path, extras=False):
    project.mkdir(parents=True, exist_ok=True)
    if (project / 'quietshift').exists():
        raise ValueError('Use a fresh project')
    env = {**os.environ, 'HOME': str(keys), 'USERPROFILE': str(keys)}
    env.pop('QUIETSHIFT_SIGNING_KEY', None)
    cli = project / 'node_modules/quietshift-native/bin.cjs'

    def run(*args):
        return json.loads(subprocess.check_output(['node', cli, *args], cwd=project, env=env, timeout=45))

    for file in ('weave.cjs', 'paper.py', 'start.cjs'):
        shutil.copyfile(HERE / file, project / file)
    shutil.copyfile(exe, project / 'weave.exe')
    run('init', 'quietshift.weave', 'python', 'paper.py', '--mixed')
    run('build', '--base')

    def ship(*build):
        run(*build)
        run('sign')
        status = run('publish')
        if not status['changed']:
            raise ValueError('Expected a fresh release')
        print('Published local version', status['version'], status['transfer'])

    run('target', 'tauri', 'weave.exe')
    ship('build')
    paper = project / 'paper.py'
    source = paper.read_text(encoding='utf-8')
    updated = source.replace(" + ' 字')", " + ' 字   ·   ' + str(self.box.index('end-1c')).split('.')[0] + ' 行')")
    if updated == source:
        raise ValueError('Expected a counter to upgrade')
    paper.write_text(updated, encoding='utf-8', newline='\r\n')
    run('target', 'python', 'paper.py')
    ship('build')
    ship('rollback', '2')
    if extras:
        ship('rollback', '3')
        # Signed host that fails its initialization.
        paper.write_text("raise RuntimeError('intentional candidate failure')\n", encoding='utf-8', newline='\r\n')
        ship('build')
        paper.write_text(updated, encoding='utf-8', newline='\r\n')
        ship('rollback', '3')
        ship('rollback', '2')
    return run('history', '--verify')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('project', type=Path)
    parser.add_argument('exe', type=Path)
    opt = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='qs-weave-demo-key-') as keys:
        publish(opt.project.resolve(), opt.exe.resolve(), Path(keys))
