"""Assemble and verify the RC1 kit, source and Windows portable distribution."""
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import argparse
import hashlib
import os
import re
import subprocess
import sys

import deps
import desktop
import package
from package import HERE, ROOT, DIST, VERSION, TAR, digest, plain, need

PREFIX = 'quietshift-'+VERSION
KIT = PREFIX+'-kit.zip'
SOURCE = PREFIX+'-source.zip'
WINDOWS = PREFIX+'-win-x64.zip'
CHECKSUMS = 'SHA256SUMS-'+VERSION+'.txt'
ADAPTERS = {
    'quietshift-tauri-0.7.1.crate': 'b283381d55c930933fc087254d00b6b0f34aaf9d79a1408138a66750c781636a',
    'quietshift_tk-0.7.0-py3-none-any.whl': 'c174cb736331278c1dd1dd4a199f3c1694acd29ab9bd5e463e562caf22876f62',
}
DOCS = 'README.md GUIDE.md COMPATIBILITY.md VALIDATION.md replay.html'.split()
EVIDENCE = ['evidence/'+name for name in '''
adapter.py.txt browser.json fleet.json frameworks.json installed.json
rc-dash.png rc-demo.png rc-health.png rc-preview.png rc-signed.png rc-upload.png
'''.split()]
INSTALL = ['tests/'+n for n in 'install.py use.ts project.test.cjs control.test.cjs'.split()]
TESTS = ['tests/'+n for n in 'audit.py browser.py fleet.py frameworks.cjs portable.py replay.html report.py seat.py'.split()]
TOOLS = '''
.gitignore deps.py desktop.py launcher.rs package.py release.py studio-ui.css studio-ui.js studio.ico
'''.split()
EXAMPLES = '''
integration/leaf/main.cjs integration/leaf/index.html integration/leaf/editor.js integration/leaf/package.json
integration/leaf/paper.css integration/leaf/vendor/LICENSE integration/leaf/vendor/markdown-it.umd.min.js
platforms/example/paper.py platforms/example/tauri/Cargo.toml platforms/example/tauri/Cargo.lock
platforms/example/tauri/build.rs platforms/example/tauri/icon.ico platforms/example/tauri/tauri.conf.json
platforms/example/tauri/src/main.rs platforms/example/tauri/ui/view.js platforms/example/tauri/ui/index.html
platforms/example/tauri/ui/sheet.css studio/tests/tauri.py studio/tauri/Cargo.toml studio/tauri/adapter.d.ts
studio/tauri/src/adapter.js studio/tauri/src/lib.rs studio/tauri/src/focus.rs
assist/upstream.py assist/upstream/LICENSE assist/upstream/expense-tracker-0.1.0.zip
'''.split()
SUPPORT = '''
integration/tests/isolate.py integration/tests/native.py integration/tests/driver.js
integration/tests/bytes.js integration/tests/lines.js platforms/tests/probe.py
assist/tests/bare.py assist/tests/frame.py assist/ledger/1.py assist/ledger/2.py assist/ledger/3.py
assist/ledger/desk.py assist/ledger/hook.py assist/tour.ico
'''.split()
INTRO = """# QuietShift 1.0.0-rc.1 源码包

本目录是复现候选版所需的源码、固定输入和验证记录。请从本目录执行命令。
先看 [入门](rc/README.md)、[构建与复验](rc/VALIDATION.md) 和 [兼容性清单](rc/COMPATIBILITY.md)。
运行 `python -B -X utf8 rc/deps.py` 后可用 `node rc/cli.cjs --help`。
生成离线 npm 包用 `python -B -X utf8 rc/package.py`，目标位于 `dist`。
Windows 便携运行时需从同版本的 Windows 解压包单独取得。此目录不含设备数据或发布密钥。
""".encode('utf8')


def gather(root, names):
    return {key: plain(root/key) for key in names}


