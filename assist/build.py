"""Assemble the signed, driver-free Windows example and the offline development kit."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys

from package import DIST, VERSION, SDK, WHL, package, verify
from prepare import APPID, BASE, prepare
from upstream import HERE, check
from quietshift_assist.cli import vendor
from quietshift_assist.scan import linked

sys.path.insert(0, str(HERE/'tests'))
from images import distribution  # noqa: E402

ROOT = HERE.parent
NAME = 'quietshift-assist-' + VERSION
APP = 'QuietShift-Assist-' + VERSION + '-win-x64'
SUMS = f'SHA256SUMS-assist-{VERSION}.txt'
EXE = {'ledger': '简账.exe', 'tour': '体验连续升级.exe'}
HOST = ['START.md', 'THIRD_PARTY.md', 'ledger.cjs']
RUNTIME = 'be6a3a65a51724aff085fbddc5aa688debb0fba799f7746878655348fcb207f2'


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def tree(path):
    result = {}
    for f in sorted(path.rglob('*')):
        check(not linked(f), 'Unexpected link '+str(f))
        if f.is_file():
            check(f.stat().st_nlink == 1, 'Hard link '+str(f))
            result[f.relative_to(path).as_posix()] = sha(f)
    return result


def manifest(data):
    return ''.join(f'{h}  {n}\n' for n, h in sorted(data.items())).encode()


def runtime(source):
    resources = {f'{kind}/{k}': v for kind in ['python','runtime','licenses']
                 for k, v in tree(source/kind).items() if k not in ('Qwen.txt', 'llama.txt')}
    stamp = hashlib.sha256(json.dumps(resources, sort_keys=True).encode()).hexdigest()
    check(stamp == RUNTIME and len(resources) == 990, 'Use the pinned 0.9.5 or 0.9.8 runtime '+stamp)
    return resources


def launchers(dest):
    kits = Path(os.environ['ProgramFiles(x86)'])/'Windows Kits/10/bin'
    rc = next(iter(sorted(kits.glob('*/x64/rc.exe'), reverse=True)), None)
    check(rc is not None, 'Install the Windows SDK')
    with TemporaryDirectory(prefix='qs-icon-') as d:
        base = Path(d)
        # Rust stores source locations in panic messages even when symbols are stripped.
        shutil.copyfile(HERE/'launcher.rs', base/'launcher.rs')
        for mode, filename in EXE.items():
            shutil.copyfile(HERE/(mode+'.ico'), base/'icon.ico')
            (base/'icon.rc').write_bytes(b'1 ICON "icon.ico"\r\n')
            subprocess.run([rc, '/nologo', 'icon.rc'], check=True, cwd=base)
            subprocess.run(['rustc', '--edition=2021', '-C', 'opt-level=s', '-C', 'strip=symbols',
                            '-C', 'link-arg=/Brepro', '-C', 'link-arg=icon.res', '-o', 'app.exe',
                            *(['--cfg', 'tour'] if mode == 'tour' else []), 'launcher.rs'], check=True, cwd=base)
            body = (base/'app.exe').read_bytes()
            for private in (HERE, base, Path.home()):
                for code in ('utf8', 'utf-16le'):
                    check(str(private).encode(code) not in body, 'Local path in Windows launcher')
            shutil.copyfile(base/'app.exe', dest/filename)


def validate(home):
    data = tree(home)
    check(data.pop('SHA256SUMS.txt') == hashlib.sha256(manifest(data)).hexdigest(), 'Checksum table')
    expected = runtime(home)
    expected.update({k: sha(HERE/k) for k in HOST})
    expected['LICENSE-Expense-Tracker.txt'] = sha(HERE/'upstream/LICENSE')
    for name in ['shell.cjs', 'system.py', 'start.cjs']:
        expected[name] = sha(HERE/'quietshift_assist/assets'/name)
    with TemporaryDirectory() as temp:
        vendor(Path(temp))
        expected.update(tree(Path(temp)))
    check(all(data[k] == digest for k, digest in expected.items()), 'Changed SDK, runtime or documentation')
    allowed = set(expected) | {*EXE.values(), 'assist.json'}
    check(all(k in allowed or k.startswith('quietshift/') for k in data), 'Unknown file')
    for mode, k in EXE.items():
        check(data[k] == LAUNCHERS[mode], 'Unexpected Windows launcher '+k+' '+data[k])
    distribution(home)
    print('Verified', len(data)+1, 'Windows files')


def assemble(home, donor):
    check(not home.exists() and not home.is_symlink(), 'Use a new destination')
    home.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=home.parent, prefix='qs-assemble-') as temp:
        dev = Path(temp)/'project'
        prepare(dev)
        stage = Path(temp)/APP
        stage.mkdir()
        for name in ['LICENSE-Expense-Tracker.txt', 'shell.cjs', 'system.py', 'start.cjs', 'assist.json', 'node_modules',
                     'quietshift/base.qsapp','quietshift/base.qsapp.blocks','quietshift/release.pem',
                     'quietshift/feed/versions','quietshift/feed/blocks']:
            dest = stage/name.replace('feed/blocks','versions/blocks').replace('feed/', '')
            dest.parent.mkdir(exist_ok=True, parents=True)
            (dev/name).rename(dest)
        config = dict(runtime=dict(appId=APPID, version=1, updateUrl='quietshift/versions/4.qsu', frameworks=['python']))
        (stage/'quietshift/config.json').write_bytes(json.dumps(config).encode())
        for name in HOST:
            shutil.copyfile(HERE/name, stage/name)
        for name in runtime(donor):
            (stage/name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(donor/name, stage/name)
        launchers(stage)
        (stage/'SHA256SUMS.txt').write_bytes(manifest(tree(stage)))
        validate(stage)
        stage.rename(home)


LAUNCHERS = {'ledger': 'b5777dc2802ed7f755708f4188200275596cdbe823a562f4af988ce93d859d8e',
             'tour': 'ba0b2f34b84a96f7761a9683eab1866bada7524829f2e8e368ced0e3d8e87588'}


def sources(folder):
    names = """build.py launcher.rs ledger.ico tour.ico upstream.py prepare.py package.py pyproject.toml
