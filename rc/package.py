"""Create a private offline npm archive from explicit files and verified SDK archives."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import hashlib
import json
import shutil
import subprocess as sp
import tarfile

import deps

HERE = deps.HERE
DIST = deps.DIST
ROOT = HERE.parent
VERSION = '1.0.0-rc.1'
PKG = 'quietshift-rc'
TAR = PKG+'-'+VERSION+'.tgz'
NAMES = '''README.md admin.cjs assist.py cli.cjs device.cjs index.cjs index.d.ts package.json project.cjs
reader.js support.cjs'''.split()


def need(value, detail):
    if not value:
        raise ValueError(detail)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def plain(path):
    need(path.is_file() and not path.is_symlink() and path.stat().st_nlink == 1 and path.resolve() == path.absolute(),
         'Missing or linked source '+str(path))
    return path.read_bytes()


def sources():
    out = dict(deps.contents())
    need(len(out) == 96, 'Changed base resources')
    for name in NAMES:
        out[name] = plain(HERE/name)
    package = json.loads(out['package.json'])
    need(package['name'] == PKG and package['version'] == VERSION and package['private'], 'Package identity')
    need(set(package['dependencies']) == set(package['bundledDependencies']), 'SDKs must be bundled')
    for name, version in package['dependencies'].items():
        installed = json.loads(out[f'node_modules/{name}/package.json'])
        need((installed['name'], installed['version']) == (name, version), 'Inconsistent dependency')
    return out


def materialize(folder, files):
    for name, raw in files.items():
        target = folder/name
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as f:
            f.write(raw)
        if name == 'cli.cjs' or name.endswith('/bin.cjs'):
            target.chmod(0o755)


def verify(archive):
    expected = sources()
    with tarfile.open(archive) as tgz:
        need(len(tgz.getmembers()) == len(expected), 'Unexpected file count')
        for row in tgz:
            need(row.isfile() and row.name.startswith('package/'), 'Unexpected tar entry')
            name = row.name[8:]
            need(name in expected and tgz.extractfile(row).read() == expected.pop(name), 'Mismatch '+name)
            if name == 'cli.cjs':
                need(row.mode & 0o111, 'CLI execute bit')
        need(not expected, 'Incomplete SDK')
    print('PASS', archive.name, 'all 107 entries', digest(archive.read_bytes()))


def pack(folder):
    folder.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix='qs-pack-') as work:
        project = Path(work)/'sdk'
        materialize(project, sources())
        sp.run([shutil.which('npm'), 'pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination',
                folder.resolve()], cwd=project, check=True)
    verify(folder/TAR)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=DIST)
    parser.add_argument('--verify', action='store_true')
    opt = parser.parse_args()
    if opt.verify:
        verify(opt.out/TAR)
    else:
        pack(opt.out)
