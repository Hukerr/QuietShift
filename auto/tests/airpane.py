"""Optional Windows x64 compatibility check. Compile only pinned, disposable copies."""
import hashlib
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

AUTO = Path(__file__).resolve().parents[1] / 'quietshift-auto'
NEW = '5692affc5a9943a940fa79f4afd46b946698b37c'
OLD = {
    '1.5.0': ('3301ec58dd73790be5a0a1b6eb2f00b732c60bfa',
              '32deb265fc10e0703a24839456ab3ce102e009ad842277a973ed79824ac325f7'),
    '1.5.1': ('72f034e114c245959947df86988223ff88dcb41d',
              'db83dd561ad40428f1e8e7434cb71c9601583313ff6bb782cbc78a21cba2cd1d'),
}

SIGN = """
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const [kit,dir,feed]=process.argv.slice(1);
const {inspect}=require('./tools/inspect-quietshift.cjs');
const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
const config={...require('./quietshift.auto.json'),publicKey:publicKey.export({format:'pem',type:'spki'})};
const spec={...require('./quietshift.components.json'),portable:{legacy:true,sameImage:['host','standby']}};
fs.mkdirSync(dir);
fs.copyFileSync('dist/AirPane.exe',path.join(dir,'AirPane.exe'));
inspect(fs.readFileSync('dist/AirPane.exe'),dir);
fs.copyFileSync('quietshift.project.json',path.join(dir,'quietshift.project.json'));
fs.writeFileSync(path.join(dir,'quietshift.auto.json'),JSON.stringify(config));
fs.writeFileSync(path.join(dir,'quietshift.components.json'),JSON.stringify(spec));
const key=path.join(path.dirname(feed),'fixture.pem');
fs.writeFileSync(key,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
require(kit).release(dir,'v1.5.2',feed,key).then(result=>{
  fs.writeFileSync(path.join(feed,'public.pem'),config.publicKey);
  console.log('Paired',result.tag,result.sha256,result.legacySha256);
});
"""


def run(repo, work):
    env = dict(os.environ, GIT_TERMINAL_PROMPT='0', GIT_ALLOW_PROTOCOL='file',
               QUIETSHIFT_NO_PROMPT='1', CGO_ENABLED='0', GOPROXY='off', QS_FEED=str(work/'feed'))
    for key in ('QUIETSHIFT_SIGNING_KEY', 'GITHUB_TOKEN', 'GH_TOKEN', 'GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE'):
        env.pop(key, None)

    def cmd(folder, *args):
        subprocess.run(args, env=env, cwd=folder, timeout=240, check=True)

    def extract(version, ref):
        dest = work/version
        cmd(repo, 'git', 'archive', '--format=zip', '-o', work/'stage.zip', ref)
        with zipfile.ZipFile(work/'stage.zip') as z:
            z.extractall(dest)
        return dest

    app = extract('1.5.2', NEW)
    cmd(app, 'pwsh', '-NoProfile', '-File', 'build.ps1')
    cmd(app, 'node', '-e', SIGN, AUTO, work/'payload', work/'feed')
    original = (app/'tests/quietshift/legacy_blocks.go.in').read_text('utf8')
    for version, (ref, digest) in OLD.items():
        exe = repo/f'dist/AirPane-v{version}.exe'
        if hashlib.sha256(exe.read_bytes()).hexdigest() != digest:
            raise ValueError('Unexpected reference executable')
        env['QS_PREVIOUS'] = str(exe)
        prior = extract(version, ref)
        sig, size = ('bound int', 'bound') if version == '1.5.0' else ('buf []byte', 'len(buf)')
        test = original.replace('LIMIT_ARG', sig).replace('LIMIT_BYTES', size)
        (prior/'internal/updater/portable_test.go').write_text(test, 'utf8')
        cmd(prior, 'go', 'test', '-count=1', '-v', '-run', '^TestShippingBytes$', './internal/updater')
    # Feed the same pair back into the deployed 1.5.2 Go implementation.
    test = original.split('calls := 0')[0].replace('"context"', '') + """
    pair, err := os.ReadFile(filepath.Join(feed, "components.qsu"))
    if err != nil {t.Fatal(err)}
    set, err := c.decodeSet(pair, img)
    if err != nil {t.Fatal(err)}
    exe := filepath.Join(feed, "..", "payload", "AirPane.exe")
    if err = validateImage(exe, img); err != nil {t.Fatal(err)}
    if err = set.checkEmbedded(exe); err != nil {t.Fatal(err)}
}
"""
    check = app/'internal/qscheck'
    check.mkdir()
    shutil.copy(AUTO.parent/'native/components.go', check)
    test = test.replace('import (', 'import (\n qs "airpane/internal/qscheck"\n')[:-2] + """
    trust, err := qs.NewTrust("app.hukerr.airpane",string(key))
    if err != nil {t.Fatal(err)}
    native, err := trust.VerifyPair(pair, raw)
    if err != nil {t.Fatal(err)}
    if err = native.Require(map[string]qs.Requirement{
      "host":{"admin","machine","v1.5.2",true},
      "standby":{"service","machine","v1.5.2",true},
    }); err != nil {t.Fatal(err)}
    in, err := os.Open(exe)
    if err != nil {t.Fatal(err)}
    defer in.Close()
    if err = native.VerifyFile("AirPane.exe",in); err != nil {t.Fatal(err)}
}
"""
    (app/'internal/updater/portable_test.go').write_text(test, 'utf8')
    cmd(app, 'go', 'test', '-count=1', '-v', '-run', '^TestShippingBytes$', './internal/updater')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='qs-portable-check-') as tmp:
        run(Path(sys.argv[1]).resolve(), Path(tmp).resolve())
