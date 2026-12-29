"""Injected into test-only releases. The redistributable program has no edit/lock/test commands."""
from pathlib import Path
import sqlite3
import tkinter as tk


def instrument(base):
    class Measured(base):
        def on_job(self, data):
            op = data['op']
            if op == 'measure':
                state = self.capture()
                state.pop('folder')
                return dict(scene=super().on_job({'op': 'inspect'}), state=state,
                            output=self.panel.answer.get('1.0', 'end-1c'),
                            preview=self.preview.get('1.0', 'end-1c'),
                            active=self.root.focus_get() == self.editor)
            if op == 'pause':
                self.interlock = data['enabled']
                return True
            if op == 'key':
                self.editor.focus_force()
                self.editor.event_generate('<Control-' + data['key'] + '>')
                return True
            if op == 'layout':
                before = self.pane_sizes()
                for pane, size in zip(self.panes, data['sizes']):
                    pane.sashpos(0, size)
                    self.root.update_idletasks()
                self.changed()
                return dict(before=before, after=self.pane_sizes())
            if op == 'recover':
                self._set_view_mode('trash', select_id=1)
                self._restore_current_note()
                self._load_notes(2)
                return True
            if op == 'select':
                self._load_notes(data['note'])
                return True
            if op == 'edit':
                if 'title' in data:
                    self.title_var.set(data['title'])
                if 'prompt' in data:
                    self.panel.prompt.set(data['prompt'])
                    self.panel.entry.icursor(4)
                self.editor.focus_force()
                self.editor.insert('end-1c', data['suffix'])
                self.editor.tag_remove('sel', '1.0', 'end')
                if data.get('mark'):
                    self.editor.tag_add('sel', '41.2', '42.8')
                    self.editor.mark_set('insert', '41.2')
                    self.editor.yview('36.0')
                self._on_editor_modified(None)
                self.changed()
                return True
            if op == 'tentative':
                # An uncommitted business change on the failing candidate must not survive.
                self.incomplete = sqlite3.connect(Path(self.home) / 'notes.sqlite3')
                self.incomplete.execute('BEGIN IMMEDIATE')
                self.incomplete.execute('UPDATE notes SET content=? WHERE id=1', ('NEVER_COMMIT',))
                return self.incomplete.in_transaction
            if op == 'backup':
                self._create_backup_now('trial')
                return self.backup_manager.latest_backup().name
            if op == 'cursor':
                return self.editor.compare(tk.INSERT, '==', '41.2')
            return super().on_job(data)
    return Measured
