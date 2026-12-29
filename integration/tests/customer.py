"""Install the public packages into a plain, temporary Electron project on Windows."""
import argparse
import datetime
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
KIT = HERE.parent
DEFAULT = KIT if (KIT / 'quietshift-0.6.0.tgz').is_file() else KIT.parent / 'dist'
PACKAGES = ['quietshift-0.6.0.tgz', 'quietshift-electron-0.6.0.tgz']
ELECTRON = 'electron-v44.8.0-win32-x64.zip'
ELECTRON_SHA = '1c9319bab793492715f7668e0be0e6a30bf2a8577275e40035bd33601bf6f573'


def need(ok, message):
    if not ok:
        raise AssertionError(message)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def certificate(root):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(x509.oid.NameOID.COMMON_NAME, 'localhost')])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=5))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),
                           critical=False)
            .sign(key, hashes.SHA256()))
    pem = serialization.Encoding.PEM
    (root / 'loopback.pem').write_bytes(cert.public_bytes(pem))
    (root / 'tls-key.pem').write_bytes(key.private_bytes(
        pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))


def run_checks(root, opts):
    app = root / 'leaf'
    shutil.copytree(KIT / 'leaf', app)
    for name in ['native.py', 'isolate.py', 'driver.js', 'windows.cjs', 'delivery.cjs', 'init.test.cjs',
                 'release.test.cjs', 'tasks.test.cjs', 'tasks-worker.cjs', 'customer.py', 'consumer.ts', 'bytes.js', 'lines.js']:
        shutil.copyfile(HERE / name, app / name)
    shutil.copyfile(HERE / 'baseline.cjs', root / 'baseline.cjs')
    env = {**os.environ, 'NO_PROXY': '127.0.0.1', 'no_proxy': '127.0.0.1',
           'PYTHON': sys.executable, 'PYTHONUTF8': '1', 'PYTHONDONTWRITEBYTECODE': '1'}
    for name in ['NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED',
                 'ELECTRON_RUN_AS_NODE', 'ELECTRON_ENABLE_LOGGING', 'QUIETSHIFT_SIGNING_KEY']:
        env.pop(name, None)

    def run(*args, cwd=app, tls=False, capture=False):
        print('>', ' '.join(str(a) for a in args), flush=True)
        settings = dict(env, NODE_EXTRA_CA_CERTS=str(app / 'loopback.pem')) if tls else env
        out = subprocess.run(args, env=settings, cwd=cwd, timeout=160, check=True,
                             stdout=subprocess.PIPE if capture else None)
        if capture:
            print(out.stdout.decode('utf8'), flush=True)
            return out.stdout.decode('utf8')

    npm = shutil.which('npm.cmd')
    npx = shutil.which('npx.cmd')
    need(npm and npx and os.name == 'nt', 'Requires Windows with npm and npx')
    offline = [] if opts.online else ['--offline']
    modules = app / 'node_modules'
    supplied = [opts.dist / name for name in PACKAGES]
    for archive in supplied:
        shutil.copyfile(archive, root / archive.name)
    hashes = {f.relative_to(app).as_posix(): digest(f) for f in app.rglob('*') if f.is_file()}
    # Phase one is a standalone editor with no SDK dependency, entrypoint or hooks.
    pins = ['@types/node@24.19.2', 'typescript@5.9.3']
    install = [npm, 'install', '--prefix', app, *offline, '--ignore-scripts', '--no-save',
               '--no-audit', '--no-fund']
    run(*install, *pins)
    package = modules / 'electron'
    cache = Path(os.environ['LOCALAPPDATA']) / 'electron/Cache'
    archive = opts.electron_zip or next(cache.rglob(ELECTRON), None)
    need(archive and digest(archive) == ELECTRON_SHA, 'Supply verified Electron 44.8.0 via --electron-zip')
    need(json.loads((package / 'checksums.json').read_bytes())[ELECTRON] == ELECTRON_SHA, 'Electron metadata')
    with ZipFile(archive) as z:
        z.extractall(package / 'dist')
    (package / 'path.txt').write_text('electron.exe', encoding='utf8')
    need(not (modules / 'quietshift').exists(), 'Baseline must precede SDK install')
    isolate = [sys.executable, '-B', '-X', 'utf8', app / 'isolate.py']
    run(*isolate, sys.executable, '-B', '-X', 'utf8', HERE / 'standalone.py', app)
    run(*isolate, package / 'dist/electron.exe', 'baseline.cjs', cwd=root)
    need((root / 'baseline.png').stat().st_size > 5000, 'Baseline editor did not render')
    # The stopwatch starts with a working app, ready dependencies and local tarballs.
    begin = time.perf_counter()
    run(*install, *pins, *[root / name for name in PACKAGES])
    installed = time.perf_counter()
    for name in ['quietshift', 'quietshift-electron']:
        folder = modules / name
        need(folder.resolve() == folder and json.loads((folder / 'package.json').read_bytes())['version'] == '0.6.0',
             'Expected installed npm package')
    run(npx, '--offline', 'quietshift', 'init')
    initialized = time.perf_counter()
    preview = run(*isolate, 'node', 'quietshift/preview.cjs', '--self-test', capture=True)
    ready = time.perf_counter()
    need('PASS preview ' in preview, 'No preview handover')
    need(ready - begin <= 1800, '30-minute automated onboarding target')
    for key, expected in hashes.items():
        need(digest(app / key) == expected, 'Changed application file ' + key)
    hooks = (app / 'quietshift/hooks.js').read_text(encoding='utf8')
    start = (app / 'quietshift/start.cjs').read_text(encoding='utf8')
    for forbidden in ['ipcRenderer', 'ipcMain', 'child_process', 'quietshift/desktop/1', 'stdin', 'stdout']:
        need(forbidden not in hooks + start, 'Unexpected application protocol code')
    lines = len(hooks.splitlines()) + len(start.splitlines())
    need(lines <= 50, 'Basic integration exceeds 50 lines')
    result = dict(node=subprocess.check_output(['node', '-v'], text=True).strip(),
                  standalone='npm start', electron='44.8.0', npmPackages={f.name: digest(f) for f in supplied},
                  installMs=round((installed - begin) * 1000), initMs=round((initialized - installed) * 1000),
                  previewMs=round((ready - initialized) * 1000), onboardingMs=round((ready - begin) * 1000),
                  hookLines=len(hooks.splitlines()), startLines=len(start.splitlines()), changedOriginals=0,
                  originals={name: hashes[name] for name in sorted(hashes) if (KIT / 'leaf' / name).is_file()})
    print('ONBOARDING', json.dumps(result), flush=True)
    env['QS_TASK_INSTALLED'] = '1'
    run('node', '--test', 'init.test.cjs', 'release.test.cjs', 'tasks.test.cjs')
    run('node', 'node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--target', 'es2022', '--module',
        'node16', '--types', 'node', '--typeRoots', 'node_modules/@types', 'consumer.ts')
    certificate(app)
    if opts.interactive:
        import ctypes as c

        class LastInput(c.Structure):
            _fields_ = [('size', c.c_uint), ('tick', c.c_uint)]

        last = LastInput(c.sizeof(LastInput), 0)
        for _ in range(300):
            need(c.windll.user32.GetLastInputInfo(c.byref(last)), 'Cannot determine input activity')
            if (c.windll.kernel32.GetTickCount() - last.tick) & 0xffffffff >= 7000:
                break
            time.sleep(0.5)
        else:
            raise TimeoutError('Interactive desktop remained busy')
        env['LEAF_FOREGROUND'] = '1'
        run('node', 'windows.cjs', tls=True)
    else:
        env.pop('LEAF_FOREGROUND', None)
        run(*isolate, 'node', 'windows.cjs', tls=True)
    result['desktop'] = 'interactive' if opts.interactive else 'isolated'
    result['trace'] = json.loads((app / 'result.json').read_bytes())
    for key, expected in hashes.items():
        need(digest(app / key) == expected, 'Changed project file ' + key)
    if opts.report:
        opts.report.write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n', encoding='utf8')
    print('PASS standalone, npm, npx, generated preview, strict types and independent Windows acceptance')


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--dist', type=Path, default=DEFAULT)
    args.add_argument('--electron-zip', type=Path)
    args.add_argument('--online', action='store_true', help='allow npm to fetch missing build prerequisites')
    args.add_argument('--report', type=Path)
    args.add_argument('--interactive', action='store_true', help='Run the final GUI tests on the input desktop')
    options = args.parse_args()
    with TemporaryDirectory(prefix='Leaf 独立接入 ') as temp:
        run_checks(Path(temp), options)
