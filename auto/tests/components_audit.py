"""Verify the fixture signatures, transfer arithmetic, HWND trace and rollback without loading the SDK."""
import argparse
from base64 import b64decode
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

DEFAULT = Path(__file__).resolve().parents[1]/'evidence/components.json'
HOSTS = ('a6dd6793774a0c9699d10ddf7919e9cf0c4fb71fa19de061cedbf108794a1501',
         '83babfff5a3a824ec20a2b00561fc9bf40ad1707018bd3a56f83cfebb762e758')


def check(ok, what):
    if not ok:
        raise ValueError(what)


def image(key, encoded, generation):
    raw = b64decode(encoded, validate=True)
    key.verify(raw[:64], raw[64:])
    magic, app, counter, body = raw[64:].split(b'\n', 3)
    version = generation * 10**12 + 1
    tag = f'v{generation}.0.0'
    check((magic, app, int(counter)) == (b'quietshift/1', b'test.sdk', version), 'identity')
    doc = json.loads(body)
    obj = doc['image']
    check(doc['format'] == 'quietshift/components/1' and doc['launch'] == 'launcher'
          and doc['authorization'] is None, 'launch')
    check([(c['id'], c['role'], c['scope'], c['version'], c['requires'], c['files']) for c in doc['components']] == [
        ('desktop', 'app', 'user', tag, {'entry': tag}, ['app.exe']),
        ('entry', 'launcher', 'user', tag, {}, ['launcher.exe']),
        ('asset', 'resource', 'user', 'v1.0.0', {}, ['data.txt'])
    ], 'components')
    check(obj['format'] == 'quietshift/native/1' and obj['version'] == obj['origin'] == version
          and (obj['os'], obj['arch'], obj['entry']) == ('win32', 'x64', 'app.exe'), 'platform')
    check([n for n, _ in obj['entries']] == ['app.exe', 'launcher.exe', 'data.txt'], 'entries')
    desktop, launcher, asset = [v for _, v in obj['entries']]
    check(desktop == launcher and desktop['sha256'] == HOSTS[generation-1]
          and desktop['size'] == 7600128, 'demo PE')
    check(asset['sha256'] == sha256(b'unchanged release content').hexdigest(), 'asset')
    blocks = {}
    for _, file in obj['entries']:
        check(sum(n for n, _ in file['blocks']) == file['size'], 'sum')
        for n, h in file['blocks']:
            check(0 < n <= 1048576 and len(h) == 64 and blocks.setdefault(h, n) == n, 'block')
    return blocks, sum(f['size'] for _, f in obj['entries']), len(json.dumps(obj, separators=(',', ':')))


