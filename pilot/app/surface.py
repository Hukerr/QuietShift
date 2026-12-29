"""Optional Chinese surface for the pilot. Keep the original editor and commands."""
from datetime import datetime
import tkinter as tk
from tkinter import ttk


class Surface:
    def _configure_style(self):
        super()._configure_style()
        ui = ('Microsoft YaHei UI', -15)
        self.root.option_add('*Font', ui)
        style = ttk.Style(self.root)
        for name in ['.', 'Muted.TLabel', 'Status.TLabel', 'Soft.TButton']:
            style.configure(name, font=ui)
        style.configure('Card.TLabelframe.Label', font=('Microsoft YaHei UI', -15, 'bold'))
        style.configure('Soft.TButton', padding=(8, 4), width=9, relief='flat', borderwidth=0)
        style.configure('TScrollbar', arrowsize=12)
        style.configure('TProgressbar', background='#168473', troughcolor='#dbe9e4', borderwidth=0)

    def _build_topbar(self, parent):
        self.top = top = tk.Frame(parent, bg='#163e37', padx=16, pady=10)
        top.pack(fill='x')
        tk.Label(top, text='拾页', font=('Microsoft YaHei UI', -23, 'bold'), bg='#163e37',
                 fg='white').pack(side='left')
        tk.Label(top, textvariable=self.banner, font=('Microsoft YaHei UI', -15),
                 bg='#163e37', fg='#ade2cc', padx=14).pack(side='left')
        for title, method in [('灵感助手  Ctrl+J', lambda: self.panel.toggle()),
                              ('导出', self._export_markdown), ('备份', self._create_backup_now),
                              ('预览', self._toggle_preview), ('保存', self._save_current_note),
                              ('＋ 新建', self._create_note)]:
            featured = title.startswith('灵感')
            tk.Button(top, text=title, command=method, takefocus=False, bd=0, relief='flat',
                      cursor='hand2', font=('Microsoft YaHei UI', -15), bg='#abe8d2' if featured else '#24554d',
                      fg='#153b32' if featured else '#ffffff', activebackground='#d3f1e9',
                      activeforeground='#153b32', padx=13, pady=6).pack(side='right', padx=3)

    def _build_layout(self):
        super()._build_layout()
        self.panes = [self.notes_list.master.master.master, self.editor_split.master.master, self.editor_split]
        self.sashes = None
        self.notes_list.configure(width=14, height=4, font=('Microsoft YaHei UI', -15))
        for widget in [self.search_entry, self.tags_entry, self.notes_mode_button, self.trash_mode_button]:
            widget.configure(font=('Microsoft YaHei UI', -15))
        self.title_entry.configure(font=('Microsoft YaHei UI', -18, 'bold'))
        for widget in [self.editor, self.preview]:
            widget.configure(font=('Microsoft YaHei UI', -17), width=12, height=4, spacing3=5)
        self._configure_preview_tags()

    def _build_smart_panel(self, parent):
        super()._build_smart_panel(parent)
        for card in parent.winfo_children():
            for label in card.winfo_children():
                if isinstance(label, ttk.Label):
                    label.configure(wraplength=0, width=1)
                    label.pack_configure(fill='x', pady=1)

    def _configure_preview_tags(self):
        super()._configure_preview_tags()
        for tag, size in [('h1', -25), ('h2', -21), ('h3', -18)]:
            self.preview.tag_configure(tag, font=('Microsoft YaHei UI', size, 'bold'))
        for tag in ['paragraph', 'bullet', 'quote']:
            self.preview.tag_configure(tag, font=('Microsoft YaHei UI', -16))
        self.preview.tag_configure('code', font=('Consolas', -16))

    def pane_sizes(self):
        return [pane.sashpos(0) if len(pane.panes()) > 1 else None for pane in self.panes]

    def layout(self):
        # Tk derives default pane sizes from the requested character widths.
        # These depend on DPI, fonts and the longest line in the analysis card.
        for index, pane in enumerate(self.panes):
            if len(pane.panes()) < 2:
                continue
            size = self.sashes[index] if self.sashes else None
            if size is None:
                size = [max(228, min(285, int(pane.winfo_width() * .22))),
                        max(210, pane.winfo_height() - 182), int(pane.winfo_width() * .53)][index]
            pane.sashpos(0, size)
            self.root.update_idletasks()
        self.sashes = None

    def _refresh_preview(self):
        super()._refresh_preview()
        if hasattr(self, 'preview') and not self._editor_content().strip():
            self.preview.configure(state='normal')
            self.preview.delete('1.0', 'end')
            self.preview.insert('1.0', '在左侧输入内容，这里会显示排版效果。', 'muted')
            self.preview.configure(state='disabled')

    def _note_label(self, note):
        return '  ' + ('无标题笔记' if note.title == 'Nota sem titulo' else note.title).replace('\n', ' ')[:50]

    def _build_menu(self):
        self.bar = tk.Menu(self.root, tearoff=False)
        for tab, actions in [
            ('笔记', [('新建', self._create_note), ('保存', self._save_current_note),
                    ('从文本导入', self._import_text), ('导出 Markdown', self._export_markdown),
                    ('退出', self._on_close)]),
            ('显示', [('搜索', self._focus_search), ('预览', self._toggle_preview),
                    ('刷新', self._refresh_notes), ('纸张', lambda: self._change_theme('paper')),
                    ('浅色', lambda: self._change_theme('light')), ('深色', lambda: self._change_theme('dark'))]),
            ('回收站', [('移到回收站', self._move_current_note_to_trash),
                     ('恢复', self._restore_current_note), ('彻底删除', self._delete_current_note_forever),
                     ('清空', self._empty_trash)]),
            ('工具', [('创建备份', self._create_backup_now), ('打开备份目录', self._open_backup_folder),
                    ('灵感助手', lambda: self.panel.toggle()), ('快捷键', self._show_shortcuts)])]:
            menu = tk.Menu(self.bar, tearoff=False)
            for title, command in actions:
                menu.add_command(label=title, command=command)
            self.bar.add_cascade(label=tab, menu=menu)
        self.root.configure(menu=self.bar)

    def menu_enabled(self, enabled):
        for num in range(4):
            self.bar.entryconfigure(num, state='normal' if enabled else 'disabled')

    def _repaint_widget_tree(self, widget):
        if widget is self.top or isinstance(widget, tk.Toplevel):
            return
        super()._repaint_widget_tree(widget)

    def translate_status(self, *_):
        value = self.status_var.get()
        for pt, zh in [('Alteracoes pendentes...', '正在编辑，稍后自动保存'), ('Salvo', '已保存'),
                       ('Nova nota criada', '已新建笔记'), ('Editando: ', '编辑中　'),
                       ('Preview Markdown ativado', '已打开预览'), ('Preview Markdown ocultado', '已关闭预览'),
                       ('Na lixeira: ', '回收站　'), ('Modo Notas', '全部笔记'), ('Modo Lixeira', '回收站'),
                       ('Backup criado: ', '已备份　'), ('Nota movida para a lixeira', '已移到回收站'),
                       ('Nota restaurada', '已恢复笔记'), ('Tema aplicado: ', '已更换主题　'),
                       ('Exportado: ', '已导出　'), ('Importado: ', '已导入　'), ('Lista atualizada', '已刷新')]:
            if value.startswith(pt):
                self.status_var.set(zh + value[len(pt):])
                break

    def translate(self):
        labels = {'Biblioteca': '我的笔记', 'Buscar notas': '搜索标题、标签或正文', 'Notas': '全部',
                  'Lixeira': '回收站', 'Titulo': '标题', 'Tags separadas por virgula': '标签（逗号分隔）',
                  'Preview Markdown': 'Markdown 预览', 'Ocultar': '收起', 'Painel inteligente': '笔记分析',
                  'Acoes rapidas': '快捷操作', 'Usar titulo sugerido': '采用建议标题',
                  'Adicionar tags sugeridas': '添加建议标签'}

        def walk(widget):
            if 'text' in widget.keys() and not ('textvariable' in widget.keys() and widget['textvariable']):
                for pt, zh in labels.items():
                    if str(widget['text']).endswith(pt):
                        widget.configure(text=zh)
                        break
            for child in widget.winfo_children():
                walk(child)

        walk(self.root)

    def _render_analysis(self, analysis):
        self.summary_var.set('摘要　' + ' '.join(analysis.summary.split())[:32])
        self.keywords_var.set('关键词　' + ' · '.join(analysis.keywords)[:34])
        self.suggested_tags_var.set('标签　' + ' · '.join(analysis.suggested_tags)[:34])
        self.todos_var.set('待办　' + ' / '.join(analysis.todos[:3])[:32])
        self.stats_var.set(f'{analysis.stats.lines} 行　{analysis.stats.characters} 字符')
        self.suggested_title_var.set('建议标题　' + analysis.suggested_title[:25])

    def _update_sidebar_actions(self):
        super()._update_sidebar_actions()
        self.primary_sidebar_button.config(text='恢复笔记' if self._is_trash_view() else '移到回收站')
        self.secondary_sidebar_button.config(text='彻底删除' if self._is_trash_view() else '刷新列表')

    def _update_mode_text(self, count):
        self.counter_var.set(f'{count} 篇')
        self.mode_hint_var.set('Ctrl+F 搜索　Ctrl+S 保存')
        self._update_status_panels()

    def _update_status_panels(self):
        self.security_var.set('试点资料库 · 保存在本机')
        latest = self.backup_manager and self.backup_manager.latest_backup()
        self.backup_var.set('本地备份可用' if latest else '暂无备份')

    def _update_note_meta(self, note):
        local = datetime.fromisoformat(note.deleted_at or note.updated_at).astimezone()
        self.note_meta_var.set(('已删除　' if note.deleted_at else '最近更新　') + local.isoformat(' ')[:16])
