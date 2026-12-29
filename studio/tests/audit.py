"""Recompute state and resource accounting for recorded Windows tests, independent of Studio."""
from pathlib import Path
import copy
import hashlib
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
INTEGRATION = ROOT / 'integration'


def require(b, label):
    if not b:
        raise ValueError(label)


def sha(data):
    return hashlib.sha256(data if isinstance(data, bytes) else data.encode()).hexdigest()


def metrics(m, cached, changes, fail=False):
    rows = m['recent']
    require(m['lab'] is False and (m['devices'], m['reporting'], m['attempts'], m['skipped']) == (1, 1, 2, 0), 'coverage')
    require((m['success'], m['failed']) == (2 - fail, int(fail)), 'success')
    require(m['reasons'] == ([{'reason': 'health', 'n': 1}] if fail else []), 'health')
    require([r['version'] for r in rows] == [3, 2], 'order')
    require(rows[0]['created'] >= rows[1]['created'] and all(r['duration'] > 0 for r in rows), 'times')
    require(m['downloaded'] == sum(changes), 'downloaded')
    require(m['saved'] == sum(cached[int(fail):]), 'saving')
    series = []
    durations = []
    for i, r in enumerate(reversed(rows)):
        failed = fail and i == 0
        require((r['reused'], r['downloaded'], r['resumed']) == (cached[i], changes[i], 0), 'transfer')
        require(r['result'] == ('failure' if failed else 'success'), 'status')
        require(r['reason'] == ('health' if failed else ''), 'reason')
        if not failed:
            durations.append(r['duration'])
        series.insert(0, dict(version=i + 2, ok=int(not failed), failed=int(failed), skipped=0))
    require(m['series'] == series, 'chart')
    require(m['avgMs'] == int(sum(durations) / len(durations) + 0.5), 'mean')


def verify(data, executable=None):
    e = data['electron']
    uid = sha('studio-test-installed-device')[:32]
    bucket = int(sha('quietshift/rollout/1\ncom.example.leaf\nr' + uid)[:12], 16) % 10000
    require(e['bucket'] == bucket >= 100 and e['initialPercent'] == 1, 'cohort')
    windows = e['editor']
    require([v['version'] for v in windows] == [1, 2, 3], 'sequence')
    for k in ('hwnd', 'pid'):
        require(len({v[k] for v in windows}) == 3, 'Electron ' + k)
    require(all(v['focused'] and v['rect'] == windows[0]['rect'] for v in windows), 'focus')
    text = '# Studio 交接实验\n' + '未保存内容 🌿 甲乙丙丁，后台更新。\n' * 111
    main = INTEGRATION / 'leaf'
    driver = (INTEGRATION / 'tests/driver.js').read_bytes()
    hooks = (INTEGRATION / 'electron/templates/hooks.js').read_bytes().replace(
        b'    capture() {', driver + b'\n    capture() {')
    stable = len(hooks) + sum((main / n).stat().st_size for n in
                              ['main.cjs', 'paper.css', 'vendor/LICENSE', 'vendor/markdown-it.umd.min.js'])
    new = [(main / 'editor.js').stat().st_size + 1 + (INTEGRATION / f'tests/{feature}.js').stat().st_size
           for feature in ['lines', 'bytes']]
    for v, feature in zip(windows[1:], ('lines', 'bytes')):
        text += f"在第 {v['version']} 版等待时录入。"
        require(v['draft'] == sha(text) and v['feature'] == feature, 'draft')
        require((v['start'], v['end'], v['direction']) == (12, 21, 'backward'), 'selection')
        require(abs(v['scroll'] - 193) < 1 and abs(v['preview'] - 142) < 1, 'scroll')
        require(re.fullmatch('[0-9a-f]{64}', v['signed']), 'receipt')
    require(windows[1]['signed'] != windows[2]['signed'], 'release hash')
    cached = [stable, stable + new[1]]
    changes = [new[0], 0]
    require([v['reused'] for v in windows[1:]] == cached and [v['downloaded'] for v in windows[1:]] == changes, 'Electron bytes')
    metrics(e['stats'], cached, changes)
    require([s['kind'] for s in data['native']] == ['python', 'tauri'], 'platforms')
    paper = (ROOT / 'platforms/example/paper.py').read_bytes()
    for s in data['native']:
        tauri = s['kind'] == 'tauri'
        size, expected = len(paper), sha(paper)
        if tauri:
            size = 7582208
            expected = '0235a801ed6a1f23bc09c11aacdb9478045aa849190c307cd073a4dc4742bb73'
            if executable:
                size, expected = executable.stat().st_size, sha(executable.read_bytes())
            waits = s['waits']
            require([(w['version'], w['mode']) for w in waits] == [(2, 'minimize'), (3, 'hide')], 'waits')
            for wait in waits:
                require(wait['pid'] == s['windows'][0]['pid'] and wait['phase'] == 'waiting'
                        and wait['ms'] >= 640, 'background handover')
            require(waits[0]['minimized'] and not waits[1]['visible'], 'native observation')
        require(s['program'] == expected, 'host binary')
        w = s['windows']
        require([x['version'] for x in w] == ([1, 2, 1, 3] if tauri else [1, 2, 3]), 'host versions')
        text = '云端 🍃 桌面交接，未保存的文字'
        for i, win in enumerate(w):
            v = win['version']
            if v in (2, 3):
                text += f' · v{v} 正在等我写完'
            require(win['draft'] == sha(text), 'restored text')
            require(win['visible'] and win['active'] and not win['minimized'] and win['rect'] == w[0]['rect'], 'frame')
            require(win['phase'] == ('observing' if tauri and i == 1 else 'idle'), 'trial')
            require(win['origin'] == (2 if v == 2 else 1), 'reissued origin')
        for k in ('hwnd', 'pid'):
            require(len({w[0][k], w[1][k], w[-1][k]}) == 3 and (not tauri or w[0][k] == w[2][k]), 'native ' + k)
        metrics(s['stats'], [size, size + 7], [7, 0], tauri)


