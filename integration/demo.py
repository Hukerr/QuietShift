"""Build the offline Windows Leaf demo from the public tarballs and pinned runtimes."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

import build

HERE = build.HERE
DIST = build.DIST
DEMO = HERE / 'demo'
sys.path.insert(0, str(HERE / 'tests'))
sys.path.insert(0, str(build.ROOT / 'desktop'))
from customer import ELECTRON, ELECTRON_SHA  # noqa: E402
from staging import install_bundle  # noqa: E402

APP = f'QuietShift-Leaf-{build.VERSION}-win-x64'
ZIP = f'quietshift-leaf-{build.VERSION}-win-x64.zip'
SUMS = f'SHA256SUMS-leaf-{build.VERSION}.txt'
ID = 'quietshift.leaf.demo.win-x64'
NODE = '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6'
NODE_LICENSE = '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace'
check = build.check


def tree(root):
    result = {}
    for file in root.rglob('*'):
        check(file.resolve() == file, f'Unexpected linked path {file}')
        if file.is_file():
            result[file.relative_to(root).as_posix()] = file
    return result


def manifest(root):
    return ''.join(f'{build.digest(path)}  {k}\n' for k, path in sorted(tree(root).items())
                   if k != 'SHA256SUMS.txt').encode('utf8')


def approved(file, expected):
    check(file and file.is_file() and build.digest(file) == expected, f'Runtime {file} must match {expected}')
    return file


def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)


def sdk(root, folder, create):
    expected = {}
    for name in (build.CORE, build.ADAPTER):
        with tarfile.open(folder / name, mode='r:gz') as archive:
            prefix = 'node_modules/' + json.loads(archive.extractfile('package/package.json').read())['name'] + '/'
            for entry in archive:
                key = prefix + entry.name.removeprefix('package/')
                expected[key] = archive.extractfile(entry).read()
                if create:
                    (root / key).parent.mkdir(parents=True, exist_ok=True)
                    (root / key).write_bytes(expected[key])
    return expected


def edition(root, version):
    inputs = HERE / 'leaf'
    pkg = json.loads((inputs / 'package.json').read_bytes())
    files = {k: (inputs / k).read_bytes() for k in pkg['files']}
    hooks = (root / 'node_modules/quietshift-electron/templates/hooks.js').read_bytes()
    strip = ('<aside id="updateStrip" aria-live="polite"><strong>本地增量更新</strong>'
             '<span id="updateLabel">准备第 2 版 · 试着在左侧写几句</span>'
             '<progress id="reuseMeter" aria-label="资源复用率" hidden></progress>'
             '<span id="updateSummary" title="资源统计不含签名清单">无需联网</span></aside>\n')
    panel = (DEMO / 'art.html').read_bytes()
    files['index.html'] = (files['index.html'].replace(b'<footer>', panel + strip.encode() + b'<footer>')
                           .replace(b"img-src 'none'", b'img-src blob:'))
    for part in ('transfer', 'art'):
        files['paper.css'] += b'\n' + (DEMO / (part + '.css')).read_bytes()
        files['editor.js'] += b'\n' + (DEMO / (part + '.js')).read_bytes()
    hooks = hooks.replace(b'    capture() {',
                          b'    onJob: showTransfer,\n    onActive: painting.active,\n    capture() {')
    if version >= 2:
        script = 'third.js' if version == 3 else 'second.js'
        files['editor.js'] += b'\n' + (DEMO / script).read_bytes()
        colors = b'#f8eddb;color:#804719' if version == 3 else b'#d9eee1;color:#135135'
        files['paper.css'] += (b'\n#edition { font-weight:600; border:0; padding:4px 10px; '
                               b'border-radius:6px; background:' + colors + b'; }\n')
    files['quietshift-hooks.js'] = hooks
    return pkg, files


def images(root, work):
    node = root / 'runtime/node.exe'
    cli = root / 'node_modules/quietshift/bin.cjs'
    app = work / 'publisher'
    metadata = app / 'quietshift'
    metadata.mkdir(parents=True)
    private = work / 'build.key'
    env = dict(os.environ, QUIETSHIFT_SIGNING_KEY=str(private))
    for key in ['NODE_PATH', 'NODE_OPTIONS']:
        env.pop(key, None)

    def command(*args):
        raw = subprocess.check_output([node, cli, *args], env=env, cwd=app, timeout=15)
        if args[0] != 'keygen':
            return json.loads(raw)

    command('keygen', private, metadata / 'release.pem')
    for version in (1, 2, 3):
        pkg, files = edition(root, version)
        for name, raw in files.items():
            dest = app / ('quietshift/hooks.js' if name == 'quietshift-hooks.js' else name)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw)
        if version == 1:
            image = dict(main=pkg['main'], page='index.html', files=pkg['files'], hooks='quietshift/hooks.js',
                         transfer='blocks')
            runtime = dict(appId=ID, version=1, updateUrl='./quietshift/feed/latest.qsu')
            (metadata / 'config.json').write_text(json.dumps(dict(image=image, runtime=runtime)), encoding='utf8')
            command('build', '--base')
            continue
        check(command('build')['version'] == version, 'Unexpected auto number')
        signed = command('sign')
        check(command('publish')['sha256'] == signed['sha256'], 'Published other bytes')
    restore = command('rollback', '2')
    check(restore['version'] == 4 and restore['restoredFrom'] == 2, 'Expected forward rollback')
    signed = command('sign')
    private.unlink()
    check(command('publish')['sha256'] == signed['sha256'], 'Wrong rollback')
    history = command('history', '--verify')
    check(history['live'] == 4 and history['next'] == 5, 'Incomplete history')
    copy(metadata / 'base.qsapp', root / 'leaf.qsapp')
    shutil.copytree(metadata / 'base.qsapp.blocks', root / 'leaf.qsapp.blocks')
    for block in (metadata / 'feed/blocks').iterdir():
        if not (metadata / 'base.qsapp.blocks' / block.name).exists():
            copy(block, root / 'versions/blocks' / block.name)
    copy(metadata / 'release.pem', root / 'release.pem')
    for n in (2, 3, 4):
        copy(metadata / f'feed/versions/{n}.qsu', root / f'versions/{n}.qsu')


def verify_images(root):
    objects = set()
    for version in range(1, 5):
        name = 'leaf.qsapp' if version == 1 else f'versions/{version}.qsu'
        if version > 1:
            result = subprocess.check_output([root / 'runtime/node.exe', root / 'node_modules/quietshift/bin.cjs',
                                              'verify', root / 'release.pem', ID, root / name], timeout=15)
            check(json.loads(result)['version'] == version, 'Bad signed release')
        data = (root / name).read_bytes()
        image = json.loads(data if version == 1 else data[64:].split(b'\n', 3)[3])
        pkg, files = edition(root, version)
        check(image['version'] == version and image['main'] == pkg['main'] and image['page'] == 'index.html'
              and image['format'] == 'quietshift/electron/2', 'Invalid image')
        html = f'<script src="./quietshift-hooks.js" data-version="{version}"></script>\n</body>'.encode()
        files['index.html'] = files['index.html'].replace(b'</body>', html)
        check(len(image['entries']) == len(files), 'Image file count')
        for key, spec in image['entries']:
            if key == image['page']:
                result = base64.b64decode(spec, validate=True)
            else:
                result = bytearray()
                for size, digest in spec['blocks']:
                    name = f'{digest}.qsb'
                    base = 'leaf.qsapp.blocks/' + name
                    where = base if version == 1 or base in objects else 'versions/blocks/' + name
                    objects.add(where)
                    data = (root / where).read_bytes()
                    check(hashlib.sha256(data).hexdigest() == digest and len(data) == size, 'Block digest')
                    result.extend(data)
                check(len(result) == spec['size'] and hashlib.sha256(result).hexdigest() == spec['sha256'], key)
            check(result == files.pop(key), 'Image resource ' + key)
        check(not files, 'Missing image entries')
    return objects


def inputs(opts):
    cached = Path(os.environ['LOCALAPPDATA']) / 'electron/Cache'
    electron = approved(opts.electron_zip or next(cached.rglob(ELECTRON), None), ELECTRON_SHA)
    rust = Path(subprocess.check_output(['rustc', '--print', 'sysroot'], text=True).strip()) / 'share/doc/rust'
    required = {'runtime/node.exe': approved(opts.node, NODE), 'licenses/node.txt': approved(opts.node_license,
                NODE_LICENSE), 'licenses/markdown-it.txt': HERE / 'leaf/vendor/LICENSE',
                'licenses/rust.html': rust / 'COPYRIGHT-library.html', 'demo.cjs': DEMO / 'demo.cjs',
                'landscape.cjs': DEMO / 'landscape.cjs', '使用说明.md': DEMO / 'START.md'}
    for name in ['MIT', 'Apache-2.0']:
        required['licenses/' + name + '.txt'] = rust / 'licenses' / (name + '.txt')
    return electron, required


def stage(opts, work):
    folder = opts.out
    electron, files = inputs(opts)
    root = work / APP
    for k, file in files.items():
        copy(file, root / k)
    with ZipFile(electron) as z:
        z.extractall(root / 'electron')
    sdk(root, folder, True)
    # The build tree is a sibling of the portable app, so the signing key is never inside it.
    (work / 'node_modules').mkdir()
    shutil.copytree(root / 'node_modules', work / 'node_modules', dirs_exist_ok=True)
    images(root, work)
    subprocess.run(['rustc', '--edition=2021', '-O', DEMO / 'launcher.rs', '-o', work / 'start.exe'],
                   check=True, cwd=work, timeout=60)
    copy(work / 'start.exe', root / '折页.exe')
    (root / 'SHA256SUMS.txt').write_bytes(manifest(root))
    verify_app(opts, root)
    return root


def verify_app(opts, root):
    electron, files = inputs(opts)
    entries = tree(root)
    expected = sdk(root, opts.out, False)
    for key, data in expected.items():
        check(entries[key].read_bytes() == data, f'Wrong npm file {key}')
    for key, file in files.items():
        check(build.digest(entries[key]) == build.digest(file), f'Wrong file {key}')
    with ZipFile(electron) as z:
        names = {'electron/' + item.filename for item in z.infolist() if not item.is_dir()}
        for name in names:
            with z.open(name[9:]) as stream:
                check(build.digest(entries[name]) == hashlib.file_digest(stream, 'sha256').hexdigest(), name)
    generated = {'leaf.qsapp', 'release.pem', '折页.exe', 'SHA256SUMS.txt'}
    generated.update(f'versions/{n}.qsu' for n in (2, 3, 4))
    generated.update(verify_images(root))
    check(set(entries) == names | generated | set(files) | set(expected), 'Unexpected application files')
    check(entries['SHA256SUMS.txt'].read_bytes() == manifest(root), 'Changed portable app')
    print('PASS', APP, len(entries), 'files, signed image and release resources', flush=True)


def verify_zip(folder, root):
    files = {APP + '/' + key: value for key, value in tree(root).items()}
    with ZipFile(folder / ZIP) as z:
        check(sorted(z.namelist()) == sorted(files), 'Unexpected ZIP contents')
        for k, file in files.items():
            with z.open(k) as stream:
                check(hashlib.file_digest(stream, 'sha256').hexdigest() == build.digest(file), k)
    build.verify_sums(folder, (folder / SUMS).read_bytes(), (ZIP,))
    print('PASS', ZIP, build.digest(folder / ZIP), flush=True)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    runtime = DIST / 'QuietShift-Chat-win-x64'
    args.add_argument('action', choices=['build', 'verify', 'test'])
    args.add_argument('--out', type=Path, default=DIST)
    args.add_argument('--node', type=Path, default=runtime / 'runtime/node.exe')
    args.add_argument('--node-license', type=Path, default=runtime / 'licenses/node-LICENSE.txt')
    args.add_argument('--electron-zip', type=Path)
    opt = args.parse_args()
    folder = opt.out = opt.out.resolve()
    app = folder / APP
    build.verify_npm(folder)
    if opt.action == 'build':
        if app.exists():
            check((app / 'SHA256SUMS.txt').read_bytes() == manifest(app), 'Existing demo modified')
            # Compare to the archived installation, not the incoming SDK and editor.
            verify_zip(folder, app)
        with tempfile.TemporaryDirectory(dir=folder, prefix='leaf-build-') as d:
            work = Path(d)
            root = stage(opt, work)
            with ZipFile(work / ZIP, 'x', compression=ZIP_DEFLATED, compresslevel=6) as z:
                for k, file in sorted(tree(root).items()):
                    z.write(file, APP + '/' + k)
            (work / SUMS).write_bytes(build.sums(work, [ZIP]))
            verify_zip(work, root)
            install_bundle(root, app)
            for name in (ZIP, SUMS):
                (work / name).replace(folder / name)
    else:
        verify_app(opt, app)
        verify_zip(folder, app)
        if opt.action == 'test':
            with tempfile.TemporaryDirectory(prefix='折页 解压 ') as d:
                with ZipFile(folder / ZIP) as z:
                    z.extractall(d)
                cmd = [sys.executable, '-X', 'utf8', '-B', HERE / 'tests/isolate.py',
                       Path(d) / APP / '折页.exe', '--self-test']
                text = subprocess.check_output(cmd, cwd=d, timeout=100).decode('utf8')
                check('PASS reattached PNG' in text and text.count('PASS Leaf') == 3 and
                      all(f'第 {n} 版' in text for n in (2, 3, 4)), text)
                print(text)
                subprocess.run([sys.executable, '-X', 'utf8', '-B', HERE / 'tests/isolate.py',
                                sys.executable, '-X', 'utf8', '-B', HERE / 'tests/leaf.py', Path(d) / APP],
                               cwd=d, check=True, timeout=90)


if __name__ == '__main__':
    main()
