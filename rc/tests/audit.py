"""Independently verify Ed25519 envelopes, resource bytes, rollout, receipts and real window evidence."""
from base64 import b64decode
from copy import deepcopy
from functools import lru_cache
from pathlib import Path
import argparse
import json
import re
import sys

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

HERE = Path(__file__).resolve().parents[1]
ROOT = HERE.parent
EVIDENCE = HERE/'evidence'
sys.path[:0] = [str(HERE), str(ROOT/'assist')]
from package import need, digest  # noqa: E402
from deps import contents  # noqa: E402
from upstream import files as upstream  # noqa: E402

APP = 'rc.expense'
PRICES = {'A': 2360, 'B': 4280, 'C': 9135}
POLICY = dict(mode='rollback', minimum=2, threshold=50)
TAURI = 'e49b2975b942a0c60393737cdfec96354503dbcf0fde6fd62b8c5e265437338a'


def read(file):
    return json.loads(file.read_bytes())


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode()


def signed(encoded, pem, app, version, receipt=None):
    raw = b64decode(encoded, validate=True)
    key = serialization.load_pem_public_key(pem.encode())
    need(isinstance(key, Ed25519PublicKey), 'Unexpected key algorithm')
    key.verify(raw[:64], raw[64:])
    prefix = f'quietshift/1\n{app}\n{version}\n'.encode()
    need(raw[64:].startswith(prefix), 'QSU header')
    body = raw[64+len(prefix):]
    doc = json.loads(body)
    need(doc['version'] == version and body == encode(doc), 'Manifest serial')
    if receipt is not None:
        spki = key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        need(receipt['fingerprint'] == digest(spki) and receipt['hash'] == digest(raw)
             and receipt['id'] == app and receipt['version'] == version and receipt['manifest'] == digest(body)
             and receipt['signatureVerified'] is True and receipt['files'] == len(doc['entries']), 'Signed receipt')
    return doc, digest(raw)


def upload(config, resources):
    payload = bytearray()
    parts = []
    for name, raw in resources.items():
        parts.append(dict(name=name, size=len(raw),
                          hashes=[digest(raw[i:i+4194304]) for i in range(0, len(raw), 4194304)]))
        payload.extend(raw)
    index = encode(dict(format='quietshift/upload/1', **config, files=parts))
    trailer = digest(index).encode()+len(index).to_bytes(4, 'little')+b'QSR1'
    return digest(index), digest(payload+index+trailer)


@lru_cache(maxsize=1)
def inputs():
    deps = dict(contents())
    adapter = (EVIDENCE/'adapter.py.txt').read_bytes()
    need(digest(adapter) == '037149306fd8c0753be448ddab2f1f3443882a72ab10fb39dec88a892e25afcb', 'Adapter bytes')
    data = {'image/adapter.py': adapter}
    data.update({'image/expense_tracker/'+k: v for k, v in upstream().items()})
    for name in ['__init__.py', 'database.py', 'runtime.py', 'state.py']:
        data['image/quietshift_assist/'+name] = deps['engine/assist/quietshift_assist/'+name]
    return dict(sorted(data.items())), deps['node_modules/quietshift-electron/templates/hooks.js']


def ledger(encoded, key, n, receipt=None):
    doc, sha = signed(encoded, key, APP, n, receipt)
    original = 2 if n == 4 else n
    files = dict(inputs()[0])
    entry = 'image/adapter.py'
    if original != 1:
        main = 'image/expense_tracker/app.py'
        files[main] = files[main].replace(b'self.title("Expense Tracker")',
                                         f'self.title("Expense Tracker - Edition {original}")'.encode())
    expected = [[k, dict(size=len(b), sha256=digest(b), blocks=[[len(b), digest(b)]])] for k, b in files.items()]
    need(doc == dict(format='quietshift/native/1', version=n, origin=original, framework='python',
                     entry=entry, os='win32', arch='x64', entries=expected), 'Signed program mismatch')
    index, package = upload(dict(id=APP, kind='python', mode='assist', entry=entry, target='win32-x64'), files)
    total = sum(map(len, files.values()))
    if receipt:
        need(receipt['indexSha256'] == index and receipt['size'] == total and receipt['blocks'] == len(files)
             and receipt['target'] == 'win32-x64', 'Provenance')
    return sha, index, package, total, len(files['image/expense_tracker/app.py'])


