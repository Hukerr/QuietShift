"""Run on a separate Windows desktop. Exercise the actual editor and leave a migration fixture."""
from pathlib import Path
from hashlib import sha256
import json
import os
import subprocess
import sqlite3
import sys
import tempfile

PILOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PILOT))
from origin import check, files, patched, write  # noqa: E402


def seed(home):
    from smart_notepad.ui import SmartNotepadApp
    from smart_notepad.db import NotesRepository
    from smart_notepad.settings import SettingsStore
    from smart_notepad.backup import BackupManager
    home.mkdir(parents=True, exist_ok=False)
    store = NotesRepository(home / 'notes.sqlite3')
    view = SmartNotepadApp(store, SettingsStore(home / 'settings.json'),
                           BackupManager(store.database_path, home / 'backups'))
    w = view.root
    w.update()
    try:
        check(w.winfo_viewable(), 'No baseline window')
        old = view.current_note_id
        view.title_var.set('旧项目')
        view.editor.insert('1.0', '留在回收站 · 2026')
        view._save_current_note()
        store.move_to_trash(old)
        view._create_note()
        # The original schedules a search (180 ms) even for clearing an empty query.
        w.after(250, w.quit)
        w.mainloop()
        view.title_var.set('海边手记')
        view.tags_var.set('quietshift, piloto')
        body = '## 出发 🌤\n\n- [x] 检查车票\n- [ ] 记录潮汐\n\n' + '\n'.join(
            f'{i:02d} · 从旧版带来的第 {i} 条观察' for i in range(1, 78))
        view.editor.insert('1.0', body)
        view.editor.focus_force()
        w.update()
        view.editor.event_generate('<Control-s>')
        w.update()
        check(store.get_note(view.current_note_id).content == body, 'Upstream Ctrl+S')
        view._create_backup_now('control')
        view._change_theme('paper')
        note = view.current_note_id
        metadata = dict(pid=os.getpid(), title=w.title(), note=note, trash=old,
                        sha256=sha256(body.encode()).hexdigest(), lines=len(body.splitlines()))
        view._on_close()
        with sqlite3.connect(store.database_path) as sql:
            check(sql.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'Origin integrity')
            check(sql.execute('SELECT count(*) FROM notes').fetchone()[0] == 2, 'Origin rows')
            check(sql.execute('SELECT content FROM notes WHERE id=?', (note,)).fetchone()[0] == body, 'Disk')
        print('BASELINE', json.dumps(metadata, ensure_ascii=False))
    finally:
        try:
            w.destroy()
        except Exception:
            pass


def original_race():
    from smart_notepad.ui import SmartNotepadApp
    from smart_notepad.db import NotesRepository
    with tempfile.TemporaryDirectory(prefix='qs-quick-') as folder:
        app = SmartNotepadApp(NotesRepository(Path(folder) / 'scratch.db'))
        app.root.update()
        app._create_note()
        app.editor.insert('1.0', '快速输入 🔖')
        app.root.after(390, app.root.quit)
        app.root.mainloop()
        observed = app.editor.get('1.0', 'end-1c')
        for token in app.root.tk.call('after', 'info'):
            app.root.after_cancel(token)
        app.root.destroy()
        return dict(retained=observed == '快速输入 🔖', chars=len(observed))


def run(home):
    with tempfile.TemporaryDirectory(prefix='qs-upstream-') as work:
        root = Path(work)
        write(root, files())
        py = [sys.executable, '-B', '-X', 'utf8']
        for source in [root / 'src', root / 'integrated']:
            if source.name == 'integrated':
                patched(source)
            env = dict(os.environ, PYTHONPATH=str(source), SMART_NOTEPAD_HOME=str(root / 'data'))
            print('TEST', source.name, flush=True)
            for cmd in [['-m', 'unittest', 'discover', '-s', str(root / 'tests')],
                        ['-m', 'smart_notepad', '--smoke-test']]:
                subprocess.run([*py, *cmd], check=True, cwd=root, env=env, timeout=90)
        sys.path.insert(0, str(root / 'src'))
        print('NEW_NOTE_RACE', json.dumps(original_race()))
        seed(home)


if __name__ == '__main__':
    run(Path(sys.argv[1]))
