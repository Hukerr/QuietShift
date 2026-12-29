'use strict';
// Exercise the published 0.8 binary tree in its own sandbox, then open only a
// restored copy in 0.9. Neither the shipped files nor a real workspace is changed.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const tls=require('node:tls');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {openStudio}=require('../server.cjs');
const {sha}=require('../common.cjs');
const {requests}=require('./requests.cjs');
const legacy=path.resolve(__dirname,'../../dist/QuietShift-Studio-0.8.0-win-x64');
const id='migration.leaf';

function launch(args,pass) {
  const r=spawnSync(process.execPath,[path.resolve(__dirname,'../backup.cjs'),...args],
    {input:pass+'\n',timeout:20000,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  return JSON.parse(r.stdout);
}
async function run(dir) {
  const manifest=fs.readFileSync(path.join(legacy,'SHA256SUMS.txt'));
  assert.equal(sha(manifest),'148559effa087549b5fb5cb183586affdbc8b527c061e729ac413c6a04f8a417');
  for(const row of manifest.toString().trim().split('\n')){
    const [expected,rel]=row.split('  ');
    assert.equal(sha(fs.readFileSync(path.join(legacy,rel))),expected,rel);
  }
  const source=path.join(dir,'0.8'),file=path.join(dir,'old.qsbak'),target=path.join(dir,'0.9');
  const old=await require(path.join(legacy,'server.cjs')).openStudio({root:source});
  const call=ctx=>(op,d={})=>requests(ctx).api({id,op,...d});
  let config,prior,record;
  try {
    const api=call(old);
    await api('create',{kind:'electron',name:'迁移原工作区',example:true});
    await api('sample',{version:1,title:'原版',percent:100});
    config=await api('config');
    await api('lab',{count:3,fault:true});
    await api('sample',{version:2,title:'灰度',percent:25});
    await api('rollout',{version:2,percent:25,paused:true});
    prior=await api('download',{version:2});
    record=await api('state',{lab:true});
    assert.equal(record.stats.failed,1);
  } finally { await old.close(); }
  const db=path.join(source,'studio.sqlite');
  const before=sha(fs.readFileSync(db));
  const pass=randomBytes(36).toString('hex');
  const a=launch(['backup',source,file],pass);
  assert.equal(a.projects,1);assert.equal(a.versions,2);
  assert.equal(launch(['verify',file],pass).files,a.files);
  assert.equal(launch(['restore',file,target],pass).files,a.files);
  const current=await openStudio({root:target,feedPort:+new URL(old.feed).port});
  try {
    const api=call(current);
    assert.deepEqual(await api('config'),config);
    const retained=await api('state',{lab:true});
    assert.equal(retained.policy.mode,'off');
    assert.equal(retained.guard,null);
    assert.equal(retained.releases[0].paused,1);
    assert.deepEqual(retained.stats,{...record.stats,delayed:0});
    assert(retained.audit.length && retained.audit.every(r=>r.actor==='旧版记录'));
    assert.deepEqual(await api('download',{version:2}),prior);
    await api('publish',{version:3,fromVersion:1,title:'恢复',percent:100});
    tls.setDefaultCACertificates([fs.readFileSync(old.ca,'ascii')]);
    const folder=path.join(dir,'legacy-install');
    const oldClient=require(path.join(legacy,'client.cjs'));
    const base=await oldClient.install(config,path.join(folder,'base'),oldClient.deviceId(folder));
    assert.equal(base.version,3);
    await api('policy',{mode:'pause',threshold:30,minimum:10});
    await api('sample',{version:4,title:'新版本',percent:100});
    assert.equal((await api('state')).guard.version,4);
  } finally {await current.close();}
  assert.equal(sha(fs.readFileSync(db)),before);
  const again=await require(path.join(legacy,'server.cjs')).openStudio({root:source});
  try {assert.deepEqual(await call(again)('download',{version:2}),prior);}
  finally {await again.close();}
  console.log('PASS Studio 0.8 → encrypted migration → 0.9. Old client verified v3, original 0.8 still paused at v2.');
}
const home=fs.mkdtempSync(path.join(os.tmpdir(),'studio-migration-'));
run(home).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:4}));
