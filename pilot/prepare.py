"""Assemble a reviewable copy. Never edit upstream in place."""
from pathlib import Path
from tempfile import TemporaryDirectory
from hashlib import sha256
import argparse
import os
import shutil
import subprocess
import tarfile

from origin import HERE, patched, check, delta

ROOT = HERE.parent
DIST = ROOT / 'dist'
SDK = {
    'quietshift-0.6.0': 'b502a2ddc7c06f29837ea326eaf914244680221ec9db8c36a35828a59632828c',
    'quietshift-native-0.7.0': '4ba6fa38a0e091a7f733a0f1d1fed489a7c29156642cbd0c09b142a18ec7bc12',
}
APP = 'pilot.notebook'


def dependencies(root):
    for name, expected in SDK.items():
        file = DIST / f'{name}.tgz'
        check(sha256(file.read_bytes()).hexdigest() == expected, 'SDK digest mismatch')
        with tarfile.open(file) as tgz:
            for member in tgz:
                path = Path(member.name)
                check(path.parts[0] == 'package' and '..' not in path.parts and member.isfile(), 'Unexpected SDK')
                dest = root / 'node_modules' / name.rsplit('-', 1)[0] / Path(*path.parts[1:])
                dest.parent.mkdir(parents=True, exist_ok=True)
                with dest.open('xb') as out:
                    out.write(tgz.extractfile(member).read())


def appfiles(folder, instrument=False):
    patched(folder)
    for name in ['notes.py', 'lease.py', 'panel.py', 'surface.py']:
        shutil.copyfile(HERE / 'app' / name, folder / name)
    if instrument:
        shutil.copyfile(HERE / 'tests/drive.py', folder / 'drive.py')
        script = folder / 'notes.py'
        raw = script.read_bytes()
        check(raw.count(b'    run(Notepad)') == 1, 'Unknown test entry')
        script.write_bytes(raw.replace(b'    run(Notepad)', b'    from drive import instrument\n    run(instrument(Notepad))'))
    shutil.copyfile(HERE / 'app/editions/1.py', folder / 'edition.py')
    shutil.copyfile(HERE / 'upstream/LICENSE', folder / 'LICENSE')
    names = sorted(f.relative_to(folder).as_posix() for f in folder.rglob('*') if f.is_file())
    names.remove('notes.py')
    return ['notes.py', *names]


def publish(home):
    cli = home / 'node_modules/quietshift-native/bin.cjs'
    with TemporaryDirectory(prefix='qs-publisher-') as temp:
        app = Path(temp) / 'project'
        app.mkdir()
        sandbox = dict(os.environ, USERPROFILE=temp, HOME=temp)
        sandbox.pop('QUIETSHIFT_SIGNING_KEY', None)

        def run(*arguments):
            subprocess.run(['node', cli, *arguments], cwd=app, env=sandbox, check=True, timeout=45)

        run('init', APP, 'python', *appfiles(app))
        run('build', '--base')
        for version in [2, 3, 4]:
            shutil.copyfile(HERE / f'app/editions/{version}.py', app / 'edition.py')
            run('build')
            run('sign')
            run('publish')
        run('rollback', '3')
        run('sign')
        run('publish')
        run('history', '--verify')
        qs = app / 'quietshift'
        target = home / 'quietshift'
        target.mkdir()
        for name in ['base.qsapp', 'release.pem']:
            shutil.copyfile(qs / name, target / name)
        shutil.copytree(qs / 'base.qsapp.blocks', target / 'base.qsapp.blocks')
        shutil.copytree(qs / 'feed/versions', target / 'versions')
        shutil.copytree(qs / 'feed/blocks', target / 'versions/blocks')


def prepare(home):
    home.mkdir(parents=True, exist_ok=False)
    dependencies(home)
    publish(home)
    (home / 'upstream.patch').write_bytes(delta().encode())
    shutil.copyfile(HERE / 'upstream/LICENSE', home / 'LICENSE-SavioCodes.txt')


if __name__ == '__main__':
    arg = argparse.ArgumentParser()
    arg.add_argument('out', type=Path)
    prepare(arg.parse_args().out.resolve())
