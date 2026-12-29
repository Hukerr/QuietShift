"""Build offline with the exact earlier SDK packages, no registry or install scripts."""
from pathlib import Path
import shutil
import argparse
import hashlib
import tarfile
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = ROOT / 'dist'
SDK = {
    'quietshift-0.6.0': 'b502a2ddc7c06f29837ea326eaf914244680221ec9db8c36a35828a59632828c',
    'quietshift-electron-0.6.0': '4f3f539d68c6342aa51f797824230a7568d0893ac8007cdc3b1550f53a87bed8',
    'quietshift-native-0.7.0': '4ba6fa38a0e091a7f733a0f1d1fed489a7c29156642cbd0c09b142a18ec7bc12',
}


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def packages():
    for tag, digest in SDK.items():
        f = DIST / (tag + '.tgz')
        if sha(f) != digest:
            raise ValueError('Check original SDK archive ' + tag)
        with tarfile.open(f) as t:
            for member in t:
                name = Path(member.name)
                if name.parts[0] != 'package' or '..' in name.parts or not member.isfile():
                    raise ValueError(member.name)
                yield Path('node_modules', tag.rsplit('-', 1)[0], *name.parts[1:]), t.extractfile(member).read()


SAMPLE = ('main.cjs', 'paper.css', 'index.html', 'editor.js', 'vendor/LICENSE', 'vendor/markdown-it.umd.min.js', 'hooks.js')


def example(name):
    return ROOT / 'integration' / ('electron/templates' if name == 'hooks.js' else 'leaf') / name


def deps(where):
    for relative, raw in packages():
        output = where / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        if output.exists():
            if output.read_bytes() != raw:
                raise ValueError('Use an empty dependency directory')
        else:
            output.write_bytes(raw)
    for name in SAMPLE:
        src = example(name)
        dest = where / 'sample' / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists() and dest.read_bytes() != src.read_bytes():
            raise ValueError('Sample file mismatch')
        shutil.copyfile(src, dest)
    print('Verified SDK 0.6.0 + Electron 0.6.0 + Native 0.7.0', where)


VERSION = '0.9.0'
NAME = f'quietshift-studio-{VERSION}'
PORTABLE = f'QuietShift-Studio-{VERSION}-win-x64'
SUMS = f'SHA256SUMS-studio-{VERSION}.txt'
WIN = {
    'runtime/node.exe': '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6',
    'licenses/node.txt': '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
}
FILES = """admin.cjs build-worker.cjs client.cjs common.cjs feed.cjs http.cjs lab.cjs local.ps1
run-client.cjs server.cjs start.cmd store.cjs tls.cjs uploads.cjs vault.cjs
access.cjs backup.cjs health.cjs outbox.cjs preflight.cjs ui/controls.js
ui/icon.svg ui/index.html ui/studio.css ui/view.js README.md CLIENT.md OPERATIONS.md VALIDATION.md
evidence.json fleet.json protection.json report.html""".split()
TESTS = """crash.cjs native.cjs portable.cjs requests.cjs studio.test.cjs windows.cjs audit.py
access.test.cjs backup.test.cjs fleet.cjs health.test.cjs migration.cjs outbox.test.cjs preflight.test.cjs
protection.cjs tauri.py visibility.py reliability.py report.py report.html""".split()
EXTRA = """desktop/staging.py integration/tests/isolate.py integration/tests/native.py
integration/tests/driver.js integration/tests/lines.js integration/tests/bytes.js
platforms/tests/probe.py platforms/example/paper.py studio/tauri/src/lib.rs studio/tauri/src/focus.rs
studio/tauri/src/adapter.js studio/tauri/Cargo.toml studio/tauri/adapter.d.ts""".split()
EXTRA.extend('platforms/example/tauri/' + n for n in (
    'Cargo.toml Cargo.lock build.rs icon.ico tauri.conf.json src/main.rs ui/index.html ui/sheet.css ui/view.js'.split()))


def manifest(files):
    return ''.join(f'{hashlib.sha256(data).hexdigest()}  {name}\n'
                   for name, data in sorted(files.items())).encode()


def checked(file):
    if not file.is_file() or file.resolve() != file or file.stat().st_nlink != 1:
        raise ValueError(f'Expected a plain source file {file}')
    return file.read_bytes()


