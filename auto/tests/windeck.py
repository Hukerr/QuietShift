"""Optional offline wire-compatibility test on Windows. Reads two pinned Git blobs only."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory


KIT = Path(__file__).resolve().parents[1] / 'quietshift-auto'
READERS = {
    'v10': ('3a74752e7cf20f8f72521789011fa57ad29d61e3', '1ec12a962a4cb2b3a70d988b480e8113aa7c77b4dc3cdb71dbeeef15a5af2695'),
    'v14': ('6e94cd8be4fb661121340bfac6fa3989b48da03a', '310aa75b2c6908592945277f26132ce6d66bf6cf032e0d2c3e47190867e6e986'),
}
# Use only the upstream's local-test verification mode. All system operations
# panic if invoked. The test exercises decode(), not PE or platform trust.
MAIN = r"""
#![allow(dead_code)]
use std::path::Path;
type Result<T> = std::result::Result<T, String>;
fn err(e:impl std::fmt::Display)->String { e.to_string() }
fn require(v:bool)->Result<()> { if v {Ok(())} else {Err("rejected".into())} }
mod platform {
    pub fn verify_host(_: &std::path::Path, _:u64) -> super::Result<()> { panic!() }
}
mod core { pub mod updater {
    use super::super::{Path,Result};
    pub fn held_digest(_: &str)->bool {false}
    pub fn held_version(v: &str)->bool {v=="0.2.16"}
    pub fn sha256_file_hex(_: &Path)->Result<String> {panic!()}
    pub fn validate_pe_file(_: &Path,_:bool)->Result<()> {panic!()}
    pub fn validate_pe_header_bytes(_: &[u8],_:u64,_:bool)->Result<()> {panic!()}
}}
#[path="../src-tauri/src/quietshift/v10.rs"] mod v10;
#[path="../src-tauri/src/quietshift/v14.rs"] mod v14;
fn main() {
    let read=|name:&str|std::fs::read(name).unwrap();
    let old=read("feed/latest.qsu");
    let new=read("feed/components.qsu");
    let mut damaged=old.clone();
    damaged[0]^=1;
    macro_rules! reader { ($image:ident) => {{
        let doc=$image::decode(&old).unwrap();
        assert_eq!($image::display(doc.version),"0.2.15");
        let digest=$image::digest(&read("project/migrate.exe"));
        assert_eq!(doc.path(Path::new("cache")), Path::new("cache").join(digest).join("windeck.exe"));
        assert!($image::decode(&damaged).is_err());
        assert!($image::decode(&new).is_err());
        assert!($image::decode(&read("held/latest.qsu")).is_err());
        println!("PASS {} original decoder, standalone v0.2.15 accepted, invalid signature / held / component set rejected",stringify!($image));
    }} }
    reader!(v10);
    reader!(v14);
}
"""


def test(repo, tmp):
    src = tmp/'src-tauri/src/quietshift'
    src.mkdir(parents=True)
    for name, (rev, expected) in READERS.items():
        code = subprocess.check_output(['git', '-C', repo, 'cat-file', 'blob',
                                        rev+':src-tauri/src/quietshift/image.rs'], timeout=15)
        if sha256(code).hexdigest() != expected:
            raise ValueError('Unexpected WinDeck parser')
        (src/(name+'.rs')).write_bytes(code)
    (tmp/'src').mkdir()
    (tmp/'src/main.rs').write_text(MAIN, encoding='utf-8')
    (tmp/'Cargo.toml').write_text('''[package]
name="qs-compat"
version="0.1.0"
edition="2021"
[features]
quietshift-local=[]
[dependencies]
serde_json="1"
sha2="0.10"
serde={version="1",features=["derive"]}
uuid={version="1",features=["v4"]}
base64ct={version="1",features=["alloc"]}
ed25519-dalek={version="2.2",features=["pkcs8"]}
''', encoding='utf-8')
    (tmp/'quietshift.auto.json').write_text('{"publicKey":"not-a-production-key"}', encoding='utf-8')
    app = tmp/'project'
    app.mkdir()
    env = dict(os.environ, HOME=str(tmp), USERPROFILE=str(tmp), LOCALAPPDATA=str(tmp),
               QUIETSHIFT_NO_PROMPT='1')
    for k in ('QUIETSHIFT_SIGNING_KEY', 'NODE_OPTIONS', 'NODE_PATH'):
        env.pop(k, None)

    def cli(*args):
        subprocess.run(['node', KIT, *args], cwd=app, env=env,
                       timeout=45, check=True, stdout=subprocess.PIPE)

    # Synthetic non-executable data large enough for the real host size check.
    (app/'windeck.exe').write_bytes(b'modern' * 65536)
    (app/'migrate.exe').write_bytes(b'old-abi' * 245760)
    (app/'setup.exe').write_bytes(b'test fixture')
    cli('init', 'https://updates.invalid/latest.qsu', '--kind', 'tauri',
        '--id', 'local.windeck.acceptance', '--entry', 'windeck.exe')
    spec = app/'quietshift.components.json'

    def pair(tag, folder):
        spec.write_text(json.dumps(dict(format='quietshift/components/1',
                        legacyBridge=dict(tag=tag, file='migrate.exe'),
                        components=[dict(id='host', role='app', version='release', files=['windeck.exe']),
                                    dict(id='setup', role='migration', version='release', files=['setup.exe'])])),
                        encoding='utf-8')
        cli('release', tag, tmp/folder)

    pair('v0.2.15', 'feed')
    pair('v0.2.16', 'held')
    subprocess.run(['cargo', 'run', '--quiet', '--offline', '--features', 'quietshift-local'],
                   cwd=tmp, timeout=180, check=True, env=dict(os.environ,
                   CARGO_TARGET_DIR=str(tmp/'target'), WINDECK_LOCAL_CONFIG=str(app/'quietshift.auto.json')))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repo', type=Path, help='WinDeck repository containing the tagged history')
    args = parser.parse_args()
    if os.name != 'nt':
        parser.error('The original WinDeck reader requires Windows.')
    with TemporaryDirectory(prefix='qs-windeck-abi-') as directory:
        test(args.repo.resolve(), Path(directory).resolve())
