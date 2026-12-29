"""Assemble the two npm packages offline, using pinned existing engine sources."""
import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = ROOT / 'dist'
VERSION = '0.6.0'
CORE = f'quietshift-{VERSION}.tgz'
ADAPTER = f'quietshift-electron-{VERSION}.tgz'
NPM = shutil.which('npm.cmd') or shutil.which('npm')
KIT = f'quietshift-electron-{VERSION}-kit.zip'
SOURCE = f'quietshift-electron-{VERSION}-source.zip'
MANIFEST = f'SHA256SUMS-electron-{VERSION}.txt'


def check(ok, message):
    if not ok:
        raise ValueError(message)


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def assets(dir_path, names, prefix=''):
    data = {}
    for key in names.split():
        file = dir_path / key
        check(file.resolve() == file and file.is_file(), f'Invalid path {key}')
        data[prefix + key] = file.read_bytes()
    return data


def packages():
    common = 'README.md package.json index.cjs index.d.ts '
    core = assets(HERE / 'core', common + 'bin.cjs channel.cjs tasks.cjs task-worker.cjs task-store.cjs')
    core.update(assets(ROOT / 'node', 'index.cjs index.d.ts owner.cjs wire.cjs bin.cjs', 'engine/'))
    adapter = assets(HERE / 'electron', common + 'task-bridge.cjs host.cjs image.cjs blocks.cjs transfer.cjs cli.cjs release.cjs preload.cjs '
                     'templates/preview.cjs templates/start.cjs templates/hooks.js')
    adapter.update(assets(ROOT / 'desktop/sdk', 'index.cjs index.d.ts image.cjs peer.cjs', 'desktop/'))
    for name, files in [('quietshift', core), ('quietshift-electron', adapter)]:
        pkg = json.loads(files['package.json'])
        check(pkg['name'] == name and pkg['private'] is True and pkg['version'] == VERSION, 'Package identity')
    return {CORE: core, ADAPTER: adapter}


def verify_npm(folder):
    for name, files in packages().items():
        with tarfile.open(folder / name, 'r:gz') as tar:
            check(sorted(tar.getnames()) == sorted('package/' + s for s in files), f'Unexpected files {name}')
            for f in tar:
                key = f.name.removeprefix('package/')
                check(f.isfile() and tar.extractfile(f).read() == files[key], f'Bad package entry {f.name}')
                if key == 'bin.cjs':
                    check(f.mode & 0o111, 'Non-executable CLI')
        print('PASS', name, len(files), digest(folder / name))


def pack(folder):
    folder.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=folder, prefix='npm-build-') as scratch:
        stage = Path(scratch)
        for name, files in packages().items():
            project = stage / (name + '.src')
            for key, raw in files.items():
                file = project / key
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(raw)
                if key == 'bin.cjs':
                    file.chmod(0o755)
            subprocess.run([NPM, 'pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination', stage],
                           cwd=project, check=True, timeout=60)
        verify_npm(stage)
        for name in packages():
            (stage / name).replace(folder / name)


def resources():
    kit = assets(HERE, 'README.md RELEASE.md TRANSFER.md VALIDATION.md evidence.json large-evidence.json '
                 'transfer-report.html core/README.md electron/README.md TASKS.md '
                 'workload-report.html workload-evidence.json tasks/package.json tasks/worker.cjs tasks/example.cjs')
    kit.update(assets(ROOT / 'chat', 'model.cjs guard.cjs', 'tests/support/'))
    kit.update(assets(HERE / 'leaf', 'main.cjs editor.js index.html package.json paper.css '
                      'vendor/LICENSE vendor/markdown-it.umd.min.js', 'leaf/'))
    kit.update(assets(HERE / 'tests', 'audit.py baseline.cjs consumer.ts customer.py driver.js init.test.cjs '
                      'isolate.py native.py standalone.py windows.cjs delivery.cjs release.test.cjs bytes.js lines.js '
                      'large.py large.cjs large_audit.py report.py transfer.html tasks.test.cjs tasks-worker.cjs '
                      'workload.py workload.cjs workload-session.cjs workload-view.js workload-worker.cjs '
                      'workload_audit.py workload_report.py workload.html', 'tests/'))
    return kit


