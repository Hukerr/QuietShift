"""Install both public packages, make a test feed, run the signed mixed-host scenario."""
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
import tempfile

HERE = Path(__file__).resolve().parent
PLATFORMS = HERE.parent
ROOT = PLATFORMS.parent
sys.path.insert(0, str(PLATFORMS / 'example'))
from prepare import publish  # noqa: E402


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


def verify(tmp, exe, dist, report, python):
    app = tmp / '安装 测试'
    app.mkdir()
    (app / 'package.json').write_text('{"private":true}', encoding='utf-8')
    for src in ['cli.test.cjs', 'windows.cjs', 'probe.py', 'smoke.cjs']:
        shutil.copyfile(HERE / src, app / src)
    isolation = ROOT / 'integration/tests/isolate.py'
    shutil.copyfile(isolation, app / 'isolate.py')
    (app / 'tauri').mkdir()
    (app / 'tests').mkdir()
    shutil.copyfile(HERE / 'consumer.ts', app / 'tests/consumer.ts')
    shutil.copyfile(PLATFORMS / 'tauri/adapter.d.ts', app / 'tauri/adapter.d.ts')
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONUTF8': '1', 'NO_PROXY': '127.0.0.1',
           'no_proxy': '127.0.0.1'}
    for key in ['NODE_OPTIONS', 'NODE_PATH', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS',
                'QUIETSHIFT_SIGNING_KEY', 'ELECTRON_RUN_AS_NODE']:
        env.pop(key, None)

    def run(*args, **extra):
        subprocess.run(args, env=env, cwd=app, check=True, timeout=150, **extra)

    run(shutil.which('npm.cmd') or shutil.which('npm'), 'install', '--offline', '--ignore-scripts',
        '--no-save', '--no-audit', '--no-fund', '--prefix', app, dist / 'quietshift-0.6.0.tgz',
        dist / 'quietshift-native-0.7.0.tgz', '@types/node@24.19.2', 'typescript@5.9.3')
    run('node', 'node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--types', 'node',
        '--typeRoots', 'node_modules/@types', '--target', 'es2022', '--module', 'node16',
        'tests/consumer.ts')
    run('node', '--test', 'cli.test.cjs')
    keys = tmp / 'keys'
    keys.mkdir()
    history = publish(app, exe, keys, extras=True)
    if len(history['releases']) != 8:
        raise ValueError('Incomplete release history')
    certificate(tmp)
    env['NODE_EXTRA_CA_CERTS'] = str(tmp / 'loopback.pem')
    run(sys.executable, '-B', '-X', 'utf8', isolation, 'node', 'smoke.cjs', python, sys.executable)
    run(sys.executable, '-B', '-X', 'utf8', isolation, 'node', 'windows.cjs',
        python, sys.executable, report)
    data = json.loads(report.read_bytes())
    if data['result']['columns'] != 320:
        raise ValueError('Incomplete task')
    data['singles'] = json.loads((app / 'singles.json').read_bytes())
    data['artifacts'] = {file.name: hashlib.sha256(file.read_bytes()).hexdigest()
                         for file in [dist / 'quietshift-0.6.0.tgz', dist / 'quietshift-native-0.7.0.tgz',
                                      app / 'weave.exe', app / 'weave.cjs', app / 'paper.py']}
    data['python'] = subprocess.check_output([python, '-I', '-V'], text=True).strip()
    report.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', type=Path, required=True)
    parser.add_argument('--dist', type=Path, default=ROOT / 'dist')
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--python', type=Path, default=Path(sys.executable))
    opt = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='weave-check-') as work:
        verify(Path(work), opt.exe.resolve(), opt.dist.resolve(), opt.report.resolve(), opt.python.resolve())
