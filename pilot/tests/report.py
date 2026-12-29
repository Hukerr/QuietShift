"""Build an offline timeline from the verified record, keeping secrets and paths out."""
from pathlib import Path
import json
import sys

from audit import PILOT, replay


def render():
    p = json.loads((PILOT/'evidence/proof.json').read_bytes())
    replay(p, (PILOT/'evidence/answer.sse').read_text('utf8'))
    interrupted = p['interrupted']['ms']
    ready = next(t for t, _, _, phase in p['phases'] if phase == 'idle' and t > interrupted)
    windows = [dict(ms=w['ms'], version=w['version'], pid=w['pid'], stage=w['name'],
                    chars=w['scene']['caption'], dirty=w['scene']['dirty'], chat=w['scene']['tasks']['chat']['seq'],
                    size=w['scene']['tasks']['file']['count']) for w in p['windows']]
    data = dict(worker=p['work']['chat']['workerPid'], chunks=p['work']['chat']['result']['chunks'],
                frames=[[t, v, pid, seq, size] for t, v, pid, seq, _, _, size in p['frames']],
                windows=windows, fail=interrupted, ready=ready, timings=[s['ms'] for s in p['switches']])
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    return (Path(__file__).with_name('replay.html').read_text(encoding='utf8')
            .replace('__DATA__', raw).encode('utf8'))


if __name__ == '__main__':
    dest = PILOT/'replay.html'
    page = render()
    if '--verify' in sys.argv:
        if dest.read_bytes() != page:
            raise ValueError('Regenerate replay.html')
    else:
        dest.write_bytes(page)
    print(dest.name, len(page))