def window(row, n, sha, entries, phase='idle'):
    edition = 2 if n == 4 else n
    title = 'Expense Tracker' + (f' - Edition {edition}' if edition != 1 else '')
    need(row['pid'] > 0 and row['hwnd'] and row['active'] is True and row['leased'] is True and
         row['version'] == n and row['title'] == title and row['signed'] == sha and row['phase'] == phase
         and row['rows'] == entries, 'Window state or ledger')
    x, y, right, bottom = row['rect']
    need(right > x and bottom > y and row['supervisor'] > 0 and len(row['desktop']) == 16, 'Native window')


def stats(data, counts, devices, download, saved):
    success = sum(x[1] for x in counts)
    failures = sum(x[2] for x in counts)
    wanted = [dict(version=n, ok=ok, failed=bad, skipped=0) for n, ok, bad in counts]
    reasons = [dict(reason='health', n=failures)] if failures else []
    need(data == dict(attempts=success+failures, success=success, failed=failures,
                      devices=devices, reporting=min(devices, success+failures), reasons=reasons,
                      series=wanted, downloaded=download, saved=saved), 'Incorrect rollout counters')


def fleet(d, web=None):
    p = d['percent']
    need(d['app'] == APP and 1 <= p < 100 and len(d['signed']) == 4 and len(d['receipts']) == 3 and
         re.fullmatch('[a-f0-9]{64}', d['sourceHash']), 'Source')
    need([r['percent'] for r in d['receipts']] == [100, p, p], 'Publication percentages')
    check = [ledger(raw, d['publicKey'], n, d['receipts'][n-1] if n < 4 else None)
             for n, raw in enumerate(d['signed'], 1)]
    signatures = {n: v[0] for n, v in enumerate(check, 1)}
    _, _, _, total, delta = check[1]
    clients = d['clients']
    need(set(clients) == set(PRICES), 'Device count')
    a, b, c = (clients[label]['bucket'] for label in 'ABC')
    need(0 <= a < b < 100*p <= c < 10000, 'Rollout buckets')
    need(d['queued'] == {'A': [3, 'success', ''], 'B': [3, 'failure', 'health']}, 'Offline outbox')
    supervisors, desktops, processes, windows = set(), set(), set(), {}
    events = []
    for name, client in clients.items():
        start = [('draft', 1), ('held', 1) if name == 'C' else ('canary', 2), ('full', 2), ('editing', 2)]
        middle = {'A': [('trial', 3), ('confirmed', 3)],
                  'B': [('trial', 3), ('failure', 3), ('recovered', 2)], 'C': [('untouched', 2)]}[name]
        sequence = start + middle + [('converged', 4)]
        rows = client['snapshots']
        need([(r['tag'], r['version']) for r in rows] == sequence, 'Handover path')
        need(client['local'] == dict(id=APP, kind='python', mode='assist', base=1, confirmed=4, report=True,
                                     registered=True, pending=0, rejected=0), 'Unconfirmed client')
        head = rows[0]
        supervisors.add(head['supervisor'])
        desktops.add(head['desktop'])
        price = PRICES[name]
        observed = {}
        windows[name] = {x['tag']: x for x in rows}
        last = 0
        for r in rows:
            n, tag = r['version'], r['tag']
            entries = [] if tag in ('draft', 'held', 'canary') else [price]
            if n == 4:
                entries.append(price+123)
            phase = 'observing' if tag in ('trial', 'failure') else 'idle'
            window(r, n, signatures[n], entries, phase)
            need(last < r['ms'] and all(r[k] == head[k] for k in ('supervisor', 'desktop', 'rect')), 'Window continuity')
            last = r['ms']
            identity = r['pid'], r['hwnd']
            need(observed.setdefault(n, identity) == identity, 'Previous window was not restored')
            processes.add(r['pid'])
        offers = [1, 2, 4] if name == 'C' else [1, 2, 3, 4]
        need(client['offers'] == offers and [row[0] for row in client['events']] == offers[1:], 'Wrong delivery set')
        for e in client['events']:
            n = e[0]
            dl = delta if n != 4 else 0
            outcome = ['failure', 'health'] if name == 'B' and n == 3 else ['success', '']
            need(e[1:6] == [*outcome, dl, total-dl, 0] and 0 < e[6] <= 604800000, 'Client receipt')
            events.append(e)
    need(len(supervisors) == len(desktops) == 3 and len(processes) == 11 and not processes & supervisors,
         'Clients are not independent')
    A, B, C = (windows[k] for k in 'ABC')
    need(max(A['trial']['ms'], B['trial']['ms']) < d['outage'] < B['failure']['ms'] < B['recovered']['ms']
         < A['confirmed']['ms'] < C['untouched']['ms'] < d['resumed'], 'Offline recovery order')

    stages = [('baseline', 1, []), ('partial', 2, [(2, 2, 0)]), ('expanded', 2, [(2, 3, 0)]),
              ('protection', 4, [(3, 1, 1), (2, 3, 0)]), ('settled', 4, [(4, 3, 0), (3, 1, 1), (2, 3, 0)])]
    marks = d['checkpoints']
    times = [x['ms'] for x in marks]
    need(len(times) == 5 and max(w['draft']['ms'] for w in windows.values()) < times[0] < C['held']['ms']
         < times[1] < A['full']['ms'] < C['editing']['ms'] < times[2] < B['trial']['ms'] and
         d['resumed'] < times[3] < times[4] < A['converged']['ms'], 'Stage times')
    for (stage, current, counts), s in zip(stages, marks, strict=True):
        need((s['stage'], s['id'], s['version'], s['kind'], s['registered']) ==
             (stage, APP, current, 'python', 3), 'Unexpected checkpoint')
        dl = sum((ok+failed)*delta for n, ok, failed in counts if n != 4)
        saved = sum(ok*(total if n == 4 else total-delta) for n, ok, _ in counts)
        stats(s['stats'], counts, 3, dl, saved)
        if current == 4:
            decision, = s['decisions']
            need(s['policy'] == POLICY and s['guard'] is None and decision['project'] == APP and
                 decision['version'] == 3 and decision['samples'] == 2 and decision['failures'] == 1 and
                 decision['state'] == 'restored' and all(decision[k] == v for k, v in POLICY.items()), 'Automatic rollback')
        else:
            need(not s['decisions'] and s['policy']['mode'] == 'off', 'Premature decision')
        expected = [dict(version=n, percent=p if n == 3 or (n == 2 and stage == 'partial') else 100,
                         paused=int(n == 3), fromVersion=2 if n == 4 else None, hash=signatures[n])
                    for n in reversed(range(1, current+1))]
        need(s['history'] == expected, 'History or pause')
    need(sum(e[3] for e in events) == marks[-1]['stats']['downloaded']
         and sum(e[4]+e[5] for e in events if e[1] == 'success') == marks[-1]['stats']['saved'], 'Aggregate transfer totals')
    if web is not None:
        sha, index, package, _, _ = ledger(web['bundle'], d['publicKey'], 5)
        need((web['manifest'], web['sha256']) == (index, package), 'Browser upload evidence')
        old, new = web['before'], web['after']
        window(old, 4, signatures[4], [9135, 9258])
        window(new, 5, sha, [9135, 9258, 1855])
        need(all(new[k] == old[k] for k in ('desktop', 'supervisor', 'rect')) and
             old['pid'] != new['pid'] and old['hwnd'] != new['hwnd'], 'Browser follow-up window')
        last = web['state']
        need(last['history'] == [dict(version=5, hash=sha, paused=0, percent=100, fromVersion=None),
                                 *marks[-1]['history']] and last['guard']['samples'] == 1
             and last['guard']['state'] == 'watching' and last['guard']['failures'] == 0 and last['version'] == 5,
             'Fifth release state')
        stats(last['stats'], [(5, 1, 0), *stages[-1][2]], 3, 6*delta, 8*total-5*delta)
    return B['recovered']['ms']-B['failure']['ms']


