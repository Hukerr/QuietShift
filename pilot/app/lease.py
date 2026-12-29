"""One live writer per profile, including during a trial or a process crash."""
import ctypes as c
from ctypes import wintypes as w
import sqlite3
from pathlib import Path
from contextlib import contextmanager

from smart_notepad.db import NotesRepository
from smart_notepad.settings import SettingsStore

kernel = c.WinDLL('kernel32', use_last_error=True)
kernel.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
kernel.CreateFileW.restype = w.HANDLE
kernel.CloseHandle.argtypes = [w.HANDLE]


class Lease:
    def __init__(self, folder):
        self.path = Path(folder) / 'writer.lock'
        self.handle = None

    def acquire(self):
        if self.handle is not None:
            return
        # No sharing, OPEN_ALWAYS. Windows drops ownership if this host dies.
        h = kernel.CreateFileW(str(self.path), 0xC0000000, 0, None, 4, 0x80, None)
        if h == c.c_void_p(-1).value:
            raise c.WinError(c.get_last_error())
        self.handle = h

    def release(self):
        if self.handle is not None:
            if not kernel.CloseHandle(self.handle):
                raise c.WinError(c.get_last_error())
            self.handle = None


class Library(NotesRepository):
    """Use upstream SQL for all business operations. No DDL on a waiting host."""
    def __init__(self, folder):
        self.lease = Lease(folder)
        self.database_path = Path(folder) / 'notes.sqlite3'
        self.password = None

    @contextmanager
    def _connect(self):
        if self.lease.handle is not None:
            with super()._connect() as conn:
                yield conn
        else:
            conn = sqlite3.connect(self.database_path.as_uri() + '?mode=ro', uri=True)
            try:
                conn.row_factory = sqlite3.Row
                conn.execute('PRAGMA query_only=ON')
                yield conn
            finally:
                conn.close()

    def engage(self):
        self.lease.acquire()
        try:
            self._setup()
            with self._connect() as db:
                if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                    raise ValueError('笔记库校验失败')
        except BaseException:
            self.lease.release()
            raise


class Preferences(SettingsStore):
    def __init__(self, library):
        self.path = library.database_path.with_name('settings.json')
        self.lease = library.lease

    def save(self, settings):
        if self.lease.handle is None:
            raise PermissionError('Only the active editor can write settings')
        super().save(settings)
