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
BUNDLED = json.loads((AUTO/'quietshift-auto/package.json').read_bytes())['version']
prefix, patch = BUNDLED.split('-')[0].rsplit('.', 1)
NEXT = f'{prefix}.{int(patch)+1}'
JS = """
const fs=require('node:fs'), path=require('node:path');
const f=require(process.argv[1]).fixture(process.argv[2]);
f.publish(process.argv[3]);
fs.copyFileSync(path.join(f.app,'base.qsu'),path.join(f.tmp,'manifest.qsu'));
"""
GO = """
package main
import (
    "fmt"
    "time"
    "os"
    "context"
    "local.test/bridge/quietshift"
)
func main() {
    if len(os.Args)==3 && os.Args[2]=="watch" {
        dir,ctx:=os.Args[1],context.Background()
        network:=make(chan bool,10)
        var done time.Time
        calls:=0
        err:=quietshift.WatchSDK(ctx,dir,network,func(ctx context.Context) error {
            calls++
            switch calls {
            case 1:
                if s,e:=quietshift.RefreshSDK(ctx,dir);e!=nil||s.Active!="@NEXT@"{panic("cold SDK")}
                network<-false; network<-true; network<-true
                done=time.Now()
            case 2:
                if time.Since(done)<time.Second {panic("duplicate request")}
                done=time.Now()
                network<-false;network<-true;network<-true
                return fmt.Errorf("offline")
            case 3:
                if time.Since(done)>=time.Second {panic("lost reconnect")}
                close(network)
            default: panic("extra request")
            }
            return nil
        })
        if err!=nil {panic(err)}
        fmt.Println(calls)
        return
    }
    if len(os.Args)==3 && os.Args[2]=="checks" {
        dir,ctx:=os.Args[1],context.Background()
        set:=func(v string){if _,err:=quietshift.SetCheckInterval(ctx,dir,v);err!=nil {panic(err)}}
        plan:=func(n uint32,e string) quietshift.CheckPlan {
            x,err:=quietshift.PlanChecks(ctx,dir,n,e)
            if err!=nil {panic(err)}
            return x
        }
        set("1m")
        if p:=plan(2,"normal");p.IntervalMs!=60000||p.DelayMs==nil||*p.DelayMs<240000||*p.DelayMs>264000 {panic(p)}
        if _,err:=quietshift.SetCheckInterval(ctx,dir,"0s");err==nil {panic("bad interval")}
        if p:=plan(2,"online");p.Choice!="1m"||*p.DelayMs>2000 {panic(p)}
        set("off")
        if p:=plan(0,"startup");p.Enabled||p.DelayMs!=nil {panic(p)}
        set("default")
        if p:=plan(0,"normal");p.IntervalMs!=900000 {panic(p)}
        fmt.Println("PASS")
        return
    }
    if len(os.Args)==2 {
        r,err:=quietshift.RefreshSDK(context.Background(),os.Args[1])
        if err!=nil {fmt.Fprintln(os.Stderr,err);os.Exit(3)}
        fmt.Println(r.Enabled,r.Policy,r.Active)
        return
    }
    data,err:=os.ReadFile(os.Args[4])
    if err!=nil {panic(err)}
    call:=quietshift.Inspect
    if len(os.Args)>5 {call=quietshift.InspectCached}
    r,err:=call(context.Background(),os.Args[1],os.Args[2],os.Args[3],data)
    if err!=nil {fmt.Fprintln(os.Stderr,err);os.Exit(3)}
    fmt.Println(r.ID,r.SDK,r.Tag,r.Status,r.Digest)
}
"""
RUST = """
mod quietshift;
fn main() {
    let a:Vec<_>=std::env::args().collect();
    if a.len()==3 && a[2]=="watch" {
        let dir=a[1].as_ref();
        let (sender,rx)=std::sync::mpsc::channel();
        let mut sender=Some(sender);
        let mut end=std::time::Instant::now();
        let mut calls=0;
        quietshift::watch_sdk(dir,rx,||{
            calls+=1;
            match calls {
                1=>assert_eq!(quietshift::refresh_sdk(dir).unwrap()["active"],"@NEXT@"),
                2=>assert!(end.elapsed().as_millis()>=1000),
                3=>{
                    assert!(end.elapsed().as_millis()<1000);
                    drop(sender.take());
                    return Ok(());
                }
                _=>panic!("extra request"),
            }
            for value in [false,true,true] {sender.as_ref().unwrap().send(value).unwrap();}
            end=std::time::Instant::now();
            if calls==2 {return Err(std::io::Error::other("offline"));}
            Ok(())
        }).unwrap();
        println!("{calls}");
        return
    }
    if a.len()==3 && a[2]=="checks" {
        let dir=a[1].as_ref();
        let set=|v|quietshift::set_check_interval(dir,v).unwrap();
        let plan=|n,e|quietshift::plan_checks(dir,n,e).unwrap();
        set("1m");
        let check=plan(2,"normal");
        assert_eq!(check.interval_ms,60000);
        assert!((240000..=264000).contains(&check.delay_ms.unwrap()));
        assert!(quietshift::set_check_interval(dir,"0s").is_err());
        let check=plan(2,"online");
        assert_eq!(check.choice,"1m");
        assert!(check.delay_ms.unwrap()<=2000);
        set("off");
        assert!(plan(0,"startup").delay_ms.is_none());
        assert_eq!(set("default").default_interval,"15m");
        assert_eq!(plan(0,"normal").interval_ms,900000);
        println!("PASS");
        return
    }
    if a.len()==2 {
        match quietshift::refresh_sdk(a[1].as_ref()) {
            Ok(v)=>println!("{} {} {}",v["enabled"],v["policy"].as_str().unwrap(),v["active"].as_str().unwrap()),
            Err(e)=>{eprintln!("{e}");std::process::exit(3)}
        }
        return
    }
    let raw=std::fs::read(&a[4]).unwrap();
    let call=if a.len()>5 {quietshift::inspect_cached} else {quietshift::inspect};
    match call(a[1].as_ref(),&a[2],&a[3],&raw) {
        Ok(r)=>println!("{} {} {} {} {}",r["id"].as_str().unwrap(),r["sdk"].as_str().unwrap(),
            r["tag"].as_str().unwrap(),r["status"].as_str().unwrap(),r["digest"].as_str().unwrap()),
        Err(e)=>{eprintln!("{e}");std::process::exit(3)}
    }
}
"""


