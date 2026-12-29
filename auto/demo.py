"""Compile two different Tauri programs and seal the local experience with a disposable key."""
import argparse
import json
import os
import shutil
import subprocess as sp
import tarfile
import tempfile
from pathlib import Path
from deps import HERE, DIST, KIT, read, sha, need

SOURCE = HERE/'demo'
ADAPTER = 'quietshift-tauri-0.7.1'
APP = 'QuietShift-Auto-win-x64'
RUNTIME = {
    'runtime/node.exe': '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6',
    'licenses/node.txt': '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
    'licenses/rust.html': 'd93d65853736bde4e8649691233a98848ba709673873aeb39487bc1ca6ee292a',
}


def adapter(folder):
    crate = DIST/(ADAPTER+'.crate')
    need(sha(read(crate)) == 'b283381d55c930933fc087254d00b6b0f34aaf9d79a1408138a66750c781636a', 'Tauri adapter')
    with tarfile.open(crate) as src:
        for f in src:
            need(f.isfile() and f.name.startswith(ADAPTER+'/') and '..' not in f.name, 'Unexpected crate')
            file = folder/'adapter'/f.name.split('/', 1)[1]
            file.parent.mkdir(exist_ok=True, parents=True)
            file.write_bytes(src.extractfile(f).read())


def notices(app):
    metadata = sp.check_output(['cargo', 'metadata', '--offline', '--locked', '--format-version', '1',
                                '--filter-platform', 'x86_64-pc-windows-msvc'], cwd=app)
    output = []
    for p in json.loads(metadata)['packages']:
        if not p['source']:
            continue
        output.append(f"\n{p['name']} {p['version']}   {p['license']}   {p.get('repository') or ''}\n")
        for name in sorted(Path(p['manifest_path']).parent.iterdir()):
            if name.is_file() and name.name.upper().startswith(('LICENSE', 'NOTICE', 'COPYING', 'LICENCE')):
                output.append(name.read_text(encoding='utf8', errors='replace')+'\n')
    return ''.join(output).encode()


def hosts(target, out):
    with tempfile.TemporaryDirectory(prefix='qs-app-') as d:
        folder = Path(d)
        adapter(folder)
        app = folder/'demo'
        for f in ['Cargo.toml', 'Cargo.lock', 'build.rs', 'tauri.conf.json', 'icon.ico']:
            app.mkdir(exist_ok=True)
            (app/f).write_bytes(read(SOURCE/f))
        for name in ['src', 'ui']:
            shutil.copytree(SOURCE/name, app/name)
        out.mkdir(parents=True)
        flags = ['--remap-path-prefix='+str(Path.home())+'=developer',
                 '--remap-path-prefix='+str(target)+'=build',
                 '-C', 'link-arg=/Brepro']
        env = dict(os.environ, CARGO_ENCODED_RUSTFLAGS='\x1f'.join(flags))
        for ver in (1, 2):
            if ver == 2:
                shutil.copyfile(SOURCE/'v2.js', app/'ui/edition.js')
            sp.run(['cargo','build','--offline','--locked','--release','-j','6','--target-dir',target],
                   cwd=app, check=True, env=env)
            raw = (target/'release/quietshift-notes.exe').read_bytes()
            need(raw[:2] == b'MZ' and len(raw) > 1000000, 'Expected Windows application')
            need(not any(str(p).encode() in raw for p in (Path.home(), folder)), 'Local path embedded')
            (out/f'v{ver}.exe').write_bytes(raw)
            print('Tauri', ver, len(raw), sha(raw), flush=True)
        need(read(out/'v1.exe') != read(out/'v2.exe'), 'Expected two distinct editions')
        (out/'crates.txt').write_bytes(notices(app))


def launcher(tmp):
    kits = Path(os.environ['ProgramFiles(x86)'])/'Windows Kits/10/bin'
    resource = max(kits.glob('*/x64/rc.exe'))
    shutil.copyfile(SOURCE/'icon.ico', tmp/'icon.ico')
    shutil.copyfile(SOURCE/'launcher.rs', tmp/'launcher.rs')
    (tmp/'icon.rc').write_bytes(b'1 ICON "icon.ico"\r\n')
    sp.run([resource, '/nologo', 'icon.rc'], cwd=tmp, check=True)
    sp.run(['rustc', '--edition=2021', '-C', 'opt-level=s', '-C', 'strip=symbols', '-C', 'link-arg=/Brepro',
            '-C', 'link-arg=icon.res', '-o', 'start.exe', 'launcher.rs'], cwd=tmp, check=True)
    return read(tmp/'start.exe')


def bundle(source, donor, out):
    with tempfile.TemporaryDirectory(prefix='qs-notes-') as d:
        tmp = Path(d)
        client = tmp/'app'
        root = tmp/'source'
        root.mkdir()
        key = tmp/'developer.pem'
        env = dict(os.environ, USERPROFILE=d, HOME=d)
        env.pop('QUIETSHIFT_SIGNING_KEY', None)

        def cmd(*args):
            return json.loads(sp.check_output(['node', KIT, *args, '--key', key], cwd=root, env=env))

        shutil.copyfile(source/'v1.exe', root/'notes.exe')
        cmd('init', 'https://demo.invalid/latest.qsu', '--kind', 'tauri',
            '--entry', 'notes.exe', '--id', 'app.quietshift.notes')
        cmd('bundle', 'v1.0.0', client/'editor')
        shutil.copyfile(source/'v2.exe', root/'notes.exe')
        need(cmd('release','v2.0.0',client/'release')['status'] == 'published', 'v2 release')
        key.unlink()
        for f, digest in RUNTIME.items():
            raw = read(donor/f)
            need(sha(raw) == digest, f)
            (client/f).parent.mkdir(exist_ok=True)
            (client/f).write_bytes(raw)
        shutil.copyfile(source/'crates.txt', client/'licenses/crates.txt')
        shutil.copyfile(KIT/'LICENSE', client/'licenses/QuietShift.txt')
        shutil.copyfile(SOURCE/'run.cjs', client/'run.cjs')
        (client/'自动更新演示.exe').write_bytes(launcher(tmp))
        need(not out.exists(), 'Choose a new output folder')
        shutil.copytree(client, out)
        print('PASS demo', out)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=('hosts', 'bundle'))
    parser.add_argument('--target', type=Path, default=HERE/'target')
    parser.add_argument('--hosts', type=Path, required=True)
    parser.add_argument('--runtime', type=Path, default=DIST/'QuietShift-1.0.0-rc.1-win-x64')
    parser.add_argument('--out', type=Path, default=DIST/APP)
    args = parser.parse_args()
    if args.command == 'hosts':
        hosts(args.target.resolve(), args.hosts.resolve())
    else:
        bundle(args.hosts.resolve(), args.runtime.resolve(), args.out.resolve())
