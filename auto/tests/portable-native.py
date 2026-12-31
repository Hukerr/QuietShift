"""Build disposable user processes. No UAC, services, public repository or production keys."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
WORKER = """package main
import ("fmt";"os")
var version="0"
func main(){if version=="3"{os.Exit(19)};fmt.Println("healthy",version)}
"""


def run(folder):
    env = dict(os.environ, GOWORK='off', CGO_ENABLED='0', GOPROXY='off', GOTOOLCHAIN='local')
    for key in ('GITHUB_TOKEN', 'GH_TOKEN', 'QUIETSHIFT_SIGNING_KEY'):
        env.pop(key, None)

    def command(*args):
        subprocess.run(args, cwd=folder, env=env, timeout=240, check=True)

    folder.mkdir(exist_ok=True)
    for item in ['app', 'bridge', 'feed1', 'feed2', 'feed3', 'feed4', 'feed5']:
        if (folder/item).exists():
            shutil.rmtree(folder/item)
    (folder/'fixture.pem').unlink(missing_ok=True)
    native = folder/'native'
    native.mkdir(exist_ok=True)
    for src in (HERE.parent/'native').glob('*.go'):
        shutil.copy(src, native)
    shutil.copy(HERE/'portable_test.go', native)
    (folder/'go.mod').write_text('module fixture\n\ngo 1.22\n')
    (folder/'worker.go').write_text(WORKER)
    for i in range(1, 6):
        command('go', 'build', '-trimpath', '-ldflags', f'-X main.version={i}', '-o', f'v{i}.exe', 'worker.go')
    command('node', HERE/'portable.cjs', folder)
    if os.name == 'nt':
        shutil.copy(HERE/'lock_windows_test.go', native)
        if os.environ.get('QS_TEST_ACL') == '1':
            acl = folder/'acl'
            acl.mkdir(exist_ok=True)
            for src in (HERE.parent/'native/acl').glob('*.go'):
                shutil.copy(src, acl)
            shutil.copy(HERE/'acl_windows_test.go', acl)
            command('go', 'mod', 'edit', '-require=golang.org/x/sys@v0.36.0')
            command('go', 'test', '-mod=mod', '-count=1', '-v', './acl')
    command('go', 'test', '-v', '-count=1', './native')
    # Compile and execute the documented release verification example unchanged.
    example = folder/'example'
    module = example/'internal/quietshift'
    module.mkdir(parents=True, exist_ok=True)
    (example/'go.mod').write_text('module example.com/nativeapp\n\ngo 1.22\n')
    shutil.copy(HERE.parent/'native/components.go', module)
    shutil.copy(HERE.parent/'native/examples/verify.go', example)
    invoke = ['go', 'run', '.', folder/'app/quietshift.auto.json', folder/'feed2', folder/'v2.exe']
    subprocess.run(invoke+['v1.0.1'], cwd=example, env=env, timeout=60, check=True)
    if not subprocess.run(invoke+['v1.0.0'], cwd=example, env=env, timeout=60, capture_output=True).returncode:
        raise AssertionError('Unexpected approval of an old tag')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='qs-native-') as work:
        run(Path(work).resolve())
