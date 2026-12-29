"""Read the independently observed HTTP/UI trace and the official signed runtime without executing it."""
import argparse
import base64
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

AUTO = Path(__file__).resolve().parents[1]
KIT = AUTO / 'quietshift-auto'


def need(value, name):
    if not value:
        raise ValueError(name)


def audit(r):
    # Evidence from the RC4 run, not a requirement that future SDKs have these numbers.
    need(r['bundled'] == '1.0.0-rc.4', 'baseline')
    a, b, c, newer, cold = (r[k] for k in ('window', 'handover', 'restored', 'newHost', 'last'))
    need(a == b == c and all(w['visible'] and w['focus'] and w['active'] and not w['minimized']
                             for w in (a, newer, cold)), 'native desktop')
    need(a['rect'] == newer['rect'] and len({a['pid'], newer['pid'], cold['pid']}) == 3 and
         a['hwnd'] != newer['hwnd'], 'window identity')
    state = r['typed']
    need(state == r['held'] == r['upgraded'] and state['text'].endswith('今晚去看星星。')
         and state['end'] == state['start'] == len(state['text']) == 20, 'draft')
    events, calls = r['events'], r['calls']
    for stream in (events, calls):
        need([e['at'] for e in stream] == sorted(e['at'] for e in stream), 'timing')
    stages = [(e['sdk'], e['version']) for e in events if e.get('sdk') in {'activated', 'rollback'}]
    need(stages == [('activated', '1.0.1'), ('rollback', '1.0.2'), ('activated', '1.0.3'),
                    ('activated', '1.0.4'), ('activated', '1.0.5'), ('rollback', '1.0.5'),
                    ('activated', '1.0.4')], 'SDK sequence')
    witnesses = [n for i, n in enumerate(r['witness']) if not i or n != r['witness'][i-1]]
    need(witnesses == ['1.0.1', '1.0.3', '1.0.4', '1.0.5', '1.0.4'], 'real application polls')
    hosts = [e for e in events if 'host' in e]
    need(len(hosts) == 4 and [h['tag'] for h in hosts] == ['v1.0.0']+['v2.0.0']*3
         and [h['host'] for h in hosts[:2]] == [a['pid'], newer['pid']]
         and hosts[-1]['host'] == cold['pid'] != hosts[-2]['host'], 'process history')
    begin, offline = r['newAppAt'], r['offlineAt']
    early = [q for q in calls if q['at'] < begin]
    need(re.fullmatch('[a-f0-9]{64}', r['base']) and
         {q['sha'] for q in early if q['part'] == 'app'} == {r['base']}
         and not any(q['part'] == 'block' for q in early), 'application remained unchanged')
    need({q['status'] for q in early if q['part'] == 'sdk'} == {200, 304}
         and sum(q['part'] == 'block' for q in calls) == 16
         and len({q['sha'] for q in calls if q['part'] == 'app'}) == 2
         and max(q['at'] for q in calls) <= offline, 'HTTP sequence')
    need([e['app'] for e in events if 'app' in e] == ['queued', 'selected', 'activated'], 'app sequence')

    def at(**items):
        return next(e['at'] for e in events if items.items() <= e.items())

    need(at(sdk='rollback', version='1.0.2') <= r['fixedAt'] < at(sdk='activated', version='1.0.3')
         <= begin < hosts[1]['at'] < at(sdk='staged', version='1.0.4') < at(app='activated')
         < at(sdk='activated', version='1.0.4') < offline <= hosts[2]['at']
         < at(sdk='rollback', version='1.0.5') < hosts[3]['at'], 'handover order')
    status = r['coldSDK']
    need(status['active'] == status['host'] == '1.0.4' and status['blocked'] == '1.0.5'
         and status['pending'] is None and ['sdk', 'SIGNATURE'] in r['faults'], 'cold rollback')


def trace(file):
    proof = json.loads(file.read_bytes())
    audit(proof)
    tests = [('bundled', ''), ('held.text', ''), ('window.pid', 0), ('handover.hwnd', 123),
             ('newHost.focus', 0), ('restored.visible', False), ('last.active', False),
             ('base', 'a'*64), ('witness', []), ('newAppAt', 0), ('offlineAt', 1),
             ('coldSDK.blocked', None), ('coldSDK.active', '1.0.5'), ('faults', [])]
    for key, replacement in tests:
        bad = deepcopy(proof)
        head, sep, tail = key.partition('.')
        (bad[head] if sep else bad)[tail if sep else head] = replacement
        try:
            audit(bad)
        except ValueError:
            continue
        raise ValueError('Accepted altered '+key)
    print('PASS independent dual-channel evidence and', len(tests), 'mutations')


def runtime(file):
    trust = json.loads((KIT/'bootstrap/trust.json').read_bytes())
    key = load_pem_public_key(trust['publicKey'].encode())
    need(isinstance(key, Ed25519PublicKey), 'signing algorithm')
    raw = file.read_bytes()
    need(64 < len(raw) <= 4*1024*1024, 'size')
    key.verify(raw[:64], raw[64:])
    magic, component, serial, body = raw[64:].split(b'\n', 3)
    doc = json.loads(body)
    meta = json.loads((KIT/'package.json').read_bytes())
    numbers = re.fullmatch(r'(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?', meta['version'])
    major, minor, patch, rc = map(int, numbers.groups('1000'))
    number = major*10**11 + minor*10**7 + patch*1000 + rc
    need((magic, component, serial) == (b'quietshift/1', b'org.quietshift.auto.v1', str(number).encode()), 'header')
    entries = doc.pop('files')
    need(doc == dict(format='quietshift/auto-runtime/1', api=1, version=meta['version'], node='24.5.0'), 'metadata')
    allowed = {'package.json', 'LICENSE', 'common.cjs', 'native.cjs', 'runtime.cjs'}
    for sub in ['sdk', 'diagnostics']:
        allowed.update(p.relative_to(KIT).as_posix() for p in (KIT/sub).rglob('*') if p.is_file())
    need([name for name, _ in entries] == sorted(allowed), 'exact runtime files')
    for name, text in entries:
        data = base64.b64decode(text, validate=True)
        need(data == (KIT/name).read_bytes() and not re.search(rb'-----BEGIN (?:[A-Za-z0-9_-]+ )*PRIVATE KEY-----', data), name)
    print('PASS official SDK', meta['version'], len(entries), 'runtime files', hashlib.sha256(raw).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--receipt', type=Path, default=AUTO/'evidence/sdk.json')
    parser.add_argument('--signed', type=Path)
    args = parser.parse_args()
    trace(args.receipt)
    if args.signed:
        runtime(args.signed)