def electron_sources(n):
    leaf = ROOT/'integration/leaf'
    pages = json.loads((leaf/'package.json').read_bytes())['files']
    originals = {k: (leaf/k).read_bytes() for k in pages}
    tests = ROOT/'integration/tests'
    feature = 'lines' if n == 2 else 'bytes'
    originals['editor.js'] += b'\n'+(tests/(feature+'.js')).read_bytes()
    initial = b'    capture() {'
    originals['quietshift-hooks.source.js'] = inputs()[1].replace(
        initial, (tests/'driver.js').read_bytes()+b'\n'+initial)
    return originals


def verify_source(doc, n, kind, receipt, exe):
    app = 'rc.'+kind
    if kind == 'electron':
        files = electron_sources(n)
        config = dict(id=app, kind=kind, mode='standard', entry='main.cjs',
                      page='index.html', hooks='quietshift-hooks.source.js', target='electron')
        need(doc['format'] == 'quietshift/electron/2' and doc['main'] == 'main.cjs' and
             doc['page'] == 'index.html', 'Electron image')
    else:
        entry = 'paper.py' if kind == 'python' else 'weave.exe'
        files = {entry: (ROOT/'platforms/example/paper.py').read_bytes() if kind == 'python' else exe,
                 'accent.txt': b'#477ca9' if n == 2 else b'#dedddd'}
        config = dict(id=app, kind=kind, mode='standard', entry=entry, target='win32-x64')
        need(doc['format'] == 'quietshift/native/1' and doc['entry'] == entry and doc['os'] == 'win32' and
             doc['arch'] == 'x64' and doc['origin'] == (1 if n == 3 else n) and doc['framework'] == kind,
             'Native image')
    if receipt and all(raw is not None for raw in files.values()):
        need(receipt['indexSha256'] == upload(config, files)[0] and receipt['size'] == sum(map(len, files.values())),
             'Source bytes differ from the actual upload')
    if kind == 'electron':
        files['quietshift-hooks.js'] = files.pop('quietshift-hooks.source.js')
        injection = f'<script src="./quietshift-hooks.js" data-version="{n}"></script>\n</body>'.encode()
        files['index.html'] = files['index.html'].replace(b'</body>', injection)
    need(set(files) == {k for k, _ in doc['entries']} and len(doc['entries']) == len(files), 'File set')
    pieces = {}
    for name, desc in doc['entries']:
        data = files[name]
        if name == 'index.html':
            need(b64decode(desc, validate=True) == data, 'HTML or hook injection changed')
            continue
        if data is not None:
            need(len(data) == desc['size'] and digest(data) == desc['sha256'], 'App resource bytes')
        else:
            need(kind == 'tauri' and desc['sha256'] == TAURI and desc['size'] == 7582208, 'Native build')
        pos = 0
        for length, sha in desc['blocks']:
            need(0 < length <= 1048576 and re.fullmatch('[0-9a-f]{64}', sha), 'Block header')
            if data is not None:
                need(sha == digest(data[pos:pos+length]), 'Resource block')
            need(pieces.setdefault(sha, length) == length, 'Block sizes')
            pos += length
        need(pos == desc['size'], 'Incomplete file')
    if receipt:
        need(receipt['blocks'] == len(pieces), 'Missing objects')
    return pieces


