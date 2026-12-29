"""Tk state is plain JSON. Keep Tk indices in Tk units, including surrogate pairs."""
from __future__ import annotations

import tkinter as tk
from tkinter import ttk
from contextlib import contextmanager

ENTRY = (tk.Entry, ttk.Entry, tk.Spinbox)


def secret(widget):
    return isinstance(widget, ENTRY) and 'show' in widget.keys() and bool(widget.cget('show'))


def walk(root):
    yield root
    for child in root.winfo_children():
        yield from walk(child)


@contextmanager
def editable(w):
    state = str(w.cget('state'))
    if state != 'normal':
        w.configure(state='normal')
    try:
        yield
    finally:
        if state != 'normal':
            w.configure(state=state)


def capture(w):
    if secret(w):
        return None
    if isinstance(w, tk.Text):
        return dict(kind='text', text=w.get('1.0', 'end-1c'), caret=w.index('insert'),
                    selection=list(map(str, w.tag_ranges('sel'))), top=w.index('@0,0'),
                    x=w.xview()[0])
    if isinstance(w, ENTRY):
        return dict(kind='entry', text=w.get(), caret=w.index('insert'), x=w.xview()[0],
                    selection=[w.index('sel.first'), w.index('sel.last')] if w.selection_present() else [])
    if isinstance(w, ttk.Treeview):
        return dict(kind='tree', selection=list(w.selection()), focus=w.focus(),
                    x=w.xview()[0], y=w.yview()[0])
    if isinstance(w, tk.Listbox):
        return dict(kind='list', selection=list(w.curselection()), active=w.index('active'),
                    x=w.xview()[0], y=w.yview()[0])
    if isinstance(w, ttk.Notebook) and w.select():
        return dict(kind='tabs', tab=w.index('current'))
    if isinstance(w, (ttk.Panedwindow, tk.PanedWindow)):
        return dict(kind='split', sizes=[w.sashpos(i) if isinstance(w, ttk.Panedwindow)
                                        else list(w.sash_coord(i)) for i in range(len(w.panes()) - 1)])
    return None


def restore(w, state):
    kind = state['kind']
    if kind == 'text' and isinstance(w, tk.Text):
        with editable(w):
            if w.get('1.0', 'end-1c') != state['text']:
                w.delete('1.0', 'end')
                w.insert('1.0', state['text'])
                w.edit_reset()
            w.mark_set('insert', state['caret'])
            w.tag_remove('sel', '1.0', 'end')
            if state['selection']:
                w.tag_add('sel', *state['selection'])
            w.edit_modified(False)
        if w.get('1.0', 'end-1c') != state['text'] or w.index('insert') != state['caret']:
            raise ValueError('Text or insertion point changed during restore')
    elif kind == 'entry' and isinstance(w, ENTRY) and not secret(w):
        with editable(w):
            if w.get() != state['text']:
                w.delete(0, 'end')
                w.insert(0, state['text'])
            w.icursor(state['caret'])
            w.selection_clear()
            if state['selection']:
                w.selection_range(*state['selection'])
        if w.get() != state['text'] or w.index('insert') != state['caret']:
            raise ValueError('Entry rejected saved value')
    elif kind == 'tree' and isinstance(w, ttk.Treeview):
        w.selection_set([v for v in state['selection'] if w.exists(v)])
        if state['focus'] and w.exists(state['focus']):
            w.focus(state['focus'])
    elif kind == 'list' and isinstance(w, tk.Listbox):
        w.selection_clear(0, 'end')
        for index in state['selection']:
            if index < w.size():
                w.selection_set(index)
        if w.size():
            w.activate(state['active'])
    elif kind == 'tabs' and isinstance(w, ttk.Notebook):
        w.select(state['tab'])
    elif kind == 'split' and isinstance(w, (ttk.Panedwindow, tk.PanedWindow)):
        if len(w.panes()) - 1 != len(state['sizes']):
            raise ValueError('Pane count changed')
    else:
        raise ValueError(f'Incompatible {kind} control')