ledger/desk.py ledger/hook.py ledger/1.py ledger/2.py ledger/3.py upstream/LICENSE upstream/expense-tracker-0.1.0.zip
tests/audit.py tests/bare.py tests/database.py tests/drive.py tests/frame.py tests/images.py tests/installed.py
tests/journey.cjs tests/launch.py tests/scan.py tests/shell.py tests/shell.test.cjs tests/widgets.py
tests/report.py tests/replay.html replay.html README.md VALIDATION.md
evidence/bare.json evidence/journey.json evidence/ledger2.png evidence/ledger4.png evidence/memo2.png evidence/memo4.png""".split()
    paths = [HERE / name for name in [*names,*HOST]]
    paths.extend(package().values())
    paths.extend(ROOT/name for name in ['integration/tests/isolate.py',
                 'platforms/python/quietshift_tk/__init__.py','platforms/python/quietshift_tk/_window.py'])
    files = {f.relative_to(ROOT).as_posix(): f for f in paths}
    check({key[5:] for key in files if key.startswith('dist/')} == {k+'.tgz' for k in SDK}, 'SDK dependencies')
    files['dist/'+WHL] = folder/WHL
    for name, file in files.items():
        check(file.is_file() and file.resolve() == file and file.stat().st_nlink == 1, 'Missing or linked '+name)
    return dict(sorted(files.items()))


def archives(folder):
    home = folder/APP
    validate(home)
    yield NAME+'-source.zip', sources(folder)
    yield NAME+'-win-x64.zip', {APP+'/'+name: home/name for name in tree(home)}


def zip_check(file, entries):
    with ZipFile(file) as z:
        check(len(z.infolist()) == len(entries) and set(z.namelist()) == entries.keys(), 'Zip names or duplicates')
        for name, source in entries.items():
            with z.open(name) as stream:
                check(hashlib.file_digest(stream, 'sha256').hexdigest() == sha(source), 'Wrong archived file '+name)
    print(file.name, len(entries), 'verified')


def release(folder, write):
    verify(folder/WHL)
    from audit import audit, EVIDENCE
    from report import render
    stats = audit(EVIDENCE, folder/WHL)
    check((HERE/'replay.html').read_bytes() == render(stats), 'Refresh replay with tests/report.py')
    digests = {WHL:sha(folder/WHL)}
    for name, entries in archives(folder):
        archive = folder/name
        if write:
            with TemporaryDirectory(dir=folder, prefix='qs-archive-') as temp:
                output = Path(temp)/name
                with ZipFile(output, 'x', compression=ZIP_DEFLATED, compresslevel=6) as z:
                    for item, src in entries.items():
                        info = ZipInfo(item, (2026, 1, 1, 0, 0, 0))
                        info.compress_type = ZIP_DEFLATED
                        info.external_attr = 0o100644 << 16
                        with z.open(info, 'w') as dst, src.open('rb') as stream:
                            shutil.copyfileobj(stream, dst, 1 << 20)
                zip_check(output, entries)
                if archive.exists():
                    check(sha(output) == sha(archive), 'Refusing to replace a different release '+name)
                else:
                    output.rename(archive)
        else:
            zip_check(archive, entries)
        digests[name] = sha(archive)
    checks = folder/SUMS
    if write and not checks.exists():
        with checks.open('xb') as stream:
            stream.write(manifest(digests))
    check(checks.read_bytes() == manifest(digests), 'Release hashes')
    print(checks.read_text('ascii'))


if __name__ == '__main__':
    arg = argparse.ArgumentParser(description=__doc__)
    arg.add_argument('command', choices=['assemble','validate','archive','verify'])
    arg.add_argument('--out', type=Path, default=DIST)
    arg.add_argument('--runtime', type=Path, default=BASE, help='Extracted 0.9.5 Pilot or 0.9.8 Assist application')
    opts = arg.parse_args()
    root = opts.out.resolve()
    if opts.command == 'assemble':
        assemble(root/APP, opts.runtime.resolve())
    elif opts.command == 'validate':
        verify(root/WHL)
        validate(root/APP)
    else:
        release(root, opts.command == 'archive')