def frameworks(cases, exe=None):
    need([row['kind'] for row in cases] == ['electron', 'tauri', 'python'], 'Framework coverage')
    for item in cases:
        kind = item['kind']
        need(len(item['windows']) == len(item['signed']) == len(item['hashes']) == 3 and
             len(item['receipts']) == len(item['transfers']) == 2, 'Window coverage')
        draft = '# QuietShift RC1\n'+'正在编辑的文件 🌱，保留当前选择。\n'*(90 if kind == 'electron' else 1)
        seen, cached, identities, sums = [], set(), set(), [0, 0]
        for n, row in enumerate(item['windows'], 1):
            receipt = item['receipts'][n-1] if n < 3 else None
            doc, sha = signed(item['signed'][n-1], item['publicKey'], 'rc.'+kind, n, receipt)
            need(sha == item['hashes'][n-1], 'Framework QSU digest')
            pieces = verify_source(doc, n, kind, receipt, exe)
            if n == 3:
                need(seen[0] == pieces and seen[1] != pieces, 'Unexpected reissue')
            if n > 1:
                draft += f'\n更新到 {n} 前的最后一笔。'
                fresh = sum(v for k, v in pieces.items() if k not in cached)
                total = sum(pieces.values())
                need(item['transfers'][n-2] == dict(downloadedBytes=fresh, reusedBytes=total-fresh,
                                                   verifiedBytes=total), 'Incremental download')
                sums[0] += fresh
                sums[1] += total-fresh
            seen.append(pieces)
            cached.update(pieces)
            need(row['draft'] == digest(draft.encode()) and row['version'] == n and row['hwnd'] > 0 and
                 row['pid'] > 0 and row['focused'] is True and row['rect'] == item['windows'][0]['rect'],
                 'Window geometry or draft')
            identities.add(row['pid'])
            state = row['state']
            need(state == item['windows'][0]['state'], 'Selection or scroll changed')
            if kind == 'electron':
                need(state['start'] == 9 and state['end'] == 14 and state['direction'] == 'backward' and
                     state['scroll'] > 0 and state['preview'] > 0 and row['feature'] == ('lines' if n == 2 else 'bytes'),
                     'Electron restored state')
            else:
                need(state == dict(schema=1, start=3, end=11, backward=True) and
                     row['feature'] == doc['origin'], 'Native restored state')
        offline = item['offline']
        need(offline['version'] == 3 and offline['active'] is True and offline['pid'] > 0
             and offline['pid'] not in identities and len(identities) == 3, 'Offline cold start')
        stats(item['stats'], [(3, 1, 0), (2, 1, 0)], 1, *sums)


