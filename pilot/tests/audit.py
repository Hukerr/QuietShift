"""Independent replay of the public record, without a desktop, Studio, model or Node."""
from base64 import b64decode
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
import json
import re
import sys
from functools import cache
from zipfile import ZipFile

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

PILOT = Path(__file__).resolve().parents[1]


def need(ok, why):
    if not ok:
        raise ValueError(why)


def digest(data):
    return sha256(data.encode() if isinstance(data, str) else data).hexdigest()


@cache
def sources(instrument):
    zipped = PILOT / 'upstream/smart-notepad-0.2.0.zip'
    need(digest(zipped.read_bytes()) == '1e56ca633df3b213abf4a731fd7e33e03f0ddd6b735e4e245aee141c0780fb54', 'Upstream')
    with ZipFile(zipped) as z:
        names = [n for n in z.namelist() if '/src/smart_notepad/' in n and n.endswith('.py')]
        src = {n.split('/src/')[1]: z.read(n) for n in names}
        license_txt = z.read(next(n for n in z.namelist() if n.endswith('/LICENSE')))
    need(len(src) == 13 and sum(len(v.splitlines()) for v in src.values()) == 2233, 'Upstream Python')
    ui = 'smart_notepad/ui.py'
    body = src[ui].splitlines(keepends=True)
    i = next(i for i, ln in enumerate(body) if ln.strip() == b'backup_manager: BackupManager | None = None,')
    body.insert(i + 1, b'        *, root: tk.Tk | None = None,\n')
    body[body.index(b'        self.root = tk.Tk()\n')] = b'        self.root = root if root is not None else tk.Tk()\n'
    src[ui] = b''.join(body)
    need(license_txt == (PILOT/'upstream/LICENSE').read_bytes(), 'Upstream license')
    src['LICENSE'] = license_txt
    for name in ['notes.py', 'panel.py', 'lease.py', 'surface.py']:
        src[name] = (PILOT/'app'/name).read_bytes()
    if instrument:
        src['drive.py'] = (PILOT/'tests/drive.py').read_bytes()
        src['notes.py'] = src['notes.py'].replace(b'    run(Notepad)', b'    from drive import instrument\n    run(instrument(Notepad))')
    return src


def signed(pem, raw, v):
    key = load_pem_public_key(pem)
    need(isinstance(key, Ed25519PublicKey), 'Key type')
    key.verify(raw[:64], raw[64:])
    head = f'quietshift/1\npilot.notebook\n{v}\n'.encode()
    need(raw[64:].startswith(head), 'Release identity')
    return json.loads(raw[64 + len(head):])


def image(manifest, v, instrument, blocks=None):
    origin = 3 if v == 5 else v
    files = sources(instrument).copy()
    files['edition.py'] = (PILOT/f'app/editions/{origin}.py').read_bytes()
    header = dict(format='quietshift/native/1', version=v, origin=origin, framework='python',
                  entry='notes.py', os='win32', arch='x64')
    need({k: val for k, val in manifest.items() if k != 'entries'} == header, 'Manifest header')
    entries = dict(manifest['entries'])
    need(len(entries) == len(manifest['entries']) and entries.keys() == files.keys(), 'Manifest scope')
    for name, content in files.items():
        size, sha = len(content), digest(content)
        need(entries[name] == dict(size=size, sha256=sha, blocks=[[size, sha]]), f'Release {v} file {name}')
        if blocks:
            need((blocks/(sha + '.qsb')).read_bytes() == content, 'Block bytes')
    return sum(map(len, files.values()))


def distribution(home):
    qs = home/'quietshift'
    key = (qs/'release.pem').read_bytes()
    expected = {'base.qsapp.blocks': set(), 'versions/blocks': set()}
    for v in range(1, 6):
        payload = (json.loads((qs/'base.qsapp').read_bytes()) if v == 1 else
                   signed(key, (qs/f'versions/{v}.qsu').read_bytes(), v))
        directory = 'base.qsapp.blocks' if v == 1 else 'versions/blocks'
        image(payload, v, False, qs/directory)
        expected[directory].update(e['sha256'] + '.qsb' for name, e in payload['entries'])
    for directory, files in expected.items():
        need({f.name for f in (qs/directory).iterdir()} == files, 'Extra or missing resource block')
    print('Local images 1–5 matched the adapter and upstream. Releases 2–5 verified.')


@cache
def file_hash():
    h = sha256()
    for i in range(256):
        h.update(bytes([i]) * 262144)
    return h.hexdigest()


