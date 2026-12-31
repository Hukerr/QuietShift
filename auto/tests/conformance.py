"""One corpus, three independent offline decoders. No application's keys."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
GO = r"""
package main
import("bytes";"os";"encoding/json";q "vectors/native")
func main(){
 var v struct{
    Config struct{ID,PublicKey string}
    Previous []byte
    Cases []struct{Raw []byte;Contents [][]byte}
 }
 if err:=json.NewDecoder(os.Stdin).Decode(&v);err!=nil{panic(err)}
 trust,e:=q.NewTrust(v.Config.ID,v.Config.PublicKey);if e!=nil{panic(e)}
 old,e:=trust.VerifyComponents(v.Previous);if e!=nil{panic(e)}
 var answer []bool
 for _,test:=range v.Cases{
   record,e:=trust.VerifyComponents(test.Raw)
   if e==nil{_,e=q.CompareComponents(old,record)}
   if e==nil{
    i:=0
    for _,c:=range record.Components(){for _,name:=range c.Files{
      if e==nil{e=record.VerifyFile(name,bytes.NewReader(test.Contents[i]))}
      i++
    }}
   }
   answer=append(answer,e==nil)
 }
 json.NewEncoder(os.Stdout).Encode(answer)
}
"""
RUST = r"""
mod verification;
use base64ct::{Base64,Encoding};
use ed25519_dalek::VerifyingKey;
use serde_json::Value;
fn bytes(v:&Value)->Vec<u8>{Base64::decode_vec(v.as_str().unwrap()).unwrap()}
fn main(){
 let v:Value=serde_json::from_reader(std::io::stdin()).unwrap();
 let key=VerifyingKey::from_bytes(&bytes(&v["publicBytes"]).try_into().unwrap()).unwrap();
 let parse=|doc:&Value|verification::verify(&bytes(doc),v["config"]["id"].as_str().unwrap(),&key);
 let old=parse(&v["previous"]).unwrap();
 assert!(old.version()>0&&old.digest().len()==64);
 let answers:Vec<bool>=v["cases"].as_array().unwrap().iter().map(|test|{
   parse(&test["raw"]).and_then(|next|{
     old.check_upgrade(&next)?;
     for(i,name)in next.components().iter().flat_map(|c|c.files.iter()).enumerate(){
        next.verify_file(name,bytes(&test["contents"][i]).as_slice())?;
     }
     Ok(())
   }).is_ok()
 }).collect();
 println!("{}",serde_json::to_string(&answers).unwrap())
}
"""


def run(work, rust):
    raw = subprocess.check_output(['node', HERE/'vectors.cjs'])
    cases = json.loads(raw)['cases']
    assert len(cases) >= 25 and [c['name'] for c in cases if c['accept']] == ['ok', 'unchanged']
    work.mkdir(exist_ok=True)
    (work/'go.mod').write_text('module vectors\n\ngo 1.22\n')
    (work/'native').mkdir(exist_ok=True)
    shutil.copy(HERE.parent/'native/components.go', work/'native')
    (work/'main.go').write_text(GO)
    drivers = {'Go': ['go', 'run', '-trimpath', '.']}
    if rust:
        (work/'Cargo.toml').write_text("""[package]
name="vectors"
version="0.1.0"
edition="2021"
[profile.dev]
debug=0
[dependencies]
base64ct={version="1",features=["alloc"]}
ed25519-dalek="2.2"
sha2="0.10"
serde={version="1",features=["derive"]}
serde_json="1"
""")
        (work/'src').mkdir(exist_ok=True)
        shutil.copy(HERE.parent/'native/verification.rs', work/'src')
        (work/'src/main.rs').write_text(RUST)
        drivers['Rust'] = ['cargo', 'run', '--offline', '--quiet']
    for language, cmd in drivers.items():
        got = json.loads(subprocess.check_output(cmd, cwd=work, input=raw, timeout=240,
                                                 env=dict(os.environ, GOWORK='off')))
        assert len(got) == len(cases)
        for actual, case in zip(got, cases):
            if actual is not case['accept']:
                raise AssertionError((language, case['name'], actual))
        print(f'JS = {language} = expected on all {len(got)} cases')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--go-only', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='qs-vectors-') as folder:
        run(Path(folder), not args.go_only)