def sources():
    src = {'integration/' + k: v for k, v in resources().items()}
    # Keep the existing Chat model helper in its original location in the source tree.
    for f in ('model.cjs', 'guard.cjs'):
        src['chat/' + f] = src.pop('integration/tests/support/' + f)
    src.update(assets(HERE, 'build.py demo.py demo/launcher.rs demo/second.js demo/third.js demo/demo.cjs demo/START.md '
                      'demo/transfer.css demo/transfer.js demo/art.css demo/art.html demo/art.js demo/landscape.cjs '
                      'tests/bridge.test.cjs '
                      'tests/leaf.py tests/legacy.py tests/channel.test.cjs tests/image.test.cjs tests/fetch.cjs '
                      'tests/transfer.py tests/transfer.test.cjs', 'integration/'))
    src.update(assets(ROOT, 'PROTOCOL.md desktop/PROTOCOL.md desktop/tests/worker.cjs desktop/staging.py '
                      'desktop/sdk/package.json '
                      'desktop/sdk/README.md node/package.json node/README.md python/README.md'))
    for package, data in packages().items():
        for key, raw in data.items():
            if key.startswith('engine/'):
                origin = 'node/' + key[7:]
            elif key.startswith('desktop/'):
                origin = 'desktop/sdk/' + key[8:]
            else:
                origin = 'integration/' + ('core/' if package == CORE else 'electron/') + key
            src[origin] = raw
    return src


def sums(folder, names):
    return ''.join(f'{digest(folder / name)}  {name}\n' for name in names).encode('ascii')


def verify_sums(folder, raw, names):
    # Parse the delivered format independently from the writer, including LF termination.
    lines = raw.decode('ascii').splitlines(keepends=True)
    check(len(lines) == len(names), 'Wrong SHA256SUMS line count')
    for name, line in zip(names, lines):
        check(line.endswith('\n') and '\r' not in line, 'Expected LF ending')
        value, separator, filename = line[:-1].partition('  ')
        check(separator and filename == name and value == digest(folder / name), f'Invalid checksum for {name}')


def payloads(folder):
    kit = resources()
    kit.update({key: (folder / key).read_bytes() for key in (CORE, ADAPTER)})
    kit['SHA256SUMS.txt'] = sums(folder, (CORE, ADAPTER))
    return {KIT: {f'QuietShift-Electron-{VERSION}/' + k: v for k, v in kit.items()},
            SOURCE: {'QuietShift/' + k: v for k, v in sources().items()}}


def verify(folder):
    verify_npm(folder)
    for audit in ('audit.py', 'large_audit.py', 'workload_audit.py'):
        subprocess.run([sys.executable, '-B', HERE / 'tests' / audit, '--negative', '--dist', folder],
                       check=True, timeout=90)
    for report in ('report.py', 'workload_report.py'):
        subprocess.run([sys.executable, '-B', HERE / 'tests' / report, '--check', '--dist', folder],
                       check=True, timeout=90)
    for name, entries in payloads(folder).items():
        with ZipFile(folder / name) as z:
            check(sorted(z.namelist()) == sorted(entries), f'File list mismatch in {name}')
            if name == KIT:
                verify_sums(folder, z.read(f'QuietShift-Electron-{VERSION}/SHA256SUMS.txt'), (CORE, ADAPTER))
            for key, expected in entries.items():
                check(z.read(key) == expected, f'Content mismatch in {key}')
        print('PASS', name, len(entries), digest(folder / name))
    verify_sums(folder, (folder / MANIFEST).read_bytes(), (CORE, ADAPTER, KIT, SOURCE))


def archive(folder):
    verify_npm(folder)
    with tempfile.TemporaryDirectory(dir=folder, prefix='kit-build-') as scratch:
        stage = Path(scratch)
        for name in (CORE, ADAPTER):
            shutil.copyfile(folder / name, stage / name)
        for name, entries in payloads(stage).items():
            with ZipFile(stage / name, 'x') as z:
                for key, raw in sorted(entries.items()):
                    info = ZipInfo(key, (2026, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = (0o100755 if key.endswith('/bin.cjs') else 0o100644) << 16
                    z.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=9)
        (stage / MANIFEST).write_bytes(sums(stage, (CORE, ADAPTER, KIT, SOURCE)))
        verify(stage)
        for name in (KIT, SOURCE, MANIFEST):
            (stage / name).replace(folder / name)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('action', choices=['pack', 'verify-npm', 'archive', 'verify'])
    args.add_argument('--out', type=Path, default=DIST)
    opt = args.parse_args()
    actions = {'pack': pack, 'verify-npm': verify_npm, 'archive': archive, 'verify': verify}
    actions[opt.action](opt.out.resolve())


if __name__ == '__main__':
    main()
