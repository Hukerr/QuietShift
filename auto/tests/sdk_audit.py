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
BACKGROUND_BASELINES = ('1.0.0-rc.6', '1.0.0-rc.7', '1.0.0', '1.1.0', '1.2.0')


def trial_sdks(baseline):
    prefix, patch = baseline.split('-')[0].rsplit('.', 1)
    return [f'{prefix}.{int(patch)+step}' for step in range(1, 6)]


def need(value, name):
    if not value:
        raise ValueError(name)


def audit(r, baseline='1.0.0-rc.4'):
    # These are the versions used in the captured experiments.
    need(r['bundled'] == baseline, 'baseline')
    first, broken, fixed, deferred, failed_boot = trial_sdks(baseline)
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
    need(stages == [('activated', first), ('rollback', broken), ('activated', fixed),
                    ('activated', deferred), ('activated', failed_boot), ('rollback', failed_boot),
                    ('activated', deferred)], 'SDK sequence')
    witnesses = [n for i, n in enumerate(r['witness']) if not i or n != r['witness'][i-1]]
    need(witnesses == [first, fixed, deferred, failed_boot, deferred], 'real application polls')
    hosts = [e for e in events if 'host' in e]
    need(len(hosts) == 4 and [h['tag'] for h in hosts] == ['v1.0.0']+['v2.0.0']*3
         and [h['host'] for h in hosts[:2]] == [a['pid'], newer['pid']]
         and hosts[-1]['host'] == cold['pid'] != hosts[-2]['host'], 'process history')
    begin, offline = r['newAppAt'], r['offlineAt']
    early = [q for q in calls if q['at'] < begin]
    need(re.fullmatch('[a-f0-9]{64}', r['base']) and
         {q['sha'] for q in early if q['part'] == 'app'} == {r['base']}
         and not any(q['part'] == 'block' for q in early), 'application remained unchanged')
    expected = {200, 304, 503} if baseline in BACKGROUND_BASELINES else {200, 304}
    need({q['status'] for q in early if q['part'] == 'sdk'} == expected
         and sum(q['part'] == 'block' for q in calls) == 16
         and len({q['sha'] for q in calls if q['part'] == 'app'}) == 2
         and max(q['at'] for q in calls) <= offline, 'HTTP sequence')
    need([e['app'] for e in events if 'app' in e] == ['queued', 'selected', 'activated'], 'app sequence')

    def at(**items):
        return next(e['at'] for e in events if items.items() <= e.items())

    need(at(sdk='rollback', version=broken) <= r['fixedAt'] < at(sdk='activated', version=fixed)
         <= begin < hosts[1]['at'] < at(sdk='staged', version=deferred) < at(app='activated')
         < at(sdk='activated', version=deferred) < offline <= hosts[2]['at']
         < at(sdk='rollback', version=failed_boot) < hosts[3]['at'], 'handover order')
    status = r['coldSDK']
    need(status['active'] == status['host'] == deferred and status['blocked'] == failed_boot
         and status['pending'] is None and ['sdk', 'SIGNATURE'] in r['faults'], 'cold rollback')


def trace(file):
    proof = json.loads(file.read_bytes())
    audit(proof)
    failed_boot = trial_sdks(proof['bundled'])[-1]
    tests = [('bundled', ''), ('held.text', ''), ('window.pid', 0), ('handover.hwnd', 123),
             ('newHost.focus', 0), ('restored.visible', False), ('last.active', False),
             ('base', 'a'*64), ('witness', []), ('newAppAt', 0), ('offlineAt', 1),
             ('coldSDK.blocked', None), ('coldSDK.active', failed_boot), ('faults', [])]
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


