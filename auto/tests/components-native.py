"""Exercise the shipped Rust client, Go receiver and a real signed TLS feed without elevating."""
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading

from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_pem_public_key

AUTO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(AUTO.parent/'integration/tests'))
from customer import certificate  # noqa: E402

CLI = AUTO/'quietshift-auto'
EXE = '.exe' if os.name == 'nt' else ''
CLIENT = r"""
mod components;
mod admin;
mod migration;
use base64ct::{Encoding,Base64};
use ed25519_dalek::{VerifyingKey,pkcs8::DecodePublicKey};
use admin::verified_admin;
use components::ComponentSession;
use serde_json::Value;
use std::path::Path;

fn worker(set: &Value) -> String {
    let admin = set["components"].as_array().unwrap().iter().find(|c| c["role"] == "admin").unwrap();
    assert_eq!(admin["scope"],"machine");
    let file=Path::new(admin["entry"].as_str().unwrap());
    assert!(file.starts_with(set["machineRoot"].as_str().unwrap()));
    // Run only locally compiled test fixtures as the current test user.
    let reply=std::process::Command::new(file).output().unwrap();
    assert!(reply.status.success());
    let s=String::from_utf8(reply.stdout).unwrap();
    if s.starts_with("malformed request: unknown variant `streaming`") {
        println!("PASS reproduced {}",s.trim_end());
        return "old".into();
    }
    s.trim_end().into()
}

fn test_migration(key:&VerifyingKey,feed:&Path,case:&str) {
    use migration::{Policy,Migration::*};
    let home=feed.parent().unwrap().join("migration");
    std::fs::create_dir_all(&home).unwrap();
    let mut blocks=0;
    let mut prompts=0;
    let result=migration::migrate(
        Policy{id:"test.worker",key,minimum:if case=="older"{2000017}else{2000015},
               home:&home,retry:case=="retry"},
        |relative,limit|{
            assert!(relative=="components.qsu" || relative.starts_with("blocks/"));
            let mut bytes=std::fs::read(feed.join(relative))?;
            assert!(bytes.len()<=limit);
            if relative.starts_with("blocks/") {
                blocks+=1;
                assert_eq!(bytes,b"standalone setup");
                if case=="broken" {bytes[0]^=1;}
            } else if case=="forged" {bytes[0]^=1;}
            Ok(bytes)
        },
        |file,seq,_|{assert_eq!(seq,2000015);assert_eq!(std::fs::read(file)?,b"standalone setup");Ok(case!="untrusted")},
        ||case!="busy",
        |file,_,_|{
            prompts+=1;
            #[cfg(windows)]
            assert!(std::fs::OpenOptions::new().write(true).open(file).is_err());
            assert_eq!(std::fs::read(file)?,b"standalone setup");
            Ok(case=="retry")
        });
    match case {
        "older"|"forged"|"broken"|"untrusted"=>assert!(result.is_err()),
        "busy"=>assert_eq!(result.unwrap(),Deferred),
        "denied"|"restart"=>assert_eq!(result.unwrap(),Declined),
        "retry"=>assert_eq!(result.unwrap(),Installed),
        "done"=>assert_eq!(result.unwrap(),AlreadyInstalled),
        _=>panic!()
    }
    assert_eq!(prompts,if matches!(case,"denied"|"retry"){1}else{0});
    assert_eq!(blocks,if matches!(case,"older"|"forged"|"restart"|"done"){0}else{1});
    assert!(!std::fs::read_dir(&home).unwrap().any(|p|p.unwrap().file_name().to_string_lossy().starts_with("stage-")));
}

fn main() {
    let a:Vec<_>=std::env::args().collect();
    let dir = Path::new(&a[1]);
    let trust:Value=serde_json::from_slice(&std::fs::read(dir.join("quietshift.auto.json")).unwrap()).unwrap();
    let der=trust["publicKey"].as_str().unwrap().lines().filter(|l|!l.starts_with('-')).collect::<String>();
    let key=VerifyingKey::from_public_key_der(&Base64::decode_vec(&der).unwrap()).unwrap();
    if a[2]=="migrate" {return test_migration(&key,Path::new(&a[3]),&a[4]);}
    let streaming=|set:&Value|verified_admin(dir,"test.worker",&key,set,"worker",[0,2,12],
        |file,tag|tag=="v0.2.12" && file.file_name().unwrap()=="worker.exe");
    let mut client = ComponentSession::open(dir,None).unwrap();
    if a[2]=="cold" {
        assert_eq!(client.current()["tag"], "v0.2.15");
        assert_eq!(worker(client.current()), "streaming");
        streaming(client.current()).unwrap();
        assert_eq!(client.failed_boot().unwrap()["tag"], "v0.2.10");
        assert_eq!(worker(client.current()), "old");
        return;
    }
    assert_eq!(client.current()["tag"], "v0.2.10");
    assert_eq!(worker(client.current()), "old");
    assert!(streaming(client.current()).is_err());
    let proposal=client.stage(false).unwrap();
    if a[2]=="blocked" {
        assert_eq!(proposal["status"], "blocked");
        return;
    }
    assert_eq!(proposal["status"], "trial");
    let set=&proposal["set"];
    assert_eq!(worker(set), "streaming");
    let trusted=streaming(set).unwrap();
    assert!(verified_admin(dir,"test.worker",&key,set,"worker",[0,2,13],|_,_|true).is_err());
    assert!(verified_admin(dir,"test.other",&key,set,"worker",[0,2,12],|_,_|true).is_err());
    assert!(verified_admin(dir,"test.worker",&key,set,"worker",[0,2,12],|_,_|false).is_err());
    let mut wrong=set.clone();
    wrong["machineRoot"]=serde_json::json!("evil");
    wrong["components"][1]["entry"]=serde_json::json!("bad.exe");
    assert_eq!(trusted,streaming(&wrong).unwrap());
    let extra=trusted.with_file_name("rogue.dll");
    std::fs::write(&extra,b"extra").unwrap();
    assert!(streaming(set).is_err());
    std::fs::remove_file(&extra).unwrap();
    let original=std::fs::read(&trusted).unwrap();
    std::fs::write(&trusted,b"tampering").unwrap();
    assert!(streaming(set).is_err());
    std::fs::write(&trusted,original).unwrap();
    assert_eq!(worker(client.current()), "old");
    let healthy=a[2]=="approve";
    let set=client.finish(healthy).unwrap();
    assert_eq!(set["tag"], if healthy {"v0.2.15"} else {"v0.2.10"});
    assert_eq!(worker(set), if healthy {"streaming"} else {"old"});
}
"""


