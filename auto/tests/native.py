"""Compile both callers, then exercise only disposable copies of the client and cache."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

AUTO = Path(__file__).resolve().parents[1]
SUFFIX = '.exe' if os.name == 'nt' else ''
JS = """
const fs=require('node:fs'), path=require('node:path');
const f=require(process.argv[1]).fixture(process.argv[2]);
f.publish('1.0.1');
fs.copyFileSync(path.join(f.app,'base.qsu'),path.join(f.tmp,'manifest.qsu'));
"""
GO = """
package main
import (
    "fmt"
    "os"
    "context"
    "local.test/bridge/quietshift"
)
func main() {
    if len(os.Args)==2 {
        r,err:=quietshift.RefreshSDK(context.Background(),os.Args[1])
        if err!=nil {fmt.Fprintln(os.Stderr,err);os.Exit(3)}
        fmt.Println(r.Enabled,r.Policy,r.Active)
        return
    }
    data,err:=os.ReadFile(os.Args[4])
    if err!=nil {panic(err)}
    r,err:=quietshift.Inspect(context.Background(),os.Args[1],os.Args[2],os.Args[3],data)
    if err!=nil {fmt.Fprintln(os.Stderr,err);os.Exit(3)}
    fmt.Println(r.ID,r.SDK,r.Tag,r.Status,r.Digest)
}
"""
RUST = """
mod quietshift;
fn main() {
    let a:Vec<_>=std::env::args().collect();
    if a.len()==2 {
        match quietshift::refresh_sdk(a[1].as_ref()) {
            Ok(v)=>println!("{} {} {}",v["enabled"],v["policy"].as_str().unwrap(),v["active"].as_str().unwrap()),
            Err(e)=>{eprintln!("{e}");std::process::exit(3)}
        }
        return
    }
    let raw=std::fs::read(&a[4]).unwrap();
    match quietshift::inspect(a[1].as_ref(),&a[2],&a[3],&raw) {
        Ok(r)=>println!("{} {} {} {} {}",r["id"].as_str().unwrap(),r["sdk"].as_str().unwrap(),
            r["tag"].as_str().unwrap(),r["status"].as_str().unwrap(),r["digest"].as_str().unwrap()),
        Err(e)=>{eprintln!("{e}");std::process::exit(3)}
    }
}
"""


def compile_clients(tmp):
    src = AUTO/'native'
    (tmp/'go.mod').write_text('module local.test/bridge\n\ngo 1.22\n', encoding='utf-8')
    (tmp/'main.go').write_text(GO, encoding='utf-8')
    (tmp/'quietshift').mkdir()
    for p in src.glob('*.go'):
        shutil.copyfile(p, tmp/'quietshift'/p.name)
    go = tmp/('client'+SUFFIX)
    subprocess.run(['go', 'build', '-trimpath', '-o', go, '.'], cwd=tmp, check=True,
                   env={**os.environ, 'GOWORK': 'off', 'GOPROXY': 'off'})
    (tmp/'src').mkdir()
    (tmp/'src/main.rs').write_text(RUST, encoding='utf-8')
    shutil.copyfile(src/'quietshift.rs', tmp/'src/quietshift.rs')
    (tmp/'Cargo.toml').write_text(
        '[package]\nname="client"\nversion="0.1.0"\nedition="2021"\n'
        '[dependencies]\nserde_json="1"\nsha2="0.10"\n', encoding='utf-8')
    subprocess.run(['cargo', 'build', '--offline', '--quiet', '--target-dir', tmp/'target'], cwd=tmp, check=True)
    return {'Go': go, 'Rust': tmp/'target/debug'/('client'+SUFFIX)}


def test(tmp, cfg=None, qsu=None, current='v1.2.2', tag='v1.2.3'):
    clients = compile_clients(tmp)
    env = dict(os.environ, HOME=str(tmp), USERPROFILE=str(tmp), LOCALAPPDATA=str(tmp), QUIETSHIFT_NO_PROMPT='1')
    env.pop('QUIETSHIFT_SIGNING_KEY', None)
    subprocess.run(['node', '-e', JS, AUTO/'tests/sdk-fixture.cjs', tmp], env=env, cwd=tmp, check=True)
    src, out = tmp/'project', tmp/'调用 目录'
    node = Path(shutil.which('node')).resolve()
    if cfg is not None:
        shutil.copyfile(cfg, src/'quietshift.auto.json')
    else:
        qsu = tmp/'manifest.qsu'
    result = subprocess.run([node, AUTO/'quietshift-auto', 'bridge', out, '--sdk', 'compatible'],
                            cwd=src, env=env, check=True, capture_output=True)
    project = json.loads(result.stdout)['id']
    (out/'runtime').mkdir()
    shutil.copyfile(node, out/'runtime'/node.name)
    shutil.copymode(node, out/'runtime'/node.name)
    # Test only. No production trust root or application signing material is changed.
    shutil.copyfile(tmp/'installed/bootstrap/trust.json', out/'bootstrap/trust.json')
    raw = qsu.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    bad = tmp/'invalid.qsu'
    bad.write_bytes(bytes([raw[0] ^ 1]) + raw[1:])
    for name, client in clients.items():
        # Separate client profile. No application response or current version needed.
        client_home = tmp/('profile-'+name)
        client_home.mkdir()
        env['LOCALAPPDATA'] = str(client_home)
        check = subprocess.run([client, out], cwd=tmp, env=env, capture_output=True, timeout=40,
                               encoding='utf-8', check=True)
        if check.stdout.split() != ['true', 'compatible', '1.0.1']:
            raise RuntimeError((name, check.stdout, check.stderr))

        def invoke(app_id, here, file, reject=False):
            proc = subprocess.run([client, out, app_id, here, file], env=env, capture_output=True, cwd=tmp,
                                  timeout=40, encoding='utf-8')
            if reject:
                if proc.returncode != 3:
                    raise RuntimeError('Bad input accepted or client crashed')
            else:
                expected = [app_id, '1.0.1', tag, 'unchanged' if here == tag else 'available', digest]
                if proc.returncode or proc.stdout.split() != expected:
                    raise RuntimeError((name, proc.returncode, proc.stdout, proc.stderr, expected))

        invoke(project, current, qsu)
        invoke(project, tag, qsu)
        invoke(project, current, bad, True)
        invoke('wrong.app', current, qsu, True)
        print('PASS', name, project, tag, 'independent SDK 1.0.1, new/current, invalid signature and mismatched ID')


if __name__ == '__main__':
    args = argparse.ArgumentParser()
    args.add_argument('--config', type=Path)
    args.add_argument('--manifest', type=Path)
    args.add_argument('--current', default='v1.2.2')
    args.add_argument('--tag', default='v1.2.3')
    opt = args.parse_args()
    if bool(opt.config) != bool(opt.manifest):
        args.error('supply both --config and --manifest')
    with TemporaryDirectory(prefix='qs-bridge-') as directory:
        test(Path(directory).resolve(), opt.config, opt.manifest.resolve() if opt.manifest else None, opt.current, opt.tag)