def negative(data):
    changes = {
        'fleet.percent': 1, 'fleet.clients.A.snapshots.2.rows.0': 0,
        'fleet.clients.B.snapshots.6.hwnd': 17, 'fleet.clients.C.offers.2': 3,
        'fleet.clients.C.snapshots.1.leased': False, 'fleet.clients.A.snapshots.4.phase': 'idle',
        'fleet.clients.B.snapshots.2.desktop': 'a'*16, 'fleet.clients.A.local.pending': 2,
        'fleet.clients.C.snapshots.2.supervisor': 99, 'fleet.clients.B.events.1.2': 'transfer',
        'fleet.clients.B.events.2.3': 100, 'fleet.outage': 1, 'fleet.queued.A.1': 'failure',
        'fleet.checkpoints.3.decisions.0.samples': 3, 'fleet.checkpoints.4.stats.attempts': 9,
        'fleet.checkpoints.4.history.0.fromVersion': 1, 'fleet.checkpoints.3.history.1.paused': 0,
        'fleet.receipts.0.fingerprint': '', 'fleet.receipts.2.indexSha256': 'f'*64,
        'installed.receipts.1.manifest': '', 'installed.clients.C.local.confirmed': 3,
        'browser.after.rows.2': 0, 'browser.before.title': 'Other', 'browser.sha256': '',
        'browser.after.active': False, 'browser.manifest': '', 'browser.state.stats.saved': 0,
        'frameworks.0.windows.1.draft': '', 'frameworks.0.windows.1.state.scroll': 0,
        'frameworks.1.windows.0.feature': 2, 'frameworks.1.windows.2.focused': False,
        'frameworks.1.transfers.0.downloadedBytes': 0, 'frameworks.1.receipts.1.hash': '',
        'frameworks.2.windows.2.rect.0': -9999, 'frameworks.2.offline.active': False,
        'frameworks.2.windows.1.state.start': 0, 'frameworks.2.stats.saved': 0,
        'frameworks.2.hashes.2': 'c'*64,
    }
    for key in ['fleet.signed.0', 'fleet.signed.1', 'fleet.signed.2', 'fleet.signed.3', 'installed.signed.3',
                'browser.bundle', 'frameworks.0.signed.2', 'frameworks.1.signed.0', 'frameworks.2.signed.1']:
        changes[key] = None
    for key, value in changes.items():
        copy = deepcopy(data)
        ptr = copy
        path = [int(p) if p.isdecimal() else p for p in key.split('.')]
        for k in path[:-1]:
            ptr = ptr[k]
        last = path[-1]
        if value is None:
            old = ptr[last]
            value = ('A' if old[0] != 'A' else 'B')+old[1:]
        need(ptr[last] != value, 'Probe unchanged')
        ptr[last] = value
        try:
            if path[0] == 'frameworks':
                frameworks(copy['frameworks'])
            elif path[0] == 'installed':
                fleet(copy['installed'])
            else:
                fleet(copy['fleet'], copy['browser'])
        except (ValueError, InvalidSignature):
            continue
        raise RuntimeError('Mutation not detected '+key)
    print('PASS rejected', len(changes), 'individual evidence mutations')


def verify(exe=None):
    data = {k: read(EVIDENCE/(k+'.json')) for k in ['fleet', 'browser', 'installed', 'frameworks']}
    first = fleet(data['fleet'], data['browser'])
    second = fleet(data['installed'])
    need(data['installed']['publicKey'] != data['fleet']['publicKey'] and
         data['installed']['sourceHash'] != data['fleet']['sourceHash'], 'Duplicate exercise')
    frameworks(data['frameworks'], exe)
    print('PASS 18 signed manifests, two three-client runs, browser follow-up, three frameworks;',
          'restored in', first, '/', second, 'ms')
    return data


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tauri', type=Path, help='Verify all native blocks against the captured build')
    parser.add_argument('--fleet', type=Path, help='Also check a fresh run of fleet.py')
    parser.add_argument('--hosts', type=Path, help='Check another frameworks.cjs run using its own --tauri EXE')
    args = parser.parse_args()
    if args.hosts and not args.tauri:
        parser.error('--hosts requires the corresponding --tauri EXE')
    exe = args.tauri.read_bytes() if args.tauri else None
    negative(verify(None if args.hosts else exe))
    if args.hosts:
        frameworks(read(args.hosts), exe)
        print('PASS additional framework run, including all native bytes')
    if args.fleet:
        print('PASS additional client run', fleet(read(args.fleet)), 'ms')