def workload(p, sse):
    chat, file = p['work']['chat'], p['work']['file']
    events = [line[5:].strip() for line in sse.splitlines() if line.startswith('data:')]
    need(events.pop() == '[DONE]', 'Stream termination')
    chunks = [json.loads(s)['choices'][0]['delta'].get('content', '') for s in events]
    chunks = [c for c in chunks if c]
    output = ''.join(chunks)
    res = chat['result']
    need(chunks == chat['history'] and res == dict(chunks=len(chunks), chars=len(output), finish='complete',
         engine=res['engine'], sha256=digest(output)), 'SSE bytes vs task')
    prefix = [digest(''.join(chunks[:i])) for i in range(len(chunks)+1)]
    worker = chat['workerPid']
    need(worker > 0 and worker == file['workerPid'] and 0 < res['engine'] != worker, 'Shared worker')
    for k, row in p['work'].items():
        need(re.fullmatch(k + '-[0-9a-f]{32}', row['key']), 'Task key')
    need(file['result'] == dict(bytes=67108864, sha256=file_hash()), 'Download bytes')
    counts = [0] + file['history']
    need(counts[-1] == 67108864 and all(a < b for a, b in zip(counts, counts[1:])), 'Download order')
    previous_time = a = b = 0
    hosts = {row['version']: row['pid'] for row in p['windows']}
    seen = set()
    for ms, v, pid, i, text, j, count in p['frames']:
        need(previous_time <= ms and pid == hosts[v], 'Sample time or host')
        need(a <= i < len(prefix) and b <= j < len(counts), 'Sequence went backwards')
        need(text == prefix[i] and count == counts[j], 'Renderer vs stream')
        seen.add(v)
        previous_time, a, b = ms, i, j
    need(seen == set(range(1, 6)) and (a, b) == (len(chunks), len(counts)-1), 'Renderer coverage')
    for w in p['windows'] + [p['offline']]:
        view = w['scene']['tasks']
        for k, progress in view.items():
            need(progress['key'] == p['work'][k]['key'], 'Replaced task')
        need(0 <= view['chat']['seq'] < len(prefix) and 0 <= view['file']['seq'] < len(counts), 'Task cursors')
        need(view['chat']['text'] == prefix[view['chat']['seq']] and
             view['file']['count'] == counts[view['file']['seq']], 'Window task values')
        if 'name' in w:
            need({t[0] for t in w['tasks']} == {'file', 'chat'}, 'Task pair')
            for k, n, pid, state in w['tasks']:
                need(pid == worker and view[k]['seq'] <= n <= len(p['work'][k]['history']), 'Worker progress')
                if w['name'] == 'trial':
                    need(state == 'running', 'Task finished before switch')
        else:
            need(view['chat']['seq'] == a and view['file']['seq'] == b and
                 all(t['state'] == 'completed' for t in view.values()), 'Offline assistant')
    return worker


