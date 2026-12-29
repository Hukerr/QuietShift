"""Build an offline trial viewer after independently checking its source data."""
from pathlib import Path
import argparse
import json
import os
import secrets

from audit import HERE, verify


def compact(data):
    def run(proof):
        return dict(percent=proof['percent'], reports=proof['checkpoints'][-1]['stats'],
                    seats={k: {r['tag']: [r['version'], r['pid'], r['ms'], r['rows'], r['hwnd']]
                               for r in v['snapshots']} for k, v in proof['clients'].items()})
    result = {k: run(data[k]) for k in ['fleet', 'installed']}
    result['browser'] = [data['browser'][tag]['pid'] for tag in ['before','after']]
    result['hosts'] = [dict(kind=c['kind'], pids=[r['pid'] for r in c['windows']], offline=c['offline']['pid'],
                            downloaded=c['stats']['downloaded'], saved=c['stats']['saved'])
                       for c in data['frameworks']]
    return result


def build():
    raw = json.dumps(compact(verify()), separators=(',', ':'))
    page = (HERE/'tests/replay.html').read_text('utf8')
    if page.count('DATA_HERE') != 1 or '<' in raw:
        raise ValueError('Viewer template')
    return page.replace('DATA_HERE', raw).encode()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--verify', action='store_true')
    p.add_argument('--chat', action='store_true')
    opt = p.parse_args()
    output = HERE/'replay.html'
    page = build()
    if opt.verify:
        if output.read_bytes() != page:
            raise ValueError('Stale report')
    else:
        output.write_bytes(page)
    if opt.chat:
        scratch = Path(os.environ['ORCA_CHAT_SCRATCH_DIR']) / ('qs-rc-'+secrets.token_hex(5)+'.html')
        with scratch.open('xb') as f:
            f.write(page)
        print(scratch.name)
    print('PASS', len(page), 'bytes')
