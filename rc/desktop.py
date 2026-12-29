"""Rebuild the portable kit with two launcher EXEs and three unsigned Studio inputs."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import os
import shutil
import subprocess as sp
import sys

from package import DIST, HERE, ROOT, VERSION, need, plain, digest, materialize, sources

sys.path.insert(0, str(ROOT/'assist'))
from upstream import extract, files as upstream, LICENSE  # noqa: E402

NAME = 'QuietShift-'+VERSION+'-win-x64'
DONOR = DIST/'QuietShift-Assist-0.9.8-win-x64'
RUNTIME = 'be6a3a65a51724aff085fbddc5aa688debb0fba799f7746878655348fcb207f2'
APP_ID = 'quietshift.demo.ledger'
EDITION = ROOT/'assist/ledger'
RELEASES = ['01-支出总览', '02-分类小计', '03-单笔分析']
EXES = ['QuietShift Studio.exe', '体验发布.exe']
ASSETS = ['demo.cjs', 'START.md', 'qs.cmd']


def inventory(folder):
    mapping = {}
    for path in sorted(folder.rglob('*')):
        need(not path.is_symlink() and path.absolute() == path.resolve(), 'Link '+str(path))
        if path.is_file():
            mapping[path.relative_to(folder).as_posix()] = digest(plain(path))
    return mapping


def runtime(donor):
    assets = {section+'/'+key: value for section in ['python', 'runtime', 'licenses']
              for key, value in inventory(donor/section).items() if key != 'Expense-Tracker.txt'}
    need(len(assets) == 990 and digest(json.dumps(assets, sort_keys=True).encode()) == RUNTIME,
         'Runtime mismatch, use the unpacked Assist 0.9.8 x64 release')
    return assets


def launchers():
    kits = Path(os.environ['ProgramFiles(x86)'])/'Windows Kits/10/bin'
    resource = max(kits.glob('*/x64/rc.exe'))
    with TemporaryDirectory(prefix='qs-icons-') as tmp:
        d = Path(tmp)
        shutil.copyfile(HERE/'launcher.rs', d/'launcher.rs')
        for name, icon in zip(EXES, [HERE/'studio.ico', ROOT/'assist/tour.ico'], strict=True):
            shutil.copyfile(icon, d/'icon.ico')
            (d/'icon.rc').write_bytes(b'1 ICON "icon.ico"\r\n')
            sp.run([resource, '/nologo', 'icon.rc'], cwd=d, check=True)
            sp.run(['rustc', '--edition=2021', '-C', 'opt-level=s', '-C', 'strip=symbols', '-C', 'link-arg=/Brepro',
                    '-C', 'link-arg=icon.res', '-o', 'app.exe', *(['--cfg', 'demo'] if name == EXES[1] else []),
                    'launcher.rs'], cwd=d, check=True)
            raw = plain(d/'app.exe')
            need(all(str(loc).encode(codec) not in raw for loc in [d, ROOT, Path.home()]
                     for codec in ('utf-16le', 'utf8')), 'Absolute path in launcher')
            yield name, raw


def samples(directory, code):
    with TemporaryDirectory(prefix='qs-demo-') as tmp:
        root = Path(tmp)
        folder = root/'app'

        def qs(*args):
            return json.loads(sp.check_output([code/'runtime/node.exe', code/'rc/cli.cjs', *args],
                                              cwd=root, timeout=50))

        source = extract(root)
        info = qs('init', source, '--id', APP_ID, '--kind', 'assist', '--out', folder,
                  '--python', code/'python/python.exe')
        need(info['mode'] == 'assist' and info['files'] == 11, 'Unrecognized ledger')
        project = directory/'简账项目'
        project.mkdir()
        image = project/'image'
        shutil.copytree(folder/'image', image)
        need(all(plain(image/'expense_tracker'/name) == original for name, original in upstream().items()),
             'Upstream drift')
        shutil.copyfile(folder/'assessment.json', project/'assessment.json')
        cfg = json.loads(plain(folder/'quietshift.project.json'))
        cfg['files'].extend(['image/desk.py', 'image/hook.py', 'image/edition.py'])
        (project/'quietshift.project.json').write_text(json.dumps(cfg, indent=2)+'\n', encoding='utf8', newline='\n')
        for f in ['desk.py', 'hook.py']:
            shutil.copyfile(EDITION/f, image/f)
        adapter = image/'adapter.py'
        old = '    session.refresh = root.refresh'
        source_text = adapter.read_text('utf8')
        need(source_text.count(old) == 1, 'Unexpected Assist template')
        adapter.write_text(source_text.replace(old, '    from hook import attach\n    attach(root, session)\n'+old),
                           encoding='utf8', newline='\n')
        for i, label in enumerate(RELEASES, 1):
            shutil.copyfile(EDITION/f'{i}.py', image/'edition.py')
            result = qs('build', project, '--out', directory/'示例更新'/(label+'.qsrelease'))
            need(result['id'] == APP_ID and result['files'] == 14, 'Unexpected client input')
        shutil.copyfile(EDITION/'1.py', image/'edition.py')


def static():
    files = {'rc/'+name: raw for name, raw in sources().items()}
    files.update({name: plain(HERE/name) for name in ASSETS})
    files['licenses/Expense-Tracker.txt'] = plain(LICENSE)
    files.update(launchers())
    return files


def check(app):
    expected = runtime(app)
    expected.update({k: digest(v) for k, v in static().items()})
    actual = inventory(app)
    need(all(actual.get(k) == v for k, v in expected.items()), 'Application distribution mismatch')
    with TemporaryDirectory(prefix='qs-check-') as tmp:
        samples(Path(tmp), app)
        expected.update(inventory(Path(tmp)))
    need(expected == actual, 'Unexpected file or stale ledger project')
    print('PASS portable', len(actual), 'files, 3 rebuilt .qsrelease inputs, 2 rebuilt launchers')


def assemble(dest, donor):
    dest.parent.mkdir(parents=True, exist_ok=True)
    need(not dest.exists(), 'Choose an unused output directory')
    with TemporaryDirectory(dir=dest.parent, prefix='qs-app-') as tmp:
        stage = Path(tmp)/'app'
        materialize(stage, static())
        for name in runtime(donor):
            (stage/name).parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(donor/name, stage/name)
        samples(stage, stage)
        check(stage)
        stage.rename(dest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, default=DIST)
    parser.add_argument('--runtime', type=Path, default=DONOR)
    parser.add_argument('--verify', action='store_true')
    arg = parser.parse_args()
    product = arg.out.resolve()/NAME
    if arg.verify:
        check(product)
    else:
        assemble(product, arg.runtime.resolve())
