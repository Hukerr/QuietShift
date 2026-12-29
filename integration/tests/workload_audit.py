"""Reconstruct signed releases, compare each GUI prefix to its task log and audit the no-client interval."""
import argparse
import base64
import copy
import hashlib
import json
import re
from functools import cache
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from customer import DEFAULT, ELECTRON_SHA, HERE, KIT, PACKAGES, digest, need

TYPES = ['answer', 'download', 'upload', 'video']
MIB = 1024**2


@cache
def sample_digest():
    h = hashlib.sha256()
    for n in range(128):
        h.update(hashlib.shake_256(f'handover/{n}'.encode()).digest(MIB))
    return h.hexdigest()


def signed(data):
    key = load_pem_public_key(data['publicKey'].encode())
    need(isinstance(key, Ed25519PublicKey), 'Invalid publisher key')
    pkg = json.loads((KIT / 'leaf/package.json').read_bytes())
    hooks = (HERE / 'workload-view.js').read_bytes()
    need([p['version'] for p in data['publications']] == [2, 3, 4], 'Wrong version sequence')
    for pub in data['publications']:
        version = pub['version']
        need(pub['component'] == 'quietshift.workload', 'Unexpected component')
        files = {k: (KIT / 'leaf' / k).read_bytes() for k in pkg['files']}
        html = f'<script src="./quietshift-hooks.js" data-version="{version}"></script>\n</body>'
        files['index.html'] = files['index.html'].replace(b'</body>', html.encode())
        files['quietshift-hooks.js'] = hooks.replace(b'Number(document.currentScript.dataset.version)',
                                                    str(version).encode(), 1)
        image = dict(format='quietshift/electron/1', version=version, main=pkg['main'], page='index.html',
                     entries=[[k, base64.b64encode(v).decode()] for k, v in files.items()])
        raw = json.dumps(image, separators=(',', ':')).encode()
        need(len(raw) == pub['payloadBytes'], 'Wrong image length')
        body = f'quietshift/1\nquietshift.workload\n{version}\n'.encode() + raw
        signature = base64.b64decode(pub['signature'], validate=True)
        try:
            key.verify(signature, body)
        except InvalidSignature as exc:
            raise AssertionError('Invalid release signature') from exc
        need(hashlib.sha256(signature + body).hexdigest() == pub['bundleSha256'], 'Wrong release digest')


def decode(raw, model):
    parts, ids, end = [], set(), False
    lines = [s for s in base64.b64decode(raw, validate=True).decode().splitlines() if s]
    need(lines.pop() == 'data: [DONE]', 'SSE termination')
    for line in lines:
        need(line.startswith('data: ') and not end, 'Unexpected SSE')
        entry = json.loads(line[6:])
        need(entry['model'] == model and entry['object'] == 'chat.completion.chunk', 'Wrong model')
        ids.add(entry['id'])
        choice, = entry['choices']
        reason = choice['finish_reason']
        need(choice['index'] == 0 and reason in (None, 'stop'), 'Truncated model answer')
        end = reason == 'stop'
        if text := choice['delta'].get('content'):
            parts.append(text)
    need(end and len(ids) == 1 and len(parts) > 100, 'Multiple or incomplete model responses')
    return parts


