"""Independently correlate the SDK tarballs, the original editor and the Windows test trace."""
import argparse
import base64
import copy
import hashlib
import json
from pathlib import Path
import re
import tarfile

HERE = Path(__file__).resolve().parent
KIT = HERE.parent
DEFAULT = KIT if (KIT / 'quietshift-0.6.0.tgz').is_file() else KIT.parent / 'dist'


def check(ok, what):
    if not ok:
        raise ValueError(what)


def delivery(one, versions, editor, pkg, hooks):
    """Recreate the four actual CLI artifacts from the editor, hooks and detached signatures."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.hazmat.primitives.serialization import load_pem_public_key

    app_id = 'local.leaf-markdown.win32.x64'

    def rebuild(row, driver):
        n = row['version']
        feature = 'lines.js' if n == 3 else 'bytes.js'
        files = {name: (editor / name).read_bytes() for name in pkg['files']}
        files['editor.js'] += b'\n' + (HERE / feature).read_bytes()
        body = f'<script src="./quietshift-hooks.js" data-version="{n}"></script>\n</body>'.encode()
        files['index.html'] = files['index.html'].replace(b'</body>', body)
        method = b'    capture() {'
        files['quietshift-hooks.js'] = hooks.replace(method, (HERE / 'driver.js').read_bytes()
                                                    + b'\n' + method) if driver else hooks
        entries = [[k, base64.b64encode(v).decode()] for k, v in files.items()]
        image = dict(format='quietshift/electron/1', version=n, main=pkg['main'], page='index.html', entries=entries)
        raw = json.dumps(image, separators=(',', ':')).encode()
        check(hashlib.sha256(raw).hexdigest() == row['build'], 'Build from editor resources')
        message = f'quietshift/1\n{app_id}\n{n}\n'.encode() + raw
        key = load_pem_public_key(row['pem'].encode())
        check(isinstance(key, Ed25519PublicKey), 'Ed25519 required')
        signature = base64.b64decode(row['signature'], validate=True)
        try:
            key.verify(signature, message)
        except InvalidSignature:
            raise ValueError('CLI signature') from None
        bundle = signature + message
        check(hashlib.sha256(bundle).hexdigest() == row['sha256'], 'Signed bundle bytes')
        return len(bundle)

    local = one('cli-local')
    check(local['version'] == 2 and local['pid'] != local['from'] and local['cached'] == local['sha256'],
          'Local CLI activation')
    rebuild(local, False)
    history = one('cli-history')
    records = history['releases']
    check(history['live'] == 4 and history['next'] == 5 and [r['version'] for r in records] == [1, 2, 3, 4]
          and all(r['local'] and r['archived'] == (r['version'] > 1) and r['live'] == (r['version'] == 4)
                  for r in records), 'Published history')
    for event in ('publish', 'queued', 'selected', 'edit', 'observing', 'activated', 'confirmed'):
        check(versions('cli-' + event) == [2, 3, 4], 'CLI order ' + event)
    check(versions('cli-switching') == [1, 2, 3], 'CLI switch order')
    statuses = history['statuses']
    check(all(s['method'] == 'GET' and s['status'] in (200, 304) and s['version'] in (2, 3, 4) for s in statuses)
          and [s['version'] for s in statuses] == sorted(s['version'] for s in statuses), 'HTTPS GET order')
    draft = '# 在线发版\n' + '工作没有停止，折页正在更新。🍵\n' * 110
    last = None
    first = one('cli-publish', 2)
    check(first['pem'] != local['pem'] and first['ms'] > local['ms'], 'Independent test publisher')
    for n in (2, 3, 4):
        pub, queued, selected, edit, shown, activated, confirmed = [
            one('cli-' + event, n) for event in ('publish', 'queued', 'selected', 'edit', 'observing',
                                                 'activated', 'confirmed')]
        switching = one('cli-switching', n - 1)
        check(pub['changed'] and pub['appId'] == app_id and pub['pem'] == first['pem']
              and pub['previous'] == (None if n == 2 else n - 1)
              and pub['restoredFrom'] == (2 if n == 4 else None), 'Release lineage')
        size = rebuild(pub, True)
        record = records[n - 1]
        check(size == pub['bytes'] == record['bytes'] and
              pub['sha256'] == pub['signed'] == confirmed['cached'] == record['sha256'], 'Published cache')
        responses = [s['status'] for s in statuses if s['version'] == n]
        check(len(responses) > 1 and responses[0] == 200 and all(x == 304 for x in responses[1:]),
              'Automatic HTTPS revalidation')
        # A client may read the live file while the publishing process exits.
        check(pub['ms'] <= edit['ms'] and queued['ms'] < selected['ms'] < edit['ms'] < switching['ms']
              < shown['ms'] < activated['ms'] <= confirmed['ms'] <= history['ms'], 'CLI timeline')
        check(edit['pid'] == switching['pid'] != edit['hidden'] == shown['pid'] == confirmed['pid']
              and edit['hwnd'] == confirmed['hwnd'] and confirmed['focused'], 'CLI process identity')
        if last:
            check(last['pid'] == edit['pid'] and last['rect'] == confirmed['rect'] and last['ms'] < pub['ms']
                  and last['supervisor'] == confirmed['supervisor'], 'Stable supervisor')
        draft += f'编辑时收到第{n}版。'
        check(edit['sha256'] == confirmed['sha256'] == hashlib.sha256(draft.encode()).hexdigest(),
              'CLI live edits')
        check([edit[k] for k in ('start', 'end', 'direction')] == [9, 18, 'backward']
              and edit['scroll'] > 150 and edit['preview'] > 90
              and all(edit[k] == confirmed[k] for k in ('start', 'end', 'direction', 'scroll', 'preview')),
              'CLI selection or scroll')
        feature, stats = ('lines', f'{len(draft.splitlines())} 行') if n == 3 else ('bytes', f'{len(draft.encode())} B')
        check((confirmed['feature'], confirmed['stats']) == (feature, stats), 'CLI feature')
        last = confirmed


def audit(info, dist=DEFAULT):
    expected = {'quietshift-0.6.0.tgz', 'quietshift-electron-0.6.0.tgz'}
    check(info['standalone'] == 'npm start', 'Missing standalone application check')
    check(set(info['npmPackages']) == expected, 'Two public packages required')
    for name, digest in info['npmPackages'].items():
        check(hashlib.sha256((dist / name).read_bytes()).hexdigest() == digest, 'Wrong package ' + name)
    with tarfile.open(dist / 'quietshift-electron-0.6.0.tgz') as archive:
        hooks = archive.extractfile('package/templates/hooks.js').read()
        lines = 0
        for key in ['start.cjs', 'hooks.js']:
            content = archive.extractfile('package/templates/' + key).read().decode()
            count = len(content.splitlines())
            lines += count
            check(count == info['startLines' if key == 'start.cjs' else 'hookLines'], 'Template size')
            check(not re.search(r'ipcMain|ipcRenderer|child_process|quietshift/desktop/1|stdin|stdout', content),
                  'Protocol code leaked into template')
    check(lines <= 50 and info['changedOriginals'] == 0, 'Integration footprint')
    editor = KIT / 'leaf'
    pkg = json.loads((editor / 'package.json').read_bytes())
    check(set(info['originals']) == {'package.json', *pkg['files']}, 'Original files')
    for name, digest in info['originals'].items():
        content = (editor / name).read_bytes()
        check(hashlib.sha256(content).hexdigest() == digest, 'Edited original ' + name)
        check(b'quietshift' not in content.lower(), 'SDK reference in ordinary application')
    elapsed = info['onboardingMs']
    check(0 < elapsed <= 1800000 and abs(sum(info[k] for k in ['installMs', 'initMs', 'previewMs']) - elapsed) <= 2,
          'Onboarding time')
    trace = info['trace']
    check(all(0 <= x['ms'] <= y['ms'] for x, y in zip(trace, trace[1:])), 'Clock order')

    def versions(event):
        return [e['version'] for e in trace if e['event'] == event]

    def one(event, version=None, after=-1):
        items = [e for e in trace if e['event'] == event and (version is None or e['version'] == version)
                 and e['ms'] > after]
        check(len(items) == 1, f'Expected one {event} v{version} after {after}')
        return items[0]

    check(versions('queued') == list(range(2, 15)), 'Queue')
    check(versions('selected') == [11, 12, 13, 14], 'Unexpected candidate selection')
    check(versions('activated') == [11, 14], 'Unexpected confirmation')
    check(versions('quarantined') == [12, 13], 'Quarantine')
    check('failed' not in [r['event'] for r in trace], 'Fatal failure')
    forged = one('signature-rejected')
    hidden = one('prewarmed')
    check(forged['version'] == 12 and forged['highestVersion'] == 11 and
          one('queued', 11)['ms'] <= forged['ms'] < one('selected', 11)['ms'] < hidden['ms'],
          'Damaged higher release or prewarm ordering')
    held = one('minimized-and-ime-blocked')
    last = one('last-input')
    start = one('switching', 1)
    observation = one('observing', 11)
    adopted = one('activated', 11)
    transfer = one('verified-transfer')
    job = one('old-job-finished')
    check(held['ms'] < last['ms'] < start['ms'] < observation['ms'] < adopted['ms'] <= transfer['ms'] < job['ms'],
          'Input, switching, adoption and old task order')
    check(held['pid'] == last['pid'] == start['pid'] == transfer['from'] == job['pid']
          and job['version'] == 1 and observation['pid'] == transfer['to'] != job['pid'], 'PID continuity')
    visible = [w['pid'] for w in hidden['windows'] if w['visible'] and w['focused']]
    invisible = [w['pid'] for w in hidden['windows'] if not w['visible'] and not w['focused']]
    check(len(hidden['windows']) == 2 and hidden['ms'] < held['ms']
          and visible == [transfer['from']] and invisible == [transfer['to']], 'Native prewarm visibility')
    mode = info['desktop']
    check(mode in ('interactive', 'isolated'), 'Test desktop mode')
    before = next(w for w in hidden['windows'] if w['pid'] == transfer['from'])
    candidate = next(w for w in hidden['windows'] if w['pid'] == transfer['to'])
    after = transfer['window']
    flag = 'foreground' if mode == 'interactive' else 'active'
    check(candidate['hwnd'] == after['hwnd'] and after['focused'] and
          before[flag] and after[flag] and after['pid'] == transfer['to'] and after['visible']
          and before['rect'] == transfer['rect'] == after['rect'] and after['hwnd'] != before['hwnd'],
          'Native focus, position or window identity')
    check(transfer['idleMs'] == start['ms'] - last['ms'] >= 400 and
          transfer['handoverMs'] == observation['ms'] - start['ms'] > 0, 'Transfer timing')
    text = '# 今天的散步\n' + '\n'.join(f'第 {i} 段。茶与 **雨** 🍵，回来的路上。' for i in range(1, 161))

    def sha(tail):
        return hashlib.sha256((text + tail).encode()).hexdigest()

    keys = '继续录入到最后一刻📝'
    check(last['sha256'] == transfer['sha256'] == sha(keys) and last['keys'] == len(keys), 'Draft at commit')
    check(last['edits'] == [sha(keys[:i]) for i in range(1, len(keys) + 1)], 'Missing intermediate text')
    check(transfer['stats'] == str(len((text + keys).encode())) + ' B', 'Updated feature')
    check([last[k] for k in ('start', 'end', 'direction')] == [324, 353, 'backward'] and
          last['scroll'] > 600 and last['preview'] > 400 and
          all(last[k] == transfer[k] for k in ('start', 'end', 'direction', 'scroll', 'preview')),
          'Selection or scroll')
    check(job['result'] == dict(total=len((text + keys).replace('\n', '')), rows=161, edition='第 1 版'),
          'Asynchronous result')
    killed = one('kill-trial')
    restored = one('rollback-verified')
    check(one('observing', 12)['pid'] == killed['pid'] != restored['pid'] == transfer['to'] and
          restored['hwnd'] == after['hwnd'], 'Recovery PID or window')
    check(killed['sha256'] == restored['sha256'] == sha('确认前写入的最后一句。'), 'Recovery draft')
    check(killed['ms'] <= one('recovering', 12)['ms'] <= one('quarantined', 12)['ms'] <= restored['ms'],
          'Recovery ordering')
    check(one('health-rejected')['version'] == 11 and any('health' in x.get('message', '') for x in trace),
          'Business health')
    network = one('https-recovered')
    restart = one('offline-restart')
    check(network['sent'][:3] == ['interrupted', 200, 304] and network['sha256'] == sha('网络中断仍可继续。'),
          'HTTPS or interrupted draft')
    check(network['maximized'] and restart['maximized'] and network['version'] == restart['version'] == 14
          and network['pid'] != restart['pid'] and network['ms'] < restart['ms'], 'Offline reopen')
    check(one('generated-launcher')['version'] == 2, 'Default persistent launcher')
    delivery(one, versions, editor, pkg, hooks)
    print('PASS four independently rebuilt Ed25519 releases, local and HTTPS delivery, edits, v2 -> v3 -> v4')
    print('PASS npm byte identity, original editor, onboarding', elapsed, 'ms,', lines, 'lines,',
          'switch', transfer['handoverMs'], 'ms, old job', job['result']['total'], 'characters,',
          'quarantine, rollback, HTTPS, maximized offline reopen and generated launcher')


def reject_altered(info, dist):
    # A valid report is audited first. Change one observation at a time.
    cases = [
        ('signature-rejected', 'highestVersion', 12, 'Damaged higher release'),
        ('last-input', 'edits', [], 'Missing intermediate text'),
        ('verified-transfer', 'direction', 'forward', 'Selection or scroll'),
        ('verified-transfer', 'preview', -1, 'Selection or scroll'),
        ('verified-transfer', 'stats', '', 'Updated feature'),
        ('old-job-finished', 'pid', 0, 'PID continuity'),
        ('rollback-verified', 'hwnd', 0, 'Recovery PID or window'),
        ('rollback-verified', 'sha256', '', 'Recovery draft'),
        ('https-recovered', 'sent', [200, 304], 'HTTPS or interrupted draft'),
        ('offline-restart', 'maximized', False, 'Offline reopen'),
        ('cli-local', 'cached', '', 'Local CLI activation'),
        ('cli-publish', 'signature', base64.b64encode(bytes(64)).decode(), 'CLI signature'),
        ('cli-publish', 'build', '', 'Build from editor resources'),
        ('cli-publish', 'restoredFrom', 1, 'Release lineage'),
        ('cli-history', 'next', 4, 'Published history'),
        ('cli-history', 'statuses', [], 'Automatic HTTPS revalidation'),
        ('cli-confirmed', 'cached', '', 'Published cache'),
        ('cli-confirmed', 'hwnd', 0, 'CLI process identity'),
        ('cli-edit', 'sha256', '', 'CLI live edits'),
        ('cli-confirmed', 'preview', 0, 'CLI selection or scroll'),
        ('cli-confirmed', 'feature', 'wrong', 'CLI feature'),
    ]
    for event, key, replacement, expected in cases:
        altered = copy.deepcopy(info)
        next(row for row in reversed(altered['trace']) if row['event'] == event)[key] = replacement
        try:
            audit(altered, dist)
        except ValueError as error:
            check(expected in str(error), f'Unexpected failure for {event}.{key}: {error}')
        else:
            raise AssertionError(f'Undetected change to {event}.{key}')
    print('PASS', len(cases), 'altered observations rejected individually')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', nargs='?', type=Path, default=KIT / 'evidence.json')
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--negative', action='store_true', help='also verify detection of altered observations')
    options = parser.parse_args()
    record = json.loads(options.report.read_bytes())
    audit(record, options.dist)
    if options.negative:
        reject_altered(record, options.dist)
