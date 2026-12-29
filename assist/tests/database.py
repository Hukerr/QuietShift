import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from quietshift_assist.database import Database  # noqa: E402


class Repo:
    def __init__(self, path):
        self.conn = sqlite3.connect(path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute('CREATE TABLE items (name TEXT PRIMARY KEY)')


def open_db(path):
    return Database(path, Repo, 'conn')


def record(db, name):
    with db.connection:
        db.connection.execute('INSERT INTO items VALUES (?)', [name])


class Handover(unittest.TestCase):
    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path = Path(d.name) / '账本 #1.db'

    def host(self):
        db = open_db(self.path)
        self.addCleanup(db.close)
        return db

    def test_writer(self):
        a, b = self.host(), self.host()
        a.engage()
        old = a.connection
        record(a, '水')
        self.assertEqual(b.connection.execute('select * from items').fetchone()['name'], '水')
        b.connection.execute('PRAGMA query_only=OFF')
        with self.assertRaises(sqlite3.OperationalError):
            record(b, 'readonly')
        with self.assertRaises(OSError):
            b.engage()
        a.standby()
        with self.assertRaises(sqlite3.ProgrammingError):
            old.execute('select 1')
        b.engage()
        record(b, '电')
        b.connection.execute("insert into items values ('rollback')")
        b.standby()
        a.engage()
        self.assertEqual([row[0] for row in a.connection.execute('select * from items')], ['水', '电'])

    def test_kill_during_transaction(self):
        a = self.host()
        with subprocess.Popen([sys.executable, '-B', str(Path(__file__).resolve()), 'writer', self.path],
                              stdout=subprocess.PIPE, stdin=subprocess.PIPE) as child:
            self.assertEqual(child.stdout.readline().strip(), b'locked')
            try:
                with self.assertRaises(OSError):
                    a.engage()
            finally:
                child.kill()
                child.wait(timeout=6)
        a.engage()
        record(a, 'after')
        self.assertEqual([row[0] for row in a.connection.execute('select * from items')], ['committed', 'after'])
        self.assertEqual(a.connection.execute('PRAGMA integrity_check').fetchone()[0], 'ok')

    def test_constraints_remain_enabled(self):
        class Store:
            def __init__(self, path):
                self.db = sqlite3.connect(path)
                self.db.executescript("""
                    PRAGMA foreign_keys=ON;
                    PRAGMA recursive_triggers=ON;
                    CREATE TABLE owner(id INTEGER PRIMARY KEY);
                    CREATE TABLE entry(owner INTEGER REFERENCES owner(id));
                """)
        db = Database(self.path, Store, 'db')
        self.addCleanup(db.close)
        for _ in range(2):
            db.engage()
            with self.assertRaises(sqlite3.IntegrityError), db.connection:
                db.connection.execute("INSERT INTO entry VALUES(42)")
            self.assertEqual(db.connection.execute('PRAGMA recursive_triggers').fetchone()[0], 1)
            db.standby()
        self.assertFalse(db.connection.execute('SELECT * FROM entry').fetchall())

    def test_no_ddl(self):
        db = sqlite3.connect(self.path)
        db.execute('create table items (old integer)')
        db.close()
        data = self.path.read_bytes()
        with self.assertRaisesRegex(RuntimeError, 'schema'):
            self.host()
        self.assertEqual(data, self.path.read_bytes())

    def test_alias(self):
        a = self.host()
        os.link(self.path, self.path.with_suffix('.alias'))
        with self.assertRaises(ValueError):
            a.engage()
        self.assertFalse(a.writing)


if __name__ == '__main__':
    if sys.argv[1:2] == ['writer']:
        db = open_db(sys.argv[2])
        db.engage()
        record(db, 'committed')
        db.connection.execute("insert into items values ('partial')")
        print('locked', flush=True)
        sys.stdin.buffer.read()
    else:
        unittest.main()
