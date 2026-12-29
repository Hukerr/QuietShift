"""Second window. The local answer and transfer live in a separate QuietShift worker."""
import tkinter as tk
from tkinter import ttk
from uuid import uuid4
from time import monotonic

PAPER = '#f6f8f6'
INK = '#1d3834'
JADE = '#137565'
PROMPT = '请用中文写一个关于机器人的童话故事，分成八段，约500字，最后以「晚安。」结尾。'


class Assistant:
    def __init__(self, view):
        self.view = view
        self.host = view.host
        self.window = w = tk.Toplevel(view.root, bg=PAPER)
        w.withdraw()
        w.title('灵感助手 · 拾页')
        w.geometry('394x484+60+100')
        w.minsize(338, 330)
        w.protocol('WM_DELETE_WINDOW', self.toggle)
        self.visible = False
        self.geometry = f'394x484+{min(1310, max(8, w.winfo_screenwidth()-430))}+120'
        self.epoch = 0
        self.rows = {}
        self.frozen_until = 0
        self.pending = set()
        self.message = tk.StringVar(value='本机推理 · 不读取笔记正文')
        self.progress = tk.StringVar(value='本机文件传输 · 64 MiB')
        self.prompt = tk.StringVar()
        top = tk.Frame(w, bg=INK, padx=17, pady=11)
        top.pack(fill='x')
        tk.Label(top, text='灵感助手', font=('Microsoft YaHei UI', 13, 'bold'), fg='white',
                 bg=INK).pack(side='left')
        tk.Label(top, text='QWEN   /   LOCAL', font=('Segoe UI', 9, 'bold'),
                 fg='#97d7b8', bg=INK).pack(side='right')
        f = tk.Frame(w, bg=PAPER, padx=16, pady=10)
        f.pack(expand=True, fill='both')
        tk.Label(f, textvariable=self.message, bg=PAPER, fg=JADE, anchor='w').pack(fill='x', pady=(0, 5))
        self.answer = tk.Text(f, wrap='char', font=('Microsoft YaHei UI', -16), relief='flat',
                              background='white', foreground=INK, padx=10, pady=10, height=4,
                              spacing1=3, state='disabled', exportselection=False)
        self.answer.pack(fill='both', expand=True)
        row = tk.Frame(f, bg=PAPER)
        row.pack(fill='x', pady=10)
        tk.Button(row, text='发送', command=self.ask, bg=JADE, fg='white', padx=8,
                  relief='flat').pack(side='right', padx=(5, 0))
        self.entry = tk.Entry(row, textvariable=self.prompt, relief='solid', bd=1, width=8, exportselection=False)
        self.entry.pack(side='left', expand=True, fill='x', ipady=4)
        self.entry.bind('<Return>', lambda e: self.ask())
        self.prompt.trace_add('write', lambda *_: view.changed())
        tk.Label(f, textvariable=self.progress, bg=PAPER, fg=INK, anchor='w').pack(fill='x')
        self.bar = ttk.Progressbar(f, maximum=64 * 1024 * 1024)
        self.bar.pack(fill='x', pady=(6, 0))
        foot = tk.Frame(f, bg=PAPER)
        foot.pack(fill='x', pady=(8, 0))
        ttk.Button(foot, text='写一个故事', command=self.story).pack(side='left')
        ttk.Button(foot, text='下载样本', command=lambda: self.submit('file', None)).pack(side='right')

    def toggle(self):
        if not self.host.active:
            return
        if self.visible:
            self.geometry = self.window.geometry()
            self.window.withdraw()
            self.visible = False
            self.view.wanted_focus = 'editor'
            self.view.editor.focus_set()
        else:
            self.visible = True
            self.present()
        self.view.changed()

    def present(self):
        if self.visible:
            self.window.geometry(self.geometry)
            self.window.deiconify()
            self.window.lift()

    def story(self):
        self.submit('chat', PROMPT)

    def ask(self):
        question = self.prompt.get().strip()
        if question and len(question) <= 1500:
            self.submit('chat', question)
        else:
            self.message.set('请输入 1 至 1500 个字符')

    def snapshot(self):
        if self.window.winfo_viewable():
            self.geometry = self.window.geometry()
        return dict(open=self.visible, geometry=self.geometry, prompt=self.prompt.get(),
                    cursor=self.entry.index('insert'), tasks={k: r.copy() for k, r in self.rows.items()})

    def restore(self, data):
        self.visible = data['open']
        self.geometry = data['geometry']
        self.prompt.set(data['prompt'])
        self.entry.icursor(data['cursor'])
        self.rows.clear()
        self._render('', replace=True)
        for kind, row in data['tasks'].items():
            self.rows[kind] = row.copy()
            if kind == 'chat':
                self._render(row['text'])
            else:
                self.bar['value'] = row['count']

    def track(self, kind, key):
        self.rows[kind] = dict(key=key, seq=0, state='queued', text='', count=0)
        if kind == 'chat':
            self._render('', replace=True)
        if self.host.active:
            self.poll(kind, self.epoch, self.rows[kind])

    def submit(self, kind, value):
        if not self.host.active or kind in self.pending or self.rows.get(kind, {}).get('state') in (
                'queued', 'running', 'cancelling'):
            return
        key = kind + '-' + uuid4().hex
        self.pending.add(kind)

        def response(future):
            self.pending.discard(kind)
            if not self.host.active or future.cancelled():
                return
            if future.exception():
                self.message.set('提交失败，请稍后重试')
                return
            self.track(kind, key)
            if kind == 'chat' and value == self.prompt.get().strip():
                self.prompt.set('')
            self.view.changed()

        self.host.tasks.submit(key, kind, value).add_done_callback(response)

    def _render(self, text, replace=False):
        self.answer.configure(state='normal')
        if replace:
            self.answer.delete('1.0', 'end')
        self.answer.insert('end', text)
        self.answer.see('end')
        self.answer.configure(state='disabled')

    def seal(self):
        # Keep the displayed prefix stable for the two snapshot comparisons.
        # SQLite ingestion continues. A timeout lets the old view catch up on abort.
        if self.frozen_until <= monotonic():
            self.frozen_until = monotonic() + .55

    def resume_latest(self):
        epoch = self.epoch

        def loaded(future):
            if epoch != self.epoch or not self.host.active or future.cancelled() or future.exception():
                return
            for task in future.result():
                kind = task['type']
                if not task['redacted'] and kind not in self.rows and kind not in self.pending:
                    self.track(kind, task['key'])

        if self.host.tasks:
            self.host.tasks.list(50).add_done_callback(loaded)

    def enable(self, enabled):
        self.frozen_until = 0
        self.epoch += 1
        if not enabled:
            self.window.withdraw()
        else:
            self.present()
            for kind, row in self.rows.items():
                self.poll(kind, self.epoch, row)

    def poll(self, kind, epoch, row):
        def live():
            return self.host.active and epoch == self.epoch and row is self.rows.get(kind)

        def render(future):
            if not live() or future.cancelled():
                return
            if future.exception():
                self.message.set('任务记录暂不可用')
                self.window.after(600, lambda: self.poll(kind, epoch, row))
                return
            if monotonic() < self.frozen_until:
                self.window.after(20, lambda: render(future))
                return
            page = future.result()
            row.update(seq=page['next'], state=page['task']['state'])
            done = page['done']
            if page['events']:
                if kind == 'chat':
                    text = ''.join(event['data'] for event in page['events'])
                    row['text'] += text
                    self._render(text)
                else:
                    row['count'] = page['events'][-1]['data']
            label = '进行中' if not done else ('已完成' if row['state'] == 'completed' else '未完成')
            if kind == 'chat':
                self.message.set(f"本机回答 · {label} · {len(row['text'])} 字")
            else:
                self.bar['value'] = row['count']
                self.progress.set(f"样本下载 · {label} · {row['count'] / 1048576:.1f} / 64 MiB")
            if page['events']:
                self.view.task_progress()
            if not done:
                delay = 1 if page['next'] < page['task']['seq'] else 95
                self.window.after(delay, lambda: self.poll(kind, epoch, row))

        if live():
            self.host.tasks.read(row['key'], row['seq'], 64).add_done_callback(render)
