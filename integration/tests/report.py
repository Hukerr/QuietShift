"""Create a portable, network-free view of the verified large update receipts."""
import argparse
import json
from pathlib import Path

from large_audit import DEFAULT, HERE, KIT, check, decode, manifests, trace


def render(proof, dist):
    key, releases = manifests(proof, dist)
    times = trace(proof, releases)
    stop, cold, warm, damaged, chase, _ = proof['runs']
    panels = []
    for run, version, ms in [(warm, 2, times[1]), (cold, 2, times[0]), (chase, 4, times[2])]:
        _, _, entries = decode(key, proof['bundles'][version - 1], version)
        net = {r['key']: r['bytes'] for r in run['responses']}
        blocks = []
        for name, spec in entries:
            if isinstance(spec, str):
                continue
            offset = 0
            for size, h in spec['blocks']:
                blocks.append([name, offset, size, net.get(h, 0)])
                offset += size
        check(sum(b[3] for b in blocks) == run['blockBytes'], 'unmatched request')
        first = next(i for i, b in enumerate(blocks) if b[3])
        panels.append(dict(blocks=blocks, first=first, network=run['blockBytes'], ms=ms,
                           envelope=run['wireBytes'] - run['blockBytes'], stage=run['stageMs'],
                           old=run['before']['pid'], new=run['after']['pid']))
    data = dict(panels=panels, prefix=stop['saved'], rejected=damaged['responses'][0]['bytes'],
                cold=releases[2]['size'] + releases[2]['total'])
    text = json.dumps(data, ensure_ascii=True, separators=(',', ':')).replace('<', r'\u003c')
    template = (HERE / 'transfer.html').read_text(encoding='utf8')
    check(template.count('[[receipts]]') == 1, 'missing chart data slot')
    return template.replace('[[receipts]]', text).encode('utf8')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('report', type=Path, nargs='?', default=KIT / 'large-evidence.json')
    p.add_argument('--dist', type=Path, default=DEFAULT)
    p.add_argument('--out', type=Path, default=KIT / 'transfer-report.html')
    p.add_argument('--check', action='store_true')
    args = p.parse_args()
    result = render(json.loads(args.report.read_bytes()), args.dist)
    if args.check:
        check(args.out.read_bytes() == result, 'Regenerate transfer-report.html using tests/report.py')
    else:
        args.out.write_bytes(result)
    print('PASS offline receipt map', len(result), 'bytes')
