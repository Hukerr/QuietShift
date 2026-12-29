"""Optional Chinese presentation for the unmodified Expense Tracker. No handover protocol here."""
from datetime import date
from pathlib import Path
import tkinter as tk
from tkinter import ttk

from edition import summary, LABEL, TINT
from expense_tracker.models import format_cents

PAPER, WHITE, INK, DIM = '#f4f6f2', '#ffffff', '#193733', '#58716a'
SAND = '#fff6de'
FONT, NUMBER = 'Microsoft YaHei UI', 'Segoe UI'
CATS = ['餐饮', '交通', '账单', '购物', '健康', '其他']
ITEMS = ['青菜和鸡蛋', '下班地铁', '本月水费', '一袋咖啡豆', '泳池次卡', '给家里的花']


class Ledger:
    def __init__(self, root, version, origin, folder):
        self.root, self.folder = root, Path(folder)
        self.version = version
        self.writable = False
        self.memo = self.folder/'备忘.txt'
        root.title('简账 · QuietShift v' + str(version))
        self.size = u = max(1, min(1.7, root.winfo_fpixels('1i') / 96, root.winfo_screenwidth()/1180))
        w, h = int(786*u), min(int(563*u), root.winfo_screenheight()-108)
        x = max(10, (root.winfo_screenwidth()-int(1120*u))//2)
        y = max(32, (root.winfo_screenheight()-h)//2-25)
        root.geometry(f'{w}x{h}+{x}+{y}')
        root.minsize(min(w, int(705*u)), min(h, int(435*u)))
        root.configure(bg=PAPER)
        style = ttk.Style(root)
        style.theme_use('clam')
        style.configure('.', background=PAPER, foreground=INK, font=(FONT, -int(13*u)),
                        bordercolor='#cfdcd6', lightcolor=PAPER, darkcolor=PAPER)
        style.configure('TButton', background=WHITE, padding=(int(12*u), int(5*u)), focuscolor=PAPER)
        style.map('TButton', background=[('active', '#e2ebe3')])
        for kind in ('TEntry', 'TCombobox'):
            style.configure(kind, padding=int(5*u), fieldbackground=WHITE)
        style.map('TCombobox', fieldbackground=[('readonly', WHITE)])
        style.configure('Accent.TButton', background=TINT, foreground=WHITE, bordercolor=TINT,
                        padding=(int(22*u), int(6*u)), font=(FONT, -int(14*u), 'bold'))
        style.map('Accent.TButton', background=[('active', '#274d45')])
        style.configure('Treeview', background=WHITE, fieldbackground=WHITE, rowheight=int(34*u),
                        borderwidth=0, font=(FONT, -int(14*u)))
        style.configure('Treeview.Heading', background='#e4ece6', padding=int(7*u),
                        relief='flat', font=(FONT, -int(13*u), 'bold'))
        style.map('Treeview', background=[('selected', TINT)], foreground=[('selected', WHITE)])

        form, bar, table, status = root.winfo_children()
        form.configure(text='', borderwidth=0, padding=(int(10*u), 0, int(10*u), int(9*u)))
        text = {'Date': '日期', 'Amount': '金额（元）', 'Category': '类别', 'Note': '备注', 'Add': '记一笔',
                'Filter:': '查看', 'Export CSV…': '导出 CSV', 'Delete selected': '删除所选'}
        for control in form.winfo_children() + bar.winfo_children():
            if isinstance(control, (ttk.Label, ttk.Button)):
                old = control.cget('text')
                control.configure(text=text[old])
                if old == 'Add':
                    control.configure(style='Accent.TButton')
            elif isinstance(control, ttk.Entry):
                control.configure(font=(FONT, -int(14*u)))
                if isinstance(control, ttk.Combobox):
                    values = CATS if control.master == form else ['全部类别', *CATS]
                    control.configure(values=values, width=10)
        root.category_var.set(CATS[0])
        root.filter_var.set('全部类别')
        root._active_filter = lambda: None if root.filter_var.get() == '全部类别' else root.filter_var.get()
        status.pack_configure(before=table, padx=int(9*u), pady=(0, int(6*u)))
        status.configure(foreground=DIM)
        table.pack_configure(padx=int(5*u))
        labels = ['日期', '类别', '金额 / 元', '备注']
        for name, size, label in zip(root.tree['columns'], [135, 105, 122, 250], labels):
            root.tree.heading(name, text=label, anchor='w')
            root.tree.column(name, width=int(size*u), anchor='w')
        root.tree.tag_configure('alternate', background='#f6faf7')
        header = tk.Frame(root, bg=INK)
        header.pack(before=form, side='top', fill='x')
        self.label(header, '简账', 22, True, INK, WHITE).pack(side='left', padx=int(22*u), pady=int(11*u))
        self.label(header, f'账本   /   {LABEL}', 13, False, INK, '#d7e7de').pack(side='left')
        suffix = f'    已回到 v{origin} 功能' if origin != version else ''
        self.label(header, f'QuietShift   ·   v{version}' + suffix, 12, False, INK, '#dfefbd').pack(
            side='right', padx=int(20*u))
        self.summary = self.label(root, '', 17, True, PAPER, TINT)
        self.summary.pack(before=form, anchor='w', padx=int(20*u), pady=(int(15*u), 0))

        self.panel = panel = tk.Toplevel(root, name='memo')
        panel.title('票据备忘 · 简账')
        panel.geometry(f'{int(301*u)}x{int(356*u)}+{x+w+int(25*u)}+{y}')
        panel.minsize(int(235*u), int(230*u))
        panel.configure(background=SAND)
        panel.protocol('WM_DELETE_WINDOW', panel.withdraw)
        self.label(panel, '票据备忘', 18, True, SAND, '#664b23').pack(anchor='w', padx=int(16*u), pady=(int(16*u), 0))
        self.hint = self.label(panel, '随手写下未入账的花费', 12, False, SAND, '#836e49')
        self.hint.pack(anchor='w', padx=int(16*u), pady=(3, int(10*u)))
        self.pad = tk.Text(panel, name='scratch', undo=True, wrap='word', relief='flat',
                           foreground='#423722', background='#fffdf6', padx=int(12*u), pady=int(9*u),
                           font=(FONT, -int(15*u)), spacing3=int(6*u), insertbackground='#654421')
        self.pad.pack(fill='both', expand=True, padx=int(14*u), pady=(0, int(14*u)))
        if self.memo.is_file():
            self.pad.insert('1.0', self.memo.read_text('utf8'))
        self.pad.edit_modified(False)
        self.pad.bind('<<Modified>>', self.save)
        ttk.Button(bar, text='票据备忘', command=self.raise_panel).pack(side='right', padx=7)
        self.base_refresh = root.refresh
        root.refresh = self.refresh
        self.refresh()

    def label(self, parent, text, size, bold, bg, fg):
        return tk.Label(parent, text=text, bg=bg, fg=fg, anchor='w', font=(
            FONT, -int(size*self.size), 'bold' if bold else 'normal'))

    def raise_panel(self):
        self.panel.deiconify()
        self.panel.lift()
        self.pad.focus_set()
        return True

    def active(self, enabled):
        self.writable = enabled

    def save(self, _):
        if self.pad.edit_modified():
            self.pad.edit_modified(False)
            if self.writable:
                try:
                    part = self.memo.with_suffix('.part')
                    part.write_text(self.pad.get('1.0', 'end-1c'), encoding='utf8', newline='\n')
                    part.replace(self.memo)
                    self.hint.configure(text='已保存在本机')
                except OSError:
                    self.hint.configure(text='未写入，请在关闭前复制保存')

    def refresh(self):
        root = self.root
        self.base_refresh()
        items = root.repo.fetch(root._active_filter())
        for i, item in enumerate(items):
            if i % 2:
                root.tree.item(str(item.id), tags=('alternate',))
        total = format_cents(sum(e.amount_cents for e in items))
        self.summary.configure(text=summary(items))
        chosen = root._active_filter() or '全部类别'
        root.status_var.set(f'{chosen}    ·    {len(items)} 笔    ·    合计  ¥ {total}')

    def sample(self):
        if not self.writable or self.root.repo.fetch() or self.memo.exists():
            raise ValueError('Use a fresh demonstration profile')
        for i in range(48):
            self.root.repo.add(date(2026, 12, 1 + i//2), 500 + i*109, CATS[i%6], ITEMS[i%6])
        self.root.refresh()
        self.root.date_var.set('2026-12-25')
        self.root.amount_var.set('23.60')
        self.root.note_var.set('下午茶，还没入账')
        self.pad.insert('1.0', '待核对的票据\n\n咖啡和三明治    23.60\n停车费    8.00\n\n可以继续输入。\n等你暂停时，账本会自动升级。')
        self.raise_panel()
        self.pad.mark_set('insert', 'end-1c')
        return True