def audit(proof):
    key = load_pem_public_key(proof['key'].encode())
    check(isinstance(key, Ed25519PublicKey), 'key')
    old, _, _ = image(key, proof['seed'], 1)
    new, total, manifest = image(key, proof['next'], 2)
    missing = [size for name, size in new.items() if name not in old]
    timed = proof['automatic']
    a, b = timed['before'], timed['after']
    check(timed['intervalMs'] == 1000 and 0 < timed['beforePublish'] < timed['polls']
          and timed['decisions'] == ['selected', 'activated'] and timed['version'] == 'v2.0.0', 'automatic polling')
    check(a['pid'] != b['pid'] and a['hwnd'] != b['hwnd'] and a['rect'] == b['rect']
          and all(w['active'] and w['visible'] and w['focus'] for w in (a, b))
          and b['image'] == 'launcher.exe', 'automatic handover')
    check(timed['state'] == timed['restored'] and timed['state']['text'].endswith('定时检查。')
          and timed['state']['end'] == timed['state']['start'] == len(timed['state']['text']), 'automatic draft')
    # The original RC7 receipt predates the explicit bundled version.
    expected_sdk = {'1.0.0-rc.7': '1.0.1', '1.0.0': '1.0.1', '1.1.0': '1.1.1', '1.2.0': '1.2.1'}[proof.get('bundled', '1.0.0-rc.7')]
    check([r['crash'] for r in proof['runs']] == [True, False], 'both outcomes')
    for r in proof['runs']:
        a, b, after, cold = [r[k] for k in ('before', 'trial', 'after', 'cold')]
        failed = r['crash']
        check(len({w['pid'] for w in [a, b, cold]}) == 3 and a['hwnd'] != b['hwnd'], 'real switch')
        check(all(w['active'] and w['focus'] and w['visible'] and not w['minimized']
                  for w in (a, b, after, cold)), 'native focus')
        check(b['image'] == cold['image'] == 'launcher.exe', 'image name')
        chosen = a if failed else b
        check(after['pid'] == chosen['pid'] and after['hwnd'] == chosen['hwnd'] and
              a['rect'] == b['rect'] == after['rect'], 'same window')
        check(r['tag'] == ('v1.0.0' if failed else 'v2.0.0') and r['activeSDK'] == expected_sdk, 'offline restart')
        check(r['transactions'] == (['backup', 'restore:recovering'] if failed else ['backup'])
              and r['diagnostic'] == ('restored' if failed else None), 'recovery ordering')
        state = r['retained']
        check(state['start'] == state['end'] == len(state['text']) == 20 and
              state['text'].endswith('版本一起切换。') and
              r['finalText'] == state['text']+('继续。' if failed else ''), 'draft')
        resume = 0 if failed else 32769
        extra = {}
        if proof.get('bundled') == '1.2.0':
            extra = dict(sdk=expected_sdk, resources=dict(bytes=total, distinctBytes=sum(new.values()),
                                                        distinctBlocks=len(new), missingBytes=sum(missing)))
        check(sum(missing) == r['networkBytes'] == 7326210 and r['bytes'] == dict(
            phase='verified', version=2000000000001, offline=False, manifestBytes=manifest, totalBytes=total,
            verifiedBytes=total, reusedBytes=total-sum(missing), resumedBytes=resume, requests=len(missing),
            downloadedBytes=sum(missing)-resume, localBytes=0, **extra), 'HTTPS traffic')
        phases = [(e['phase'], e['pid']) for e in r['events'] if e['phase'] != 'waiting']
        steps = [('idle', a['pid']), ('preparing', a['pid'])] * (1 if failed else 5)
        steps += [('switching', a['pid']), ('observing', b['pid'])]
        if failed:
            steps.append(('recovering', b['pid']))
        steps.extend((stage, w['pid']) for w in (after, cold) for stage in ['idle', 'closed'])
        check(phases == steps, 'transaction order')


def verify(path):
    proof = json.loads(path.read_bytes())
    audit(proof)
    cases = {
        'trial.pid': 0, 'trial.focus': 0, 'trial.image': 'app.exe', 'trial.visible': False,
        'after.rect': [], 'after.hwnd': 0, 'cold.pid': 0, 'cold.image': 'app.exe', 'tag': 'v0.0.0',
        'transactions': [], 'diagnostic': 'wrong', 'finalText': '', 'events': [], 'activeSDK': '',
        'bytes.verifiedBytes': 0, 'bytes.downloadedBytes': 0, 'bytes.resumedBytes': 8, 'networkBytes': 0
    }
    total = 0
    for i in range(2):
        for key, value in cases.items():
            edited = deepcopy(proof)
            dest = edited['runs'][i]
            field, _, sub = key.partition('.')
            (dest[field] if sub else dest)[sub or field] = value
            try:
                audit(edited)
            except ValueError:
                total += 1
                continue
            raise ValueError('Accepted altered '+key)
    for field, value in (('intervalMs', 0), ('beforePublish', 0), ('polls', 1),
                         ('decisions', []), ('restored', {}), ('version', 'v1.0.0')):
        edited = deepcopy(proof)
        edited['automatic'][field] = value
        try:
            audit(edited)
        except ValueError:
            total += 1
            continue
        raise ValueError('Accepted altered automatic '+field)
    for k in ('seed', 'next'):
        edited = deepcopy(proof)
        s = proof[k]
        edited[k] = ('B' if s[0] == 'A' else 'A') + s[1:]
        try:
            audit(edited)
        except InvalidSignature:
            total += 1
            continue
        raise ValueError('Accepted altered signed catalog')
    print('PASS two signed sets, resumed download, automatic polling, real launcher identity, health rollback and', total, 'mutations')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('file', nargs='?', type=Path, default=DEFAULT)
    verify(parser.parse_args().file)