def verify(data, dist):
    f = data['fixture']
    need(f['npmPackages'] == {n: digest(dist / n) for n in PACKAGES}, 'Installed packages')
    need(f['electron'] == ELECTRON_SHA and f['modelDigest'] ==
         '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db' and
         f['engine'] == '0fbfe1fb2105d3f107f1161128eeb7b600b9d0490279aed491da62d3773dd475', 'Test runtimes')
    need(f['size'] == 128 * MIB and f['sha256'] == data['received'] == sample_digest(), 'File content')
    signed(data)
    jobs, rows = data['jobs'], data['sessions']
    parts = decode(data['sse'], data['model']['name'])
    need(parts == jobs['answer']['events'] and jobs['answer']['result']['status'] == 'complete', 'SSE mismatch')
    requests = data['requests']
    need(sorted((r['path'], r['method']) for r in requests) ==
         [('/answer', 'POST'), ('/download', 'GET'), ('/upload', 'PUT')], 'Unexpected HTTP calls')
    upload = next(r for r in requests if r['path'] == '/upload')
    need(upload['key'] == 'single:upload' and upload['sha256'] == f['sha256'] and
         upload['bytes'] == f['size'], 'Upload request')
    need(all(r['ms'] < rows[0]['ms'] < rows[-1]['ms'] < r['finished'] for r in requests), 'HTTP overlap')
    worker = jobs['answer']['workerPid']
    need(set(jobs) == set(TYPES) and len(data['effects']) == 4, 'Number of handler executions')
    for t in TYPES:
        task = jobs[t]
        key = 'single:' + t
        need(task['key'] == key and task['type'] == t and task['state'] == 'completed' and not task['error']
             and task['seq'] == len(task['events']) > 0 and task['workerPid'] == worker, 'Worker or task identity')
        need(data['effects'].count(dict(key=key, type=t, worker=worker)) == 1, 'Duplicate invocation')
        if t == 'answer':
            continue
        values = task['events']
        need(all(x < y for x, y in zip([0] + values, values)), 'Progress regressed')
        if t == 'video':
            need(values[-1] == task['result']['frame'] == 480, 'Video progress')
        else:
            need(values[-1] == f['size'] and task['result'] == dict(bytes=f['size'], sha256=f['sha256']),
                 'Incorrect transferred bytes')
    video = data['decoded']
    need(video['nb_read_frames'] == '480' and float(video['duration']) == 20 and video['width'] == 640 and
         video['height'] == 360 and video['codec_name'] == 'mpeg4' and video['bytes'] > MIB and
         re.fullmatch('[0-9a-f]{64}', video['sha256']), 'Video decoding')

    original, second = data['supervisor']
    windows = [row['window'] for row in rows]
    pids = [w['pid'] for w in windows]
    need(len({*pids, worker, original, second, data['model']['pid'], jobs['video']['result']['pid']}) == 10 and
         all(p > 0 for p in pids) and len({w['hwnd'] for w in windows}) == 5, 'Process replacement')
    need([row['version'] for row in rows] == [1, 2, 3, 4, 4], 'Window order')
    for i, row in enumerate(rows):
        w = row['window']
        need(w['visible'] and w['focused'] and w['active'] and not w['minimized'] and w['rect'] == windows[0]['rect'],
             'Window focus or bounds')
        need(row['supervisor'] == (original if i < 4 else second), 'Launcher identity')
        need(row['selection'] == rows[0]['selection'] and row['selection'][1:] == [2, 8, 'backward']
             and len(row['selection'][0]) > 48, 'Draft recovery')
        need(row['submitted'] == [not i] * 4 and row['blocked'] == bool(i), 'Submission or inactive permissions')
        need(row['committed'] == (data['publications'][row['version'] - 2]['bundleSha256'] if i else None),
             'Wrong cached image')
        for t in TYPES:
            need((rows[i-1]['seq'][t] if i else 0) < row['seq'][t] < jobs[t]['seq'], 'Handover progress')
    a, b = data['gap']
    need(data['crash']['pid'] == pids[3] and rows[3]['ms'] <= data['crash']['ms'] <= data['detached'] <= a['ms']
         < b['ms'] < rows[4]['ms'] and b['ms'] - a['ms'] >= 1200 and a['absent'] == b['absent'] == original,
         'No-client observation')
    for snap in [a, b]:
        need([r['type'] for r in snap['rows']] == TYPES and all(r['seq'] == r['persisted'] and
             r['workerPid'] == worker and r['state'] == 'running' for r in snap['rows']), 'SQLite observer')
    for t, x, y in zip(TYPES, a['rows'], b['rows']):
        need(rows[3]['seq'][t] <= x['seq'] < y['seq'] <= rows[4]['seq'][t], 'No-client progress')

    samples = data['samples']
    index = -1
    last = dict.fromkeys(TYPES, 0)
    ms = 0
    seen = set()
    for entry in samples:
        n = pids.index(entry['pid'])
        row = rows[n]
        need(index <= n and entry['version'] == row['version'] and ms <= entry['ms'] and
             not a['ms'] <= entry['ms'] <= b['ms'], 'Client order')
        ms, index = entry['ms'], n
        snap = entry['jobs']
        if {t: snap[t]['seq'] for t in TYPES} == row['seq'] and ms <= row['ms']:
            need(all(v['state'] == 'running' for v in snap.values()), 'No live progress')
            seen.add(n)
        for t in TYPES:
            s = snap[t]
            k = s['seq']
            need(last[t] <= k <= jobs[t]['seq'] and not s['error'] and (not k or s['pid'] == worker),
                 'Event cursor or PID')
            last[t] = k
            value = ''.join(parts[:k]) if t == 'answer' else jobs[t]['events'][k-1] if k else 0
            need(s['value'] == value, 'Renderer and persisted prefix differ')
    need(seen == set(range(5)) and all(samples[-1]['jobs'][t]['done'] and
         samples[-1]['jobs'][t]['state'] == 'completed' and last[t] == jobs[t]['seq'] for t in TYPES),
         'Missing client sample or incomplete display')
    return len(parts), len(''.join(parts)), worker


