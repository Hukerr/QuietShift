"""Static scan, project generation and local publication through the pinned native CLI."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

from .scan import inspect_package, linked

HERE = Path(__file__).resolve().parent
SDK = {
    'quietshift-0.6.0': 'b502a2ddc7c06f29837ea326eaf914244680221ec9db8c36a35828a59632828c',
    'quietshift-native-0.7.0': '4ba6fa38a0e091a7f733a0f1d1fed489a7c29156642cbd0c09b142a18ec7bc12',
}
RUNTIME = ('__init__.py', 'database.py', 'state.py', 'runtime.py')


def vendor(root):
    for name, digest in SDK.items():
        file = HERE / 'assets' / (name + '.tgz')
        if not file.is_file():
            file = HERE.parents[1] / 'dist' / file.name
        if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError('SDK 校验失败')
        with tarfile.open(file) as tgz:
            for item in tgz:
                path = Path(item.name)
                if path.parts[0] != 'package' or '..' in path.parts or not item.isfile():
                    raise ValueError('SDK 文件无效')
                dest = root / 'node_modules' / name.rsplit('-', 1)[0] / Path(*path.parts[1:])
                dest.parent.mkdir(parents=True, exist_ok=True)
                with dest.open('xb') as stream:
                    stream.write(tgz.extractfile(item).read())


def template(doc):
    app, = doc['roots']
    lines = ['from quietshift_assist.runtime import run', '', '', 'def build(session):',
             f"    from {app['module']} import {app['name']} as Window"]
    ctor = 'Window()'
    if doc['repositories']:
        repo, = doc['repositories']
        lines.append(f"    from {repo['module']} import {repo['name']} as Store")
        ctor = f"Window(session.sqlite(Store, 'application.db', {repo['attribute']!r}))"
    lines.append('    root = ' + ctor)
    if app['refresh']:
        lines.append('    session.refresh = root.refresh')
    if app['initial_focus']:
        lines.append(f"    session.initial_focus = vars(root).get({app['initial_focus']!r})")
    lines.extend(['    return root', '', '', 'def configure(session):', '    pass', '', '',
                  'if __name__ == "__main__":', '    run(build, configure)', ''])
    return '\n'.join(lines)


def dump(path, doc):
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + '\n', encoding='utf8', newline='\n')


def generate(source, dest, app_id):
    if not re.fullmatch('[a-z0-9][a-z0-9._-]{0,80}', app_id) or app_id.endswith('.'):
        raise ValueError('应用编号仅允许小写英文、数字、点、短横线和下划线')
    if dest.exists() or dest.is_symlink() or dest.resolve().is_relative_to(source.resolve()):
        raise ValueError('请在源码目录之外指定全新的输出目录')
    doc, data = inspect_package(source)
    if not doc['ready']:
        raise ValueError('此项目需要手工处理。请先运行 scan 查看阻断项。')
    dest = dest.absolute()
    dest.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=dest.parent, prefix='qs-generate-') as staging:
        root = Path(staging) / 'project'
        root.mkdir()
        vendor(root)
        for key, raw in data.items():
            target = root / 'image' / key
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open('xb') as f:
                f.write(raw)
        for name in RUNTIME:
            target = root / 'image/quietshift_assist' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(HERE / name, target)
        for name in ['system.py', 'shell.cjs', 'start.cjs', 'key.cjs']:
            shutil.copyfile(HERE / 'assets' / name, root / name)
        (root / 'image/adapter.py').write_text(template(doc), encoding='utf8', newline='\n')
        dump(root / 'assessment.json', doc)
        dump(root / 'assist.json', dict(id=app_id, tray=False))
        (root / '.gitignore').write_text('node_modules/\nquietshift/.release/\nquietshift/feed/\n', encoding='utf8')
        native(root, 'init', app_id, 'python', *paths(root))
        if dest.exists():
            raise FileExistsError(dest)
        root.rename(dest)
    return doc


def paths(root):
    image = root / 'image'
    if linked(image):
        raise ValueError('Linked image')
    names = ['image/adapter.py']
    for path in sorted(image.rglob('*')):
        if linked(path):
            raise ValueError('Linked resource')
        if path.suffix == '.py' and path.is_file():
            if path.stat().st_nlink != 1 or path.stat().st_size > 2**20:
                raise ValueError('Expected small unlinked modules')
            raw = path.read_bytes()
            if re.search(rb'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----', raw):
                raise ValueError('请从源码移除私钥')
            compile(raw, str(path), 'exec')
            name = path.relative_to(root).as_posix()
            if name != names[0]:
                names.append(name)
    return names


def node(root, *args, key=None):
    env = dict(os.environ)
    for name in ['NODE_OPTIONS', 'NODE_PATH', 'QUIETSHIFT_SIGNING_KEY']:
        env.pop(name, None)
    if key:
        env['QUIETSHIFT_SIGNING_KEY'] = str(key.resolve(strict=True))
    subprocess.run(['node', *args], cwd=root, env=env, check=True)


def native(root, *args, key=None):
    node(root, 'node_modules/quietshift-native/bin.cjs', *args, key=key)


def release(root, command, key, restore=None):
    root = root.resolve(strict=True)
    path = key.absolute()
    if (path.resolve().is_relative_to(root) or path.is_symlink() or not path.parent.is_dir()
            or path.exists() and (not path.is_file() or path.stat().st_nlink != 1)):
        raise ValueError('请将私钥保存在项目外的独立文件中')
    if command == 'build':
        native(root, 'target', 'python', *paths(root))
        node(root, 'key.cjs', path)
        native(root, 'build', '--base')
        return
    if not path.is_file() or not (root / 'quietshift/release.pem').is_file():
        raise ValueError('请先构建基线并保留原始签名密钥')
    if restore is not None:
        native(root, 'rollback', str(restore))
    else:
        native(root, 'target', 'python', *paths(root))
        native(root, 'build')
    native(root, 'sign', key=path)
    native(root, 'publish')


def host_python():
    # A standard Windows venv python.exe is a redirector. Its child owns the
    # window, so supervising the redirector fails the SDK's exact PID check.
    if os.name == 'nt' and sys.prefix != sys.base_prefix:
        import sysconfig
        base = Path(sys._base_executable).resolve(strict=True)
        site = Path(sysconfig.get_path('purelib')).resolve(strict=True)
        if not site.is_relative_to(Path(sys.prefix).resolve()) or not site.is_dir():
            raise ValueError('无法确认虚拟环境的包目录')
        return [base, site]
    return [sys.executable]


def main(argv=None):
    parser = argparse.ArgumentParser(prog='qs-assist', description='QuietShift · Python/Tk 桌面应用接入工具')
    sub = parser.add_subparsers(dest='command', required=True)
    for command in ('scan', 'init', 'build', 'publish', 'rollback', 'history', 'start'):
        p = sub.add_parser(command)
        p.add_argument('folder', type=Path)
        if command == 'scan':
            p.add_argument('--json', action='store_true')
        if command == 'init':
            p.add_argument('--id', required=True)
            p.add_argument('--out', type=Path, required=True)
        if command in ('build', 'publish', 'rollback'):
            p.add_argument('--key', type=Path, required=True)
        if command == 'rollback':
            p.add_argument('version', type=int)
    args = parser.parse_args(argv)
    try:
        folder = args.folder.absolute()
        if args.command == 'scan':
            doc, _ = inspect_package(folder)
            if args.json:
                print(json.dumps(doc, ensure_ascii=False, indent=2))
            else:
                print('可生成适配草稿' if doc['ready'] else '需手工处理', '·', len(doc['files']), '个 Python 模块')
                for row in doc['findings']:
                    print(f"{row['file']}:{row['line']}  {row['level']} {row['code']}  {row['suggestion']}")
            return 0 if doc['ready'] else 2
        if args.command == 'init':
            doc = generate(folder, args.out, args.id)
            print(args.out / 'image/adapter.py', '请复核 assessment.json 中的', len(doc['findings']), '项提示')
        elif args.command == 'start':
            node(folder, 'start.cjs', *host_python())
        elif args.command == 'history':
            native(folder, 'history', '--verify')
        else:
            release(folder, args.command, args.key, getattr(args, 'version', None))
        return 0
    except (ValueError, OSError, SyntaxError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__ == '__main__':
    sys.exit(main())
