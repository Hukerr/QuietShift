"""Package the complete Rust adapter, then compile the unchanged Weave frontend against it."""
from pathlib import Path
import argparse
import hashlib
import shutil
import subprocess
import tarfile
import tempfile
import tomllib

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parent
TAG = 'quietshift-tauri-0.7.1'
SOURCES = ['Cargo.toml', 'adapter.d.ts', 'src/adapter.js', 'src/lib.rs', 'src/focus.rs']


def unpack(file, target):
    with tarfile.open(file) as archive:
        names = {TAG + '/' + name for name in [*SOURCES, 'Cargo.toml.orig', 'Cargo.lock']}
        if len(archive.getmembers()) != len(names) or set(archive.getnames()) != names:
            raise ValueError('Unexpected adapter archive')
        for row in archive:
            if not row.isfile():
                raise ValueError('Expected a file')
            name = row.name.split('/', 1)[1]
            data = archive.extractfile(row).read()
            if name not in ('Cargo.lock', 'Cargo.toml'):
                if data != (HERE / 'tauri' / name.removesuffix('.orig')).read_bytes():
                    raise ValueError('Crate source differs from ' + name)
            output = target / name
            output.parent.mkdir(exist_ok=True, parents=True)
            output.write_bytes(data)
    package = tomllib.loads((target / 'Cargo.toml').read_text('utf-8'))['package']
    if package['publish'] or f"{package['name']}-{package['version']}" != TAG:
        raise ValueError('Unexpected Rust metadata')


def run(target, out):
    target = target.resolve()
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='qs-tauri-') as name:
        folder = Path(name)
        src = folder / 'src'
        for key in SOURCES:
            file = src / key
            file.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(HERE / 'tauri' / key, file)
        subprocess.run(['cargo', 'package', '--offline', '--no-verify', '--allow-dirty',
                        '--target-dir', target], cwd=src, check=True)
        crate = target / 'package' / (TAG + '.crate')
        unpack(crate, folder / 'tauri')
        app = folder / 'example/tauri'
        shutil.copytree(ROOT / 'platforms/example/tauri', app, ignore=shutil.ignore_patterns('target', 'gen'))
        lock = app / 'Cargo.lock'
        before = 'name = "quietshift-tauri"\nversion = "0.7.0"\ndependencies = [\n "serde_json",\n "tauri",\n]'
        after = before.replace('0.7.0', '0.7.1').replace('\n]', '\n "windows-sys 0.61.2",\n]')
        original = lock.read_text('utf-8')
        if original.count(before) != 1:
            raise ValueError('Expected the original locked Weave project')
        lock.write_text(original.replace(before, after), 'utf-8')
        subprocess.run(['cargo', 'build', '--release', '--offline', '--locked', '--target-dir', target,
                        '-j', '6'], cwd=app, check=True)
        exe = target / 'release/quietshift-weave.exe'
        print('PASS 0.7.1 client', exe, exe.stat().st_size, hashlib.sha256(exe.read_bytes()).hexdigest())
        if out:
            out.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256(crate.read_bytes()).hexdigest()
            files = {crate.name: crate.read_bytes(),
                     'SHA256SUMS-tauri-0.7.1.txt': f'{digest}  {crate.name}\n'.encode()}
            for key, data in files.items():
                file = out / key
                if file.exists() and file.read_bytes() != data:
                    raise ValueError('Use a separate output directory')
            for key, data in files.items():
                file = out / key
                if not file.exists():
                    with file.open('xb') as f:
                        f.write(data)
            print('PASS', crate.name, digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--target', type=Path, required=True)
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    run(args.target, args.out)
