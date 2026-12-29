"""Recompute assignments, verify signed updates and replay the protection evidence without Studio."""
from base64 import b64decode, b64encode
from pathlib import Path
import copy
import json
import math
import sys

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from audit import ROOT, require, sha


def signed(pem, encoded, name, version):
    raw = b64decode(encoded, validate=True)
    key = load_pem_public_key(pem.encode('ascii'))
    require(isinstance(key, Ed25519PublicKey), 'wrong key type')
    key.verify(raw[:64], raw[64:])
    header = f'quietshift/1\n{name}\n{version}\n'.encode()
    require(raw[64:].startswith(header), 'wrong application or serial')
    body = json.loads(raw[64 + len(header):])
    require(body['version'] == version, 'body version')
    return body, len(raw)


def block(data):
    return {'size': len(data), 'sha256': sha(data), 'blocks': [[len(data), sha(data)]]}


def protection(record):
    paper = (ROOT / 'platforms/example/paper.py').read_bytes()
    require(record['platform'] == 'win32' and record['program'] == sha(paper), 'wrong host')
    require(len(record['manifests']) == 5, 'serial count')
    for v, origin in enumerate([1, 2, 1, 4, 1], 1):
        doc, _ = signed(record['pem'], record['manifests'][v-1], 'studio.safety', v)
        expected = [['paper.py', block(paper)], ['accent.txt', block(f'#a2400{origin}'.encode())]]
        require(doc == dict(format='quietshift/native/1', version=v, origin=origin, framework='python',
                            entry='paper.py', os='win32', arch='x64', entries=expected), 'reissue bytes')
    cycles = record['cycles']
    require(len(cycles) == 2, 'two fault injections')
    finished = 0
    series = []
    for v, c in zip([2, 4], cycles):
        mode = 'pause' if v == 2 else 'rollback'
        require((c['version'], c['mode']) == (v, mode), 'policy mode')
        times = [c[k] for k in ('started', 'good', 'outage', 'local', 'online', 'decision', 'finished')]
        require(finished <= times[0] and all(b > a for a, b in zip(times, times[1:])), 'outage sequence')
        finished = times[-1]
        draft = sha('写到一半的 🌿 备忘 · v' + str(v))

        def check(row, version, trial=False):
            require(row['active'] and row['draft'] == draft and row['hwnd'] > 0 and row['pid'] > 0, 'draft or focus')
            require(row['version'] == version and row['origin'] == (v if version == v else 1), 'window serial')
            require(row['phase'] == ('observing' if trial else 'idle'), 'window phase')

        check(c['first'], v-1)
        check(c['confirmed'], v)
        require(c['first']['pid'] != c['confirmed']['pid'], 'first installation')
        old, trial, back, fixed = c['trace']
        check(old, v-1)
        check(trial, v, True)
        check(fixed, v+1)
        require(back == old and old['rect'] == trial['rect'] == fixed['rect'], 'local restore')
        require(len({r['pid'] for r in (old, trial, fixed)}) == 3, 'host process')
        if v == 2:
            check(c['reopened'], 1)
            require(c['reopened']['pid'] != old['pid'], 'cold offline restart')
            require('action' not in c and c['newDevice'] == 1, 'pause continued rollout')
        else:
            action = c['action']
            require((action['actor'], action['action'], action['detail']) ==
                    ('系统', '自动回退', 'v5 · 100% ← v3'), 'unexpected reissue')
            require(c['newDevice'] == 5, 'new assignment')
        require(c['disk'] == dict(version=v, pending=1, reason='health'), 'outbox')
        g = c['guard']
        require(g['project'] == 'studio.safety' and g['version'] == v and g['mode'] == mode, 'guard')
        require((g['minimum'], g['threshold'], g['samples'], g['failures']) == (2, 50, 2, 1), 'wrong votes')
        require(g['state'] == ('paused' if v == 2 else 'restored'), 'wrong decision')
        for n in (v, v+1):
            series.insert(0, dict(version=n, ok=1 if n == v else 2, failed=int(n == v), skipped=0))
    require(record['series'] == series, 'totals')


