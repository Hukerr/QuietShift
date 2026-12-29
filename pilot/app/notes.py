"""Smart Notepad desktop adapter. All task payloads stay local."""
import hashlib
from pathlib import Path
from time import monotonic
import tkinter as tk

from quietshift_tk import run
from smart_notepad.backup import BackupManager
from smart_notepad.ui import SmartNotepadApp
from edition import label
from lease import Library, Preferences
from panel import Assistant
from surface import Surface


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class Notepad(Surface, SmartNotepadApp):
    def __init__(self, root, host):
        self.host = host
        self.home = None
        self.dirty = self.interlock = self.fresh = self.restoring = False
        self.wanted_focus = 'editor'
        self.last_input = self.last_check = 0
        self.location = None
        self.banner = tk.StringVar(master=root)
        super().__init__(None, root=root)
        self.panel = Assistant(self)
        self.fields = dict(editor=self.editor, title=self.title_entry, tags=self.tags_entry,
                           query=self.search_entry, prompt=self.panel.entry, answer=self.panel.answer,
                           preview=self.preview, notes=self.notes_list)
        self.translate()
        self.status_var.trace_add('write', self.translate_status)
        self.editor.configure(exportselection=False)
        root.title(f'拾页 · QuietShift v{host.version}')
        root.geometry(f'{min(1240, root.winfo_screenwidth()-80)}x{min(810, root.winfo_screenheight()-120)}+24+30')
        root.protocol('WM_DELETE_WINDOW', self._on_close)
        root.bind_all('<Control-j>', lambda e: self.panel.toggle())
        root.bind_all('<FocusIn>', self._focus_event, add=True)
        for event in ('<ButtonRelease>', '<KeyRelease>', '<MouseWheel>'):
            root.bind_all(event, lambda e: self.root.after_idle(self.changed), add=True)
        for var in (self.title_var, self.tags_var, self.search_var, self.view_mode):
            var.trace_add('write', lambda *_: self.root.after_idle(self.changed) if self.host.active else None)
        for window in (root, self.panel.window):
            window.bind('<Configure>', self._moved, add=True)
        self._input_guard(root)

    def _input_guard(self, widget):
        # Keep the next window focusable during the final snapshot, but read-only.
        if widget == self.root:
            for key in ('<KeyPress>', '<ButtonPress>', '<ButtonRelease>', '<MouseWheel>', '<<Paste>>', '<<Cut>>'):
                self.root.bind_class('QuietShield', key, lambda e: None if self.host.active else 'break')
        widget.bindtags(('QuietShield', *widget.bindtags()))
        for child in widget.winfo_children():
            self._input_guard(child)

    def _focus_event(self, event):
        if self.host.active:
            for name, widget in self.fields.items():
                if widget == event.widget:
                    self.wanted_focus = name

    def _moved(self, event):
        if self.host.active and event.widget in (self.root, self.panel.window):
            self.root.after_idle(self.changed)

    def _unlock_if_needed(self):
        # Keep upstream __init__ from creating a note, backup or modal dialog in a hidden process.
        return False

    def _save_settings(self):
        if self.host.active and self.settings_store and not self.restoring:
            super()._save_settings()

    def _editor_content(self):
        # Tk adds ONE terminal newline. Do not discard intentional blank lines.
        return self.editor.get('1.0', 'end-1c')

    def _cancel(self, name):
        token = getattr(self, name)
        if token:
            self.root.after_cancel(token)
            setattr(self, name, None)

    def _save_current_note(self):
        if not self.host.active or self.restoring:
            return
        if self.current_note_id is None or self.loading or self.current_note_deleted:
            return
        self._cancel('save_after_id')
        super()._save_current_note()
        self.dirty = False
        self.changed()

    def _schedule_save(self):
        if self.host.active and not self.restoring:
            self.dirty = True
            super()._schedule_save()
            self.changed()

    def _load_notes(self, select_id=None):
        self._cancel('search_after_id')
        if self.dirty and self.host.active:
            self._save_current_note()
        super()._load_notes(select_id)
        self.changed()

    def _create_note(self):
        if self.host.active:
            if self.dirty:
                self._save_current_note()
            super()._create_note()
            # The original clears search_var just before _load_notes(). Cancel the
            # resulting delayed reload before it can discard freshly typed text.
            self._cancel('search_after_id')
            self._cancel('save_after_id')
            self.dirty = False
            self.changed()

    def _move_current_note_to_trash(self):
        if self.dirty:
            self._save_current_note()
        super()._move_current_note_to_trash()

    def _on_close(self):
        if self.host.active:
            if self.dirty:
                self._save_current_note()
            self._run_startup_backup()
            self.host.quit()

    def changed(self):
        if not self.host.active or self.loading or self.restoring:
            return
        self.last_input = monotonic()
        self.panel.frozen_until = 0
        self.banner.set(f'v{self.host.version}   ·   ' + label(self._editor_content()))
        self.host.changed()

    def task_progress(self):
        # Bring the recovery copy up to date even when nobody is typing. Once
        # snapshot polling starts, avoid resetting the SDK idle clock on tokens.
        if self.host.active and monotonic() - self.last_check > .6:
            self.host.changed()

    def capture(self):
        sel = list(map(str, self.editor.tag_ranges('sel')))
        # Same Tk runtime on both sides, so a line.column pair is lossless even
        # where Tk 8.6 and Python would disagree on an astral character count.
        state = dict(schema=1, folder=str(self.home), note=self.current_note_id,
                     text=self._editor_content(), title=self.title_var.get(), tags=self.tags_var.get(),
                     mode=self.view_mode.get(), query=self.search_var.get(), dirty=self.dirty,
                     theme=self.theme_name, preview=self.preview_visible_var.get(),
                     insert=self.editor.index('insert'), selection=sel, focus=self.wanted_focus,
                     top=self.editor.index('@0,0'), previewTop=self.preview.index('@0,0'),
                     panes=self.pane_sizes(), entries={}, panel=self.panel.snapshot())
        for key in ('title', 'tags', 'query', 'prompt'):
            entry = self.fields[key]
            state['entries'][key] = [entry.index('insert'),
                                      [entry.index('sel.first'), entry.index('sel.last')]
                                      if entry.selection_present() else []]
        return state

    def restore(self, state):
        folder = Path(state['folder']).resolve(strict=True)
        if self.home is not None and self.home != folder:
            raise RuntimeError('Inconsistent workspace')
        self.home = folder
        self.repository = Library(folder)
        self.settings_store = Preferences(self.repository)
        self.settings = self.settings_store.load()
        if self.settings.encryption_enabled or self.settings.password_record:
            raise ValueError('此试点仅使用独立的未加密资料库')
        self.fresh = 'schema' not in state
        self.dirty = False
        self.restoring = True
        try:
            self._change_theme(state.get('theme', self.settings.theme_name))
            self.preview_visible_var.set(state.get('preview', self.settings.preview_visible))
            self._apply_preview_visibility()
            if self.fresh:
                return
            if state['schema'] != 1 or state['mode'] not in ('notes', 'trash'):
                raise ValueError('Unexpected snapshot')
            self.loading = True
            self.search_var.set(state['query'])
            self.view_mode.set(state['mode'])
            self._load_notes(state['note'])
            if self.current_note_id != state['note']:
                raise RuntimeError('Current note has changed')
            self.loading = True
            self.title_var.set(state['title'])
            self.tags_var.set(state['tags'])
            box = self.editor
            box.configure(state='normal')
            box.delete('1.0', 'end')
            box.insert('1.0', state['text'])
            box.edit_reset()
            box.edit_modified(False)
            if state['selection']:
                box.tag_add('sel', *state['selection'])
            box.mark_set('insert', state['insert'])
            self._set_editor_editable(self.current_note_id is not None and not self.current_note_deleted)
            self.panel.restore(state['panel'])
            for name, (pos, region) in state['entries'].items():
                field = self.fields[name]
                field.icursor(pos)
                field.selection_clear()
                if region:
                    field.selection_range(*region)
            self._refresh_analysis()
            self._refresh_preview()
            self.location = (state['top'], state['previewTop'])
            self.sashes = state.get('panes')
            self.dirty = state['dirty']
            self.wanted_focus = state['focus']
            if self._editor_content() != state['text'] or box.index('insert') != state['insert']:
                raise ValueError('Editor text or caret not restored')
        finally:
            self.loading = self.restoring = False

    def set_active(self, enabled):
        self.menu_enabled(enabled)
        if not enabled:
            for field in ('save_after_id', 'search_after_id', 'backup_after_id', 'analysis_after_id', 'preview_after_id'):
                self._cancel(field)
            self.panel.enable(False)
            if self.repository:
                self.repository.lease.release()
            return
        self.repository.engage()
        self.unlocked = True
        first_open = self.fresh
        self.backup_manager = BackupManager(self.repository.database_path, self.home / 'backups',
                                            self.settings.backup_retention)
        if self.fresh:
            self._run_startup_backup()
            self._update_status_panels()
            self._load_notes()
            if not self.note_ids:
                self._create_note()
            self.fresh = False
        self._schedule_auto_backup()
        if self.dirty:
            self._schedule_save()
        self.panel.enable(True)
        if first_open:
            self.panel.resume_latest()
        self.root.update_idletasks()
        self.layout()
        if self.location:
            self.editor.yview(self.location[0])
            self.preview.yview(self.location[1])
            self.location = None
        if not self.panel.visible and self.wanted_focus in ('prompt', 'answer'):
            self.wanted_focus = 'editor'
        target = self.fields[self.wanted_focus]
        target.winfo_toplevel().lift()
        target.focus_set()
        self.changed()

    def is_busy(self):
        self.last_check = monotonic()
        if (self.interlock or self.loading or self.restoring or self.search_after_id or
                self.panel.pending or self.root.grab_current() or
                self.panel.visible and self.panel.window.state() != 'normal'):
            return True
        if (self.root.focus_displayof() is not None and self.root.state() == 'normal' and
                monotonic() - self.last_input >= .15):
            self.panel.seal()
        return False

    def health_check(self):
        return bool(self.repository.lease.handle and self.editor.winfo_ismapped() and
                    (not self.panel.visible or self.panel.window.winfo_viewable()))

    def on_job(self, data):
        op = data['op']
        if op == 'inspect':
            return dict(version=self.host.version, origin=self.host.origin, caption=self.banner.get(),
                        note=self.current_note_id, text=digest(self._editor_content()), dirty=self.dirty,
                        selection=list(map(str, self.editor.tag_ranges('sel'))), insert=self.editor.index('insert'),
                        focus=self.wanted_focus, top=self.editor.index('@0,0'), preview=self.preview_visible_var.get(),
                        writer=bool(self.repository.lease.handle), panel=self.panel.visible, panes=self.pane_sizes(),
                        tasks={kind: {**r, 'text': digest(r['text'])} for kind, r in self.panel.rows.items()})
        if not self.host.active:
            raise RuntimeError('Inactive host')
        if op == 'raise':
            self.root.deiconify()
            self.root.lift()
            self.editor.focus_set()
        elif op == 'assistant':
            self.panel.toggle()
        elif op == 'sample':
            if data.get('guide') and not self._editor_content() and self.current_note_id and len(self.note_ids) == 1:
                self.title_var.set('在版本之间，继续写下去')
                self.tags_var.set('体验, 离线')
                self.editor.insert('1.0', '## 海边手记\n\n潮水退去，沙滩上留下了一串脚印。\n\n'
                                   '### 试一试\n\n- 在这里续写一句，或选中一段文字。\n'
                                   '- 停笔片刻，看左上角的版本号和统计变化。\n'
                                   '- 助手正在本机写故事，同时下载 64 MiB 样本。\n'
                                   '- v5 恢复 v3 的行数统计，试用笔记将留在独立目录。\n')
                self._on_editor_modified(None)
                self._save_current_note()
            if not self.panel.visible:
                self.panel.toggle()
            self.panel.story()
            self.panel.submit('file', None)
        else:
            raise ValueError('Unknown command')
        return True


if __name__ == '__main__':
    run(Notepad)