def payloads(leaf):
    # Exact allowlists keep workspaces, keys and ad hoc dependencies out of every archive.
    common = {name: checked(HERE / name) for name in FILES}
    sources = {'studio/' + name: data for name, data in common.items()}
    sources.update({'studio/' + name: checked(HERE / name)
                    for name in ['.gitignore', 'build.py', *('tests/' + n for n in TESTS)]})
    for file in [*(example(n) for n in SAMPLE), *(ROOT / n for n in EXTRA),
                 *(DIST / (n + '.tgz') for n in SDK)]:
        sources[file.relative_to(ROOT).as_posix()] = checked(file)
    common.update({file.as_posix(): data for file, data in packages()})
    common.update({'sample/' + n: checked(example(n)) for n in SAMPLE})
    yield NAME + '-source.zip', sources
    yield NAME + '-server.zip', {**common, 'SHA256SUMS.txt': manifest(common)}
    for name, digest in WIN.items():
        data = checked(leaf / name)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError('Different Node runtime or license ' + name)
        common[name] = data
    yield NAME + '-win-x64.zip', {**common, 'SHA256SUMS.txt': manifest(common)}


def compare(file, expected):
    with ZipFile(file) as z:
        if z.namelist() != sorted(expected):
            raise ValueError('Unexpected files or duplicate names in ' + file.name)
        for name, raw in expected.items():
            if z.getinfo(name).file_size != len(raw) or z.read(name) != raw:
                raise ValueError('Unexpected contents ' + name)
    print('PASS', file.name, len(expected), sha(file))


def directory(folder, files):
    if folder.is_symlink() or folder.resolve() != folder or not folder.is_dir():
        raise ValueError('Invalid destination ' + str(folder))
    names = set()
    for f in folder.rglob('*'):
        if f.is_symlink() or f.resolve() != f:
            raise ValueError('Unexpected symbolic link ' + str(f))
        if not f.is_dir():
            name = f.relative_to(folder).as_posix()
            names.add(name)
            if name not in files or checked(f) != files[name]:
                raise ValueError('Unknown or modified file ' + name)
        elif not any(n.startswith(f.relative_to(folder).as_posix() + '/') for n in files):
            raise ValueError('Untracked folder ' + str(f))
    if names != files.keys():
        raise ValueError('Incomplete Studio application')


def verify(out, leaf):
    receipts = []
    for name, data in payloads(leaf):
        compare(out / name, data)
        receipts.append(f'{sha(out / name)}  {name}\n')
        if name.endswith('-win-x64.zip'):
            directory(out / PORTABLE, data)
    if (out / SUMS).read_bytes() != ''.join(receipts).encode():
        raise ValueError('Wrong distribution manifest')
    print('PASS', SUMS, PORTABLE)


def build(out, leaf):
    sys.path.insert(0, str(ROOT / 'desktop'))
    from staging import install_bundle
    out.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix='studio-package-', dir=out) as tmp:
        stage = Path(tmp)
        names = []
        for name, files in payloads(leaf):
            names.append(name)
            with ZipFile(stage / name, 'w') as z:
                for file, data in sorted(files.items()):
                    info = ZipInfo(file, (2026, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = 0o100644 << 16
                    z.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=8)
            compare(stage / name, files)
            if name.endswith('-win-x64.zip'):
                with ZipFile(stage / name) as z:
                    z.extractall(stage / PORTABLE)
                directory(stage / PORTABLE, files)
        (stage / SUMS).write_bytes(''.join(f'{sha(stage / n)}  {n}\n' for n in names).encode())
        app = out / PORTABLE
        if app.exists() or app.is_symlink():
            # Refuse to replace any tree edited after it was installed.
            old_zip = out / (NAME + '-win-x64.zip')
            if f'{sha(old_zip)}  {old_zip.name}' not in (out / SUMS).read_text().splitlines():
                raise ValueError('Unrecognized installation')
            with ZipFile(old_zip) as z:
                directory(app, {n: z.read(n) for n in z.namelist()})
        install_bundle(stage / PORTABLE, app)
        for name in names + [SUMS]:
            (stage / name).replace(out / name)
    verify(out, leaf)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['deps', 'archive', 'verify'])
    parser.add_argument('--dir', type=Path, default=HERE, help='dependency target for deps')
    parser.add_argument('--out', type=Path, default=DIST)
    parser.add_argument('--leaf', type=Path, default=DIST / 'QuietShift-Leaf-0.6.0-win-x64')
    args = parser.parse_args()
    if args.action == 'deps':
        deps(args.dir)
    else:
        (build if args.action == 'archive' else verify)(args.out.resolve(), args.leaf.resolve())
