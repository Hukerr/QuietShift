"""Cross-check the two real installed-client receipts without importing the adapter."""
from base64 import b64decode
from copy import deepcopy
from pathlib import Path
import argparse
import json
from cryptography.exceptions import InvalidSignature
from images import HERE, need, original, adapter, sha, image, signature

EVIDENCE = HERE/'evidence'
WHEEL = 'quietshift_assist-0.9.8-py3-none-any.whl'
NAMES = ('draft', 'confirmed', 'second', 'trial', 'trial-edit', 'recovered', 'reissued')
ITEMS = ['青菜和鸡蛋', '下班地铁', '本月水费', '一袋咖啡豆', '泳池次卡', '给家里的花']
CATS = ['餐饮', '交通', '账单', '购物', '健康', '其他']
CENTS = [1360, 1802, 8527]
SUMMARIES = {1: '支出合计     ¥ 223.12', 2: '餐饮   ¥ 223.12',
             3: '单笔最高   ¥ 50.78    ·    餐饮       /       均值   ¥ 27.89', 4: '餐饮   ¥ 223.12'}


def draft(i):
    return ''.join(f'票据 {i} / {n}  茶 🍵\n' for n in range(1, 97))+'\n'


def rect(r):
    return len(r) == 4 and r[0] < r[2] and r[1] < r[3]


def proof(bare, data, wheel):
    need(bare['wheel'] == wheel and bare['buildMs'] > 0, 'Install')
    report = bare['report']
    need(report['ready'] and all(x['level'] == 'review' for x in report['findings'])
         and {x['code'] for x in report['findings']} == {'SQLITE','LIFETIME','MODAL','IO'}
         and len(report['findings']) == 7, 'Scan result')
    need(report['files'] == {k:sha(v) for k,v in original().items()}, 'Upstream changed')
    need(bare['adapter'] == adapter('bare') and len(bare['adapter'].splitlines()) == 18, 'Generated code')
    need(len((HERE/'ledger/hook.py').read_text('utf8').splitlines()) == 6, 'Integration size')
    image(signature(bare['publicKey'].encode(), b64decode(bare['release'], validate=True), 2), 2, 'bare')
    a, b = bare['windows']
    need(all(w['active'] and w['visible'] and w['title'] == 'Expense Tracker' and rect(w['rect']) for w in (a,b))
         and a['rect'] == b['rect'] and a['pid'] != b['pid'] and bare['records'] == [[2360,'Food']], 'Bare app')
    need(len(data['releases']) == 3 and bare['publicKey'] != data['publicKey'], 'Distinct local builds')
    for v, body in enumerate(data['releases'], 2):
        image(signature(data['publicKey'].encode(), b64decode(body, validate=True), v), v, 'instrument')
    hosts, events, rows, phases = (data[k] for k in ('hosts','events','frames','phases'))
    for sequence in (hosts, events, rows, phases):
        times = [e['at'] for e in sequence]
        need(times == sorted(times) and times[0] >= 0, 'Clock')
    need([(h['version'], h['origin']) for h in hosts] == [(1,1),(2,2),(3,3),(4,2),(4,2)]
         and all(h['framework'] == 'python' for h in hosts), 'Host releases')
    ids = [h['pid'] for h in hosts]
    need(len(set(ids)) == 5 and min(ids) > 0, 'Host PIDs')
    need([(e['version'], e['type']) for e in events] == [
        (v, event) for v in (2,3,4) for event in ('queued','selected','quarantined' if v == 3 else 'activated')
    ], 'Release events')
    marks = [(s['phase'],s['version']) for s in phases]
    required = [('idle',1),('switching',1),('observing',2),('idle',2),('switching',2),('observing',3),
                ('recovering',3),('idle',2),('switching',2),('observing',4),('idle',4),('closed',4),('idle',4),('closed',4)]
    need([x for x in marks if x[0] not in ('waiting','preparing')] == required and ('waiting',1) in marks, 'Lifecycle')
    for i, p in enumerate(phases):
        need(p['pid'] == ids[-1 if i >= len(phases)-2 else p['version']-1], 'Phase owner')
    t = [p['at'] for p in phases if p['phase'] not in ('waiting','preparing')]
    wait = phases[marks.index(('waiting',1))]['at']
    guard = data['guard']
    need(guard['pending']['blocked'] and 1000 <= guard['elapsed'] <= t[1]-wait, 'Transaction guard')
    pending = guard['pending']['windows']
    need({(w['pid'],w['kind'],w['visible']) for w in pending} ==
         {(pid,kind,pid == ids[0]) for kind in ('ledger','memo') for pid in ids[:2]}, 'Hidden candidate')
    need(len(rows) == 7, 'Missing snapshot')
    versions = [1,2,2,3,3,2,4]
    edits = [0,0,1,1,2,2,2]
    geometry = [w['rect'] for w in rows[0]['live']]
    need(all(map(rect,geometry)), 'Window geometry')
    for j,f in enumerate(rows):
        r, i, v = f['row'], edits[j], versions[j]
        need((f['name'],f['index'],f['version'],f['pid']) == (NAMES[j],i,v,ids[v-1]), 'Sample')
        need(f['lock'] and r['owner'] and not r['transactional'] and r['visible'] == 'normal', 'Writer')
        need(r['title'] == f'简账 · QuietShift v{v}' and r['summary'] == SUMMARIES[v], 'Feature')
        need([w['kind'] for w in f['live']] == ['ledger','memo'] and
             [w['rect'] for w in f['live']] == geometry and
             all(w['visible'] and w['hwnd'] > 0 and w['pid'] == ids[v-1] and w['active'] == (w['kind']=='memo')
                 for w in f['live']) and r['active'] == '.memo.scratch', 'Windows or focus')
        need(r['amount']['text'] == f'{CENTS[i]/100:.2f}' and r['note']['text'] == f'换乘地铁 · 🍵 {i}'
             and r['note']['caret'] == 1 and r['note']['selection'] == [1,5] and r['date']=='2026-12-25', 'Form')
        need(r['filtered']=='餐饮' and r['cat']=='交通' and r['rows']==8 and r['records']==48+i
             and r['tree']['selection']==['19'] and r['tree']['focus']=='19', 'Filter or record count')
        pad = r['pad']
        need(pad['caret']=='32.2' and pad['selection']==['32.2','35.2'] and pad['top']!='1.0'
             and pad['sha256']==sha(draft(i)) and pad['length']==len(draft(i)), 'Memo or scroll')
    for x,y in ((0,1),(2,3),(4,5),(5,6)):
        def shared(k):
            return {a:b for a,b in rows[k]['row'].items() if a not in ('summary','title')}
        need(shared(x)==shared(y), 'State changed')
    need(rows[5]['live'] == rows[2]['live'] and rows[1]['live'] == rows[2]['live'], 'Lost original handles')
    need(t[0] <= rows[0]['at'] < t[1] and t[3]<=rows[1]['at']<=rows[2]['at']<t[4]
         and t[5]<=rows[3]['at']<=rows[4]['at']<=data['kill']<=t[6]<t[7]<=rows[5]['at']<t[8]
         and t[10]<=rows[-1]['at']<t[11] and hosts[-1]['at']>=t[11], 'Timing')
    records = [dict(id=i+1, spent_on=f'2026-12-{i//2+1:02}', amount_cents=500+109*i,
                    category=CATS[i%6], note=ITEMS[i%6]) for i in range(48)]
    expected = 'date,category,amount,note\r\n'+''.join(
        f"{r['spent_on']},餐饮,{r['amount_cents']/100:.2f},青菜和鸡蛋\r\n" for r in reversed(records[::6]))
    need(data['csv'] == expected, 'Original CSV export')
    records.pop(18)
    records.extend(dict(id=49+i, spent_on='2026-12-25', amount_cents=n, category='交通',
                        note=f'换乘地铁 · 🍵 {i}') for i,n in enumerate(CENTS))
    need(data['records'] == records, 'Committed rows or removal')
    need(data['unlocked'] and data['cold']==dict(pid=ids[-1],version=4,records=50,sha256=sha(draft(3))), 'Cold open')
    return dict(prepare=bare['buildMs'], switching=[t[i+1]-t[i] for i in (1,4,8)],
                recovery=t[7]-data['kill'], guard=guard['elapsed'])


