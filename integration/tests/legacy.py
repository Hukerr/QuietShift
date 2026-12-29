"""Offline migration from the exact prior npm artifacts and cross-runtime verification."""
import argparse
import base64
import hashlib
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

OLDER = {
    'quietshift-0.3.0.tgz': '22bf18b404f688affcda4eab54d57a0b8a74e1b7a30a3b5cd1591ec39b1973d6',
    'quietshift-electron-0.3.0.tgz': '57a3dbc410a04bb7cebef4a39f3b6da7fa774fda8adda8a0e98e4668cc4b5f5b',
    'quietshift-0.4.0.tgz': '3ef5ed82d0514baf18b76c93f5e359580988b65b8cf722eac65d47dfc046ccff',
    'quietshift-electron-0.4.0.tgz': '44ee38e05252d74848d2dde4a486d3144211fd4f540064ae5e9ec06eb9371a6c',
    'quietshift-0.5.0.tgz': '2d44bd1c6dac30b598a0fb6009c8006679bb760e24a69a80594c3d3422a87d9d',
    'quietshift-electron-0.5.0.tgz': '298ce61ca5814394bce75aae9148eaf3642def8bed0e716c5790613cdc7d7d88',
    'quietshift-0.2.0-py3-none-any.whl': '72024e8c20742e7bf8486cde824e36656f4be426b53413a7a1616303695b9839',
}
DEFAULT = Path(__file__).resolve().parents[2] / 'dist'


def install(folder, app, version):
    for name in ['quietshift', 'quietshift-electron']:
        path = app / 'node_modules' / name
        with tarfile.open(folder / f'{name}-{version}.tgz') as package:
            for member in package:
                file = path / member.name.removeprefix('package/')
                if not file.resolve().is_relative_to(path) or not member.isfile():
                    raise ValueError('Invalid package file')
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(package.extractfile(member).read())
    return app / 'node_modules/quietshift/bin.cjs'


