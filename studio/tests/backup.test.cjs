'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {workspace,requests}=require('./requests.cjs');
const {openStudio}=require('../server.cjs');
const {token}=require('../common.cjs');
const id='backup.test';
async function prepare(t) {
  const s=await workspace();
  const pass=token(20);
  const api=(op,fields={},status)=>s.api({op,id,...fields},status);
  const dir=s.root+'.backups';
  t.after(async()=>{await s.finish();fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});});
  await api('create',{kind:'electron',name:'迁移示例',example:true});
  await api('policy',{mode:'pause',minimum:2,threshold:50});
  const publish=version=>api('sample',{version,percent:100,title:'release '+version});
  await publish(1);
  await publish(2);
  await api('lab',{count:2,fault:true});
  const member=await api('grant',{role:'observer',name:'读者',hours:2});
  await api('enroll',{name:'设备'});
  return {...s,api,pass,dir,publish,member};
}
test('one online encrypted snapshot restores a full independent signer, feed, members, lab history and policy',async t=>{
  const {api,pass,dir,publish,member,root}=await prepare(t);
  await api('backup',{pass:'short'},400);
  const original=await api('config');
  const {name,projects,versions,files}=await api('backup',{pass});
  assert.equal(versions,2);
  assert.equal(projects,1);
  assert(files>10);
  const bytes=fs.readFileSync(path.join(dir,name));
  for (const text of ['PRIVATE KEY',original.endpoint,pass,'SQLite format'])assert(!bytes.includes(text));
  await publish(3);
  assert.equal((await api('verifyBackup',{name,pass})).files,files);
  await api('restore',{name,pass:token()},400);
  await api('restore',{name:'../x',pass},400);
  const {dest}=await api('restore',{name,pass});
  assert.notEqual(dest,root);
  const alt=await openStudio({root:dest});
  try {
    const other=requests(alt);
    const cfg=await other.api({id,op:'config'});
    assert.deepEqual(cfg.publicKey,original.publicKey);
    assert.equal(new URL(cfg.endpoint).pathname,new URL(original.endpoint).pathname);
    const state=await other.api({id,op:'state',lab:true});
    assert.equal(state.managed.length,1);
    assert.equal(state.guard.mode,'pause');
    assert.equal(state.stats.failed,1);
    assert.equal(state.releases[0].version,2);
    assert.equal((await requests({...alt,token:member.token}).api({op:'state'})).actor.role,'observer');
    await other.api({id,op:'publish',fromVersion:1,title:'恢复',percent:100,version:3});
    const rolled=await other.api({id,op:'state'});
    assert.equal(rolled.releases[0].fromVersion,1);
    assert.equal((await api('state')).releases[0].fromVersion,null);
  } finally { await alt.close();fs.rmSync(dest,{recursive:true,force:true,maxRetries:5}); }
});
test('CLI refuses overwrite, wrong secret, truncated archives, damaged assets and modified headers',async t=>{
  const {pass,root,store,api,dir}=await prepare(t);
  const file=path.join(root,'迁移.qsbak'),target=path.join(root,'另一份');
  const run=(args,ok=true)=>{
    const p=spawnSync(process.execPath,[path.join(__dirname,'../backup.cjs'),...args],{input:pass+'\n',encoding:'utf8'});
    assert.equal(p.status,ok?0:1,p.stderr);
    assert(!p.stderr.includes(pass));
  };
  run(['backup',root,file]);
  run(['backup',root,file],false);
  run(['verify',file]);
  const bytes=fs.readFileSync(file);
  for(const i of [0,18,94,bytes.length-1]){
    const b=Buffer.from(bytes);b[i]^=1;
    fs.writeFileSync(file,b);
    run(['restore',file,target],false);
    assert(!fs.existsSync(target));
  }
  fs.writeFileSync(file,bytes.subarray(0,300));
  run(['restore',file,target],false);
  fs.writeFileSync(file,bytes);
  run(['restore',file,target]);
  run(['restore',file,target],false);
  const blocks=path.join(store.folder(id),'blocks');
  fs.writeFileSync(path.join(blocks,fs.readdirSync(blocks)[0]),'tampered');
  await api('backup',{pass},400);
  assert.deepEqual(fs.readdirSync(dir),[]);
});
