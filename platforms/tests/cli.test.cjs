'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const installed = createRequire(path.resolve('package.json'));
const cli = installed.resolve('quietshift-native/bin.cjs');
const images = installed('quietshift-native/image.cjs');
const wire = installed('quietshift/engine/wire.cjs');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'qs-native-'));
  t.after(() => fs.rmSync(base, {recursive:true,force:true,maxRetries:3}));
  const dir = path.join(base, '本机 编辑器');
  fs.mkdirSync(dir);
  function command(ok, ...args) {
    const r = spawnSync(process.execPath, [cli,...args], {cwd:dir,encoding:'utf8',timeout:15000,
      env:{...process.env,HOME:base,USERPROFILE:base,QUIETSHIFT_SIGNING_KEY:undefined}});
    assert.equal(r.status,ok ? 0 : 1, args.join(' ') + ' ' + r.stderr + r.stdout);
    return ok ? JSON.parse(r.stdout) : r.stderr;
  }
  const file = (...parts) => path.join(dir,...parts);
  const write = (name,v) => fs.writeFileSync(file(name),v);
  write('工具.py','print(42)');
  const run = (...args) => command(true,...args);
  const fail = (...args) => command(false,...args);
  return {dir,file,write,run,fail};
}

test('real installed CLI signs two host types, restores original build under a new serial', t => {
  const {file,write,run,fail} = fixture(t);
  run('init','test.native','python','工具.py','--mixed');
  assert.equal(run('build','--base').version,1);
  assert.match(fail('init','test.native','tauri','app.exe'),/EEXIST/);
  write('app.exe',require('node:crypto').randomBytes(1234567));
  run('target','tauri','app.exe');
  assert.equal(run('build').version,2);
  run('sign');
  const published = run('publish');
  assert.equal(published.transfer.writtenBytes,1234567);
  assert.equal(run('publish').changed,false);
  const open = () => {
    const p = file('quietshift','release.pem');
    const bundle = wire.decode(fs.readFileSync(file('quietshift','feed','latest.qsu')),'test.native',
      wire.publicKeys(fs.readFileSync(p)));
    return images.parseImage(bundle.body,bundle.version);
  };
  assert.equal(open().framework,'tauri');
  assert.equal(run('rollback','1').restoredFrom,1);
  run('sign'); run('publish');
  const doc = open();
  assert.deepEqual([doc.framework,doc.version,doc.origin],['python',3,1]);
  assert.equal(run('history','--verify').releases.length,3);
  const hash = doc.entries[0][1].blocks[0][1];
  write('quietshift/feed/blocks/'+hash+'.qsb','A');
  assert.match(fail('history','--verify'),/block/i);
});

test('target policy, unsafe resources and sources changed after build', t => {
  const {file,write,run,fail} = fixture(t);
  run('init','test.native','python','工具.py');
  assert.match(fail('target','tauri','native.exe'),/not enabled/);
  for (const name of ['../app.py','C:/app.py','assets/AUX.dat','key.pem','quietshift/release.pem','f\\g']) {
    assert.match(fail('target','python','工具.py',name),/Unsafe/);
  }
  assert.match(fail('target','python','工具.py','a','A/b'),/Conflicting/);
  run('build','--base');
  write('key.txt','-----BEGIN PRIVATE KEY-----');
  run('target','python','工具.py','key.txt');
  assert.match(fail('build'),/private key/);
  fs.linkSync(file('key.txt'),file('copy.txt'));
  assert.match(fail('build'),/unlinked/);
  run('target','python','工具.py');
  run('build');
  write('工具.py','print(43)');
  assert.match(fail('sign'),/Sources changed/);
  assert(!fs.existsSync(file('quietshift/release.pem')));
});

test('native manifest enforces platform, serial, digest, safe paths and executable boundary', t => {
  const {dir,file} = fixture(t);
  const raw = images.packApp({root:dir,entry:'工具.py',framework:'python',version:1,blockDir:file('blocks')});
  const doc = images.parseImage(raw,1);
  const spec = doc.entries[0][1];
  for(const override of [{format:'quietshift/electron/2'},{version:2},{os:'other'},{arch:'unknown'},{origin:2},
    {framework:'unknown'},{page:'工具.py'},{entries:[['../工具.py',spec]]},{entries:[...doc.entries,...doc.entries]},
    {entries:[['工具.py',{...spec,size:100}]]},{entries:[['工具.py',{...spec,sha256:'z'}]]}]) {
    assert.throws(()=>images.parseImage(Buffer.from(JSON.stringify({...doc,...override})),1));
  }
  assert.throws(()=>images.parseImage(Buffer.from([0xff]),1));
  spec.sha256 = '0'.repeat(64);
  assert.throws(()=>images.unpack(doc,dir,[file('blocks')]),/digest/);
});
