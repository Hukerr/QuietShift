"""Generate a self-contained, sample-only playback from the independently verified observation log."""
import argparse
import json
from pathlib import Path

from workload_audit import DEFAULT, HERE, KIT, TYPES, verify


def render(data, dist):
    _, _, worker = verify(data, dist)
    rows = data['sessions']
    frames = []
    for s in data['samples']:
        row = next(i for i, r in enumerate(rows) if r['window']['pid'] == s['pid'])
        frames.append([s['ms'], row, *[s['jobs'][t]['seq'] for t in TYPES]])
    for i, snap in enumerate(data['gap']):
        frames.append([snap['ms'], -1-i, *[x['seq'] for x in snap['rows']]])
    frames.sort(key=lambda f: f[0])
    points = [max(i for i, f in enumerate(frames) if f[1] == k and f[0] <= rows[k]['ms'])
              for k in range(len(rows))]
    points[4:4] = [next(i for i, f in enumerate(frames) if f[1] == k) for k in [-1, -2]]
    points.append(len(frames) - 1)
    proof = dict(worker=worker, frames=frames, points=points, events=[data['jobs'][t]['events'] for t in TYPES],
                 windows=[[r['version'], r['window']['pid'], r['supervisor']] for r in rows])
    template = (HERE / 'workload.html').read_text(encoding='utf8')
    if template.count('[[proof]]') != 1:
        raise ValueError('Missing data slot')
    payload = json.dumps(proof, separators=(',', ':')).replace('<', r'\u003c')
    return template.replace('[[proof]]', payload).encode('utf8')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('report', nargs='?', type=Path, default=KIT / 'workload-evidence.json')
    p.add_argument('--out', type=Path, default=KIT / 'workload-report.html')
    p.add_argument('--dist', type=Path, default=DEFAULT)
    p.add_argument('--check', action='store_true')
    args = p.parse_args()
    result = render(json.loads(args.report.read_bytes()), args.dist)
    if args.check:
        if result != args.out.read_bytes():
            raise ValueError('Rebuild workload-report.html with workload_report.py')
    else:
        args.out.write_bytes(result)
    print('PASS offline task viewer', len(result), 'bytes')
