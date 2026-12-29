"""Assemble a self-contained pilot. All signing takes place in disposable local directories."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import argparse
import os
import subprocess
import sys
import shutil
import hashlib

from origin import HERE, check, delta
from prepare import ROOT, DIST, SDK, prepare, dependencies
from runtime import runtime, engine, tree, stamp, sha, copy

sys.path.insert(0, str(HERE/'tests'))
from audit import distribution  # noqa: E402

VERSION = '0.9.5'
NAME = 'quietshift-pilot-' + VERSION
APP = 'QuietShift-Pilot-' + VERSION + '-win-x64'
SUMS = f'SHA256SUMS-pilot-{VERSION}.txt'
EXE = {'notes': '拾页.exe', 'tour': '体验连续升级.exe'}
HOST = ['start.cjs', 'worker.cjs', 'shell.cjs', 'system.py', 'START.md', 'THIRD_PARTY.md']
RUNTIME = '5e28c3a01a7e11d19d15c5173bb7f394a5e14f9a65473c7218010fd4f2befb7b'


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


def resources(home):
    return {k: v for k, v in tree(home).items()
            if k.startswith(('engine/', 'runtime/', 'python/', 'licenses/')) or k in EXE.values()}


def manifest(digests):
    return ''.join(f'{digest}  {name}\n' for name, digest in sorted(digests.items())).encode()


def validate(home):
    data = tree(home)
    check(data.pop('SHA256SUMS.txt') == hashlib.sha256(manifest(data)).hexdigest(), 'App checksum table')
    check(stamp(resources(home)) == RUNTIME, 'Runtime mismatch')
    for name in HOST:
        check(data[name] == sha(HERE/name), f'Changed host file {name}')
    check((home/'upstream.patch').read_bytes() == delta().encode(), 'Wrong patch')
    check(data['LICENSE-SavioCodes.txt'] == sha(HERE/'upstream/LICENSE'), 'Wrong license')
    with TemporaryDirectory(prefix='qs-sdk-') as folder:
        dependencies(Path(folder))
        check(tree(Path(folder)/'node_modules') == tree(home/'node_modules'), 'SDK differs from pinned packages')
    distribution(home)
    qs = home/'quietshift'
    check({f.name for f in qs.iterdir()} == {'base.qsapp', 'base.qsapp.blocks', 'release.pem', 'versions'}, 'Invalid feed')
    check({f.name for f in (qs/'versions').iterdir()} == {'blocks', '2.qsu', '3.qsu', '4.qsu', '5.qsu'}, 'Invalid releases')
    allowed = set(HOST) | {'upstream.patch', 'LICENSE-SavioCodes.txt', *EXE.values()}
    for file in data:
        check(file in allowed or file.startswith(('engine/', 'runtime/', 'python/', 'licenses/',
                                                 'node_modules/', 'quietshift/')), 'Extra file ' + file)
        check(not file.endswith(('.sqlite', '.sqlite3', '.sse', '.part', '.receipt', '.key')), 'Data in package')
        if file.endswith('.pem'):
            check(file == 'quietshift/release.pem', 'Extra key')
    print('Verified Windows pilot', len(data)+1, 'files', sum((home/p).stat().st_size for p in data), 'bytes')


def assemble(home, donor=None):
    check(not home.exists() and not home.is_symlink(), 'Select a new output directory')
    home.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=home.parent, prefix='qs-install-') as tmp:
        staging = Path(tmp)/APP
        prepare(staging)
        if donor:
            files = resources(donor)
            check(stamp(files) == RUNTIME, 'Expected the portable 0.9.5 runtime')
            for name, digest in files.items():
                copy(donor/name, staging/name, digest)
        else:
            runtime(staging)
            engine(staging)
            launchers(staging)
        for name in HOST:
            shutil.copyfile(HERE/name, staging/name)
        print('Runtime stamp', stamp(resources(staging)))
        (staging/'SHA256SUMS.txt').write_bytes(manifest(tree(staging)))
        validate(staging)
        staging.rename(home)
    print(home / EXE['tour'])


def sources():
    names = """origin.py prepare.py runtime.py build.py launcher.rs notes.ico tour.ico
upstream/LICENSE upstream/smart-notepad-0.2.0.zip app/notes.py app/lease.py app/panel.py app/surface.py
app/editions/1.py app/editions/2.py app/editions/3.py app/editions/4.py
tests/check.py tests/journey.cjs tests/frame.py tests/drive.py tests/original.py tests/launch.py
tests/audit.py tests/repeat.py tests/test_shell.py tests/report.py tests/replay.html
evidence/editor.png evidence/assistant.png evidence/proof.json evidence/answer.sse README.md VALIDATION.md replay.html""".split()
    paths = [HERE / name for name in [*names, *HOST]]
    # Include the precise unmodified v0.9 service, installer and local test prerequisites.
    paths.extend(ROOT/name for name in [
        'integration/tests/isolate.py', 'studio/build.py', 'studio/tests/requests.cjs',
        'integration/electron/templates/hooks.js', 'dist/quietshift-electron-0.6.0.tgz',
        *('dist/' + n + '.tgz' for n in SDK),
        *('integration/leaf/' + n for n in ['main.cjs', 'paper.css', 'index.html', 'editor.js',
                                           'vendor/LICENSE', 'vendor/markdown-it.umd.min.js']),
        *('studio/' + n for n in """access.cjs admin.cjs backup.cjs build-worker.cjs client.cjs common.cjs
feed.cjs health.cjs http.cjs lab.cjs local.ps1 outbox.cjs preflight.cjs run-client.cjs server.cjs store.cjs
tls.cjs uploads.cjs vault.cjs ui/index.html ui/view.js ui/icon.svg ui/controls.js ui/studio.css""".split())])
    for file in paths:
        check(file.is_file() and file.resolve() == file and file.stat().st_nlink == 1, str(file))
    return {f.relative_to(ROOT).as_posix(): f for f in sorted(paths)}


def packages(folder):
    home = folder/APP
    validate(home)
    yield NAME+'-source.zip', sources()
    yield NAME+'-win-x64.zip', {APP+'/'+name: home/name for name in tree(home)}


def zip_check(file, entries):
    with ZipFile(file) as z:
        check(len(z.infolist()) == len(entries) and set(z.namelist()) == entries.keys(), 'Zip names or duplicates')
        for name, source in entries.items():
            with z.open(name) as stream:
                check(hashlib.file_digest(stream, 'sha256').hexdigest() == sha(source), 'Wrong archived file '+name)
    print(file.name, len(entries), 'verified')


def release(folder, write):
    digests = {}
    for name, entries in packages(folder):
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
    arg.add_argument('command', choices=['integrate', 'validate', 'archive', 'verify'])
    arg.add_argument('--out', type=Path, default=DIST, help='Distribution root. The application subdirectory must be new.')
    arg.add_argument('--runtime', type=Path, help='Reuse the verified resources of an extracted Windows pilot')
    opts = arg.parse_args()
    root = opts.out.resolve()
    if opts.command == 'integrate':
        assemble(root / APP, opts.runtime.resolve() if opts.runtime else None)
    elif opts.command == 'validate':
        validate(root / APP)
    else:
        release(root, opts.command == 'archive')