def validate_clock(receipt):
    dual, network = receipt['dual'], receipt['network']
    audit(dual, '1.0.0-rc.5')
    _, broken, fixed, _, _ = trial_sdks(dual['bundled'])
    timing = dual['timing']
    paused, resumed, cold = (timing[k] for k in ('stoppedPolling', 'resumedPolling', 'cold'))
    need(paused['choice'] == 'off' and not paused['enabled'] and paused['nextCheckAt'] is None
         and not paused['checking'] and paused['intervalMs'] == 0, 'off')
    begin, end = paused['at'], resumed['at']
    need(end-begin >= 550 and resumed['enabled'] and resumed['choice'] == 'default'
         and resumed['lastCheckedAt'] == paused['lastCheckedAt'], 'restart automatic checks')
    during = [c for c in dual['calls'] if begin <= c['at'] < end]
    need(len(during) >= 2 and all(c['part'] == 'sdk' for c in during), 'independent requests')
    need([(e['sdk'], e['version']) for e in dual['events'] if begin <= e['at'] < end
          and e.get('sdk') in {'rollback', 'activated'}] == [('rollback', broken), ('activated', fixed)],
         'SDK change during pause')
    need(cold['choice'] == '5m' and cold['intervalMs'] == 300000 and cold['failures'] == 1
         and 600000 <= cold['nextCheckAt']-cold['lastCheckedAt'] <= 660000, 'persisted choice')
    timers = network['timing']
    retried, offline, restored = (timers[k] for k in ('retry', 'paused', 'healthy'))
    need(all(row['intervalMs'] == 1800000 and row['choice'] == '30m'
             for row in (retried, offline, restored)), 'live edit')
    need(retried['failures'] == 1 and 3600000 <= retried['nextCheckAt']-retried['lastCheckedAt'] <= 3660000
         and offline == {**retried, 'nextCheckAt': None, 'online': False}, 'backoff')
    need(restored['online'] and restored['failures'] == 0 and restored['lastSuccessAt'] > retried['lastCheckedAt']
         and 1800000 <= restored['nextCheckAt']-restored['lastCheckedAt'] <= 1860000, 'backoff reset')
    calls = network['calls']
    need([c['status'] for c in calls[-2:]] == [503, 304] and calls[-1]['kind'] == 'manifest'
         and calls[-1]['size'] == 0 and timers['resumed']-calls[-2]['at'] >= 850
         and 0 <= calls[-1]['at']-timers['resumed'] <= 6000
         and sum(c['at'] >= timers['resumed'] for c in calls) == 1, 'one recovered request')
    need(network['typed'] == network['restored'] and network['cold']['version'] == '2.0'
         and network['before']['pid'] != network['after']['pid'], 'window recovery')


def clock_trace(file):
    receipt = json.loads(file.read_bytes())
    validate_clock(receipt)
    mutations = [('dual.timing.stoppedPolling.enabled', True), ('dual.timing.resumedPolling.at', 0),
                 ('dual.timing.cold.choice', 'default'), ('dual.timing.cold.intervalMs', 1000),
                 ('network.timing.retry.failures', 0), ('network.timing.paused.online', True),
                 ('network.timing.resumed', 0), ('network.timing.healthy.nextCheckAt', 0),
                 ('network.restored.text', 'changed'), ('network.cold.version', '1.0')]
    for key, value in mutations:
        bad = deepcopy(receipt)
        target = bad
        parts = key.split('.')
        for part in parts[:-1]:
            target = target[part]
        target[parts[-1]] = value
        try:
            validate_clock(bad)
        except ValueError:
            continue
        raise ValueError('Accepted altered '+key)
    print('PASS independent interval, dual-feed and reconnection checks and', len(mutations), 'mutations')


def validate_background(r):
    need(r['bundled'] in BACKGROUND_BASELINES, 'background baseline')
    audit(r, r['bundled'])
    _, broken, fixed, _, _ = trial_sdks(r['bundled'])
    clocks = r['timing']
    need(all(not any('sdk' in k.lower() for k in status) for status in clocks.values()), 'public settings')
    paused, resumed = clocks['stoppedPolling'], clocks['resumedPolling']
    need(not paused['enabled'] and paused['choice'] == 'off' and paused['nextCheckAt'] is None
         and resumed['choice'] == 'default' and resumed['enabled']
         and paused['lastCheckedAt'] == resumed['lastCheckedAt'], 'application settings')
    def during_pause(e):
        return paused['at'] <= e['at'] < resumed['at']

    background = r['background']
    need(background['prompts'] == 0 and ['sdk', 'NETWORK'] in r['faults'], 'no SDK prompt')
    requests = [e for e in r['calls'] if e['part'] == 'sdk']
    need([e['status'] for e in requests] == [200, 200, 304, 503, 200, 200, 200, 200],
         'single startup and recovery requests')
    signals = background['recoveries']
    need(len(signals) == 7 and requests[0]['at'] <= r['events'][1]['at'] <= signals[0]['offline'],
         'initial check')
    end = requests[0]['at']
    for signal, request in zip(signals, requests[1:], strict=True):
        need(signal['signals'] == 4 and end <= signal['offline'] <= signal['online']
             <= request['at'] <= signal['finished'], 'one check per reconnect')
        end = signal['finished']
    need(signals[3]['online'] - signals[3]['offline'] >= 1100, 'offline hold')
    need([c for c in r['calls'] if during_pause(c)] == requests[3:6], 'only SDK while paused')
    transitions = [(e['sdk'], e['version']) for e in r['events'] if during_pause(e)
                   and e.get('sdk') in {'activated', 'rollback'}]
    need(transitions == [('rollback', broken), ('activated', fixed)], 'background recovery')


