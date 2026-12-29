from pathlib import Path
import os
import hashlib
import json
import subprocess
import sys
import unittest
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
from quietshift_assist.scan import inspect_package  # noqa: E402
from upstream import extract, files  # noqa: E402

ROOT = """import tkinter as tk
class Editor(tk.Tk): pass
"""


class Commands(unittest.TestCase):
    def setUp(self):
        d = TemporaryDirectory(prefix='qs-assist-')
        self.addCleanup(d.cleanup)
        self.home = Path(d.name)
        self.source = self.home / 'ui'
        self.source.mkdir()
        self.dest = self.home/'project'
        self.key = self.home/'test.pem'

    def cli(self, *args, bad=False):
        cp = subprocess.run([sys.executable, '-X', 'utf8', '-B', '-m', 'quietshift_assist', *args], cwd=HERE,
                            capture_output=True, encoding='utf8', timeout=30)
        if bad:
            self.assertNotEqual(cp.returncode, 0, args)
        else:
            self.assertEqual(cp.returncode, 0, cp.stderr)
            return json.loads(cp.stdout.splitlines()[-1]) if args[0] == 'history' else cp.stdout

    def inspect(self, script, block=False):
        (self.source/'editor.py').write_text(script, encoding='utf8')
        doc, _ = inspect_package(self.source)
        self.assertEqual(doc['ready'], not block, doc)
        return {i['code'] for i in doc['findings']}

    def test_static(self):
        path = self.home/'touched'
        (self.source/'.env').write_bytes(b'secret')
        (self.source/'user.sqlite').touch()
        (self.source/'icon.png').write_bytes(b'xx')
        self.assertTrue({'LOCAL', 'ASSET', 'DEPENDENCY', 'SENSITIVE', 'MODAL', 'WINDOW', 'ASYNC', 'IO',
                         'LIFETIME', 'SHELL', 'STDIO', 'DYNAMIC'} <= self.inspect(ROOT + f"""
from pathlib import Path
import examplelib
Path({str(path)!r}).write_text('bad')
def setup(w):
    w.after(100, setup)
    w.protocol('x', print)
    tk.Toplevel(w)
    tk.Entry(w, show='*')
    w.grab_set()
    w.add_hotkey()
    print(eval("1"))
"""))
        self.cli('init', self.source, '--id', 'local.safe', '--out', self.dest)
        self.assertFalse(path.exists())
        self.assertFalse(list(self.dest.rglob('*.sqlite')))
        self.assertFalse(list(self.dest.rglob('.env')))
        self.assertNotIn('SENSITIVE', self.inspect(ROOT + "def setup(w): w.Treeview(show='headings')"))

    def test_blockers(self):
        for code, src in [('PRIVATE', '# -----BEGIN PRIVATE KEY-----'), ('ROOT', 'x=42'), ('SYNTAX', 'def broken('),
                          ('REPOSITORY', ROOT + 'import sqlite3 as s\ndef f(): s.connect("real.db")'),
                          ('MIGRATION', ROOT + 'sql = "drop table notes"'),
                          ('STARTUP', ROOT + 'w = tk.Tk()'),
                          ('INJECT', 'import tkinter as t\nclass App(t.Tk):\n    def __init__(self, r): pass\n')]:
            with self.subTest(code=code):
                self.assertIn(code, self.inspect(src, True))
        self.cli('init', self.source, '--id', 'local.bad', '--out', self.dest, bad=True)
        self.assertFalse(self.dest.exists())

    def test_refuse_overwrite_and_recursion(self):
        self.inspect(ROOT)
        for dest in (self.home, self.source/'child'):
            self.cli('init', self.source, '--out', dest, '--id', 'test', bad=True)
        self.assertEqual([p.name for p in self.source.iterdir()], ['editor.py'])

    def test_incompatible_constructors(self):
        code = """import sqlite3
import tkinter as tk
class Repo:
    def __init__(self, file, *, tenant):
        self.conn = sqlite3.connect(file)
class Window(tk.Tk):
    def __init__(self, repo): pass
"""
        self.assertIn('CONNECTION', self.inspect(code, True))
        self.assertIn('CTOR', self.inspect(code.replace(', *, tenant', '').replace(
            'self, repo', 'self, repo, *, session'), True))

    def test_invalid_extension(self):
        (self.source / 'main.PY').write_text(ROOT)
        doc, _ = inspect_package(self.source)
        self.assertFalse(doc['ready'])

    def test_names(self):
        self.inspect(ROOT)
        for name in ['os.py', 'adapter.py', 'QuietShift_Assist.py', 'bad-name.py']:
            path = self.source/name
            path.touch()
            self.assertIn('PATH', self.inspect(ROOT, True))
            path.unlink()
        os.link(self.source/'editor.py', self.source/'clone.py')
        self.assertIn('PATH', self.inspect(ROOT, True))

    def test_upstream(self):
        source = extract(self.home)
        report, data = inspect_package(source)
        self.assertTrue(report['ready'])
        self.assertEqual(report['roots'][0]['name'], 'ExpenseApp')
        self.assertEqual(report['repositories'][0]['attribute'], '_conn')
        self.assertEqual({r['code'] for r in report['findings']}, {'SQLITE', 'MODAL', 'LIFETIME', 'IO'})
        self.assertEqual(data, {'expense_tracker/'+k: v for k, v in files().items()})

    def test_publish(self):
        source = extract(self.home)
        self.cli('init', source, '--id', 'demo.bills', '--out', self.dest)
        for name, body in files().items():
            self.assertEqual((self.dest/'image/expense_tracker'/name).read_bytes(), body)
        expected = (self.dest/'image/adapter.py').read_text()
        self.assertIn("session.sqlite(Store, 'application.db', '_conn')", expected)
        self.assertIn("session.initial_focus = vars(root).get('amount_entry')", expected)
        self.assertLessEqual(len(expected.splitlines()), 20)
        self.cli('build', self.dest, '--key', self.dest/'bad.pem', bad=True)
        self.assertFalse((self.dest/'bad.pem').exists())
        self.cli('build', self.dest, '--key', self.key)
        script = self.dest/'image/adapter.py'
        script.write_text(expected + '\n# change\n')
        self.cli('publish', self.dest, '--key', self.key)
        self.cli('rollback', self.dest, '1', '--key', self.key)
        self.assertEqual(self.cli('history', self.dest)['live'], 3)
        live = self.dest/'quietshift/feed/latest.qsu'
        raw = live.read_bytes()
        self.cli('publish', self.dest, '--key', self.home/'absent', bad=True)
        self.assertEqual(live.read_bytes(), raw)
        self.assertNotIn(self.key.read_bytes(), raw)
        self.assertEqual(len(list(self.dest.rglob('*.pem'))), 1)
        latest = self.dest/'quietshift/feed/versions/3.qsu'
        latest.write_bytes(raw[:-1])
        self.cli('history', self.dest, bad=True)
        self.assertEqual(live.read_bytes(), raw)
        self.assertEqual(hashlib.sha256((source/'app.py').read_bytes()).digest(),
                         hashlib.sha256(files()['app.py']).digest())


if __name__ == '__main__':
    unittest.main()