def audit(folder, wheel):
    docs = [json.loads((folder/name).read_bytes()) for name in ('bare.json','journey.json')]
    digest = sha(wheel.read_bytes())
    stats = proof(*docs, digest)
    edits = [
        ('0.wheel','wrong'), ('0.report.files.expense_tracker/app@py',''), ('0.adapter',''),
        ('0.records',[]), ('0.windows.0.active',False), ('0.release','AAAA'), ('0.buildMs',0),
        ('1.releases.2','AAAA'), ('1.releases.1',docs[1]['releases'][0]), ('1.hosts.3.origin',4),
        ('1.events.5.type','activated'), ('1.phases.2.phase','idle'), ('1.kill',0),
        ('1.frames.4.row.pad.sha256',''), ('1.frames.4.row.pad.top','1.0'),
        ('1.frames.5.row.pad.selection',[]), ('1.frames.4.row.note.caret',7),
        ('1.frames.3.row.amount.text','12.50'), ('1.frames.5.live.0.hwnd',1),
        ('1.frames.6.live.0.rect',[0,0,10,10]), ('1.frames.2.live.1.active',False),
        ('1.frames.5.row.records',49), ('1.frames.6.row.tree.selection',[]),
        ('1.frames.6.lock',False), ('1.frames.2.row.summary',''), ('1.guard.elapsed',0),
        ('1.guard.pending.windows',[]), ('1.cold.version',3), ('1.cold.sha256',''),
        ('1.records.48.amount_cents',190), ('1.csv',''), ('1.unlocked',False)
    ]
    for selector, value in edits:
        changed = deepcopy(docs)
        branch = changed
        keys = [int(k) if k.isdecimal() else k.replace('@','.') for k in selector.split('.')]
        for k in keys[:-1]:
            branch = branch[k]
        branch[keys[-1]] = value
        try:
            proof(*changed, digest)
        except (ValueError, InvalidSignature):
            continue
        raise ValueError('Accepted mutation '+selector)
    print('Verified two installed scenarios, 4 signatures and rejected', len(edits), 'alterations', stats)
    return stats


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reports', type=Path, default=EVIDENCE)
    parser.add_argument('--out', type=Path, default=HERE.parent/'dist')
    args = parser.parse_args()
    audit(args.reports, args.out/WHEEL)