def negative(dataset, executable=None):
    checks = (
        'electron.bucket', 'electron.editor.1.focused', 'electron.editor.2.start', 'electron.editor.2.draft',
        'electron.editor.1.feature', 'electron.editor.2.downloaded', 'electron.stats.saved', 'electron.stats.avgMs',
        'electron.stats.series.0.ok', 'native.0.windows.2.origin', 'native.1.windows.2.pid',
        'native.1.windows.2.hwnd', 'native.1.windows.2.draft', 'native.1.stats.failed', 'native.1.stats.reasons',
        'native.1.stats.recent.1.reason', 'native.0.stats.downloaded', 'native.0.windows.2.active',
        'native.1.waits.0.minimized', 'native.1.waits.1.pid', 'native.1.waits.1.ms', 'native.1.program',
    )
    for key in checks:
        obj = copy.deepcopy(dataset)
        target = obj
        *parts, last = key.split('.')
        for part in parts:
            target = target[int(part) if part.isdigit() else part]
        target[last] = -1 if type(target[last]) is int else False
        try:
            verify(obj, executable)
        except ValueError:
            continue
        raise ValueError('Missed mutation ' + key)
    print('PASS rejected', len(checks), 'modified reports')


if __name__ == '__main__':
    data = json.loads((ROOT / 'studio/evidence.json').read_bytes())
    if len(sys.argv) not in (1, 3, 4):
        sys.exit('audit.py [electron.json native.json [weave.exe]]')
    executable = Path(sys.argv[3]) if len(sys.argv) == 4 else None
    if len(sys.argv) >= 3:
        data = dict(electron=json.loads(Path(sys.argv[1]).read_bytes()), native=json.loads(Path(sys.argv[2]).read_bytes()))
    verify(data, executable)
    print('PASS three hosts, drafts, rollback, focus, independent byte counts and per-version outcomes')
    negative(data, executable)
