"""Verify each runtime input independently. No registry access or system installs."""
import sys
import hashlib
from pathlib import Path
from zipfile import ZipFile
import subprocess
import shutil

from origin import check
from prepare import DIST, ROOT

WEAVE = '10810ed6ab52790df2ecfdef5276defe018c06af93d4a64457cf26771654ea7c'
AI = '48a2e2cac32b34e3c77a7ef4e25e829dc8a02e3821415b57366e4c3fc4725aaf'
SQL = '2d9e1eb7329265fa1ad8837e77f176971968e09ff5e7d2bf18b517fe9d769f9a'
DLL = {
    '_sqlite3.pyd': '2e76f9b0c284bcf8ad48482f8686a25453c7fded9c206f5bf7af675761def246',
    'sqlite3.dll': '420c203801acd8d0345f8d5786abb94c60c36605feb4b84fbf27fdbf076ab59c',
    '_hashlib.pyd': '0c11671a2c572b4c016be263789f238125419df5711e281acdce8da50d9badda',
    'libcrypto-3.dll': 'e03dd02fdcfb791981c9962827cfcf495f2a47a514c1526efb57f847a9df514a',
}
EXTRA = {
    'chat/model.cjs': ('engine/model.cjs', 'cb9afc7f183d36b4879d30d9e91a53529c9be065b4becf3bba46482cfed48e11'),
    'chat/guard.cjs': ('engine/guard.cjs', 'd1734b96a78cfd31c600ebe52407e69fd4b953ab06a51f6e04af371bd3f1f319'),
    'Qwen-LICENSE.txt': ('licenses/Qwen.txt', '832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e'),
    'llama-LICENSE.txt': ('licenses/llama.txt', '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'),
}


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def tree(path):
    result = {}
    for f in sorted(path.rglob('*')):
        check(not f.is_symlink() and not f.is_junction(), f'Linked path {f}')
        if f.is_file() and '__pycache__' not in f.parts:
            result[f.relative_to(path).as_posix()] = sha(f)
    return result


def stamp(files):
    return hashlib.sha256(''.join(f'{p} {digest}\n' for p, digest in files.items()).encode()).hexdigest()


def copy(src, target, expected):
    check(src.is_file() and sha(src) == expected, f'Wrong runtime component {src}')
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, target)
    check(sha(target) == expected, f'Copy failed {target}')


def runtime(out, python=Path(sys.base_prefix)):
    weave = DIST / 'quietshift-weave-0.7.0-win-x64.zip'
    check(sha(weave) == WEAVE, 'Use the verified Weave 0.7.0 runtime')
    with ZipFile(weave) as z:
        for name in z.namelist():
            rel = name.split('/', 1)[1]
            if rel.startswith(('python/', 'runtime/')) or rel in {
                    'licenses/node.txt', 'licenses/python.txt', 'licenses/tk.txt', 'licenses/tcl.txt', 'licenses/rust.html'}:
                file = out / rel
                file.parent.mkdir(exist_ok=True, parents=True)
                with file.open('xb') as dest:
                    dest.write(z.read(name))
    for name, expected in DLL.items():
        copy(python/'DLLs'/name, out/'python/DLLs'/name, expected)
    for package, digest in {
        'sqlite3': SQL,
        # Path.as_uri() for the prewarmed, read-only connection loads urllib.request.
        'email': '5e5ad99949f6ca118ad280d20b952c0a49b9ec3cf6e991781b5e508b9ce01aaf',
        'http': '356c2ff8ef977f90b187de8617804b7bb8d2247e1bdd7041005d0920dd1adfd0',
    }.items():
        lib = python/'Lib'/package
        scripts = {k: v for k, v in tree(lib).items() if k.endswith('.py')}
        check(stamp(scripts) == digest, 'Expected CPython 3.14.2 standard library ' + package)
        for name in scripts:
            copy(lib/name, out/'python'/package/name, scripts[name])
    subprocess.run([out/'python/python.exe', '-I', '-B', '-c',
                    'import sqlite3, hashlib, tkinter, uuid, ctypes, pathlib; pathlib.Path.cwd().as_uri(); print(sqlite3.sqlite_version)'], check=True)


def engine(out):
    chat = DIST/'QuietShift-Chat-win-x64'
    source = chat/'chat/ai'
    files = tree(source)
    check(stamp(files) == AI, 'Unexpected llama.cpp or Qwen files')
    for name, digest in files.items():
        copy(source/name, out/'engine/ai'/name, digest)
    for name, (dest, digest) in EXTRA.items():
        src = (ROOT if '/' in name else chat/'licenses') / name
        copy(src, out/dest, digest)


if __name__ == '__main__':
    runtime(Path(sys.argv[1]))
