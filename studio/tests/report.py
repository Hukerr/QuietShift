"""Render only verified aggregate data. Do not embed manifests, keys, URLs, or drafts."""
from pathlib import Path
import argparse
import json
from reliability import fleet, load, protection

BASE = Path(__file__).resolve().parents[1]


def render():
    a = load(BASE / 'protection.json')
    b = load(BASE / 'fleet.json')
    protection(a)
    fleet(b)
    cycles = []
    for c in a['cycles']:
        cycles.append(dict(version=c['version'], newDevice=c['newDevice'], elapsed=[
            c[key]-c['outage'] for key in ('outage', 'local', 'online', 'decision', 'finished')],
            cold=c.get('reopened', {}).get('pid'), trace=[
                [win['version'], win['pid']] for win in c['trace']]))
    scale = {os['platform']: [dict(count=r['count'], canary=r['canary'], stable=r['stable'],
                                     rows=r['rows']) for r in os['runs']] for os in b}
    summary = json.dumps(dict(cycles=cycles, scale=scale), ensure_ascii=True, separators=(',', ':'))
    html = (BASE / 'tests/report.html').read_text(encoding='utf8')
    if html.count('/*PROOF*/null') != 1:
        raise ValueError('Expected a single data slot')
    return html.replace('/*PROOF*/null', summary.replace('<', r'\u003c')).encode()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    opt = parser.parse_args()
    data = render()
    dest = BASE / 'report.html'
    if opt.check:
        if dest.read_bytes() != data:
            raise ValueError('Report differs from evidence')
    else:
        dest.write_bytes(data)
    print('PASS report', len(data), 'bytes')