def test(dist, prior, temp):
    for name, expected in OLDER.items():
        if hashlib.sha256((prior / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f'Unexpected previous release {name}')
    old = temp / 'old'
    project = temp / 'project'
    old_cli = install(prior, old, '0.3.0')
    new_cli = install(dist, project, '0.6.0')
    folder = project / 'quietshift'
    folder.mkdir()
    (folder / 'feed').mkdir()
    secret = temp / 'publisher.pem'
    pub = folder / 'release.pem'
    env = dict(os.environ, QUIETSHIFT_SIGNING_KEY=str(secret), PYTHONPATH=str(prior / next(reversed(OLDER))))
    for key in ('NODE_PATH', 'NODE_OPTIONS'):
        env.pop(key, None)

    def call(*args, cwd=project):
        return subprocess.check_output(args, cwd=cwd, env=env, timeout=20)

    image = dict(main='app.cjs', page='example.html', files=['app.cjs', 'example.html'], hooks='quietshift/hooks.js')
    component = 'leaf.compat'
    runtime = dict(appId=component, version=1, updateUrl='./quietshift/feed/latest.qsu')
    (folder / 'config.json').write_text(json.dumps(dict(runtime=runtime, image=image)), encoding='utf8')
    (project / 'app.cjs').write_text('version one')
    (project / 'example.html').write_text('<body>Leaf</body>')
    (folder / 'hooks.js').write_text('/* old application */')
    call('node', old_cli, 'keygen', secret, pub, cwd=old)
    # The 0.3 pack command resolves the adapter relative to cwd.
    (old / 'quietshift').mkdir()
    for name in ['app.cjs', 'example.html', 'quietshift/hooks.js', 'quietshift/config.json']:
        (old / name).write_bytes((project / name).read_bytes())
    call('node', old_cli, 'pack', '1', folder / 'base.qsapp', cwd=old)
    call('node', old_cli, 'pack', '17', temp / 'old.qsapp', cwd=old)
    live = folder / 'feed/latest.qsu'
    call('node', old_cli, 'sign', secret, component, '17', temp / 'old.qsapp', live, cwd=old)
    previous = live.read_bytes()
    (project / 'app.cjs').write_text('fresh revision')
    if json.loads(call('node', new_cli, 'build'))['version'] != 18:
        raise ValueError('Existing signed feed floor lost')
    call('node', new_cli, 'sign')
    result = json.loads(call('node', new_cli, 'publish'))
    for cmd in [('node', old_cli), (sys.executable, '-B', '-m', 'quietshift')]:
        checked = json.loads(call(*cmd, 'verify', pub, component, live, cwd=old))
        if checked['version'] != 18 or checked['bundleSha256'] != result['sha256']:
            raise ValueError('Old verifier disagrees')
    call('node', '-e', """
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {openUpdater} = require('quietshift');
const {unpack} = require('quietshift-electron/image.cjs');
(async () => {
  const sdk = await openUpdater({id:'leaf.compat', baseVersion:17, intervalMs:0, cacheDir:'cache',
    fallback:null, publicKey:fs.readFileSync(process.argv[1]), source:process.argv[2],
    prepare(bytes, n) {
      fs.writeFileSync('fresh.qsapp', bytes);
      return fs.readFileSync(unpack('fresh.qsapp', '.', n).main,'utf8');
    }});
  assert.equal(await sdk.check(), 'activated');
  assert.equal(sdk.version,18);
  assert.equal(await sdk.run(x => x),'fresh revision');
  await sdk.close();
})().catch(e => {console.error(e); process.exitCode=1;});
""", pub, live, cwd=old)
    saved = folder / 'feed/versions/17.qsu'
    if not saved.exists() or saved.read_bytes() != previous:
        raise ValueError('Previous 0.3 feed was not archived on first publish')
    stage = json.loads(call('node', new_cli, 'rollback', '17'))
    if stage['version'] != 19 or stage['restoredFrom'] != 17:
        raise ValueError('Missing restored version')
    call('node', new_cli, 'sign')
    call('node', new_cli, 'publish')
    if json.loads(call('node', old_cli, 'verify', pub, component, live, cwd=old))['version'] != 19:
        raise ValueError('Old verifier rejected rollback')
    image = json.loads(live.read_bytes()[64:].split(b'\n', 3)[3])
    contents = {name: base64.b64decode(encoded, validate=True) for name, encoded in image['entries']}
    if contents['app.cjs'] != b'version one' or b'data-version="19"' not in contents['example.html']:
        raise ValueError('Migrated release restored wrong resources')
    print('PASS actual 0.3.0 signed v17 -> 0.6.0 built v18 -> 0.3.0 verified, activated and unpacked, '
          '0.2.0 Python wheel verified, preserved v17 and restored its feature as v19')


def migrate(dist, prior, temp, previous='0.4.0'):
    # Use unchanged configurations and signing history in the same root.
    project = temp / previous
    cli = install(prior, project, previous)
    folder = project / 'quietshift'
    folder.mkdir()
    key = temp / (previous + '.pem')
    env = dict(os.environ, QUIETSHIFT_SIGNING_KEY=str(key))
    for name in ['NODE_OPTIONS', 'NODE_PATH']:
        env.pop(name, None)
    runtime = dict(appId='leaf.v04', version=1, updateUrl='./quietshift/feed/latest.qsu')
    image = dict(main='main.cjs', page='index.html', files=['main.cjs', 'index.html', 'data.bin'],
                 hooks='quietshift/hooks.js')
    config = json.dumps(dict(runtime=runtime, image=image, release=dict(directory='./quietshift/feed')))
    (folder / 'config.json').write_text(config, encoding='utf8')
    (folder / 'hooks.js').write_text('// app state')
    (project / 'main.cjs').write_text('// main')
    (project / 'index.html').write_text('<body></body>')
    data = project / 'data.bin'
    data.write_bytes(b'initial')
    live = folder / 'feed/latest.qsu'

    def cmd(*args):
        raw = subprocess.check_output(['node', cli, *args], cwd=project, env=env, timeout=30)
        if args[0] != 'keygen':
            return json.loads(raw)

    def send(version, parts):
        if cmd('sign')['version'] != version:
            raise ValueError('Wrong signing sequence')
        published = cmd('publish')
        package = json.loads(live.read_bytes()[64:].split(b'\n', 3)[3])
        if published['version'] != version or package['format'] != f'quietshift/electron/{parts}':
            raise ValueError('Wrong migration format')
        return dict(package['entries'])['data.bin']

    cmd('keygen', key, folder / 'release.pem')
    cmd('build', '--base')
    data.write_bytes(b'v04')
    cmd('build')
    send(2, 1)
    keep = [folder / name for name in ['base.qsapp', 'config.json', 'release.pem', 'feed/versions/2.qsu']]
    original = [p.read_bytes() for p in keep]
    if previous == '0.4.0':
        shutil.rmtree(project / 'node_modules')
        cli = install(dist, project, '0.6.0')
    data.write_bytes(hashlib.shake_256(b'v05').digest(10 * 1024**2))
    cmd('build')
    spec = send(3, 2)
    rebuilt = b''.join((folder / 'feed/blocks' / (h + '.qsb')).read_bytes() for size, h in spec['blocks'])
    if data.read_bytes() != rebuilt or hashlib.sha256(rebuilt).hexdigest() != spec['sha256']:
        raise ValueError('Bad block release after SDK migration')
    if previous == '0.5.0':
        keep.append(folder / 'feed/versions/3.qsu')
        original.append(live.read_bytes())
        shutil.rmtree(project / 'node_modules')
        cli = install(dist, project, '0.6.0')
        if cmd('history', '--verify')['next'] != 4:
            raise ValueError('Previous block release not recognized')
    cmd('rollback', '2')
    if base64.b64decode(send(4, 1)) != b'v04':
        raise ValueError('Could not roll back from blocks to inline')
    cmd('rollback', '3')
    if send(5, 2) != spec or cmd('history', '--verify')['next'] != 6:
        raise ValueError('Could not restore the block release')
    if [p.read_bytes() for p in keep] != original:
        raise ValueError('Previous release changed during migration')
    if previous == '0.5.0':
        shutil.rmtree(project / 'node_modules')
        cli = install(prior, project, previous)
        if cmd('history', '--verify')['next'] != 6:
            raise ValueError('Older block reader rejected migrated release')
        print('PASS 0.5.0 block v3 -> 0.6.0 inline v4 and block v5 -> original 0.5.0 verified all versions')
    else:
        print('PASS exact 0.4.0 inline v2 -> 0.6.0 10 MiB v3 -> inline v4 -> block v5, old base and archive intact')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--prior', type=Path, default=DEFAULT)
    opts = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='legacy 移交 ') as directory:
        test(opts.dist.resolve(), opts.prior.resolve(), Path(directory))
        migrate(opts.dist.resolve(), opts.prior.resolve(), Path(directory))
        migrate(opts.dist.resolve(), opts.prior.resolve(), Path(directory), '0.5.0')
