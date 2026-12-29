"""Four real background operations across Electron releases, a killed host and a new launcher."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from zipfile import ZipFile

from customer import DEFAULT, ELECTRON, ELECTRON_SHA, HERE, KIT, PACKAGES, certificate, digest, need
from isolate import isolated

MODEL = '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db'
PROMPT = '请用中文写一个关于机器人的童话故事，分成五段，约300字，最后以「晚安。」结尾。'


def setup(app, opt):
    shutil.copytree(KIT / 'leaf', app)
    assets = [opt.dist / package for package in PACKAGES]
    npm = shutil.which('npm.cmd')
    need(npm and os.name == 'nt', 'Windows with npm required')
    need(digest(opt.ai / 'qwen.gguf') == MODEL, 'Unexpected Qwen model')
    subprocess.run([npm, 'install', '--prefix', app, '--no-save', '--ignore-scripts', '--no-audit', '--no-fund',
                    *([] if opt.online else ['--offline']), '@types/node@24.19.2', *assets],
                   cwd=app, timeout=100, check=True)
    runtime = app / 'node_modules/electron'
    archive = opt.electron_zip or next((Path(os.environ['LOCALAPPDATA']) / 'electron/Cache').rglob(ELECTRON), None)
    need(archive and digest(archive) == ELECTRON_SHA, 'Supply the official Electron archive')
    with ZipFile(archive) as z:
        z.extractall(runtime / 'dist')
    (runtime / 'path.txt').write_text('electron.exe', encoding='utf8')
    for name in ['native.py', 'isolate.py', 'workload-worker.cjs', 'workload-view.js',
                 'workload-session.cjs', 'workload.cjs']:
        shutil.copyfile(HERE / name, app / name)
    chat = HERE / 'support' if (HERE / 'support').exists() else KIT.parent / 'chat'
    for name in ['model.cjs', 'guard.cjs']:
        shutil.copyfile(chat / name, app / name)
    sample = app / 'sample.bin'
    with sample.open('xb') as f:
        for n in range(128):
            f.write(hashlib.shake_256(f'handover/{n}'.encode()).digest(1024**2))
    fixture = dict(npmPackages={p.name: digest(p) for p in assets}, size=sample.stat().st_size, sha256=digest(sample),
                   prompt=PROMPT, modelDigest=MODEL, engine=digest(opt.ai / 'llama/llama-server.exe'),
                   electron=ELECTRON_SHA, node=subprocess.check_output(['node', '-v'], text=True).strip(),
                   ffmpeg=subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0])
    (app / 'fixture.json').write_text(json.dumps(fixture), encoding='utf8')
    certificate(app)
    for name in ['NODE_OPTIONS', 'NODE_PATH', 'NODE_TLS_REJECT_UNAUTHORIZED', 'LEAF_FOREGROUND',
                 'ELECTRON_RUN_AS_NODE', 'ELECTRON_ENABLE_LOGGING', 'QUIETSHIFT_SIGNING_KEY']:
        os.environ.pop(name, None)
    os.environ.update(QS_AI_HOME=str(opt.ai), QS_FFMPEG=shutil.which('ffmpeg'), NO_PROXY='127.0.0.1',
                      PYTHON=sys.executable, PYTHONUTF8='1', PYTHONDONTWRITEBYTECODE='1',
                      NODE_EXTRA_CA_CERTS=str(app / 'loopback.pem'))
    os.chdir(app)
    if isolated(['node', 'workload.cjs'], timeout=180):
        # No handler in this test runs for more than a minute after client loss.
        if (app / 'jobs/tasks.sqlite').exists():
            import sqlite3
            with sqlite3.connect(app / 'jobs/tasks.sqlite') as db:
                for _ in range(75):
                    rows = db.execute('select key,state,error,seq from tasks').fetchall()
                    if not any(r[1] in ['queued', 'running', 'cancelling'] for r in rows):
                        break
                    time.sleep(1)
                print(rows, flush=True)
            db.close()
        raise RuntimeError('Background task workload failed')
    report = json.loads((app / 'report.json').read_bytes())
    need(digest(app / 'jobs/download.bin') == fixture['sha256'], 'Downloaded file differs')
    video = app / 'jobs/export.mp4'
    result = subprocess.check_output(['ffprobe', '-v', 'error', '-count_frames', '-select_streams', 'v:0',
                                      '-show_entries', 'stream=width,height,codec_name,nb_read_frames,duration',
                                      '-of', 'json', video])
    stream = json.loads(result)['streams'][0]
    need(stream['nb_read_frames'] == '480' and float(stream['duration']) == 20, 'Invalid export')
    report['decoded'] = dict(stream, bytes=video.stat().st_size, sha256=digest(video))
    report['received'] = digest(app / 'jobs/download.bin')
    print('PASS actual file and decoded video', stream, flush=True)
    if opt.report:
        opt.report.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf8')


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--ai', type=Path, default=DEFAULT / 'QuietShift-Chat-win-x64/chat/ai')
    args.add_argument('--electron-zip', type=Path)
    args.add_argument('--dist', type=Path, default=DEFAULT)
    args.add_argument('--report', type=Path)
    args.add_argument('--online', action='store_true')
    opts = args.parse_args()
    for attr in ('dist', 'ai', 'report', 'electron_zip'):
        if item := getattr(opts, attr):
            setattr(opts, attr, item.resolve())
    old = Path.cwd()
    with tempfile.TemporaryDirectory(prefix='QS 任务实测 ') as directory:
        try:
            setup(Path(directory) / 'leaf', opts)
        finally:
            os.chdir(old)
