"""Read only the six pinned, unmodified upstream modules and their MIT notice."""
from pathlib import Path
from zipfile import ZipFile
import hashlib

HERE = Path(__file__).resolve().parent
COMMIT = 'fb1e55d2a39f7044163947c32373928628bbc6eb'
DIGEST = '8a92e9b7116e0f6be63361173f2d099bc3e11c30fed1937ebeeaf806f1ad8a5a'
LICENSE = HERE / 'upstream/LICENSE'
NAMES = '__init__.py __main__.py app.py db.py export.py models.py'.split()


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def files(tests=False):
    archive = HERE/'upstream/expense-tracker-0.1.0.zip'
    check(hashlib.sha256(archive.read_bytes()).hexdigest() == DIGEST, 'Upstream archive has changed')
    with ZipFile(archive) as z:
        prefix = 'Tkinter_Expense_Tracker-' + COMMIT + '/'
        check(z.read(prefix + 'LICENSE') == LICENSE.read_bytes(), 'License mismatch')
        if tests:
            return {p: z.read(prefix+'tests/'+p) for p in ['test_db.py', 'test_models.py', 'test_export.py']}
        return {p: z.read(prefix+'src/expense_tracker/'+p) for p in NAMES}


def extract(dest, tests=False):
    folder = Path(dest)/('tests' if tests else 'expense_tracker')
    folder.mkdir(parents=True)
    for name, raw in files(tests).items():
        (folder / name).write_bytes(raw)
    return folder


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    print(extract(args.directory))
    print(extract(args.directory, True))
    with (args.directory / 'LICENSE').open('xb') as handle:
        handle.write(LICENSE.read_bytes())
