"""Test-only edition. Calls the original app's bound commands on the Tk event loop."""
from tkinter import ttk
from quietshift_assist.state import walk, capture


def connect(root, session):
    def field(var):
        return next(w for w in walk(root) if isinstance(w, ttk.Entry) and str(w.cget('textvariable')) == str(var))

    pad = root.nametowidget('.memo.scratch')
    note = field(root.note_var)
    tree = root.tree

    def inspect(_):
        db = session.db
        return dict(amount=capture(root.amount_entry), date=root.date_var.get(),
                    note=capture(note), cat=root.category_var.get(), filtered=root.filter_var.get(),
                    tree=capture(tree), pad=capture(pad), visible=root.nametowidget('.memo').state(),
                    records=len(root.repo.fetch()), rows=len(tree.get_children()),
                    active=str(root.focus_displayof()), title=root.title(),
                    owner=session.active and db.writing and not db.connection.execute('PRAGMA query_only').fetchone()[0],
                    transactional=db.connection.in_transaction,
                    summary=next(w.cget('text') for w in root.winfo_children() if w.winfo_class() == 'Label'))

    def edit(data):
        root.filter_var.set('餐饮')
        root.refresh()
        tree.selection_set('19')
        tree.focus('19')
        tree.yview_moveto(.32)
        root.amount_var.set(data['amount'])
        root.date_var.set('2026-12-25')
        root.category_var.set('交通')
        root.note_var.set(data['note'])
        note.selection_range(1, 5)
        note.icursor(1)
        pad.delete('1.0', 'end')
        pad.insert('1.0', data['draft'])
        pad.mark_set('insert', '32.2')
        pad.tag_add('sel', '32.2', '35.2')
        pad.yview('30.0')
        pad.winfo_toplevel().lift()
        pad.focus_force()
        session.changed()
        return True

    def add(data):
        if not session.db.writing:
            raise RuntimeError('No writer')
        root.add_expense()
        session.changed()
        return len(root.repo.fetch())

    def export(_):
        from expense_tracker import app
        ask, show = app.filedialog.asksaveasfilename, app.messagebox.showinfo
        try:
            app.filedialog.asksaveasfilename = lambda **kw: str(session.home/'test.csv')
            app.messagebox.showinfo = lambda *a, **kw: None
            root.export()
        finally:
            app.filedialog.asksaveasfilename, app.messagebox.showinfo = ask, show
        return True

    def control(data):
        action = data['what']
        if action == 'begin':
            root.repo._conn.execute('BEGIN IMMEDIATE')
        elif action == 'rollback':
            root.repo._conn.rollback()
        elif action == 'delete':
            from expense_tracker import app
            original = app.messagebox.askyesno
            try:
                app.messagebox.askyesno = lambda *a, **kw: True
                root.delete_selected()
            finally:
                app.messagebox.askyesno = original
        else:
            raise ValueError(action)
        session.changed()
        return True

    session.actions.update(inspect=inspect, edit=edit, add=add, export=export, control=control)
