"""Build the native adapter without changing any published component source."""
import argparse
import base64
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
VERSION = '0.7.0'
DIST = ROOT / 'dist'
CORE = 'quietshift-0.6.0.tgz'
NATIVE = f'quietshift-native-{VERSION}.tgz'
NPM = shutil.which('npm.cmd') or shutil.which('npm')
CRATE = f'quietshift-tauri-{VERSION}.crate'
WHEEL = f'quietshift_tk-{VERSION}-py3-none-any.whl'
KIT = f'quietshift-native-{VERSION}-kit.zip'
SOURCE = f'quietshift-native-{VERSION}-source.zip'
SUMS = f'SHA256SUMS-native-{VERSION}.txt'
PY = 'quietshift_tk/__init__.py quietshift_tk/_window.py quietshift_tk/py.typed'
RS = 'Cargo.toml adapter.d.ts src/adapter.js src/lib.rs'
PKGS = (NATIVE, WHEEL, CRATE)
PIN = 'b502a2ddc7c06f29837ea326eaf914244680221ec9db8c36a35828a59632828c'


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def files(folder, names, prefix=''):
    data = {}
    for name in names.split():
        file = folder / name
        check(file.resolve() == file and file.is_file(), f'Invalid path {file}')
        data[prefix + name] = file.read_bytes()
    return data


def npm_files():
    data = files(HERE / 'sdk', 'package.json README.md index.cjs index.d.ts bin.cjs image.cjs blocks.cjs')
    data.update(files(ROOT / 'desktop/sdk', 'index.cjs index.d.ts peer.cjs image.cjs', 'desktop/'))
    common = ROOT / 'integration/electron'
    data.update(files(common, 'release.cjs transfer.cjs task-bridge.cjs'))
    data.update(files(common, 'blocks.cjs', 'shared/'))
    data.update(files(HERE, 'python/driver.py python/quietshift_tk/__init__.py python/quietshift_tk/_window.py '
                       'python/quietshift_tk/py.typed'))
    pkg = json.loads(data['package.json'])
    check(pkg['private'] and pkg['version'] == VERSION and pkg['name'] == 'quietshift-native', 'npm metadata')
    return data


def verify_npm(folder):
    expected = {'package/' + k: v for k, v in npm_files().items()}
    with tarfile.open(folder / NATIVE) as tar:
        check(sorted(tar.getnames()) == sorted(expected), 'npm contents')
        for f in tar:
            check(f.isfile() and tar.extractfile(f).read() == expected[f.name], f'Incorrect {f.name}')
        check(tar.getmember('package/bin.cjs').mode & 0o111, 'CLI must be executable')
    print('PASS', NATIVE, len(expected), sha(folder / NATIVE))


def verify_wheel(folder):
    code = files(HERE / 'python', PY)
    meta = f'quietshift_tk-{VERSION}.dist-info/'
    record = meta + 'RECORD'
    with ZipFile(folder / WHEEL) as z:
        names = sorted([*code, record, meta + 'METADATA', meta + 'WHEEL', meta + 'top_level.txt'])
        check(sorted(z.namelist()) == names, 'Wheel entries')
        check(all(z.read(k) == raw for k, raw in code.items()), 'Wheel code')
        check(('Version: ' + VERSION) in z.read(meta + 'METADATA').decode().splitlines(), 'Wrong wheel version')
        rows = list(csv.reader(io.StringIO(z.read(record).decode())))
        check(sorted(row[0] for row in rows) == names, 'Wheel RECORD')
        for key, digest, size in rows:
            if key == record:
                check(not digest and not size, 'Self hash')
                continue
            raw = z.read(key)
            actual = base64.urlsafe_b64encode(hashlib.sha256(raw).digest()).rstrip(b'=').decode()
            check(digest == 'sha256=' + actual and int(size) == len(raw), 'Bad RECORD for ' + key)
    print('PASS', WHEEL, len(names), sha(folder / WHEEL))


def verify_crate(folder):
    prefix = CRATE.removesuffix('.crate') + '/'
    code = files(HERE / 'tauri', RS)
    code['Cargo.toml.orig'] = code.pop('Cargo.toml')
    with tarfile.open(folder / CRATE, 'r:gz') as tar:
        names = sorted(prefix + key for key in [*code, 'Cargo.lock', 'Cargo.toml'])
        check(sorted(tar.getnames()) == names and all(f.isfile() for f in tar), 'Cargo entries')
        for key, raw in code.items():
            check(tar.extractfile(prefix + key).read() == raw, 'Bad crate source ' + key)
        meta = tomllib.loads(tar.extractfile(prefix + 'Cargo.toml').read().decode())
        check(meta['package']['name'] == 'quietshift-tauri' and meta['package']['version'] == VERSION and
              not meta['package']['publish'] and meta['dependencies']['tauri']['version'] == '2.13.0', 'Cargo metadata')
        locks = tomllib.loads(tar.extractfile(prefix + 'Cargo.lock').read().decode())['package']
        check(any(p['name'] == 'tauri' and p['version'] == '2.13.0' for p in locks), 'Cargo lock')
    print('PASS', CRATE, len(names), sha(folder / CRATE))


def check_packages(folder):
    verify_npm(folder)
    verify_wheel(folder)
    verify_crate(folder)


def stage_source(folder, data):
    for key, raw in data.items():
        file = folder / key
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(raw)


