"""A Tk notebook. All task callbacks finish on the UI thread."""
from __future__ import annotations

import itertools
import tkinter as tk

from quietshift_tk import Host, run

INK = ["#80b3ac","#a6c6b0","#f9e1b0","#d65132","#84a19b","#528385","#2e615e","#ed9651","#aac5ae","#74a59c","#203d40"]
PAPER, GREEN = '#faf7ef', '#254c49'


class Notebook:
    def __init__(self, root: tk.Tk, host: Host):
        self.root, self.host = root, host
        self.next = self.epoch = 0
        self.worker = self.created = None
        self.phase = 'waiting'
        self.hold = False
        self.columns = {}
        self.drag = False
        root.title('织笺 · QuietShift')
        scale = root.winfo_fpixels('1i') / 96
        w, h = int(812 * scale), int(572 * scale)
        root.geometry(f'{w}x{h}+{max(0, (root.winfo_screenwidth()-w)//2)}+{max(0, (root.winfo_screenheight()-h)//2)}')
        root.config(bg=PAPER)
        pad = round(scale * 32)
        left = tk.Frame(root, background=PAPER)
        left.pack(fill='both', expand=True, padx=pad)

        def bar(height):
            row = tk.Frame(left, height=int(height * scale), bg=PAPER)
            row.pack(fill='x')
            row.pack_propagate(False)
            return row

        def caption(row, text, side='left', size=10, color=GREEN):
            label = tk.Label(row, text=text, font=('Microsoft YaHei UI', size), bg=PAPER, fg=color)
            label.pack(side=side)
            return label

        header = bar(64)
        caption(header, '织 笺', size=17)
        caption(header, '    ／    ', color='#c66945')
        caption(header, '旅途手记')
        caption(header, f'第 {host.version} 版   ·   Python / Tk', 'right')
        self.board = tk.Canvas(left, bg='#e7e0cc', height=int(146*scale), highlightthickness=0)
        self.board.pack(fill='x')
        self.board.bind('<Configure>', lambda _: self.repaint())
        self.progress = tk.Frame(left, bg='#c96543', height=round(3 * scale))
        self.progress.pack(anchor='w')
        status = bar(42)
        self.stage = caption(status, '正在接回画卷…')
        self.pid = caption(status, '', 'right')
        self.box = box = tk.Text(left, background=PAPER, fg='#213a37', font=('Microsoft YaHei UI', 13),
                                 spacing1=5, spacing3=6, wrap='char', undo=False, exportselection=False,
                                 selectbackground='#f6ca9d', selectforeground=GREEN, borderwidth=0,
                                 highlightthickness=0, width=1, height=1)
        box.pack(fill='both', expand=True, pady=5)
        tk.Frame(left, bg='#dddacf', height=1).pack(fill='x')
        footer = bar(47)
        self.count = caption(footer, '')
        caption(footer, '可继续写字，停笔片刻后自动交接', 'right')
        box.bind('<<Modified>>', self.modified)
        box.bind('<ButtonPress-1>', lambda _: setattr(self, 'drag', True))
        box.bind('<ButtonRelease-1>', self.released)
        box.bind('<KeyRelease>', self.host.changed)

    def modified(self, _event=None):
        if not self.box.edit_modified():
            return
        self.box.edit_modified(False)
        if self.host.active:
            if len(self.box.get('1.0', 'end-1c')) > 40000:
                self.box.delete('1.0+40000c', 'end-1c')
            self.update_count()
            self.host.changed()

    def released(self, _event=None):
        self.drag = False
        self.host.changed()

    def update_count(self):
        self.count.config(text=str(len(self.box.get('1.0', 'end-1c'))) + ' 字')

    def draw(self, x, colors, span):
        board = self.board
        width, height = board.winfo_width(), board.winfo_height()
        if width < 2:
            return
        top = 0
        for color, pixels in itertools.groupby(colors):
            bottom = top + len(list(pixels))
            board.create_rectangle(round(x*width/320), round(top*height/64),
                                   round((x+span)*width/320), round(bottom*height/64),
                                   fill=INK[int(color, 16)], outline='')
            top = bottom

    def repaint(self):
        self.board.delete('all')
        for x, (colors, span) in self.columns.items():
            self.draw(x, colors, span)

    def paint(self, epoch, future):
        if epoch != self.epoch or future.cancelled():
            return
        try:
            data = future.result()
            if 'created' in data:
                self.created = data['created']
            else:
                for event in data['events']:
                    if event['seq'] != self.next + 1:
                        raise ValueError('画卷缺列')
                    self.next += 1
                    cell = event['data']
                    self.columns[cell['x']] = (cell['colors'], cell['span'])
                    self.draw(**cell)
                self.worker = data['task']['workerPid']
                self.phase = data['task']['state']
                self.pid.config(text=f'画师 PID  {self.worker}' if self.worker else '准备中')
                suffix = '    已完成' if self.phase == 'completed' else '    已中断' if data['done'] else ''
                self.stage.config(text=f'落日归帆    {self.next} / 320 列' + suffix)
                self.progress.config(width=round(self.next*self.board.winfo_width()/320))
                if data['done']:
                    return
            delay = 60 if self.next == data['task']['seq'] else 0
            self.root.after(delay, lambda: self.read(epoch))
        except Exception:
            self.stage.config(text='绘图中断')
            raise

    def read(self, epoch):
        if epoch == self.epoch:
            self.host.tasks.read('sunset', self.next, 64).add_done_callback(lambda f: self.paint(epoch, f))

    def set_active(self, enabled):
        self.epoch += 1
        self.box.config(state='normal' if enabled else 'disabled')
        if enabled:
            self.box.focus_set()
            self.update_count()
            epoch = self.epoch
            if self.host.tasks:
                self.host.tasks.submit('sunset', 'panorama', None).add_done_callback(lambda f: self.paint(epoch, f))
            else:
                self.stage.config(text='未连接绘图服务')

    def capture(self):
        text = self.box.get('1.0', 'end-1c')
        sel = self.box.tag_ranges('sel')
        start, end = sel if sel else ('insert', 'insert')
        return dict(schema=1, text=text, start=len(self.box.get('1.0', start)),
                    end=len(self.box.get('1.0', end)), backward=bool(sel and self.box.compare('insert', '==', start)))

    def restore(self, state):
        if state['schema'] != 1 or len(state['text']) > 40000:
            raise ValueError('草稿格式不兼容')
        start, end = state['start'], state['end']
        if not 0 <= start <= end <= len(state['text']):
            raise ValueError('选区越界')
        box = self.box
        box.config(state='normal')
        box.delete('1.0', 'end')
        box.insert('1.0', state['text'])
        a, b = f'1.0+{start}c', f'1.0+{end}c'
        box.tag_add('sel', a, b)
        box.mark_set('insert', a if state['backward'] else b)
        box.see('insert')
        box.edit_modified(False)
        if not self.host.active:
            box.config(state='disabled')
        self.update_count()
        if self.capture() != state:
            raise ValueError('选区恢复失败')

    def health_check(self):
        return self.host.active and self.box.winfo_ismapped()

    def is_busy(self):
        return self.hold or self.drag

    def on_job(self, data):
        if data['op'] == 'edit' and self.host.active:
            self.restore(data['state'])
            self.host.changed()
            return self.capture()
        if data['op'] == 'hold':
            self.hold = data['enabled']
            return True
        if data['op'] == 'get':
            return self.host.tasks.get(data['key'])
        if data['op'] == 'cancel':
            return self.host.tasks.cancel(data['key'])
        if data['op'] == 'inspect':
            return dict(framework='python', state=self.capture(), active=self.host.active,
                        focused=self.root.focus_displayof() == self.box, origin=self.host.origin,
                        next=self.next, worker=self.worker, phase=self.phase, created=self.created,
                        weave=''.join(self.columns[x][0] for x in range(320)) if self.next == 320 else None)
        raise ValueError('Unknown operation')


if __name__ == '__main__':
    run(Notebook)
