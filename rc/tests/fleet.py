"""Three live expense trackers. Control only the real CLI and Studio service, read DB snapshots for proof."""
from contextlib import closing
from tempfile import TemporaryDirectory
from pathlib import Path
from urllib.parse import urlsplit
import argparse
import base64
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess as sp
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT/'assist'))
from upstream import extract  # noqa: E402

APP = 'rc.expense'
RUNTIME = ROOT/'dist/QuietShift-Assist-0.9.8-win-x64/python/python.exe'


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def require(condition, message):
    if not condition:
        raise RuntimeError(str(message))


def until(fn, timeout=26):
    end = time.monotonic()+timeout
    while time.monotonic() < end:
        r = fn()
        if r:
            return r
        time.sleep(.04)
    raise TimeoutError(str(fn))


def bucket(uid):
    return int(digest(('quietshift/rollout/1\n'+APP+'\nr'+uid).encode())[:12], 16) % 10000


def trial(work, cli, node, runtime, report, keep):
    base = work/'studio'
    session = work/'control.session.json'
    profile = work/'project'
    service = None
    children = {}
    seq = {}
    proofs = {}
    env = dict(os.environ, PYTHONUTF8='1', LOCALAPPDATA=str(work/'local'))
    for name in ['QS_FEED_BIND', 'QS_TLS_CERT', 'QS_TLS_KEY', 'QS_FEED_ORIGIN']:
        env.pop(name, None)
    started = time.monotonic()
    proof = dict(app=APP, clients=proofs, checkpoints=[], receipts=[])

    def now():
        return round((time.monotonic()-started)*1000)

    def qs(*args):
        op = sp.run([node, cli, *args], cwd=work, env=env, capture_output=True, timeout=60)
        if op.returncode:
            raise RuntimeError(str(args[0])+' '+op.stderr.decode('utf8', errors='replace')[-500:])
        return json.loads(op.stdout)

    def manage(*args):
        return qs(*args, '--session', session)

    def start(port=0):
        nonlocal service
        service = sp.Popen([node, cli, 'studio', '--session', session, '--root', base, '--port', '0',
                            '--feed-port', str(port)], env=env, cwd=work, stdout=sp.PIPE)
        buf = service.stdout.readline()
        require(buf, 'Studio failed to start')
        return urlsplit(json.loads(buf)['feed']).port

    def stop():
        nonlocal service
        require(manage('stop')['ok'] and service.wait(timeout=12) == 0, 'Studio shutdown')
        service = None
        require(not session.exists(), 'Stale operator file')

    def select(sql):
        with closing(sqlite3.connect((base/'studio.sqlite').as_uri()+'?mode=ro', uri=True)) as db:
            return db.execute(sql).fetchall()

    def snapshot(label):
        state = manage('status', APP)
        proof['checkpoints'].append(dict(stage=label, ms=now(), **state))
        print(label, now(), state['version'], state['stats']['series'], flush=True)
        return state

    def publish(n, percent=100):
        out = work/f'ledger-{n}.qsrelease'
        if n != 1:
            app.write_bytes(original.replace(b'self.title("Expense Tracker")',
                                             f'self.title("Expense Tracker - Edition {n}")'.encode()))
        result = qs('build', profile, '--out', out)
        receipt = manage('publish', out, '--title', f'Ledger edition {n}', '--percent', str(percent))
        require(receipt['signatureVerified'] and receipt['version'] == n and
                receipt['indexSha256'] == result['indexSha256'], 'Receipt')
        proof['receipts'].append(receipt)

    def launch(label, source, cohort):
        folder = work/label
        folder.mkdir()
        result = qs('install', source, '--device', folder/'client', '--report', '--runtime', runtime)
        require(result['mode'] == 'assist' and result['registered'] and result['base'] == 1, result)
        proofs[label] = dict(bucket=cohort, snapshots=[])
        child = sp.Popen([sys.executable, '-X', 'utf8', '-B', ROOT/'integration/tests/isolate.py',
                          sys.executable, '-X', 'utf8', '-B', HERE/'seat.py', folder, node, cli],
                         cwd=work, env=env)
        children[label] = child
        seq[label] = 0

    def ask(label, version, tag, **kw):
        folder = work/label
        num = seq[label]
        seq[label] += 1
        req = folder/'next'
        req.write_text(json.dumps(dict(version=version, **kw)), encoding='utf8')
        req.rename(folder/f'in-{num}')

        def check():
            if (folder/'failed').exists():
                raise RuntimeError((folder/'failed').read_text('utf8'))
            response = folder/f'out-{num}'
            if response.exists():
                return json.loads(response.read_bytes())
            require(children[label].poll() is None, 'Seat stopped early '+label)
        r = until(check)
        edition = 2 if version == 4 else version
        require(r['title'] == 'Expense Tracker'+(f' - Edition {edition}' if edition > 1 else ''), r)
        proofs[label]['snapshots'].append(dict(tag=tag, ms=now(), **r))
        return r

    def count(v):
        return select('SELECT count(*) FROM events WHERE version='+str(v))[0][0]

    def pending(label):
        return list((work/label/'client/reports').rglob('*.json'))

    def evidence():
        hashes = select('SELECT version,hash FROM releases ORDER BY version')
        raw = [(base/'artifacts'/digest(APP.encode())/(h+'.qsu')).read_bytes() for n, h in hashes]
        proof['signed'] = [base64.b64encode(b).decode() for b in raw]
        for label, item in proofs.items():
            folder = work/label/'client'
            item['local'] = qs('inspect', folder)
            uid = (folder/'studio.id').read_text('ascii')
            require((folder/'cache/current.qsu').read_bytes() == raw[-1], 'Wrong offline cache')
            require(item['local']['confirmed'] == 4 and not item['local']['pending'] and
                    not item['local']['rejected'], 'Pending receipt')
            item['offers'] = [row[0] for row in select(
                f"SELECT version FROM offers WHERE device='r{uid}' ORDER BY version")]
            item['events'] = select("SELECT version,result,reason,downloaded,reused,resumed,duration "
                                    f"FROM events WHERE device='r{uid}' ORDER BY version")
            for row in item['snapshots']:
                require(row['signed'] == hashes[row['version']-1][1], 'Signature mismatch')
        report.write_text(json.dumps(proof, ensure_ascii=False, indent=2)+'\n', encoding='utf8')

    try:
        source = extract(work/'src')
        qs('init', source, '--kind', 'assist', '--python', sys.executable, '--out', profile, '--id', APP)
        app = profile/'image/expense_tracker/app.py'
        original = app.read_bytes()
        require(original == (source/'app.py').read_bytes(), 'Unexpected modification')
        port = start()
        manage('create', profile, '--name', '记账本')
        publish(1)
        enrolled = []
        # Studio assigns random identities. Pick a splittable cohort without changing any device ID.
        for i in range(12):
            path = work/f'{i}.studio.json'
            manage('enroll', APP, '--name', '测试端 '+str(i+1), '--out', path)
            cfg = json.loads(path.read_bytes())
            proof['publicKey'] = cfg['publicKey'][0]
            group = bucket(cfg['registration']['id'])
            if any(group//100 == e[0]//100 for e in enrolled):
                manage('retire', path, '--ack')
                continue
            enrolled.append((group, path, cfg['endpoint']))
            if len(enrolled) == 3:
                break
        require(len(enrolled) == 3, 'No splittable test cohort')
        enrolled.sort()
        require(len({r[2] for r in enrolled}) == 1, 'Different update sources')
        proof['sourceHash'] = digest(enrolled[0][2].encode())
        percent = enrolled[1][0]//100+1
        require(percent < 100 and percent*100 <= enrolled[2][0], 'Expected a splittable set')
        proof['percent'] = percent
        for label, (group, source, _) in zip('ABC', enrolled, strict=True):
            launch(label, source, group)
        price = {'A': 2360, 'B': 4280, 'C': 9135}
        for label in 'ABC':
            ask(label, 1, 'draft', draft=f'{price[label]/100:.2f}')
        snapshot('baseline')
        publish(2, percent)
        until(lambda: count(2) == 2)
        for label in 'AB':
            ask(label, 2, 'canary')
        c = ask('C', 1, 'held')
        require(proofs['C']['snapshots'][0]['pid'] == c['pid'], 'Holdback updated early')
        first = snapshot('partial')
        require(first['stats']['success'] == 2, first)
        manage('rollout', APP, '--version', '2', '--percent', '100')
        until(lambda: count(2) == 3)
        for label in 'ABC':
            ask(label, 2, 'full', commit=[price[label]])
            ask(label, 2, 'editing', draft=f'{(price[label]+123)/100:.2f}')
        snapshot('expanded')
        manage('policy', APP, '--mode', 'rollback', '--minimum', '2', '--threshold', '50', '--ack')
        publish(3, percent)
        ask('B', 3, 'trial', phase='observing')
        ask('A', 3, 'trial', phase='observing')
        stop()
        proof['outage'] = now()
        ask('B', 3, 'failure', phase='observing', kill=True)
        restored = ask('B', 2, 'recovered')
        previous = proofs['B']['snapshots'][2]
        require((restored['pid'], restored['hwnd']) == (previous['pid'], previous['hwnd']), 'Not the warm window')
        ask('A', 3, 'confirmed')
        ask('C', 2, 'untouched')
        until(lambda: len(pending('B')) == 1 and len(pending('A')) == 1)
        proof['queued'] = {}
        for label in 'AB':
            item = json.loads(pending(label)[0].read_bytes())
            proof['queued'][label] = [item['version'], item['result'], item['reason']]
        require(proof['queued'] == {'A': [3, 'success', ''], 'B': [3, 'failure', 'health']}, proof['queued'])
        require(count(3) == 0 and not pending('C'), 'Events delivered during outage')
        proof['resumed'] = now()
        require(port == start(port), 'Feed changed')
        until(lambda: len(select('SELECT * FROM releases')) == 4)
        state = snapshot('protection')
        require(state['history'][0]['fromVersion'] == 2 and state['history'][1]['paused'], 'Reissue')
        decision = state['decisions'][0]
        require(decision['samples'] == 2 and decision['failures'] == 1 and
                decision['state'] == 'restored', 'Health guard')
        until(lambda: count(4) == 3)
        end = snapshot('settled')
        require(end['stats']['attempts'] == 8 and end['stats']['success'] == 7, 'Expected eight attempts')
        for label in 'ABC':
            ask(label, 4, 'converged', commit=[price[label], price[label]+123], exit=True)
            require(children[label].wait(timeout=15) == 0, 'Desktop exit')
        if not keep:
            stop()
        evidence()
        print('PASS simultaneous Windows sessions, signed gray release and automatic rollback', flush=True)
    finally:
        for label, child in children.items():
            if child.poll() is None:
                (work/label/'cancel').touch()
        for child in children.values():
            child.wait(timeout=25)
        if service and not (keep and report.is_file()) and service.poll() is None:
            try:
                stop()
            except Exception:
                if service and service.poll() is None:
                    service.terminate()
                    service.wait(timeout=10)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--cli', type=Path, default=HERE.parent/'cli.cjs')
    parser.add_argument('--node', type=Path, default=Path(shutil.which('node')))
    parser.add_argument('--python', type=Path, default=RUNTIME)
    parser.add_argument('--workspace', type=Path)
    parser.add_argument('--keep-running', action='store_true')
    args = parser.parse_args()
    require(not args.report.exists() and (args.workspace or not args.keep_running), 'Use new paths')
    inputs = (args.cli.resolve(), args.node.resolve(), args.python.resolve(), args.report.resolve(), args.keep_running)
    if args.workspace:
        args.workspace.mkdir()
        trial(args.workspace.resolve(), *inputs)
    else:
        with TemporaryDirectory(prefix='qs-clients-') as p:
            trial(Path(p), *inputs)