def editor_image(doc, v):
    leaf = ROOT / 'integration/leaf'
    files = {}
    for name in ['main.cjs', 'index.html', 'editor.js', 'paper.css', 'vendor/LICENSE', 'vendor/markdown-it.umd.min.js']:
        data = (leaf / name).read_bytes()
        if name == 'index.html':
            script = f'<script src="./quietshift-hooks.js" data-version="{v}"></script>\n'.encode()
            files[name] = b64encode(data.replace(b'</body>', script + b'</body>')).decode()
        else:
            if name == 'paper.css':
                data += b'\n#edition{color:' + (b'#3950ad' if v == 1 else b'#944e34') + b'}\n'
            files[name] = block(data)
    files['quietshift-hooks.js'] = block((ROOT / 'integration/electron/templates/hooks.js').read_bytes())
    require(doc == dict(format='quietshift/electron/2', version=v, main='main.cjs', page='index.html',
                        entries=[[k, val] for k, val in files.items()]), 'sample release contents')


def fleet(series, both=True):
    if both:
        require([r['platform'] for r in series] == ['win32', 'linux'], 'missing platform')
    require(len(series) > 0, 'empty run')
    prefix = 'quietshift/rollout/1\nstudio.capacity\nr'
    assignments = bytes(2 if int(sha(prefix + sha(f'device/{i}')[:32])[:12], 16) % 10000 < 2500 else 1
                        for i in range(10000))
    for record in series:
        require([run['count'] for run in record['runs']] == [1000, 10000], 'scale')
        for run in record['runs']:
            n = run['count']
            chosen = assignments[:n]
            require(run['cohorts'] == sha(chosen), 'wrong assignment hash')
            require(run['stable'] == chosen.count(1) and run['canary'] == chosen.count(2), 'wrong rollout counts')
            total = 0
            for v in [1, 2]:
                doc, size = signed(run['pem'], run['manifests'][str(v)], 'studio.capacity', v)
                editor_image(doc, v)
                total += size * chosen.count(v)
            require(len(run['rows']) == 2, 'two waves')
            for row, status in zip(run['rows'], (200, 304)):
                require(row['connected'] == row['completed'] == n and row['errors'] == 0, 'missing responses')
                require(row['status'] == status and row['receivedBytes'] == (total if status == 200 else 0), 'HTTP')
                values = [row[k] for k in ('p50', 'p95', 'p99', 'last')]
                require(all(math.isfinite(t) and t > 0 for t in values) and sorted(values) == values, 'timing order')
                require(row['setup'] > 0 and 0 < row['dispatch'] <= values[-1], 'dispatch time')


def negative(verify, data, paths):
    for key in paths:
        sample = copy.deepcopy(data)
        node = sample
        for name in key.split('.')[:-1]:
            node = node[int(name) if isinstance(node, list) else name]
        field = key.split('.')[-1]
        if isinstance(node, list):
            field = int(field)
        old = node[field]
        if isinstance(old, str):
            node[field] = ('A' if old[0] != 'A' else 'B') + old[1:]
        else:
            node[field] = False if old is True else -10
        try:
            verify(sample)
        except (ValueError, InvalidSignature):
            continue
        raise ValueError('Mutation not detected ' + key)
    return len(paths)


def load(path):
    return json.loads(Path(path).read_bytes())


if __name__ == '__main__':
    if len(sys.argv) == 1:
        fault = load(ROOT / 'studio/protection.json')
        capacity = load(ROOT / 'studio/fleet.json')
    else:
        if len(sys.argv) < 3:
            sys.exit('reliability.py [protection.json fleet-run.json ...]')
        fault = load(sys.argv[1])
        capacity = [load(file) for file in sys.argv[2:]]
    protection(fault)
    fleet(capacity, both=len(sys.argv) == 1)
    print('PASS 5 signed versions, 2 health incidents, 8 outcomes, offline restart, reissue origins')
    print('PASS cohort and bytes for', len(capacity) * 22000, 'checks including 304 responses')
    a = negative(protection, fault, [
        'manifests.0', 'manifests.4', 'cycles.0.guard.threshold', 'cycles.0.trace.1.phase',
        'cycles.0.newDevice', 'cycles.0.reopened.pid', 'cycles.0.disk.reason', 'cycles.1.trace.2.hwnd',
        'cycles.1.trace.3.draft', 'cycles.1.guard.failures', 'cycles.1.guard.state', 'cycles.1.action.actor',
        'cycles.1.trace.1.active', 'cycles.1.local', 'series.0.ok', 'series.3.failed'])
    b = negative(lambda d: fleet(d, False), capacity, [
        '0.runs.0.cohorts', '0.runs.1.canary', '0.runs.0.manifests.2', '0.runs.1.manifests.1',
        '0.runs.1.rows.1.status', '0.runs.1.rows.1.receivedBytes', '0.runs.0.rows.1.errors',
        '0.runs.1.rows.0.completed', '0.runs.1.rows.0.connected', '0.runs.0.rows.0.p95'])
    print('PASS rejected', a+b, 'modified records')
