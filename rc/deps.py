"""Use immutable release packages. Never install from a registry or modify the source SDKs."""
from pathlib import Path
from zipfile import ZipFile
import hashlib

HERE = Path(__file__).resolve().parent
DIST = HERE.parent / 'dist'
STUDIO = 'quietshift-studio-0.9.0-server.zip'
ASSIST = 'quietshift_assist-0.9.8-py3-none-any.whl'
HASHES = {
    STUDIO: 'b8defd5c325a582ca39a8d6c39774a24418555ca0b2e52b95fd5cf958da3efa6',
    ASSIST: '5bf35bc172b285ed413afc761831f4e8c60a09330edbcb8f1a4cbb1433187eb9',
}


def contents():
    for archive, checksum in HASHES.items():
        file = DIST / archive
        if hashlib.sha256(file.read_bytes()).hexdigest() != checksum:
            raise ValueError('Unexpected SDK bytes ' + archive)
        with ZipFile(file) as z:
            for name in z.namelist():
                raw = z.read(name)
                if archive == ASSIST:
                    if name.startswith('quietshift_assist/'):
                        yield 'engine/assist/' + name, raw
                elif name.startswith('node_modules/'):
                    yield name, raw
                elif name.startswith(('sample/', 'ui/')) or name.endswith(('.cjs', '.ps1')):
                    if name == 'ui/view.js':
                        raw = raw.replace(b'v0.9.0', b'1.0 RC1')
                        raw = raw.replace('配合交付目录中的 client.cjs 使用，具体步骤见接入指南。配置变更后，需要重新分发到客户端。'.encode(),
                                          '使用 qs install 安装，使用 qs start 启动。要参加健康投票，请到「发布保护」为每台设备单独登记并启用 --report。'.encode())
                        for key in ('reader.js', 'studio-ui.js'):
                            raw += b'\n' + (HERE / key).read_bytes()
                    if name == 'ui/index.html':
                        raw = raw.replace(b'<title>QuietShift Studio', b'<title>QuietShift Studio RC1')
                    if name == 'ui/studio.css':
                        raw += b'\n' + (HERE / 'studio-ui.css').read_bytes()
                    yield 'engine/studio/' + name, raw


def prepare():
    files = dict(contents())
    for name, data in files.items():
        path = HERE / name
        path.parent.mkdir(exist_ok=True, parents=True)
        if path.is_symlink() or path.resolve() != path or path.exists() and path.stat().st_nlink != 1:
            raise ValueError('Unexpected dependency path')
        if not path.exists() or path.read_bytes() != data:
            path.write_bytes(data)
    print('PASS', len(files), 'pinned assets from Studio 0.9.0 and Assist 0.9.8')


if __name__ == '__main__':
    prepare()
