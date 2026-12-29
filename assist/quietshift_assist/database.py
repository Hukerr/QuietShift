"""One cooperative SQLite writer per file. No speculative DDL on a user's existing database."""
import os
import sqlite3
from pathlib import Path


class Writer:
    def __init__(self, path):
        self.path = path
        self.file = None

    def acquire(self):
        if self.file is not None:
            raise RuntimeError('Already writing')
        if self.path.is_symlink() or self.path.exists() and (
                not self.path.is_file() or self.path.stat().st_nlink != 1):
            raise ValueError('Unsafe lock path')
        file = self.path.open('a+b', buffering=0)
        try:
            file.seek(0)
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            file.close()
            raise
        self.file = file

    def release(self):
        if self.file is not None:
            self.file.close()
            self.file = None


def shape(db):
    return db.execute("""
        SELECT type,name,tbl_name,sql FROM main.sqlite_schema
        WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name
    """).fetchall()


class Database:
    """Adapt a single-connection repository with a deterministic, in-memory schema.

    factory(':memory:') creates its normal repository, including row_factory.
    Its one connection attribute is swapped only at handover boundaries.
    """
    def __init__(self, path, factory, attribute='_conn'):
        self.path = Path(path).absolute()
        self.path.parent.mkdir(mode=0o700, exist_ok=True, parents=True)
        self.lease = Writer(self.path.with_name(self.path.name + '.qs-lock'))
        self.repository = factory(':memory:')
        self.attribute = attribute
        db = self.connection
        if not isinstance(db, sqlite3.Connection):
            raise TypeError('Expected one SQLite connection')
        try:
            if db.in_transaction:
                raise ValueError('Uncommitted initialization')
            self.rows = db.row_factory
            self.text = db.text_factory
            self.isolation = db.isolation_level
            db.row_factory = None
            # The schema alone does not retain these connection-level protections.
            self.pragmas = {name: int(db.execute('PRAGMA '+name).fetchone()[0])
                            for name in ('foreign_keys', 'recursive_triggers')}
            self.expected = shape(db)
            if not self.expected:
                raise ValueError('Empty reference schema')
            if not self.path.exists():
                self.lease.acquire()
                try:
                    if not self.path.exists():
                        # Publish a completely initialized database in one step.
                        from tempfile import mkstemp
                        fd, candidate = mkstemp(dir=self.path.parent, suffix='.sqlite')
                        os.close(fd)
                        candidate = Path(candidate)
                        try:
                            dest = sqlite3.connect(candidate)
                            try:
                                db.backup(dest)
                            finally:
                                dest.close()
                            os.link(candidate, self.path)
                        finally:
                            candidate.unlink(missing_ok=True)
                finally:
                    self.lease.release()
        finally:
            db.close()
        self.closed = False
        self._connect(False)

    @property
    def connection(self):
        return getattr(self.repository, self.attribute)

    @property
    def writing(self):
        return self.lease.file is not None

    def _connect(self, write):
        path = self.path
        if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1:
            raise ValueError('Expected an unlinked SQLite file')
        uri = path.as_uri() + ('?mode=rw' if write else '?mode=ro')
        db = sqlite3.connect(uri, uri=True, timeout=0.45, isolation_level=self.isolation)
        try:
            db.execute('PRAGMA trusted_schema=OFF')
            for name, value in self.pragmas.items():
                db.execute(f'PRAGMA {name}={value}')
                if db.execute('PRAGMA '+name).fetchone()[0] != value:
                    raise RuntimeError('Could not restore SQLite '+name)
            if not write:
                db.execute('PRAGMA query_only=ON')
            if shape(db) != self.expected:
                raise RuntimeError('SQLite schema mismatch. Migrate separately before upgrading.')
            db.row_factory, db.text_factory = self.rows, self.text
            setattr(self.repository, self.attribute, db)
        except BaseException:
            db.close()
            raise

    def engage(self):
        if self.closed:
            raise RuntimeError('Closed database')
        if self.writing:
            return
        self.lease.acquire()
        try:
            self.connection.close()
            self._connect(True)
        except BaseException:
            self.lease.release()
            raise

    def standby(self):
        if self.writing:
            # close rolls any unfinished trial transaction back before releasing the lease.
            self.connection.close()
            self.lease.release()
            self._connect(False)

    def close(self):
        if not self.closed:
            self.connection.close()
            self.lease.release()
            self.closed = True
