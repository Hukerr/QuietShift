"""Build the offline developer wheel. Keep the pinned Node packages byte-for-byte intact."""
from pathlib import Path
from zipfile import ZipFile
from tempfile import TemporaryDirectory
from base64 import urlsafe_b64encode
from hashlib import sha256
from io import StringIO
from email import message_from_bytes
import subprocess
import sys
import os
import csv
import argparse
import shutil

from upstream import HERE, check
from quietshift_assist.cli import SDK

DIST = HERE.parent/'dist'
VERSION = '0.9.8'
WHL = f'quietshift_assist-{VERSION}-py3-none-any.whl'
PKG = 'quietshift_assist'
MODULES = '__init__.py __main__.py cli.py scan.py state.py database.py runtime.py'.split()
ASSETS = 'system.py start.cjs shell.cjs key.cjs'.split()


def package():
    files = {f'{PKG}/{f}': HERE/PKG/f for f in MODULES}
    files.update({f'{PKG}/assets/{f}': HERE/PKG/'assets'/f for f in ASSETS})
    for name, digest in SDK.items():
        path = DIST/(name+'.tgz')
        check(sha256(path.read_bytes()).hexdigest() == digest, name+' mismatch')
        files[f'{PKG}/assets/{path.name}'] = path
    return files


def verify(wheel):
    meta = f'{PKG}-{VERSION}.dist-info/'
    files = package()
    names = set(files) | {meta+s for s in ['METADATA', 'WHEEL', 'entry_points.txt', 'top_level.txt', 'RECORD']}
    with ZipFile(wheel) as z:
        check(len(z.namelist()) == len(names) and names == set(z.namelist()), 'Wheel contents')
        for name, file in files.items():
            check(z.read(name) == file.read_bytes(), name)
        data = message_from_bytes(z.read(meta+'METADATA'))
        check(data['Name'] == 'quietshift-assist' and data['Version'] == VERSION and
              data['Requires-Python'] == '>=3.11' and 'Requires-Dist' not in data, 'Metadata')
        check(z.read(meta+'entry_points.txt').decode().splitlines() ==
              ['[console_scripts]', 'qs-assist = quietshift_assist.cli:main'], 'Entry point')
        records = list(csv.reader(StringIO(z.read(meta+'RECORD').decode())))
        check({key for key, *_ in records} == names and len(records) == len(names), 'RECORD coverage')
        for name, digest, size in records:
            raw = z.read(name)
            expected = '' if name == meta+'RECORD' else 'sha256='+urlsafe_b64encode(sha256(raw).digest()).decode().rstrip('=')
            check(digest == expected and size == (str(len(raw)) if expected else ''), 'Wheel RECORD')
    print('Verified', wheel.name, len(names), sha256(wheel.read_bytes()).hexdigest())


def build(out):
    out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out, prefix='qs-wheel-') as temp:
        folder = Path(temp)
        for name, src in {**package(), 'pyproject.toml': HERE/'pyproject.toml'}.items():
            (folder/name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, folder/name)
        subprocess.run([sys.executable, '-E', '-c',
                        "import setuptools.build_meta as b; b.build_wheel('wheel')"], check=True,
                       cwd=folder, env=dict(os.environ, SOURCE_DATE_EPOCH='1767225600'))
        wheel = folder/'wheel'/WHL
        verify(wheel)
        if (out/WHL).exists():
            check(wheel.read_bytes() == (out/WHL).read_bytes(), 'Refuse to replace wheel')
        else:
            wheel.rename(out/WHL)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out', type=Path, default=DIST)
    p.add_argument('--verify', action='store_true')
    ns = p.parse_args()
    if ns.verify:
        verify(ns.out/WHL)
    else:
        build(ns.out.resolve())