def pack(folder):
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='native-', dir=folder) as tmp:
        stage = Path(tmp)
        pkg = stage / 'sdk'
        stage_source(pkg, npm_files())
        (pkg / 'bin.cjs').chmod(0o755)
        subprocess.run([NPM, 'pack', '--offline', '--silent', '--ignore-scripts', '--pack-destination', stage],
                       cwd=pkg, check=True, timeout=60)
        stage_source(stage / 'python', files(HERE / 'python', 'pyproject.toml ' + PY))
        subprocess.run([sys.executable, '-m', 'pip', 'wheel', '--disable-pip-version-check', '--no-index',
                        '--no-cache-dir', '--no-build-isolation', '--no-deps', '-w', stage, '.'],
                       cwd=stage / 'python', env={**os.environ, 'SOURCE_DATE_EPOCH': '1767225600'},
                       check=True, timeout=90)
        stage_source(stage / 'rust', files(HERE / 'tauri', RS))
        subprocess.run(['cargo', 'package', '--offline', '--no-verify', '--allow-dirty', '--target-dir', stage / 'out'],
                       cwd=stage / 'rust', check=True, timeout=90)
        (stage / 'out/package' / CRATE).rename(stage / CRATE)
        check_packages(stage)
        for name in PKGS:
            (stage / name).replace(folder / name)


def kit_files(folder):
    check(sha(folder / CORE) == PIN, 'Expected the original QuietShift 0.6.0 core package')
    data = files(folder, ' '.join([CORE, *PKGS]), 'dist/')
    data.update(files(HERE, 'README.md VALIDATION.md evidence.json first-run.json replay.html', 'platforms/'))
    data.update(files(HERE / 'example', 'paper.py weave.cjs prepare.py start.cjs START.md', 'platforms/example/'))
    data.update(files(HERE / 'example/tauri', 'tauri.conf.json icon.ico build.rs Cargo.lock Cargo.toml src/main.rs '
                      'ui/index.html ui/sheet.css ui/view.js', 'platforms/example/tauri/'))
    data.update(files(HERE / 'tauri', RS, 'platforms/tauri/'))
    data.update(files(HERE / 'tests', 'audit.py validate.py installed.py probe.py windows.cjs '
                      'smoke.cjs cli.test.cjs consumer.ts report.py replay.html', 'platforms/tests/'))
    data.update(files(ROOT, 'integration/tests/isolate.py'))
    return data


def contents(folder):
    kit = kit_files(folder)
    source = {key: raw for key, raw in kit.items() if not key.startswith('dist/') or key == 'dist/' + CORE}
    source.update(files(HERE, 'build.py demo.py example/launcher.rs example/Tcl-LICENSE.txt tests/launcher.py',
                        'platforms/'))
    source.update(files(HERE / 'sdk', 'package.json README.md index.cjs index.d.ts bin.cjs image.cjs blocks.cjs',
                        'platforms/sdk/'))
    source.update(files(HERE / 'python', 'pyproject.toml driver.py ' + PY, 'platforms/python/'))
    source.update(files(ROOT, 'desktop/staging.py desktop/sdk/index.cjs desktop/sdk/index.d.ts '
                        'desktop/sdk/image.cjs desktop/sdk/peer.cjs integration/electron/release.cjs '
                        'integration/electron/transfer.cjs integration/electron/blocks.cjs '
                        'integration/electron/task-bridge.cjs'))
    return {KIT: kit, SOURCE: source}


def verify_zip(file, entries):
    with ZipFile(file) as z:
        check(sorted(z.namelist()) == sorted(entries), 'Different file list ' + file.name)
        for key, value in entries.items():
            check(z.read(key) == value, 'Different file ' + key)
    print('PASS', file.name, len(entries), sha(file))


def verify_inputs(folder):
    check_packages(folder)
    python = [sys.executable, '-B', '-X', 'utf8']
    audit = [*python, HERE / 'tests/audit.py', '--negative', '--dist', folder]
    subprocess.run([*audit, '--first', '--report', HERE / 'first-run.json'], check=True, timeout=45)
    subprocess.run(audit, check=True, timeout=45)
    subprocess.run([*python, HERE / 'tests/report.py', '--check', '--dist', folder], check=True, timeout=45)
    return contents(folder)


def sums(folder):
    return ''.join(f'{sha(folder / name)}  {name}\n' for name in (*PKGS, KIT, SOURCE)).encode('ascii')


def verify(folder):
    for name, data in verify_inputs(folder).items():
        verify_zip(folder / name, data)
    check((folder / SUMS).read_bytes() == sums(folder), 'SHA256SUMS mismatch')
    print('PASS', SUMS)


def archive(folder):
    archives = verify_inputs(folder)
    with tempfile.TemporaryDirectory(prefix='native-archive-', dir=folder) as tmp:
        stage = Path(tmp)
        for name, data in archives.items():
            with ZipFile(stage / name, 'x') as z:
                for key, raw in sorted(data.items()):
                    info = ZipInfo(key, date_time=(2026, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = 0o100644 << 16
                    z.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=9)
            verify_zip(stage / name, data)
        for name in archives:
            (stage / name).replace(folder / name)
        (stage / SUMS).write_bytes(sums(folder))
        (stage / SUMS).replace(folder / SUMS)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    actions = {'pack': pack, 'check': check_packages, 'archive': archive, 'verify': verify}
    parser.add_argument('action', choices=actions)
    parser.add_argument('--dist', type=Path, default=DIST)
    opt = parser.parse_args()
    actions[opt.action](opt.dist.resolve())