def background_trace(file):
    proof = json.loads(file.read_bytes())
    validate_background(proof)
    failed_boot = trial_sdks(proof['bundled'])[-1]
    mutations = [
        lambda d: d['background'].update(prompts=1),
        lambda d: d['background']['recoveries'][2].update(signals=1),
        lambda d: d['background']['recoveries'][3].update(online=0),
        lambda d: d['background']['recoveries'].pop(),
        lambda d: d['calls'].pop(next(i for i, v in enumerate(d['calls']) if v['status'] == 503)),
        lambda d: d['calls'].insert(0, dict(d['calls'][0], part='sdk')),
        lambda d: d['timing']['cold'].update(sdkInterval='1h'),
        lambda d: d['timing']['stoppedPolling'].update(enabled=True),
        lambda d: d['timing']['resumedPolling'].update(at=0),
        lambda d: d['window'].update(pid=0),
        lambda d: d['held'].update(text='lost'),
        lambda d: d['coldSDK'].update(active=failed_boot),
    ]
    for mutate in mutations:
        bad = deepcopy(proof)
        mutate(bad)
        try:
            validate_background(bad)
        except ValueError:
            continue
        raise ValueError('Accepted altered background trace')
    print('PASS background SDK requests, isolation, fallback and', len(mutations), 'mutations')


def inventory(builder):
    allowed = {'package.json', 'LICENSE', 'common.cjs', 'native.cjs', 'runtime.cjs'}
    for sub in ['sdk', 'diagnostics']:
        allowed.update(p.relative_to(KIT).as_posix() for p in (KIT/sub).rglob('*') if p.is_file())
    need(sorted(allowed) == json.loads((AUTO/'maintainer/runtime-files.json').read_bytes()), 'runtime list')
    result = {name: KIT/name for name in allowed}
    if builder:
        result.update({'start.cjs': KIT/'start.cjs', 'tools/worker.cjs': KIT/'tools/worker.cjs',
                       'components/installer.ps1': KIT/'components/installer.ps1'})
        for sub in ['components', 'bootstrap']:
            for path in (KIT/sub).glob('*.cjs'):
                if path.name != 'build.cjs':
                    result[path.relative_to(KIT).as_posix()] = path
        adapters = {p.relative_to(AUTO/'native').as_posix(): p
                    for folder in [AUTO/'native', AUTO/'native/acl'] for p in folder.iterdir()
                    if p.suffix in ('.go', '.rs')}
        policy = json.loads((KIT/'tools/files.json').read_bytes())
        need(sorted(adapters) == policy['native'] and
             {name: hashlib.sha256(p.read_bytes()).hexdigest() for name, p in adapters.items()}
             == policy['nativeSha256'], 'native baseline')
        result.update({'native/'+name: p for name, p in adapters.items()})
        expected = allowed | set(policy['bridge']+policy['components']) | {
            'tools/worker.cjs', *('native/'+n for n in policy['native'])}
        need(set(result) == expected, 'tools list')
    need(len(result) <= 160, 'file count')
    return result


def runtime(file, builder=False):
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
    identity = b'org.quietshift.tools.v1' if builder else b'org.quietshift.auto.v1'
    need((magic, component, serial) == (b'quietshift/1', identity, str(number).encode()), 'header')
    entries = doc.pop('files')
    fmt = 'quietshift/auto-tools/1' if builder else 'quietshift/auto-runtime/1'
    need(doc == dict(format=fmt, api=1, version=meta['version'], node='24.5.0'), 'metadata')
    allowed = inventory(builder)
    need([name for name, _ in entries] == sorted(allowed), 'exact signed files')
    for name, text in entries:
        data = base64.b64decode(text, validate=True)
        need(data == allowed[name].read_bytes() and not re.search(rb'-----BEGIN (?:[A-Za-z0-9_-]+ )*PRIVATE KEY-----', data), name)
    print('PASS', fmt, meta['version'], len(entries), 'signed files', hashlib.sha256(raw).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--receipt', type=Path, default=AUTO/'evidence/sdk.json')
    parser.add_argument('--signed', type=Path)
    parser.add_argument('--tools', type=Path)
    parser.add_argument('--clock', type=Path, default=AUTO/'evidence/clock.json')
    parser.add_argument('--background', type=Path, default=AUTO/'evidence/sdk-clock.json')
    args = parser.parse_args()
    trace(args.receipt)
    clock_trace(args.clock)
    background_trace(args.background)
    print('PASS source lists', len(inventory(False)), 'runtime,', len(inventory(True)), 'tools')
    if args.signed:
        runtime(args.signed)
    if args.tools:
        runtime(args.tools, builder=True)
