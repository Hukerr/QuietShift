"""Rebuild the 500 MiB input stream in bounded memory and cross-check the HTTPS trace."""
import argparse
import base64
import copy
import hashlib
import json
import tarfile
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

from audit import DEFAULT, KIT, HERE, check

MIB = 1024**2
DELTA = 200 * 1024
OFFSET = 237 * MIB + 357
ID = 'local.leaf-markdown.win32.x64'
ELECTRON = 'quietshift-electron-0.6.0.tgz'


def sha(b):
    return hashlib.sha256(b).hexdigest()


def pieces(edited):
    for i in range(500):
        buf = hashlib.shake_256(f'quietshift/fixture/{i}'.encode()).digest(MIB)
        if edited and i == OFFSET // MIB:
            replacement = hashlib.shake_256(b'quietshift/interior-edit').digest(DELTA)
            pos = OFFSET % MIB
            buf = buf[:pos] + replacement + buf[pos + DELTA:]
        yield buf


def resource(spec, source):
    remaining = iter(source)
    total = hashlib.sha256()
    size = 0
    pending = b''
    for count, digest in spec['blocks']:
        check(0 < count <= MIB, 'resource boundary')
        while len(pending) < count:
            value = next(remaining, None)
            check(value is not None, 'short source')
            pending += value
        block, pending = pending[:count], pending[count:]
        check(sha(block) == digest, 'resource digest')
        size += count
        total.update(block)
    check(not pending and next(remaining, None) is None, 'leftover resource bytes')
    check(size == spec['size'] and total.hexdigest() == spec['sha256'], 'file digest')