def layout(w, state):
    if state['kind'] == 'split':
        for i, pos in enumerate(state['sizes']):
            if isinstance(w, ttk.Panedwindow):
                w.sashpos(i, pos)
            else:
                w.sash_place(i, *pos)
    if 'top' in state:
        w.yview(state['top'])
    if 'y' in state:
        w.yview_moveto(state['y'])
    if 'x' in state:
        w.xview_moveto(state['x'])


class Windows:
    def __init__(self, root):
        self.root = root
        self.aliases = {}
        self.ignore = set()
        self.factories = {}
        self.focus = None
        self.pending = None

    def name(self, widget, key):
        # A new widget may already own the Tcl path of a destroyed widget.
        # Match live Python objects, not winfo_exists() on the old path.
        live = set(walk(self.root))
        self.aliases = {w: name for w, name in self.aliases.items() if w in live}
        if (widget not in live or not isinstance(key, str) or not key or key.startswith('.')
                or key in self.aliases.values()):
            raise ValueError('Expected unique, stable control name')
        self.aliases[widget] = key
        return widget

    def fields(self):
        return {self.aliases.get(w, str(w)): w for w in walk(self.root) if w not in self.ignore}

    def track(self, widget):
        if isinstance(widget, tk.Misc) and widget not in self.ignore and not secret(widget):
            self.focus = self.aliases.get(widget, str(widget))

    def busy(self):
        try:
            return bool(self.root.tk.call('grab', 'current')) or any(
                isinstance(w, tk.Toplevel) and w.state() not in ('normal', 'withdrawn')
                or secret(w) and w.get() for w in walk(self.root))
        except tk.TclError:
            return True

    def snapshot(self):
        from quietshift_tk import _window
        windows, fields = {}, {}
        controls = self.fields()
        for key, w in controls.items():
            if isinstance(w, tk.Toplevel):
                windows[key] = _window.bounds(w) if w.state() == 'normal' else None
            elif (row := capture(w)) is not None:
                fields[key] = row
        return dict(windows=windows, fields=fields, focus=self.focus if self.focus in controls else None)

    def apply(self, saved, refresh):
        for name in saved['windows']:
            if name not in self.fields() and name in self.factories:
                dialog = self.factories[name]()
                if not isinstance(dialog, tk.Toplevel):
                    raise ValueError('Expected a secondary window')
                dialog.withdraw()
                self.name(dialog, name)
        controls = self.fields()
        for name in saved['windows']:
            if not isinstance(controls.get(name), tk.Toplevel):
                raise ValueError('Missing secondary window ' + name)
        for name, row in saved['fields'].items():
            if row['kind'] not in ('list', 'tree'):
                restore(controls[name], row)
        refresh()
        controls = self.fields()
        for name, row in saved['fields'].items():
            if row['kind'] in ('list', 'tree'):
                restore(controls[name], row)
        self.focus = saved['focus']
        self.pending = saved

    def reveal(self):
        from quietshift_tk import _window
        if not self.pending:
            return
        controls = self.fields()
        for key, frame in self.pending['windows'].items():
            if frame:
                _window.show(controls[key], frame)
            else:
                controls[key].withdraw()
        self.root.update_idletasks()
        for kind in (True, False):
            for name, row in self.pending['fields'].items():
                if (row['kind'] == 'split') == kind:
                    layout(controls[name], row)
            self.root.update_idletasks()
        focus = controls.get(self.focus)
        if focus and focus.winfo_toplevel().state() != 'withdrawn':
            focus.winfo_toplevel().lift()
            if focus.winfo_viewable():
                focus.focus_force()
            else:
                focus.focus_set()
            # Windows can deliver the pending activation of the outer HWND later.
            # Only adjust an empty focus within this window, never another app.
            def settle():
                if focus.winfo_exists() and self.root.focus_displayof() == focus.winfo_toplevel():
                    focus.focus_set()
            self.root.after(20, settle)
        self.pending = None
