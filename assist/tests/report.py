"""Render the verified receipts and private-desktop sample windows for offline reading."""
from html import escape
from pathlib import Path
import argparse
import json
from audit import EVIDENCE, WHEEL, audit
from images import HERE


def render(stats):
    data = json.loads((EVIDENCE/'journey.json').read_bytes())
    labels = ['v1 就绪', 'v2 接手', 'v3 试用', '退回 v2', 'v4 确认']
    remarks = [
        '数据库仍有未结束的写事务。v2 已启动，两个候选窗口保持隐藏。',
        '事务结束，v2 接手。原来选中的第 19 笔和编辑到一半的备注都还在。',
        '观察期内再入账一笔、编辑备忘，收到快照后主动终止 v3。',
        '原来的 v2 进程和两个窗口句柄都恢复了。v3 已提交的账目仍在库中。',
        'v2 内容按 v4 重新签发。之后再新增一笔、删除一笔，断开更新源仍能重开 50 笔。'
    ]
    d1, d2, d3 = stats['switching']
    times = [f"等待采样 {stats['guard']} ms", f'交接 {d1} ms', f'交接 {d2} ms',
             f"恢复 {stats['recovery']} ms", f'交接 {d3} ms']
    tabs, views = [], []
    for i, pos in enumerate([0,1,4,5,6]):
        sample = data['frames'][pos]
        row = sample['row']
        tabs.append(f'<label for="s{i}">{labels[i]}</label>')
        details = [
            ('进程 PID', sample['pid']), ('已入账', str(row['records'])+' 笔'), ('待入账', '¥ '+row['amount']['text']),
            ('窗口句柄', ' / '.join(str(w['hwnd']) for w in sample['live'])),
            ('备忘选区', ' – '.join(row['pad']['selection'])), ('备忘摘要', row['pad']['sha256'][:10]+'…')
        ]
        cells = ''.join(f'<div><dt>{name}</dt><dd>{escape(str(v))}</dd></div>' for name,v in details)
        views.append(f'<article class="p{i}"><header><b>{labels[i]}</b><strong>{times[i]}</strong></header>'
                     f'<p>{remarks[i]}</p><dl>{cells}</dl></article>')
    template = (HERE/'tests/replay.html').read_text('utf8')
    return template.replace('@@tabs@@',''.join(tabs)).replace('@@pages@@',''.join(views)).encode()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, default=HERE.parent/'dist')
    args = parser.parse_args()
    (HERE/'replay.html').write_bytes(render(audit(EVIDENCE, args.out/WHEEL)))