def business(p):
    initial = '## 出发 🌤\n\n- [x] 检查车票\n- [ ] 记录潮汐\n\n' + '\n'.join(
        f'{i:02d} · 从旧版带来的第 {i} 条观察' for i in range(1, 78))
    old, note = p['control']
    need(old['deleted_at'] and old['id'] == 1 and old['sha256'] == digest('留在回收站 · 2026'), 'Recycle bin')
    need(note['id'] == 2 and note['title'] == '海边手记' and note['sha256'] == digest(initial) and
         json.loads(note['tags']) == ['quietshift', 'piloto'], 'Original note')
    history = p['windows']
    need(len(history) == 13 and p['released'] == 0, 'Snapshot count or release')
    opening = history[0]
    initial_sizes = p['layout']['before']
    need(len(initial_sizes) == 3 and min(initial_sizes) >= 215 and
         p['layout']['after'] == [252, 355, 451], 'Initial or adjusted pane sizes')
    text = initial + '\n起点 🪴'
    expected = [('origin', 1, text)]
    active = 1
    for v in range(2, 6):
        text += f'\n等候 v{v} · 🧭\n\n'
        expected.extend([('waiting', active, text), ('trial', v, text)])
        if v == 4:
            text += '观察期内尚未保存的字 ✍️'
            expected.append(('recovered', active, text))
        else:
            expected.append(('confirmed', v, text))
            active = v
    previous, hosts = 0, {}
    for (stage, v, body), w in zip(expected, history):
        phase = {'waiting': 'waiting', 'trial': 'observing'}.get(stage, 'idle')
        need(w['ms'] > previous and (w['name'], w['version'], w['phase']) == (stage, v, phase), 'Stage')
        previous = w['ms']
        need(w['denied'] == 32 and w['pid'] == hosts.setdefault(v, w['pid']), 'Exclusive lock or PID')
        for key, kind in [('main', 'note'), ('panel', 'assistant')]:
            hwnd = w[key]
            need(hwnd['pid'] == w['pid'] and hwnd['visible'] and hwnd['kind'] == kind and
                 hwnd['active'] == (key == 'main') and hwnd['rect'] == opening[key]['rect'], 'Native windows')
        db = w['db']
        need(len(db) == 3 and db[0] == dict(old, deleted_at=None) and db[1] == dict(note, sha256=db[1]['sha256'])
             and db[2]['sha256'] == digest('快速输入 🔖') and db[2]['id'] == 3, 'SQLite records')
        scene = w['scene']
        need(scene['panes'] == p['layout']['after'], 'Lost user layout')
        need(scene['text'] == digest(body) and scene['note'] == 2 and scene['version'] == v and
             scene['origin'] == (3 if v == 5 else v), 'Business content')
        need(scene['selection'] == ['41.2', '42.8'] and scene['insert'] == '41.2' and scene['focus'] == 'editor'
             and scene['top'] == '36.0' and scene['writer'] and scene['panel'] and scene['preview']
             and w['prompt'] == '下一条消息 🍃 暂不发送', 'Interaction state')
        if stage == 'confirmed':
            need(db[1]['sha256'] == scene['text'] and not scene['dirty'], 'Committed change')
        elif stage in ('trial', 'waiting'):
            need(scene['dirty'] and db[1]['sha256'] != scene['text'], 'Unsaved change')
    need(len(set(hosts.values())) == 5, 'Real replacement')
    last, recovering, fault = history[6], history[9], p['interrupted']
    for key in ['main', 'panel']:
        need(recovering[key]['hwnd'] == last[key]['hwnd'], 'Recovery HWND')
    need(fault['uncommitted'] and history[8]['ms'] <= fault['ms'] < recovering['ms'] and
         fault['db'] == recovering['db'] and recovering['scene']['dirty'] and
         fault['sha256'] == recovering['scene']['text'] != fault['db'][1]['sha256'], 'Crash recovery')
    cold = p['offline']
    need(cold['integrity'] == 'ok' and cold['scene']['version'] == 5 and cold['scene']['origin'] == 3
         and cold['scene']['text'] == p['backup'] == digest(text) and cold['db'] == history[-1]['db']
         and cold['pid'] not in hosts.values(), 'Cold start and backup')
    return hosts


def desktop(p, hosts):
    phases = p['phases']
    need(all(a[0] <= b[0] for a, b in zip(phases, phases[1:])), 'Clock')
    expected = [(1, 'idle')]
    events, timings = [], []
    old = 1
    for v in range(2, 6):
        expected.extend((old, stage) for stage in ['preparing', 'waiting', 'switching'])
        expected.append((v, 'observing'))
        i = len(expected) - 1
        timings.append(dict(version=v, ms=phases[i][0]-phases[i-1][0]))
        if v == 4:
            expected.append((4, 'recovering'))
            need(phases[i][0] < p['interrupted']['ms'] <= phases[i+1][0], 'Killed outside trial')
        else:
            old = v
        expected.append((old, 'idle'))
        events.extend((v, t) for t in ['queued', 'selected', 'quarantined' if v == 4 else 'activated'])
    expected.append((5, 'closed'))
    need([(v, s) for ms, pid, v, s in phases] == expected and all(
        hosts[v] == pid for ms, pid, v, s in phases), 'Host phases')
    need(timings == p['switches'], 'Switch interval')
    need(events == [(e['v'], e['type']) for e in p['events']], 'Release outcomes')
    owner = p['owner']
    start, end = owner[0], owner[-1]
    need(start['event'] == 'ready' and start['tray'] and start['hotkey'] and
         end['event'] == 'closed' and end['removed'] and end['released'], 'Shell session')
    for e in owner:
        if e['event'] != 'delivered':
            need(e['pid'] == start['pid'] and e.get('hwnd', start['hwnd']) == start['hwnd'], 'Replaced shell owner')
    need([e['version'] for e in owner if e['event'] == 'version' and e['accepted'] and e['silent']]
         == [1, 2, 3, 5], 'Version notifications')
    need(any(e['event'] == 'exercise' and e['conflict'] and e['code'] == 1409 for e in owner), 'Shortcut lock')
    delivered = [e for e in owner if e['event'] == 'delivered']
    clicks = [e for e in owner if e['event'] in ('tray', 'hotkey')]
    need(len(clicks) == 4 and [(e['action'], e['version']) for e in delivered] ==
         [('raise', 1), ('assistant', 1), ('raise', 2), ('raise', 3)], 'Command routing')
    for a, b in zip(clicks, delivered):
        need(a['ms'] <= b['ms'] and a['action'] == b['action'] and b['pid'] == hosts[b['version']], 'Routing')
    for k, v in [(2, 2), (3, 4)]:
        obs = next(i for i, e in enumerate(phases) if e[2:] == [v, 'observing'])
        need(phases[obs][0] <= clicks[k]['ms'] <= phases[obs+1][0] and
             phases[obs + (2 if v == 4 else 1)][0] <= delivered[k]['ms'], 'Trial click')


