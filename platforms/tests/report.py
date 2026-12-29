"""Render the two verified runs without any external scripts or network dependencies."""
import argparse
import json
from pathlib import Path

from audit import HERE, DEFAULT, receipt


def build(dist=DEFAULT):
    data = []
    for first, filename in [(True, 'first-run.json'), (False, 'evidence.json')]:
        raw = json.loads((HERE / filename).read_bytes())
        switches = receipt(raw, dist, first)
        data.append(dict(samples=raw['samples'], gap=raw['gap'],
                         durations=dict(zip([2, 3, 4, 5, 7, 8], switches, strict=True))))
    payload = json.dumps(dict(runs=data, colors=raw['panorama']), ensure_ascii=False, separators=(',', ':'))
    template = (Path(__file__).with_name('replay.html')).read_text(encoding='utf8')
    if template.count('/*VERIFIED*/') != 1:
        raise ValueError('Unexpected template')
    return template.replace('/*VERIFIED*/', payload.replace('<', '\\u003c').replace('>', '\\u003e')).encode()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dist', type=Path, default=DEFAULT)
    parser.add_argument('--check', action='store_true')
    opts = parser.parse_args()
    dest = HERE / 'replay.html'
    body = build(opts.dist)
    if opts.check:
        if body != dest.read_bytes():
            raise ValueError('Stale replay')
    else:
        dest.write_bytes(body)
    print('PASS two verified runs in', dest, len(body), 'bytes')