# Two harmless fixture programs compiled against distinct versions of a typed
# protocol. They only deserialize an in-memory request and print the result.
WORKER = r"""
#[derive(serde::Deserialize)]
#[serde(tag="kind",rename_all="snake_case")]
enum Operation {
    Inspect,
    #[cfg(not(feature="legacy"))]
    Streaming,
}
fn main() {
    match serde_json::from_str::<Operation>(r#"{"kind":"streaming"}"#) {
        Ok(_) => println!("streaming"),
        Err(e) => println!("malformed request: {e}"),
    }
}
"""


def write(path, data):
    path.write_text(json.dumps(data), encoding='utf-8')


def signed_packet(file, folder, key):
    raw = file.read_bytes()
    key.verify(raw[:64], raw[64:])
    magic, app, seq, body = raw[64:].split(b'\n', 3)
    if magic != b'quietshift/1' or app != b'test.worker':
        raise ValueError('identity')
    doc = json.loads(body)
    worker = dict(doc['image']['entries'])['worker.exe']
    files = [dict(name='worker.exe', size=worker['size'], sha256=worker['sha256'], exec=True)]
    content = json.dumps(files, separators=(',', ':')).encode()
    target = doc['image']['os']+'-'+doc['image']['arch']
    message = b'\n'.join([b'quietshift/protected/1', app, target.encode(), seq, content])
    signature = base64.b64decode(doc['authorization'], validate=True)
    key.verify(signature, message)
    write(folder/'test-trust.json', dict(ID=app.decode(), Target=target, Minimum=int(seq),
          Public=base64.b64encode(key.public_bytes(Encoding.Raw, PublicFormat.Raw)).decode()))
    data = b''.join((file.parent/'blocks'/(h+'.qsb')).read_bytes() for _, h in worker['blocks'])
    signed = signature+message
    (folder/'test-packet.bin').write_bytes(len(signed).to_bytes(4, 'big')+signed+data)
    return folder/'component-machine'/hashlib.sha256(content).hexdigest()/'worker.exe'


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def exercise(tmp):
    app, bundle, feed = tmp/'project', tmp/'运行 目录', tmp/'feed'
    for d in (app, feed):
        d.mkdir()
    env = dict(os.environ, HOME=str(tmp), USERPROFILE=str(tmp), LOCALAPPDATA=str(tmp),
               QUIETSHIFT_NO_PROMPT='1', GO111MODULE='off', GOWORK='off', CGO_ENABLED='0')
    for name in ('QUIETSHIFT_SIGNING_KEY', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_TLS_REJECT_UNAUTHORIZED'):
        env.pop(name, None)
    # Keep compiler toolchains outside the disposable application home.
    def command(args, cwd=app, **opts):
        return subprocess.run(args, check=True, cwd=cwd, timeout=120, **opts)

    def cli(*args):
        return json.loads(command(['node', CLI, *args], env=env, stdout=subprocess.PIPE).stdout)

    rust = tmp/'native'
    rust.mkdir()
    (rust/'src').mkdir()
    shutil.copyfile(AUTO/'native/components.rs', rust/'src/components.rs')
    shutil.copyfile(AUTO/'native/admin.rs', rust/'src/admin.rs')
    shutil.copyfile(AUTO/'native/migration.rs', rust/'src/migration.rs')
    (rust/'src/main.rs').write_text(CLIENT, encoding='utf-8')
    (rust/'src/bin').mkdir()
    (rust/'src/bin/worker.rs').write_text(WORKER, encoding='utf-8')
    (rust/'Cargo.toml').write_text('[package]\nname="qsclient"\nversion="0.1.0"\nedition="2021"\n'
                                   '[features]\nlegacy=[]\n[profile.dev]\ndebug=0\n[dependencies]\nserde_json="1"\nsha2="0.10"\n'
                                   'serde={version="1",features=["derive"]}\nuuid={version="1",features=["v4"]}\n'
                                   'base64ct={version="1",features=["alloc"]}\n'
                                   'ed25519-dalek={version="2.2",features=["pkcs8"]}\n', encoding='utf-8')
    command(['cargo','build','--offline','--quiet','--target-dir',rust/'target'],rust)
    worker_exe = rust/'target/debug'/('worker'+EXE)
    new_worker = worker_exe.read_bytes()
    command(['cargo','build','--offline','--quiet','--bin','worker','--features','legacy',
             '--target-dir',rust/'target'],rust)
    old_worker = worker_exe.read_bytes()
    if new_worker == old_worker:
        raise ValueError('worker variants')
    gate = tmp/'gate'
    shutil.copytree(CLI/'components/gate', gate)
    shutil.copyfile(AUTO/'tests/gate_test.go', gate/'gate_test.go')
    receiver = tmp/('receiver'+EXE)
    command(['go','test','-c','-o',receiver,'.'],gate,
            env=dict(os.environ, GO111MODULE='off', CGO_ENABLED='0', GOWORK='off'))
    certificate(tmp)
    server = http.server.ThreadingHTTPServer(('127.0.0.1',0),
             lambda *a, **kw: Handler(*a, directory=feed, **kw))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(tmp/'loopback.pem',tmp/'tls-key.pem')
    server.socket = context.wrap_socket(server.socket,server_side=True)
    thread = threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    client = rust/'target/debug'/('qsclient'+EXE)

    def check(action):
        command([client,bundle,action],env=env)
        print('PASS Rust', action)

    def project(n):
        v = 'v0.2.'+str(n)
        (app/'app.exe').write_bytes(v.encode())
        (app/'setup.exe').write_bytes(b'standalone setup')
        (app/'worker.exe').write_bytes(old_worker if n == 10 else new_worker)
        minimum = 'v0.2.10' if n == 10 else 'v0.2.12'
        write(app/'quietshift.components.json',dict(format='quietshift/components/1',components=[
            dict(id='host',role='app',version='release',files=['app.exe'],requires=dict(worker=minimum)),
            dict(id='worker',role='admin',scope='machine',version=minimum,files=['worker.exe']),
            dict(id='setup',role='migration',version='release',files=['setup.exe'])]))
        return v

    try:
        first = project(10)
        cli('init',f'https://127.0.0.1:{server.server_port}/latest.qsu','--kind','tauri',
            '--entry','app.exe','--id','test.worker')
        cli('bundle',first,bundle)
        # Compile & pin a real gate, but NEVER execute it in the tests.
        gate_bin = cli('gate',first,bundle,tmp/'other-protected-install')
        if cli('pin-gate',bundle)['gateSha256'] != gate_bin['sha256']:
            raise ValueError('wrong pin')
        if not cli('doctor','--installed',bundle,'--expect','components')['installed']['gatePinned']:
            raise ValueError('missing gate')
        Path(gate_bin['file']).unlink()
        (bundle/'component-policy.json').unlink()
        node = Path(shutil.which('node')).resolve()
        (bundle/'runtime').mkdir()
        shutil.copy(node, bundle/'runtime'/('node'+EXE))
        # Test-only TLS trust in the disposable launcher, never change OS roots.
        start = bundle/'start.cjs'
        pem = json.dumps((tmp/'loopback.pem').read_text('ascii'))
        start.write_bytes(("require('node:tls').setDefaultCACertificates(["+pem+"]);\n").encode()+start.read_bytes())
        key = load_pem_public_key(json.loads((app/'quietshift.auto.json').read_bytes())['publicKey'].encode())
        cli('release',project(14),feed)
        for case in ('older', 'forged', 'broken', 'untrusted', 'busy', 'denied', 'restart', 'retry', 'done'):
            command([client, bundle, 'migrate', feed, case], env=env)
        print('PASS single-file Rust migration (no Node), 9 decisions, simulated installer')
        worker = signed_packet(feed/'components.qsu',bundle,key)
        command([receiver,'-test.v'],env=dict(env,QS_TEST_CATALOG=str(bundle)))
        if worker.read_bytes() != new_worker:
            raise ValueError('wrong worker payload')
        check('reject')
        check('blocked')
        cli('release',project(15),feed)
        check('approve')
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    check('cold')
    print('PASS HTTPS, old worker retained, 0.2.14 rejected, 0.2.15 committed, offline cold fallback')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='qs-component-') as work:
        exercise(Path(work).resolve())