def replay(p, sse):
    need(len(p['manifests']) == 5, 'Release count')
    totals = {}
    for v, raw in enumerate(p['manifests'], 1):
        m = signed(p['pem'].encode(), b64decode(raw, validate=True), v)
        totals[v] = image(m, v, True)
    stats = p['stats']
    need(not stats['lab'] and stats['devices'] == 1 and stats['attempts'] == 4 and
         stats['success'] == 3 and stats['failed'] == 1 and stats['reasons'] == [dict(reason='health', n=1)],
         'Studio outcomes')
    need([r['version'] for r in stats['recent']] == [5, 4, 3, 2], 'Reported versions')
    for r in stats['recent']:
        v = r['version']
        need(r['result'] == ('failure' if v == 4 else 'success') and
             r['downloaded'] == (0 if v == 5 else (PILOT/f'app/editions/{v}.py').stat().st_size)
             and r['downloaded'] + r['reused'] == totals[v], 'Block reuse')
    need(stats['downloaded'] == sum(r['downloaded'] for r in stats['recent']) and
         stats['saved'] == sum(r['reused'] for r in stats['recent'] if r['result'] == 'success'), 'Counters')
    hosts = business(p)
    desktop(p, hosts)
    need(workload(p, sse) not in hosts.values(), 'Worker reused as editor')


def reject_changes(p, sse):
    paths = [
        'manifests.2', 'pem', 'control.1.tags', 'control.1.sha256', 'frames.7.4', 'frames.10.6',
        'frames.4.3', 'windows.3.panel.rect.1', 'windows.2.main.active', 'windows.8.denied',
        'windows.8.scene.insert', 'windows.5.prompt', 'windows.9.scene.panes.2', 'windows.9.main.hwnd', 'windows.2.tasks.1.3',
        'windows.9.db.0.sha256', 'released', 'backup', 'offline.scene.tasks.chat.seq', 'offline.integrity',
        'owner.0.hotkey', 'owner.0.pid', 'owner.1.accepted', 'owner.5.version', 'phases.4.1',
        'interrupted.sha256', 'interrupted.ms', 'events.8.type', 'switches.2.ms',
        'work.chat.history.5', 'work.file.result.sha256', 'work.file.workerPid', 'stats.recent.0.downloaded'
    ]
    for path in paths + ['sse']:
        altered = deepcopy(p)
        if path != 'sse':
            fields = [int(q) if q.isdigit() else q for q in path.split('.')]
            target = altered
            for item in fields[:-1]:
                target = target[item]
            key = fields[-1]
            old = target[key]
            if path == 'manifests.2':
                target[key] = ('a' if old[0] != 'a' else 'b') + old[1:]
            elif path == 'interrupted.ms':
                target[key] = 0
            elif path == 'pem':
                target[key] = old.replace('BEGIN', 'INVALID')
            else:
                target[key] = (not old) if type(old) is bool else (old + 1 if type(old) is int else old + '?')
        try:
            replay(altered, sse[:-15] if path == 'sse' else sse)
        except (ValueError, InvalidSignature):
            continue
        raise AssertionError('Undetected evidence change ' + path)
    print('Rejected changes', len(paths) + 1)


if __name__ == '__main__':
    if '--app' in sys.argv:
        distribution(Path(sys.argv[sys.argv.index('--app')+1]))
    else:
        folder = Path(sys.argv[1]) if len(sys.argv) > 1 else PILOT/'evidence'
        p = json.loads((folder/'proof.json').read_bytes())
        raw = (folder/'answer.sse' if (folder/'answer.sse').is_file()
               else next((folder/'tasks').glob('*.sse'))).read_text(encoding='utf8')
        replay(p, raw)
        print('Verified frames', len(p['frames']), 'switches', p['switches'])
        reject_changes(p, raw)
