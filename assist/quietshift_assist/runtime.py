"""QuietShift Native 0.7 Tk integration. The standard protocol remains on stdin/stdout."""
from __future__ import annotations

import json
import os
import sys
import time
import tkinter as tk
from pathlib import Path

from quietshift_tk import Host, _window, _send
from .database import Database
from .state import Windows, walk

SCHEMA = 'quietshift/assist/1'
MAX_STATE = 900 * 1024


class Session:
    """Own the user's state independently of the bundled and candidate implementations."""
    def __init__(self, host, build, initial):
        self.host = host
        self.home = Path(initial['folder']).resolve(strict=True)
        self.packages = initial.get('packages')
        if self.packages:
            directory = Path(self.packages)
            if not directory.is_absolute() or not directory.is_dir():
                raise ValueError('Missing application dependencies')
            # Only extend the child process. Never execute the venv's .pth files.
            # Keep the trusted driver, application image and standard library first.
            sys.path.insert(next((i for i, p in enumerate(sys.path)
                                  if Path(p).name.lower() == 'site-packages'), len(sys.path)), str(directory))
        self.version = host.version
        self.origin = host.origin
        self.db = None
        self.active = False
        self.closed = False
        self.blocked = False
        self._next = None
        self._warned = False
        self.refresh = lambda: None
        self.capture_extra = lambda: None
        self.restore_extra = lambda state: None
        self.busy = lambda: False
        self.healthy = lambda: True
        self.activate = lambda enabled: None
        self.actions = {}
        self.initial_focus = None
        self.root = build(self)
        if not isinstance(self.root, tk.Tk):
            raise TypeError('Return the application Tk root')
        root = self.root
        self.windows = Windows(root)
        self._visible = [w for w in walk(root) if isinstance(w, tk.Toplevel) and w.state() == 'normal']
        for win in [root, *self._visible]:
            win.withdraw()
        root.protocol('WM_DELETE_WINDOW', host.quit)
        root.bind_all('<FocusIn>', self._focus, add=True)
        for event in ('<KeyRelease>', '<ButtonRelease>', '<MouseWheel>', '<<Paste>>', '<<Cut>>',
                      '<<ComboboxSelected>>', '<<TreeviewSelect>>', '<<NotebookTabChanged>>'):
            root.bind_all(event, self._input, add=True)
        for event in ('<KeyPress>', '<ButtonPress>', '<ButtonRelease>', '<MouseWheel>',
                      '<<Paste>>', '<<Cut>>', '<<Undo>>', '<<Redo>>'):
            root.bind_class('QuietShiftInput', event, lambda e: None if self.active else 'break')
        root.bind_all('<Map>', self._mapped, add=True)
        self.guard()
        root.update_idletasks()

    def sqlite(self, factory, filename='application.db', attribute='_conn'):
        if self.db or Path(filename).name != filename or filename in ('', '.', '..') or ':' in filename:
            raise ValueError('Expected a single database filename')
        self.db = Database(self.home / filename, factory, attribute)
        return self.db.repository

    def _mapped(self, event):
        if isinstance(event.widget, tk.Misc):
            self._protect(event.widget)

    def _protect(self, w):
        tags = w.bindtags()
        if 'QuietShiftInput' not in tags:
            w.bindtags(('QuietShiftInput', *tags))
            if 'exportselection' in w.keys():
                w.configure(exportselection=False)
            if isinstance(w, (tk.Tk, tk.Toplevel)):
                w.bind('<Configure>', self._moved, add=True)

    def guard(self):
        for w in walk(self.root):
            self._protect(w)

    def _focus(self, event):
        if self.active:
            self.windows.track(event.widget)
            self._input()

    def _moved(self, event):
        if isinstance(event.widget, (tk.Tk, tk.Toplevel)):
            self._input()

    def _input(self, event=None):
        if self.active and not self.closed:
            self.host._last = time.monotonic()
            if self._next is None:
                self._next = self.root.after_idle(self.changed)

    def changed(self):
        if self._next:
            self.root.after_cancel(self._next)
            self._next = None
        if self.active:
            try:
                state = self.capture()
                _send(event='state', data=state)
                self.blocked = self._warned = False
            except (TypeError, ValueError, tk.TclError, KeyError) as error:
                self.blocked = True
                if not self._warned:
                    print('Cannot checkpoint this view:', error, file=sys.stderr)
                self._warned = True
            self.host._last = time.monotonic()

    def capture(self):
        value = dict(schema=SCHEMA, folder=str(self.home), ui=self.windows.snapshot(),
                     frame=_window.bounds(self.root), extra=self.capture_extra())
        if self.packages:
            value['packages'] = self.packages
        if len(json.dumps(value, ensure_ascii=False, allow_nan=False).encode()) > MAX_STATE:
            raise ValueError('State exceeds 900 KiB')
        return value

    def restore(self, state):
        if Path(state['folder']).resolve(strict=True) != self.home:
            raise RuntimeError('Application folder changed')
        if state.get('packages') != self.packages:
            raise ValueError('Application dependencies changed')
        if state.get('schema') != SCHEMA:
            if set(state) - {'folder', 'packages'}:
                raise ValueError('Unknown snapshot schema')
            return
        self.restore_extra(state['extra'])
        self.windows.apply(state['ui'], self.refresh)
        self.guard()

    def set_active(self, enabled):
        if not enabled:
            if self.active:
                self.active = False
                try:
                    self.activate(False)
                finally:
                    if self.db:
                        self.db.standby()
            return
        if self.db:
            self.db.engage()
        self.active = True
        try:
            self.activate(True)
            self.root.update_idletasks()
            if self.windows.pending:
                self.windows.reveal()
            else:
                for w in self._visible:
                    if w.winfo_exists():
                        w.deiconify()
                # Withdrawing a Tk root for staging cancels its constructor's focus_set.
                target = self.initial_focus
                if isinstance(target, tk.Misc) and target.winfo_viewable():
                    target.focus_set()
            self.initial_focus = None
            self._visible = []
            self.windows.track(self.root.focus_displayof())
        except BaseException:
            self.set_active(False)
            raise

    def is_busy(self):
        if self.blocked:
            self.changed()
        return bool(self.blocked or self.db and self.db.connection.in_transaction
                    or self.windows.busy() or self.busy())

    def health_check(self):
        return bool(self.active and (not self.db or self.db.writing) and self.healthy())

    def on_job(self, data):
        if not self.active:
            raise RuntimeError('Not the active application')
        op = data.get('op')
        if op in self.actions:
            return self.actions[op](data)
        if op == 'raise':
            self.root.deiconify()
            self.root.lift()
            self.root.focus_force()
            return True
        if op == 'status':
            return dict(version=self.version, origin=self.origin, writer=bool(self.db and self.db.writing),
                        windows=sum(isinstance(w, (tk.Tk, tk.Toplevel)) and w.winfo_viewable()
                                    for w in walk(self.root)), blocked=self.blocked)
        raise ValueError('Unknown application command')

    def close(self):
        if self.db:
            self.db.close()
        self.closed = True


class Desktop(Host):
    def _restore(self, data):
        if not data or not isinstance(data['state'], dict):
            raise ValueError('A private profile folder is required')
        self._enable(False)
        self._pending = data
        if not self._view:
            _window.prepare()
            build, configure = self._factory
            self._view = Session(self, build, data['state'])
            self._root = self._view.root
            if configure:
                configure(self._view)
            self._view.guard()
        self._view.restore(data['state'])

    def _show(self):
        frame = self._pending['state'].get('frame') or self._pending.get('bounds')
        _window.show(self._root, frame)

    def _enable(self, enabled):
        self.active = enabled
        if self._view:
            self._view.set_active(enabled)
            if enabled:
                self._view.changed()
        if not enabled and self.tasks:
            self.tasks._detach()

    def _handle(self, method, params):
        if method == 'hide':
            for w in walk(self._root):
                if isinstance(w, tk.Toplevel):
                    w.withdraw()
        return super()._handle(method, params)


def run(build, configure=None):
    meta = json.loads(os.environ.pop('QS_NATIVE_BOOT'))
    desktop = Desktop((build, configure), meta)
    try:
        desktop._run()
    finally:
        if desktop._view:
            desktop._view.close()