def compile_clients(tmp):
    src = AUTO/'native'
    (tmp/'go.mod').write_text('module local.test/bridge\n\ngo 1.22\n', encoding='utf-8')
    (tmp/'main.go').write_text(GO.replace('@NEXT@', NEXT), encoding='utf-8')
    (tmp/'quietshift').mkdir()
    for p in src.glob('*.go'):
        shutil.copyfile(p, tmp/'quietshift'/p.name)
    go = tmp/('client'+SUFFIX)
    subprocess.run(['go', 'build', '-trimpath', '-o', go, '.'], cwd=tmp, check=True,
                   env={**os.environ, 'GOWORK': 'off', 'GOPROXY': 'off'})
    (tmp/'src').mkdir()
    (tmp/'src/main.rs').write_text(RUST.replace('@NEXT@', NEXT), encoding='utf-8')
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
    subprocess.run(['node', '-e', JS, AUTO/'tests/sdk-fixture.cjs', tmp, NEXT], env=env, cwd=tmp, check=True)
    src, out = tmp/'project', tmp/'调用 目录'
    node = Path(shutil.which('node')).resolve()
    if cfg is not None:
        shutil.copyfile(cfg, src/'quietshift.auto.json')
    else:
        qsu = tmp/'manifest.qsu'
    result = subprocess.run([node, AUTO/'quietshift-auto', 'bridge', out, '--sdk', 'compatible',
                             '--sdk-interval', '1s'],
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
        config = out/'quietshift.auto.json'
        trusted = config.read_bytes()
        try:
            for policy, expected in [('off', 0), ('compatible', 3)]:
                doc = dict(json.loads(trusted), sdk=policy, checkInterval='off')
                config.write_bytes(json.dumps(doc).encode())
                run = subprocess.run([client, out, 'watch'], env=env, cwd=tmp, capture_output=True,
                                     encoding='utf-8', timeout=15, check=True)
                if run.stdout.strip() != str(expected):
                    raise RuntimeError((name, run.stdout, run.stderr))
        finally:
            config.write_bytes(trusted)
        print('PASS', name, 'disabled, independent startup, 1s, coalescing, recovery, stop')
        policy = subprocess.run([client, out, 'checks'], env=env, cwd=tmp, stdout=subprocess.PIPE,
                                timeout=40, encoding='utf-8', check=True)
        if policy.stdout.strip() != 'PASS':
            raise RuntimeError((name, policy.stdout))
        print('PASS', name, '1m, invalid edit, retry, online, off and reset')
        check = subprocess.run([client, out], cwd=tmp, env=env, capture_output=True, timeout=40,
                               encoding='utf-8', check=True)
        if check.stdout.split() != ['true', 'compatible', NEXT]:
            raise RuntimeError((name, check.stdout, check.stderr))

        def invoke(app_id, here, file, reject=False, cached=False):
            args = [client, out, app_id, here, file] + (['cached'] if cached else [])
            proc = subprocess.run(args, env=env, capture_output=True, cwd=tmp,
                                  timeout=40, encoding='utf-8')
            if reject:
                if proc.returncode != 3:
                    raise RuntimeError('Bad input accepted or client crashed')
            else:
                expected = [app_id, NEXT, tag, 'unchanged' if here == tag else 'available', digest]
                if proc.returncode or proc.stdout.split() != expected:
                    raise RuntimeError((name, proc.returncode, proc.stdout, proc.stderr, expected))

        invoke(project, current, qsu)
        invoke(project, tag, qsu)
        invoke(project, current, qsu, cached=True)
        invoke(project, current, bad, True, cached=True)
        invoke(project, current, bad, True)
        invoke('wrong.app', current, qsu, True)
        print('PASS', name, project, tag, 'independent SDK', NEXT, 'new/current, invalid signature and mismatched ID')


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
