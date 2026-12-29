"""Build and check the disposable Windows x64 demo in a private staging tree."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from build import CORE, NATIVE, DIST, HERE, ROOT, VERSION, check, sha, verify_npm
from example.prepare import publish

sys.path.insert(0, str(ROOT / 'desktop'))
from staging import install_bundle  # noqa: E402

APP = f'QuietShift-Weave-{VERSION}-win-x64'
NAME = f'quietshift-weave-{VERSION}-win-x64.zip'
SUMS = f'SHA256SUMS-weave-{VERSION}.txt'
EX = HERE / 'example'
FIXED = {
    'python.exe': 'fda7026477256845afab371e354c4d512896665f1761939cb5887d0a9dec257a',
    'python314.dll': '7ffe3ab11342db03cc18b026f27485c0f74f5bf10f239f1f6573394900596394',
    'DLLs/_tkinter.pyd': 'f1d7eebfe85d0b3ef56e9db4d23fe3421de7ed77bfd8bea1df83a1ae96600fea',
    'DLLs/tcl86t.dll': 'a308beae8555cff5ac2aff7eaf0aef40b5fe173f047e246dc49da9a4d3ef62f9',
    'DLLs/tk86t.dll': '20f4876506bce7f89e53570e64fd1dce30a64548326b45f372871c7019560df4',
}
NODE = '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6'
NODE_LICENSE = '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace'


def copy(src, dest):
    dest.parent.mkdir(exist_ok=True, parents=True)
    shutil.copyfile(src, dest)


def runtime(root, python):
    # Only include standard modules from the approved interpreter. No site packages.
    for name, digest in FIXED.items():
        check(sha(python / name) == digest, 'Use Windows x64 CPython 3.14.2 with Tcl/Tk')
    for name in ['python.exe', 'python314.dll', 'python3.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']:
        copy(python / name, root / name)
    for name in ('_tkinter.pyd _ctypes.pyd _queue.pyd _decimal.pyd _bz2.pyd _lzma.pyd select.pyd '
                 '_socket.pyd _uuid.pyd unicodedata.pyd libffi-8.dll tcl86t.dll tk86t.dll zlib1.dll').split():
        copy(python / 'DLLs' / name, root / 'DLLs' / name)
    (root / 'python314._pth').write_bytes(b'python314.zip\nDLLs\n.\n')
    lib = python / 'Lib'
    with ZipFile(root / 'python314.zip', 'x') as z:
        names = 'encodings tkinter json collections concurrent ctypes importlib logging re pathlib urllib sysconfig compression string xml'
        scripts = list(lib.glob('*.py'))
        for name in names.split():
            scripts.extend((lib / name).rglob('*.py'))
        for script in sorted(scripts):
            rel = script.relative_to(lib)
            if {'test', 'tests', '__pycache__'}.intersection(rel.parts):
                continue
            check(not script.is_symlink() and script.resolve() == script, 'Linked Python source')
            z.writestr(ZipInfo(rel.as_posix(), (2026, 1, 1, 0, 0, 0)), script.read_bytes())
    for name in ('tcl8.6', 'tk8.6'):
        origin = python / 'tcl' / name
        for src in origin.rglob('*'):
            if src.is_file() and 'demos' not in src.relative_to(origin).parts:
                check(src.resolve() == src, 'Linked Tcl script')
                copy(src, root / 'tcl' / name / src.relative_to(origin))
    for name in ('LICENSE.txt', 'tcl/tk8.6/license.terms'):
        copy(python / name, root.parent / 'licenses' / ('python.txt' if name == 'LICENSE.txt' else 'tk.txt'))
    copy(EX / 'Tcl-LICENSE.txt', root.parent / 'licenses/tcl.txt')
    subprocess.run([root / 'python.exe', '-I', '-B', '-c',
                    "import sys, tkinter as t, ctypes, concurrent.futures, runpy, json, queue, pathlib;"
                    "print(sys.path,t.Tcl().eval('info library'))"], check=True)


def notices():
    manifest = EX / "tauri" / "Cargo.toml"
    data = subprocess.check_output([
        "cargo", "metadata", "--offline", "--locked", "--format-version", "1",
        "--filter-platform", "x86_64-pc-windows-msvc", "--manifest-path", str(manifest),
    ])
    output = []
    for pkg in json.loads(data)["packages"]:
        if not pkg["source"]:
            continue
        output.append(f"\n{pkg['name']} {pkg['version']}   {pkg['license']}   {pkg.get('repository') or ''}\n")
        for p in sorted(Path(pkg["manifest_path"]).parent.iterdir()):
            if p.is_file() and p.name.upper().startswith(("LICENSE", "NOTICE", "COPYING", "LICENCE")):
                output.append(p.read_text(encoding="utf-8", errors="replace") + "\n")
    return "".join(output).encode()


def modules(root, dist, create):
    check(sha(dist / CORE) == 'b502a2ddc7c06f29837ea326eaf914244680221ec9db8c36a35828a59632828c', 'Core')
    verify_npm(dist)
    names = set()
    for name, package in [(CORE, 'quietshift'), (NATIVE, 'quietshift-native')]:
        with tarfile.open(dist / name, 'r:gz') as tar:
            for member in tar:
                check(member.isfile() and member.name.startswith('package/') and '..' not in member.name, 'Bad tgz')
                key = 'node_modules/' + package + '/' + member.name[8:]
                names.add(key)
                file = root / key
                data = tar.extractfile(member).read()
                if create:
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(data)
                else:
                    check(file.read_bytes() == data, 'Different SDK entry ' + key)
    return names


def tree(root):
    check(root.resolve() == root and root.is_dir(), 'Expected a local bundle')
    found = {}
    for file in root.rglob('*'):
        check(file.resolve() == file, 'Unexpected linked file')
        if file.is_file():
            check(file.stat().st_nlink == 1, 'Unexpected file alias')
            found[file.relative_to(root).as_posix()] = file
    return found


def manifest(root):
    return ''.join(f'{sha(f)}  {name}\n' for name, f in sorted(tree(root).items())
                   if name != 'SHA256SUMS.txt').encode('utf-8')


def build(work, opts):
    root = work / APP
    folder = opts.dist
    modules(root, folder, True)
    (work / 'keys').mkdir()
    publish(root, opts.exe, work / 'keys')
    for key in ['weave.exe', 'paper.py', 'quietshift/.gitignore']:
        (root / key).unlink()
    shutil.rmtree(root / 'quietshift/.release')
    runtime(root / 'python', opts.python_root)
    copy(opts.node_root / 'runtime/node.exe', root / 'runtime/node.exe')
    copy(opts.node_root / 'licenses/node.txt', root / 'licenses/node.txt')
    copy(opts.node_root / 'licenses/rust.html', root / 'licenses/rust.html')
    (root / 'licenses/crates.txt').write_bytes(notices())
    copy(EX / 'START.md', root / '使用说明.md')
    subprocess.run(['rustc', '--edition', '2021', '-O', '-C', 'strip=symbols', EX / 'launcher.rs',
                    '-o', work / 'weave-start.exe'], check=True)
    copy(work / 'weave-start.exe', root / '织笺.exe')
    (root / 'SHA256SUMS.txt').write_bytes(manifest(root))
    verify_app(root, folder)
    with ZipFile(work / NAME, 'x', ZIP_DEFLATED, compresslevel=7) as z:
        for key, file in sorted(tree(root).items()):
            z.write(file, f'{APP}/{key}')
    (work / SUMS).write_bytes(f'{sha(work / NAME)}  {NAME}\n'.encode())
    verify_zip(work, root)
    if os.path.lexists(folder / APP):
        verify_zip(folder, folder / APP)
    install_bundle(root, folder / APP)
    for name in (NAME, SUMS):
        (work / name).replace(folder / name)


def verify_app(root, dist):
    data = tree(root)
    check((root / 'SHA256SUMS.txt').read_bytes() == manifest(root), 'Demo manifest')
    check(sha(root / 'runtime/node.exe') == NODE and sha(root / 'licenses/node.txt') == NODE_LICENSE, 'Node runtime')
    for name, digest in FIXED.items():
        check(sha(root / 'python' / name) == digest, 'Python runtime')
    for name in ['start.cjs', 'weave.cjs']:
        check(sha(root / name) == sha(EX / name), name)
    check(sha(root / '使用说明.md') == sha(EX / 'START.md'), 'Instructions')
    check((root / 'licenses/crates.txt').stat().st_size > 100000, 'Missing Rust licenses')
    check({name for name in data if name.startswith('node_modules/')} == modules(root, dist, False), 'SDK contents')
    check(not any('/.release/' in name or name.endswith(('.key', '.pfx')) or
                  name.endswith('.pem') and name != 'quietshift/release.pem' for name in data), 'Unexpected private file')
    subprocess.run([sys.executable, '-B', '-X', 'utf8', HERE / 'tests/audit.py', '--demo', root], check=True)
    print('PASS demo', len(data), 'files')


def verify_zip(folder, root):
    check((folder / SUMS).read_bytes() == f'{sha(folder / NAME)}  {NAME}\n'.encode(), 'Demo SHA-256')
    files = {APP + '/' + k: v for k, v in tree(root).items()}
    with ZipFile(folder / NAME) as z:
        check(sorted(files) == sorted(z.namelist()), 'Demo ZIP names')
        for key, file in files.items():
            check(z.read(key) == file.read_bytes(), 'Demo ZIP mismatch ' + key)
    print('PASS', NAME, sha(folder / NAME))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['build', 'verify', 'test'])
    parser.add_argument('--dist', type=Path, default=DIST)
    parser.add_argument('--node-root', type=Path, default=DIST / 'QuietShift-Leaf-0.6.0-win-x64')
    parser.add_argument('--python-root', type=Path, default=Path(sys.base_prefix))
    parser.add_argument('--exe', type=Path)
    opts = parser.parse_args()
    for field in ('dist', 'node_root', 'python_root', 'exe'):
        if value := getattr(opts, field):
            setattr(opts, field, value.resolve())
    if opts.action == 'build':
        check(opts.exe and opts.exe.is_file(), 'Pass --exe from the compiled Tauri project')
        with tempfile.TemporaryDirectory(dir=opts.dist, prefix='weave-build-') as tmp:
            build(Path(tmp), opts)
    else:
        verify_zip(opts.dist, opts.dist / APP)
        verify_app(opts.dist / APP, opts.dist)
        if opts.action == 'test':
            with tempfile.TemporaryDirectory(prefix='织笺 体验 ') as tmp:
                with ZipFile(opts.dist / NAME) as z:
                    z.extractall(tmp)
                root = Path(tmp) / APP
                verify_app(root, opts.dist)
                subprocess.run([sys.executable, '-B', '-X', 'utf8', ROOT / 'integration/tests/isolate.py',
                                sys.executable, '-B', '-X', 'utf8', HERE / 'tests/launcher.py', root], check=True)