def reject(data, dist):
    trials = [
        (('publications', 0, 'signature'), base64.b64encode(bytes(64)).decode(), 'Invalid release signature'),
        (('sessions', 1, 'committed'), '', 'Wrong cached image'),
        (('sessions', 3, 'submitted'), [True]*4, 'Submission or inactive permissions'),
        (('sessions', 2, 'blocked'), False, 'Submission or inactive permissions'),
        (('sessions', 4, 'selection', 1), 7, 'Draft recovery'),
        (('sessions', 1, 'window', 'focused'), False, 'Window focus'),
        (('supervisor', 1), data['supervisor'][0], 'Process replacement'),
        (('requests',), data['requests'] * 2, 'Unexpected HTTP'),
        (('effects',), data['effects'] * 2, 'Number of handler'),
        (('jobs', 'video', 'workerPid'), -1, 'Worker or task'),
        (('jobs', 'answer', 'events', 0), 'x', 'SSE mismatch'),
        (('decoded', 'nb_read_frames'), '479', 'Video decoding'),
        (('received',), '00', 'File content'),
        (('gap', 1, 'ms'), data['gap'][0]['ms'], 'No-client observation'),
        (('gap', 1, 'rows'), data['gap'][0]['rows'], 'No-client progress'),
        (('samples', -1, 'jobs', 'answer', 'value'), 'x', 'Renderer and persisted prefix'),
        (('samples', -1, 'jobs', 'download', 'seq'), 0, 'Event cursor'),
    ]
    for path, value, message in trials:
        copy_data = copy.deepcopy(data)
        obj = copy_data
        for k in path[:-1]:
            obj = obj[k]
        obj[path[-1]] = value
        try:
            verify(copy_data, dist)
        except AssertionError as e:
            need(message in str(e), f'Unexpected failure {e}')
        else:
            raise ValueError(f'Undetected alteration {path}')
    print('PASS', len(trials), 'individual alterations rejected')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path, nargs='?', default=KIT / 'workload-evidence.json')
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--negative', action='store_true')
    opt = parser.parse_args()
    data = json.loads(opt.report.read_bytes())
    count, length, pid = verify(data, opt.dist)
    print('PASS three verified signed upgrades, detached progress, 4 tasks with worker', pid,
          'chunks', count, 'characters', length, 'window samples', len(data['samples']))
    if opt.negative:
        reject(data, opt.dist)
