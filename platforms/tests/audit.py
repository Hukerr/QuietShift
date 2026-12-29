"""Verify Weave's Ed25519 releases independently from the Node client and review its evidence."""
import argparse
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

HERE = Path(__file__).resolve().parents[1]
DEFAULT = HERE.parent / 'dist'
CORE = 'quietshift-0.6.0.tgz'
NATIVE = 'quietshift-native-0.7.0.tgz'
PANORAMA = '8b5423451b2e1b25beeba6366609cd14a88c5fb01ec540ad7af2ca202fbc99aa'
ORIGIN = [None, 1, 2, 3, 2, 3, 6, 3, 2]
LABELS = ['base', 'prewarm', 'confirmed', 'prewarm', 'confirmed', 'prewarm', 'confirmed',
          'trial', 'recovered', 'confirmed', 'trial', 'recovered', 'offline', 'done']
SERIES = [1, 1, 2, 2, 3, 3, 4, 5, 4, 7, 8, 7, 7, 7]


def check(value, reason):
    if not value:
        raise ValueError(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def entry(v):
    return ('tauri', 'weave.exe') if ORIGIN[v] == 2 else ('python', 'paper.py')


def inspect(body, version):
    doc = json.loads(body)
    kind, main = entry(version)
    check((doc['format'], doc['os'], doc['arch'], doc['framework'], doc['entry'], doc['version'], doc['origin'])
          == ('quietshift/native/1', 'win32', 'x64', kind, main, version, ORIGIN[version]), 'Invalid target')
    (name, spec), = doc['entries']
    check(name == main and spec['size'] > 0 and re.fullmatch('[0-9a-f]{64}', spec['sha256']), 'File metadata')
    check(sum(n for n, _ in spec['blocks']) == spec['size'], 'Wrong total size')
    for n, key in spec['blocks']:
        check(0 < n <= 1048576 and re.fullmatch('[0-9a-f]{64}', key), 'Block descriptor')
    return spec


def signed(key, data, version):
    check(isinstance(key, Ed25519PublicKey), 'Expected Ed25519')
    signature, msg = data[:64], data[64:]
    key.verify(signature, msg)
    header = f'quietshift/1\nquietshift.weave\n{version}\n'.encode()
    check(msg.startswith(header), 'Unexpected application ID or serial')
    return inspect(msg[len(header):], version)


def origins():
    paper = (HERE / 'example/paper.py').read_bytes()
    updated = paper.replace(b" + ' \xe5\xad\x97')",
                            " + ' 字   ·   ' + str(self.box.index('end-1c')).split('.')[0] + ' 行')".encode())
    check(paper != updated, 'Missing line count upgrade')
    # The example writes its generated Windows releases with explicit CRLF.
    return {1: paper, 3: updated.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n'),
            6: b"raise RuntimeError('intentional candidate failure')\r\n"}


def demo(folder):
    home = folder / 'quietshift'
    key = load_pem_public_key((home / 'release.pem').read_bytes())
    feed = home / 'feed'
    expected = origins()
    files = {1: inspect((home / 'base.qsapp').read_bytes(), 1)}
    for v in range(2, 5):
        raw = (feed / 'versions' / f'{v}.qsu').read_bytes()
        files[v] = signed(key, raw, v)
    check(files[2] == files[4] and (feed / 'latest.qsu').read_bytes() == raw, 'Unexpected rollback or pointer')
    check(sorted(p.name for p in (feed / 'versions').iterdir()) == ['2.qsu', '3.qsu', '4.qsu'], 'Extra releases')
    for v, spec in files.items():
        storage = home / 'base.qsapp.blocks' if v == 1 else feed / 'blocks'
        out = bytearray()
        for size, digest in spec['blocks']:
            block = (storage / (digest + '.qsb')).read_bytes()
            check(len(block) == size and sha(block) == digest, 'Block integrity')
            out.extend(block)
        check(sha(out) == spec['sha256'], 'Complete file integrity')
        if v in expected:
            check(out == expected[v], 'Delivered Python program differs from example')
        else:
            pe = int.from_bytes(out[60:64], 'little')
            check(out[:2] == b'MZ' and out[pe:pe+6] == b'PE\0\0d\x86', 'Expected x64 Tauri executable')
    print('PASS portable application, base plus three signed releases, all blocks and reissued v2')


def receipt(data, dist, first=False):
    check(data['platform'] == 'win32' and data['arch'] == 'x64', 'Report target')
    key = load_pem_public_key(data['publicKey'].encode())
    check(set(data['bundles']) == set('2345678'), 'Release count')
    expected = origins()
    files = {}
    for p in [dist / CORE, dist / NATIVE, HERE / 'example/weave.cjs']:
        check(sha(p.read_bytes()) == data['artifacts'][p.name], 'Stale artifact ' + p.name)
    check([d['version'] for d in data['downloads']] == list(range(2, 9)), 'Transfers')
    for d in data['downloads']:
        v = d['version']
        body = base64.b64decode(data['bundles'][str(v)], validate=True)
        spec = signed(key, body, v)
        files[v] = spec
        if ORIGIN[v] in expected:
            check(spec['sha256'] == sha(expected[ORIGIN[v]]), 'Wrong Python file')
        if v in (2, 3):
            check(data['artifacts'][entry(v)[1]] == spec['sha256'], 'Wrong artifact hash')
        check(files[ORIGIN[v]] == spec, 'Rollback did not restore the exact file')
        size = spec['size']
        payload = body[64:].split(b'\n', 3)[-1]
        check(d['phase'] == 'verified' and not d['offline'] and d['manifestBytes'] == len(payload)
              and d['verifiedBytes'] == d['totalBytes'] == size, 'Transfer integrity')
        network = v in [2, 3, 6]
        check((d['downloadedBytes'], d['reusedBytes'], d['requests']) ==
              ((size, 0, len(spec['blocks'])) if network else (0, size, 0)), 'Wrong transfer accounting')
        statuses = [r['status'] for r in data['http'] if r.get('version') == v and r['method'] == 'GET']
        check(statuses[0] == 200 and 304 in statuses, 'Missing HTTP validation')
    check(data['rejected'] == ['bad signature', 'framework policy', 'damaged block',
                               'python private read + cancel', 'tauri private read + cancel',
                               'broken Python initialization'], 'Missing negative scenarios')
    check(len(data['errors']) == 3, 'Unexpected desktop errors')
    for event, versions in [('queued', list(range(2, 9))), ('selected', list(range(2, 9))),
                            ('activated', [2, 3, 4, 7]), ('quarantined', [5, 6, 8])]:
        check([r['version'] for r in data['releases'] if r['type'] == event] == versions, 'Channel ' + event)
    hosts = data['hosts']
    check([h['version'] for h in hosts] == [1, 2, 3, 4, 5, 6, 7, 8, 7], 'Boots and offline reopening')
    check(len({h['pid'] for h in hosts}) == 9, 'Expected distinct host processes')
    for h in hosts:
        v = h['version']
        check((h['framework'], h['origin']) == (entry(v)[0], ORIGIN[v]), 'Bad host origin')
        if v in [2, 3, 4]:
            check(h['hidden'] == 1, 'Expected one hidden candidate')
    samples, frames = data['samples'], data['windows']
    check([s['tag'] for s in samples] == LABELS and [s['version'] for s in samples] == SERIES, 'Wrong chronology')
    check(len(frames) == len(samples) and len(frames[0]['rect']) == 4, 'Window evidence missing')
    worker = samples[0]['worker']
    check(worker > 0 and worker not in {h['pid'] for h in hosts}, 'Worker PID')
    draft, last, previous = '写给 🍃 远方的信\n从 Python 出发，抵达 Tauri。', 0, 0
    selection = (2, 7)
    for i, (s, win) in enumerate(zip(samples, frames)):
        v = s['version']
        h = hosts[-1] if i >= 12 else hosts[v-1]
        check(s['pid'] == h['pid'] == win['pid'] and s['origin'] == h['origin'] and
              win['version'] == v and s['framework'] == h['framework'], 'Wrong window mapping')
        check(s['active'] and s['focused'] and win['active'] and win['visible'] and not win['minimized']
              and not win['maximized'] and win['hwnd'] > 0, 'Missing focus')
        check(len(win['rect']) == 4 and all(abs(a-b) <= 2 for a, b in zip(win['rect'], frames[0]['rect'])), 'Frame')
        check(s['ms'] > previous and s['worker'] == worker and last <= s['next'] <= 320
              and s['created'] is (i < 2), 'Task continuity')
        if i in (2, 4, 6):
            check(s['next'] > last, 'No task progress')
        previous, last = s['ms'], s['next']
        if s['tag'] == 'prewarm':
            draft += f'\n第 {v} 版预热时继续写 ✍️'
            selection = (4, 12)
        elif s['tag'] == 'trial':
            draft = f'第 {v} 版 🍃 试用中刚写下的草稿\n旧窗口接回 🇨🇳'
            selection = (3, 10)
        elif s['tag'] == 'recovered':
            check(win['hwnd'] == frames[i-2]['hwnd'], 'Original window was not restored')
        check(s['state'] == dict(schema=1, text=draft, start=selection[0], end=selection[1], backward=True),
              'Draft or selection mismatch')
    gap = data['gap']
    check(gap['ms'] >= 800 and gap['before']['workerPid'] == gap['after']['workerPid'] == worker and
          gap['before']['state'] == gap['after']['state'] == 'running' and
          samples[11]['next'] <= gap['before']['seq'] < gap['after']['seq'] <= samples[12]['next'], 'Detached job')
    check(samples[-1]['phase'] == 'completed' and last == 320 and data['result'] == dict(columns=320, sha256=PANORAMA),
          'Wrong final drawing')
    phases = data['phases']
    for phase, versions in [('observing', [2, 3, 4, 5, 7, 8]), ('recovering', [5, 8]), ('closed', [7])]:
        check([p['version'] for p in phases if p['phase'] == phase] == versions, phase)
    times = []
    for prev, p in zip(phases, phases[1:]):
        check(p['ms'] >= prev['ms'], 'Clock')
        if p['phase'] == 'observing':
            check(prev['phase'] == 'switching' and prev['pid'] != p['pid'], 'Switch')
            times.append(p['ms'] - prev['ms'])
    check([s['toolkit'] for s in data['singles']] == ['python', 'tauri'], 'Missing individual frameworks')
    for test in data['singles']:
        old, new = test['windows']
        check([old['version'], new['version']] == [1, 2] and old['pid'] != new['pid'] == test['frame']['pid']
              and test['frame']['visible'] and test['frame']['active'] and test['exit'] == 0, 'CLI start')
        if not first:
            saved = test['minimized']
            check(saved['pid'] == old['pid'] and saved['minimized'] and saved['hwnd'] != test['frame']['hwnd'],
                  'Minimized host did not survive prewarm')
    if not first:
        art = data['panorama']
        check(re.fullmatch('[0-9a]{20480}', art) and sha(art.encode('ascii')) == PANORAMA,
              'Drawn colors differ from task result')
    return times


def negative(data, dist, first=False):
    mutations = [
        ('bundles', '3', 'AAAA'), ('artifacts', CORE, ''), ('publicKey', ''),
        ('hosts', 1, 'hidden', 0), ('hosts', 3, 'origin', 4), ('releases', 2, 'type', 'selected'),
        ('downloads', 2, 'downloadedBytes', 1), ('samples', 4, 'worker', 0), ('samples', 6, 'created', True),
        ('samples', 8, 'state', 'text', 'lost'), ('samples', 11, 'state', 'start', 2),
        ('samples', 13, 'next', 319), ('windows', 0, 'active', False), ('windows', 4, 'rect', 0, 0),
        ('windows', 8, 'hwnd', 1), ('gap', 'after', 'seq', 0), ('result', 'sha256', 'bad'),
        ('singles', 1, 'exit', 1), ('phases', 4, 'phase', 'closed'), ('rejected', []), ('http', []),
    ]
    if not first:
        mutations += [('panorama', '0' * 20480), ('singles', 0, 'minimized', 'minimized', False),
                      ('singles', 1, 'minimized', 'pid', -1)]
    for *keys, value in mutations:
        d = obj = deepcopy(data)
        for key in keys[:-1]:
            obj = obj[key]
        obj[keys[-1]] = value
        try:
            receipt(d, dist, first)
        except (ValueError, InvalidSignature, IndexError):
            continue
        raise ValueError(f'Accepted alteration {keys!r}')
    print('PASS', len(mutations), 'individual alterations rejected')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--report', type=Path, default=HERE / 'evidence.json')
    parser.add_argument('--demo', type=Path)
    parser.add_argument('--negative', action='store_true')
    parser.add_argument('--first', action='store_true', help='Audit the earlier run without the minimize probes')
    args = parser.parse_args()
    if args.demo:
        demo(args.demo)
    else:
        report = json.loads(args.report.read_bytes())
        print('PASS two separate upgrades, 7 signed releases, 14 samples, 2 recoveries, switch ms',
              receipt(report, args.dist, args.first))
        if args.negative:
            negative(report, args.dist, args.first)
