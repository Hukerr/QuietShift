"""Measure actual installed SDK downloads against a 500 MiB reference application on Windows."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

from customer import DEFAULT, ELECTRON, ELECTRON_SHA, HERE, KIT, PACKAGES, certificate, digest, need
from isolate import isolated

MIB = 1024 * 1024
CHANGE = 200 * 1024


def feature(name):
    # Exercise real JS in the renderer. Include a synthetic lookup table to fix the script at 200 KiB.
    code = (HERE / f'{name}.js').read_bytes() + b'\nconst table = "'
    end = b'";\n'
    data = hashlib.shake_256(name.encode()).hexdigest(CHANGE // 2).encode()
    return code + data[:CHANGE - len(code) - len(end)] + end


def setup(root, args):
    app = root / 'leaf'
    shutil.copytree(KIT / 'leaf', app)
    npm = shutil.which('npm.cmd')
    need(npm and os.name == 'nt', 'Windows and npm are required')
    archives = [(args.dist / name).resolve() for name in PACKAGES]
    subprocess.run([npm, 'install', '--prefix', app, '--ignore-scripts', '--no-save', '--no-audit', '--no-fund',
                    *([] if args.online else ['--offline']), '@types/node@24.19.2', *archives],
                   cwd=app, timeout=120, check=True)
    cache = Path(os.environ['LOCALAPPDATA']) / 'electron/Cache'
    archive = args.electron_zip or next(cache.rglob(ELECTRON), None)
    pkg = app / 'node_modules/electron'
    need(archive and digest(archive) == ELECTRON_SHA, 'Supply an Electron 44.8.0 zip')
    need(json.loads((pkg / 'checksums.json').read_bytes())[ELECTRON] == ELECTRON_SHA, 'Electron metadata')
    with ZipFile(archive) as z:
        z.extractall(pkg / 'dist')
    (pkg / 'path.txt').write_text('electron.exe')
    for name in ['large.cjs', 'isolate.py', 'native.py']:
        shutil.copyfile(HERE / name, app / name)
    asset = app / 'library.bin'
    with asset.open('xb') as stream:
        for i in range(500):
            stream.write(hashlib.shake_256(f'quietshift/fixture/{i}'.encode()).digest(MIB))
    info = dict(npmPackages={p.name: digest(p) for p in archives}, assetBytes=asset.stat().st_size,
                assetOriginal=digest(asset), codeBytes=CHANGE, codeHashes={})
    need(info['assetBytes'] == 500 * MIB, 'Missing data')
    pkg = app / 'package.json'
    meta = json.loads(pkg.read_bytes())
    meta['files'].extend(['feature.js', 'library.bin'])
    pkg.write_text(json.dumps(meta), encoding='utf8')
    page = app / 'index.html'
    page.write_bytes(page.read_bytes().replace(b'</body>', b'<script src="feature.js"></script>\n</body>'))
    cli = app / 'node_modules/quietshift/bin.cjs'
    certificate(root)
    env = {**os.environ, 'NO_PROXY': '127.0.0.1', 'no_proxy': '127.0.0.1',
           'PYTHON': sys.executable, 'PYTHONUTF8': '1', 'PYTHONDONTWRITEBYTECODE': '1',
           'NODE_EXTRA_CA_CERTS': str(root / 'loopback.pem'), 'QUIETSHIFT_SIGNING_KEY': str(root / 'test.pem')}
    for name in ['NODE_OPTIONS', 'NODE_PATH', 'NODE_TLS_REJECT_UNAUTHORIZED', 'LEAF_FOREGROUND',
                 'ELECTRON_RUN_AS_NODE', 'ELECTRON_ENABLE_LOGGING']:
        env.pop(name, None)
    os.environ.clear()
    os.environ.update(env)
    os.chdir(app)

    def run(*params):
        text = subprocess.check_output(['node', cli, *params], cwd=app, timeout=180)
        if params[0] not in ['init', 'keygen']:
            data = json.loads(text)
            print(*params, data['version'], data.get('transfer'), flush=True)
            return data

    def script(name):
        content = feature(name)
        need(len(content) == CHANGE, 'Unexpected JS size')
        (app / 'feature.js').write_bytes(content)
        info['codeHashes'][name] = digest(app / 'feature.js')

    script('lines')
    run('init')
    q = app / 'quietshift'
    run('keygen', root / 'test.pem', q / 'release.pem')
    hooks = q / 'hooks.js'
    driver = (HERE / 'driver.js').read_bytes()
    hooks.write_bytes(hooks.read_bytes().replace(b'    capture() {', driver + b'\n    capture() {'))
    run('build', '--base')
    script('bytes')
    run('build')
    run('sign')
    info['published'] = run('publish')
    info['published'].pop('file')
    # Prepare a second update in the middle of a single large asset. Publish only after v2 runs.
    info['offset'] = 237 * MIB + 357
    with asset.open('r+b') as stream:
        stream.seek(info['offset'])
        stream.write(hashlib.shake_256(b'quietshift/interior-edit').digest(CHANGE))
    info['assetEdited'] = digest(asset)
    run('build')
    run('sign')
    script('lines')
    (app / 'fixture.json').write_text(json.dumps(info), encoding='utf8')
    print('READY 500 MiB. Starting real Windows desktop clients on a private desktop.', flush=True)
    need(isolated(['node', 'large.cjs'], timeout=420) == 0, 'Large-file experiment failed')
    result = app / 'large.json'
    if args.report:
        shutil.copyfile(result, args.report)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--electron-zip', type=Path)
    parser.add_argument('--online', action='store_true')
    opts = parser.parse_args()
    if opts.report:
        opts.report = opts.report.resolve()
    old = Path.cwd()
    with tempfile.TemporaryDirectory(prefix='Leaf 大文件 ') as folder:
        try:
            need(shutil.disk_usage(folder).free > 6 * 1024**3, 'Leave at least 6 GiB of scratch space')
            setup(Path(folder), opts)
        finally:
            os.chdir(old)
