"""Install from the local tgz with a fresh npm cache and then exercise both public surfaces."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import os
import shutil
import subprocess as sp

HERE = Path(__file__).resolve().parent


def run(work, archive, types):
    work.mkdir(parents=True)
    (work/'package.json').write_text('{"name":"trial","version":"1.0.0","private":true}', encoding='utf8')
    npm = shutil.which('npm')
    node = shutil.which('node')
    options = ['--prefix', work, '--ignore-scripts', '--offline', '--no-audit', '--no-fund', '--no-save']

    def check(*cmd, cwd=work, **kwargs):
        return sp.run(cmd, cwd=cwd, check=True, timeout=100, **kwargs)

    check(npm, 'install', *options, '--cache', work/'fresh-cache', archive)
    modules = work/'node_modules'
    lib = modules/'quietshift-rc'
    check(node, '-e', """const assert=require('node:assert/strict');
const sdk=require('quietshift-rc');
assert.deepEqual(Object.keys(sdk).sort(),['build','init','inspect','openClient','provision','refresh','scan']);
const origin=require('node:path').resolve('node_modules/quietshift-rc');
const local=require('node:module').createRequire(origin+'/index.cjs');
for(const name of ['quietshift','quietshift-native','quietshift-electron'])assert(local.resolve(name).startsWith(origin));""",
          env={**os.environ,'NODE_PATH':''})
    exe = modules/'.bin'/('qs.cmd' if os.name == 'nt' else 'qs')
    out = check(exe, '--version', stdout=sp.PIPE).stdout.decode('utf8').strip()
    if out != '1.0.0-rc.1':
        raise ValueError(out)
    # Execute the black-box CLI and project tests beside an unmodified copy of the installed tree.
    tests = work/'verify'
    shutil.copytree(lib, tests, ignore=shutil.ignore_patterns('.bin'))
    (tests/'tests').mkdir()
    files = ['project.test.cjs', 'control.test.cjs']
    for name in files:
        shutil.copyfile(HERE/name, tests/'tests'/name)
    check(node, '--test', *(tests/'tests'/name for name in files))
    if types:
        tooling = work/'type-tools'
        tooling.mkdir()
        (tooling/'package.json').write_text('{"private":true}', encoding='utf8')
        check(npm, 'install', '--prefix', tooling, *options[2:], 'typescript@5.9.3', '@types/node@24.19.2', cwd=tooling)
        shutil.copyfile(HERE/'use.ts', work/'use.ts')
        # Resolve @types/node from this consumer without changing the installed SDK.
        shutil.copytree(tooling/'node_modules/@types', modules/'@types')
        shutil.copytree(tooling/'node_modules/undici-types', modules/'undici-types')
        check(node, tooling/'node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--target', 'ES2022',
              '--module', 'Node16', '--moduleResolution', 'node16', '--types', 'node', '--typeRoots',
              'node_modules/@types', 'use.ts')
    print('PASS empty-cache offline install, exports, public qs command, CLI tests, strict types =', types)
    print(json.loads((lib/'package.json').read_bytes())['version'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('--work', type=Path)
    parser.add_argument('--types', action='store_true')
    opt = parser.parse_args()
    if opt.work:
        run(opt.work.resolve(), opt.package.resolve(), opt.types)
    else:
        with TemporaryDirectory(prefix='qstest-') as base:
            run(Path(base)/'离线 SDK', opt.package.resolve(), opt.types)
