"""Pinned upstream archive. Fail closed on any unreviewed source or layout change."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
import difflib

HERE = Path(__file__).resolve().parent
PROJECT = 'SavioCodes/bloco-notas-inteligente'
COMMIT = '3fadb256e1d479f94891de85a1e76b5940d05124'
URL = f'https://codeload.github.com/{PROJECT}/zip/{COMMIT}'
ARCHIVE = HERE / 'upstream/smart-notepad-0.2.0.zip'
SHA = '1e56ca633df3b213abf4a731fd7e33e03f0ddd6b735e4e245aee141c0780fb54'


def check(value, what):
    if not value:
        raise ValueError(what)


def files():
    check(sha256(ARCHIVE.read_bytes()).hexdigest() == SHA, 'Source SHA-256 mismatch')
    with ZipFile(ARCHIVE) as z:
        check(z.comment == COMMIT.encode(), 'Wrong source revision')
        src = {n.split('/', 1)[1]: z.read(n) for n in z.namelist() if not n.endswith('/')}
    check(len(src) == 61 and src['LICENSE'] == (HERE / 'upstream/LICENSE').read_bytes(), 'License or file count')
    return src


def write(root, contents):
    for name, body in contents.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open('xb') as dst:
            dst.write(body)


def inject(raw):
    text = raw.decode('utf8')
    for before, after in [
        ('        backup_manager: BackupManager | None = None,',
         '        backup_manager: BackupManager | None = None,\n        *, root: tk.Tk | None = None,'),
        ('self.root = tk.Tk()', 'self.root = root if root is not None else tk.Tk()')
    ]:
        check(text.count(before) == 1, 'Changed constructor')
        text = text.replace(before, after)
    return text.encode('utf8')


def patched(root):
    prefix = 'src/smart_notepad/'
    modules = {k[4:]: v for k, v in files().items() if k.startswith(prefix) and k.endswith('.py')}
    ui = 'smart_notepad/ui.py'
    modules[ui] = inject(modules[ui])
    write(root, modules)


def delta():
    old = files()['src/smart_notepad/ui.py']
    return ''.join(difflib.unified_diff(old.decode().splitlines(True), inject(old).decode().splitlines(True),
                                        'a/src/smart_notepad/ui.py', 'b/src/smart_notepad/ui.py'))


if __name__ == '__main__':
    print(URL, SHA)
    print(delta())