def sets(folder):
    adapters = gather(DIST, ADAPTERS)
    need({k: digest(v) for k, v in adapters.items()} == ADAPTERS, 'Wrong adapter bytes')
    common = gather(ROOT, EXAMPLES)
    kit = {TAR: plain(folder/TAR), **adapters, **common,
           **gather(HERE, DOCS + INSTALL + EVIDENCE + ['index.d.ts'])}
    required = set(package.NAMES + DOCS + EVIDENCE + TESTS + INSTALL + TOOLS + desktop.ASSETS)
    source = {'README.md': INTRO, **common, **gather(ROOT, SUPPORT),
              **{'rc/'+key: plain(HERE/key) for key in required},
              **{'dist/'+key: plain(DIST/key) for key in [*ADAPTERS, *deps.HASHES]}}
    for files in (kit, source):
        for name, raw in files.items():
            if name.endswith('.md'):
                for link in re.findall(r'\]\(([^)]+)\)', raw.decode('utf8')):
                    target = (Path(name).parent/link).as_posix()
                    need(target in files, 'Missing documentation target '+target)
    return kit, source


def member(name):
    row = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
    row.compress_type = ZIP_DEFLATED
    row.create_system = 3
    row.external_attr = (0o100755 if name.endswith(('.exe', '/cli.cjs')) else 0o100644) << 16
    return row


def archive(path, items):
    need(len({n.casefold() for n in items}) == len(items), 'Conflicting paths')
    with ZipFile(path, 'x') as z:
        for name, raw in sorted(items.items()):
            z.writestr(member(name), raw)


def compare(path, items):
    need(not path.is_symlink() and path.absolute() == path.resolve() and path.stat().st_nlink == 1,
         'Unexpected archive link')
    with ZipFile(path) as z:
        need(z.namelist() == sorted(items) and not z.comment, 'Archive inventory mismatch '+path.name)
        for row in z.infolist():
            expected = items[row.filename]
            meta = member(row.filename)
            need(row.file_size == len(expected) and row.external_attr == meta.external_attr
                 and row.date_time == meta.date_time and row.compress_type == meta.compress_type
                 and not row.extra and not row.comment and z.read(row) == expected,
                 'Archive mismatch '+row.filename)
    print('PASS', path.name, len(items), 'files')


def sums(paths):
    result = []
    for name, path in paths.items():
        with path.open('rb') as stream:
            sha = hashlib.file_digest(stream, 'sha256').hexdigest()
        result.append(sha+'  '+name+'\n')
    return ''.join(result).encode('ascii')


def run(folder, create):
    folder = folder.resolve()
    package.verify(folder/TAR)
    for test in [['audit.py'], ['report.py', '--verify']]:
        subprocess.run([sys.executable, '-B', '-X', 'utf8', HERE/'tests'/test[0], *test[1:]], check=True)
    app = folder/desktop.NAME
    desktop.check(app)
    kit, source = sets(folder)
    portable = {desktop.NAME+'/'+key: plain(app/key) for key in desktop.inventory(app)}
    need(len(portable) == 1122, 'Unexpected Windows file count')
    stage = TemporaryDirectory(dir=folder, prefix='qs-rc-') if create else nullcontext(folder)
    with stage as temp:
        dest = Path(temp)
        paths = {TAR: folder/TAR}
        for name, members in [(KIT, kit), (SOURCE, source), (WINDOWS, portable)]:
            path = dest/name
            if create:
                archive(path, members)
            compare(path, members)
            paths[name] = path
        data = sums(paths)
        if create:
            (dest/CHECKSUMS).write_bytes(data)
            outputs = [KIT, SOURCE, WINDOWS, CHECKSUMS]
            for name in outputs:
                real = folder/name
                if real.exists() or real.is_symlink():
                    need(plain(real) == plain(dest/name), 'Existing output differs, use --out '+name)
            for name in outputs:
                if not (folder/name).exists():
                    os.link(dest/name, folder/name)
    # The temporary names must be gone before enforcing the single-link rule.
    need(plain(folder/CHECKSUMS) == data, 'Wrong SHA-256 manifest')
    print(data.decode('ascii'), end='')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['archive', 'verify'])
    parser.add_argument('--out', type=Path, default=DIST)
    arg = parser.parse_args()
    run(arg.out, arg.action == 'archive')