def script(kind):
    prefix = (HERE / (kind + '.js')).read_bytes() + b'\nconst table = "'
    table = hashlib.shake_256(kind.encode()).hexdigest(DELTA // 2).encode()
    return (prefix + table)[:DELTA - 3] + b'";\n'


def decode(key, encoded, version):
    raw = base64.b64decode(encoded, validate=True)
    head = f'quietshift/1\n{ID}\n{version}\n'.encode()
    check(raw[64:].startswith(head), 'release header')
    try:
        key.verify(raw[:64], raw[64:])
    except InvalidSignature:
        raise ValueError('invalid Ed25519 signature') from None
    payload = raw[64 + len(head):]
    image = json.loads(payload)
    check(image['version'] == version and image['format'] == 'quietshift/electron/2'
          and (image['main'], image['page']) == ('main.cjs', 'index.html'), 'image metadata')
    return raw, payload, image['entries']


def manifests(proof, dist):
    f = proof['fixture']
    check(f['assetBytes'] == 500 * MIB and f['offset'] == OFFSET and f['codeBytes'] == DELTA, 'input sizes')
    check(set(f['npmPackages']) == {ELECTRON, 'quietshift-0.6.0.tgz'}, 'SDK pair')
    for name, expected in f['npmPackages'].items():
        check(sha((dist / name).read_bytes()) == expected, 'SDK digest')
    with tarfile.open(dist / ELECTRON) as archive:
        hooks = archive.extractfile('package/templates/hooks.js').read()
    hooks = hooks.replace(b'    capture() {', (HERE / 'driver.js').read_bytes() + b'\n    capture() {')
    leaf = KIT / 'leaf'
    pkg = json.loads((leaf / 'package.json').read_bytes())
    files = {k: (leaf / k).read_bytes() for k in pkg['files']}
    html = files.pop('index.html')
    files['quietshift-hooks.js'] = hooks
    key = load_pem_public_key(proof['pem'].encode())
    check(isinstance(key, Ed25519PublicKey) and len(proof['bundles']) == 4, 'four Ed25519 images')
    entries, releases = {}, {}
    for n, encoded in enumerate(proof['bundles'], 1):
        raw, payload, items = decode(key, encoded, n)
        entry = entries[n] = dict(items)
        check(len(items) == len(entry) and set(entry) == {*files, 'index.html', 'feature.js', 'library.bin'},
              'unexpected file list')
        injection = f'<script src="feature.js"></script>\n<script src="./quietshift-hooks.js" data-version="{n}"></script>'
        check(base64.b64decode(entry.pop('index.html'), validate=True) ==
              html.replace(b'</body>', injection.encode() + b'\n</body>'), 'page feature')
        for name, data in files.items():
            resource(entry[name], [data])
        kind = 'lines' if n in [1, 4] else 'bytes'
        resource(entry['feature.js'], [script(kind)])
        check(entry['feature.js']['sha256'] == f['codeHashes'][kind], 'script')
        binary = entry['library.bin']
        check(binary['size'] == 500 * MIB and binary['sha256'] ==
              f['assetOriginal' if n < 3 else 'assetEdited'], 'binary input')
        if n in [1, 3]:
            resource(binary, pieces(n == 3))
        else:
            check(binary == entries[n - 1]['library.bin'], 'unchanged data file')
        objects = [(h, s) for file in entry.values() for s, h in file['blocks']]
        check(len(dict(objects)) == len(objects), 'fixture must have distinct blocks')
        releases[n] = dict(sha=sha(raw), payload=sha(payload), size=len(raw), manifest=len(payload),
                           objects=dict(objects), total=sum(s for h, s in objects))
    check([{k for k in entries[i] if entries[i][k] != entries[i + 1][k]} for i in [1, 2, 3]] ==
          [{'feature.js'}, {'library.bin'}, {'feature.js'}], 'unexpected delta')
    check(releases[1]['total'] == releases[2]['total'] == releases[3]['total'] == releases[4]['total'],
          'different logical sizes')
    return key, releases


def publication(proof, releases):
    calls = proof['calls']
    check([(row['command'], row['version']) for row in calls] ==
          [('publish', 3), ('build', 4), ('sign', 4), ('publish', 4)], 'publisher sequence')
    check(calls[1]['baseSha256'] == releases[1]['payload'] and calls[1]['sha256'] == releases[4]['payload']
          and calls[2]['sha256'] == releases[4]['sha'], 'signed draft')
    seen = set()
    for n, row in enumerate([proof['fixture']['published'], calls[0], calls[3]], 2):
        rel = releases[n]
        objects = rel['objects']
        written = sum(s for k, s in objects.items() if k not in seen)
        check(row['version'] == n and row['appId'] == ID and row['changed'] and
              row['sha256'] == rel['sha'] and row['bytes'] == rel['size'] and
              row['previous'] == (n - 1 if n > 2 else None), 'published manifest')
        check(row['transfer'] == dict(resourceBytes=rel['total'], blocks=len(objects), writtenBytes=written),
              'publisher block reuse')
        seen.update(objects)


def display(run, version, release):
    before, after = run['before'], run['after']
    check(before['focused'] and after['focused'] and before['rect'] == after['rect']
          and before['pid'] != after['pid'] and before['hwnd'] != after['hwnd'], 'native window')
    sel = run['selection']
    check(sel == run['restored'] and (sel['start'], sel['end'], sel['direction']) == (5, 15, 'backward')
          and sel['scroll'] > 170 and sel['preview'] > 90, 'selection')
    draft = '# 继续工作\n' + '更新期间，窗口依旧可以编辑。🍃\n' * 120
    if run['name'] != 'cold-resume':
        check(run['inputDuringDownload'], 'editing during transfer')
        draft += '传输中。'
    draft += '交接前。'
    check(run['beforeText'] == run['afterText'] == sha(draft.encode()), 'draft')
    stats = ('bytes', f'{len(draft.encode())} B') if version == 2 else ('lines', f'{len(draft.splitlines())} 行')
    check((run['feature'], run['stats']) == stats, 'edition')
    phases = run['windows']
    sequence = [row['phase'] for row in phases if row['phase'] not in ['closed', 'idle']]
    check(sequence == ['preparing', 'waiting', 'switching', 'observing'], 'phase order')
    check(all(x['ms'] <= y['ms'] for x, y in zip(phases, phases[1:])), 'phase timing')
    old = [w for w in phases if w['phase'] == 'switching'][0]
    new = [w for w in phases if w['phase'] == 'observing'][0]
    check(new['pid'] == after['pid'] and new['version'] == version and old['pid'] == before['pid'] and
          old['version'] == (2 if version == 4 else 1) and new['ms'] > old['ms'] and
          any(w['phase'] == 'idle' and w['version'] == version and w['pid'] == after['pid'] for w in phases),
          'handover')
    check(run['current'] == release['sha'] and not run.get('errors'), 'confirmed signature')
    events = [(e['type'], e['version']) for e in run['events']]
    check(events == ([('superseded', 3)] if version == 4 else []) +
          [('queued', version), ('selected', version), ('activated', version)], 'selection order')
    check(run['stageMs'] > 0, 'stage time')
    return new['ms'] - old['ms']


def receipt(h, size, start=0):
    return dict(key=h, status=206 if start else 200, offset=start, bytes=size - start)


def trace(proof, releases):
    publication(proof, releases)
    f = proof['fixture']
    runs = proof['runs']
    check([r['name'] for r in runs] == ['terminated', 'cold-resume', 'warm-delta', 'damaged',
                                        'superseded', 'offline'], 'scenario order')
    stop, cold, warm, bad, chase, offline = runs
    r1, r2, r3, r4 = releases.values()
    for run, first, targets in zip(runs[:-1], [200, 304, 200, 200, 304], [[2], [], [2], [3], [4]]):
        seen = run['manifests']
        check(seen[0]['status'] == first and all(m['status'] == 200 or
              m == dict(status=304, bytes=0, sha256=None) for m in seen), 'restart validation')
        check([m for m in seen if m['status'] == 200] ==
              [dict(status=200, bytes=releases[n]['size'], sha256=releases[n]['sha']) for n in targets],
              'manifest responses')
    objects = list(r2['objects'].items())
    sent = stop['responses']
    cut = len(sent) - 1
    check(0 < cut < len(objects) and stop['killed'] > 0 and stop['saved'] == 32769, 'forced exit')
    key, length = objects[cut]
    check(stop['saved'] < length and sent == [receipt(h, s) for h, s in objects[:cut]] +
          [receipt(key, stop['saved'])] and not stop['events'], 'partial prefix')
    check(cold['responses'] == [receipt(key, length, stop['saved'])] +
          [receipt(h, s) for h, s in objects[cut + 1:]], 'Range suffix or duplicate block')
    check(sum(x['bytes'] for x in sent + cold['responses']) == r2['total'], 'cold resource transfer')
    suffix = cold['progress'][-1]
    check(suffix['resumedBytes'] == stop['saved'] and suffix['downloadedBytes'] == cold['blockBytes']
          and suffix['reusedBytes'] == sum(x['bytes'] for x in sent[:-1]), 'resumption counters')
    delta = [receipt(h, s) for h, s in r2['objects'].items() if h not in r1['objects']]
    check(warm['responses'] == delta and warm['blockBytes'] == DELTA and
          warm['progress'][-1]['downloadedBytes'] == DELTA, 'warm delta')
    check(warm['base'] == cold['asset'] == warm['asset'] == f['assetOriginal'], 'original binary')
    edit = [receipt(h, s) for h, s in r3['objects'].items() if h not in r2['objects']]
    check(edit and bad['responses'] == edit[:1] and bad['current'] == r2['sha'] and not bad['events']
          and bad['activePid'] == warm['after']['pid'] and bad['progress'][-1]['phase'] == 'interrupted',
          'damaged block accepted')
    check(chase['before'] == warm['after'] and chase['responses'] == edit and chase['events'][0].get('by') == 4
          and not set(r4['objects']).difference(r1['objects'], r2['objects'], r3['objects'])
          and chase['progress'][-1]['downloadedBytes'] == 0 and chase['blockBytes'] < 4 * MIB,
          'supersession')
    check(not offline['responses'] and not offline['manifests'] and offline['after']['focused']
          and offline['after']['pid'] != chase['after']['pid'] and offline['windows'][0]['version'] == 4
          and offline['windows'][0]['pid'] == offline['after']['pid']
          and chase['asset'] == offline['asset'] == f['assetEdited'], 'offline confirmation')
    times = []
    for run, v in [(cold, 2), (warm, 2), (chase, 4)]:
        rel = releases[v]
        check(run['blockBytes'] == sum(r['bytes'] for r in run['responses']) and
              run['wireBytes'] == run['blockBytes'] + sum(r['bytes'] for r in run['manifests']), 'wire bytes')
        progress = run['progress']
        check([p['phase'] for p in progress] ==
              (['starting', 'interrupted'] if v == 4 else []) + ['starting', 'verified'], 'transfer phases')
        check(sum(p['requests'] for p in progress) == len(run['responses']) and
              sum(p['downloadedBytes'] for p in progress) == run['blockBytes'], 'request counts')
        end = progress[-1]
        check(end['version'] == v and not end['offline'] and not end['localBytes'] and
              end['manifestBytes'] == rel['manifest'] and
              rel['total'] == end['totalBytes'] == end['verifiedBytes'] ==
              end['reusedBytes'] + end['resumedBytes'] + end['downloadedBytes'], 'transfer counters')
        times.append(display(run, v, rel))
    return times


def reject_altered(proof, key, releases):
    blob = bytearray(base64.b64decode(proof['bundles'][1]))
    blob[0] ^= 1
    try:
        decode(key, base64.b64encode(blob), 2)
    except ValueError as e:
        check('invalid Ed25519 signature' in str(e), 'unexpected signature test')
    else:
        raise AssertionError('signature not checked')
    edits = [(0, ['saved'], 0, 'forced exit'),
             (1, ['manifests', 0, 'status'], 200, 'restart validation'),
             (1, ['responses', 0, 'offset'], 0, 'Range suffix'),
             (1, ['responses', 0, 'status'], 200, 'Range suffix'),
             (1, ['responses', 1, 'key'], '', 'Range suffix'),
             (2, ['responses', 0, 'bytes'], 1, 'warm delta'),
             (2, ['wireBytes'], DELTA, 'wire bytes'),
             (2, ['afterText'], '', 'draft'),
             (2, ['inputDuringDownload'], False, 'editing during transfer'),
             (2, ['restored', 'scroll'], 0, 'selection'),
             (2, ['progress', -1, 'reusedBytes'], 1, 'transfer counters'),
             (3, ['current'], '', 'damaged block'),
             (4, ['events', 2, 'version'], 3, 'selection order'),
             (4, ['events', 0, 'by'], 3, 'supersession'),
             (4, ['after', 'focused'], False, 'native window'),
             (5, ['asset'], '', 'offline confirmation')]
    for index, path, value, why in edits:
        modified = copy.deepcopy(proof)
        obj = modified['runs'][index]
        for k in path[:-1]:
            obj = obj[k]
        obj[path[-1]] = value
        try:
            trace(modified, releases)
        except ValueError as e:
            check(why in str(e), f'unexpected failure on {path} ({e})')
        else:
            raise AssertionError(f'undetected change {path}')
    print('PASS', 1 + len(edits), 'alterations rejected')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path, nargs='?', default=KIT / 'large-evidence.json')
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--negative', action='store_true')
    options = parser.parse_args()
    proof = json.loads(options.report.read_bytes())
    key, releases = manifests(proof, options.dist)
    times = trace(proof, releases)
    print('PASS four signed manifests, 500 MiB plus interior edit, complete SHA-256 and block digests')
    print('PASS HTTP 206 at', proof['runs'][0]['saved'], 'incremental transfer',
          proof['runs'][2]['wireBytes'], 'bytes including manifest, native switches', times, 'ms')
    if options.negative:
        reject_altered(proof, key, releases)
