"""Recreate every app and adapter byte without the SDK verifier."""
from functools import cache
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile
import json

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key

HERE = Path(__file__).resolve().parents[1]
APP = 'quietshift.assist.ledger'


def need(value, message):
    if not value:
        raise ValueError(message)


def sha(body):
    return sha256(body.encode() if isinstance(body, str) else body).hexdigest()


@cache
def original():
    archive = HERE/'upstream/expense-tracker-0.1.0.zip'
    need(sha(archive.read_bytes()) == '8a92e9b7116e0f6be63361173f2d099bc3e11c30fed1937ebeeaf806f1ad8a5a', 'Source pin')
    with ZipFile(archive) as z:
        files = {n.split('/src/')[1]: z.read(n) for n in z.namelist() if '/src/expense_tracker/' in n and n.endswith('.py')}
        license_text = z.read(next(n for n in z.namelist() if n.endswith('/LICENSE')))
    need(license_text == (HERE/'upstream/LICENSE').read_bytes() and len(files) == 6, 'Source license or count')
    return files


def adapter(mode):
    extra = '    from hook import attach\n    attach(root, session)\n' if mode != 'bare' else ''
    if mode == 'instrument':
        extra += '    from drive import connect\n    connect(root, session)\n'
    return f"""from quietshift_assist.runtime import run


def build(session):
    from expense_tracker.app import ExpenseApp as Window
    from expense_tracker.db import ExpenseRepository as Store
    root = Window(session.sqlite(Store, 'application.db', '_conn'))
{extra}    session.refresh = root.refresh
    session.initial_focus = vars(root).get('amount_entry')
    return root


def configure(session):
    pass


if __name__ == "__main__":
    run(build, configure)
"""


def signature(pem, blob, version):
    key = load_pem_public_key(pem)
    need(isinstance(key, Ed25519PublicKey), 'Invalid release key')
    key.verify(blob[:64], blob[64:])
    prefix = f'quietshift/1\n{APP}\n{version}\n'.encode()
    need(blob[64:].startswith(prefix), 'Wrong application or version')
    return json.loads(blob[64+len(prefix):])


def image(doc, version, mode, blocks=None):
    origin = 2 if version == 4 else version
    header = dict(format='quietshift/native/1', version=version, origin=origin, framework='python',
                  entry='image/adapter.py', os='win32', arch='x64')
    need({k: v for k, v in doc.items() if k != 'entries'} == header, 'Image policy')
    files = original().copy()
    files['adapter.py'] = adapter(mode).encode()
    for filename in ['__init__.py', 'runtime.py', 'database.py', 'state.py']:
        files['quietshift_assist/'+filename] = (HERE/'quietshift_assist'/filename).read_bytes()
    if mode != 'bare':
        for filename in ['desk.py', 'hook.py']:
            files[filename] = (HERE/'ledger'/filename).read_bytes()
        files['edition.py'] = (HERE/f'ledger/{origin}.py').read_bytes()
    if mode == 'instrument':
        files['drive.py'] = (HERE/'tests/drive.py').read_bytes()
    entries = dict(doc['entries'])
    need(len(doc['entries']) == len(entries) and set(entries) == {'image/'+f for f in files}, 'Resource coverage')
    result = set()
    for name, body in files.items():
        digest = sha(body)
        need(entries['image/'+name] == dict(sha256=digest, size=len(body), blocks=[[len(body), digest]]), name)
        if blocks:
            need((blocks/(digest+'.qsb')).read_bytes() == body, 'Content mismatch '+name)
        result.add(digest+'.qsb')
    return result


def distribution(home):
    folder = home/'quietshift'
    pem = (folder/'release.pem').read_bytes()
    checked = {'base.qsapp.blocks': set(), 'versions/blocks': set()}
    for version in range(1, 5):
        doc = (json.loads((folder/'base.qsapp').read_bytes()) if version == 1 else
               signature(pem, (folder/f'versions/{version}.qsu').read_bytes(), version))
        key = 'base.qsapp.blocks' if version == 1 else 'versions/blocks'
        checked[key].update(image(doc, version, 'demo', folder/key))
    for name, keys in checked.items():
        need({f.name for f in (folder/name).iterdir()} == keys, 'Unknown or missing block')
    need({f.name for f in folder.iterdir()} == {'base.qsapp', 'base.qsapp.blocks', 'release.pem', 'versions',
                                                'config.json'}, 'Unexpected feed')
    need({f.name for f in (folder/'versions').iterdir()} == {'blocks', '2.qsu', '3.qsu', '4.qsu'}, 'Releases')
    need(json.loads((folder/'config.json').read_bytes()) == dict(runtime=dict(
        appId=APP, version=1, updateUrl='quietshift/versions/4.qsu', frameworks=['python'])), 'Runtime')
    need(json.loads((home/'assist.json').read_bytes()) == dict(id=APP, tray=False), 'Application id')
    print('Verified v1 to v4, all six source files, adapter, local key and signed blocks')
