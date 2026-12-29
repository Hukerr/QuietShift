'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {init,build,bundle,project}=require('../project.cjs');
const {provision,inspect,refresh,validate}=require('../device.cjs');
const {openStudio}=require('../engine/studio/server.cjs');
const {save}=require('../support.cjs');
function home(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qs-rc-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
  return root;
}
test('Native exact files, deterministic packages, never overwrite, fail closed on corruption',async t=>{
  const root=home(t);
  const file=path.join(root,'start.py');
  const first=path.join(root,'one.qsrelease'),second=path.join(root,'two.qsrelease');
  save(file,'print(1)');
  fs.writeFileSync(path.join(root,'data.bin'),Buffer.alloc(4194333,91));
  init(root,{kind:'python',id:'test.rc',entry:'start.py',files:['data.bin']});
  assert.throws(()=>init(root,{kind:'tauri'}),{code:'EXISTS'});
  await build(root,first);await build(root,second);
  assert.deepEqual(fs.readFileSync(first),fs.readFileSync(second));
  assert.equal((await bundle(first)).parts[1].file.size,4194333);
  await assert.rejects(build(root,first),{code:'EXISTS'});
  for(const i of [0,4194328,-1,-6,-73,-128]) {
    const bytes=fs.readFileSync(first);
    bytes[i<0?bytes.length+i:i]^=1;
    fs.writeFileSync(second,bytes);
    await assert.rejects(bundle(second),{code:'BUNDLE'});
  }
});
test('No unlisted files, credential exports, parent links, hard links, path escapes or private keys',async t=>{
  const root=home(t);
  const main=path.join(root,'start.py');
  const out=path.join(root,'bad.qsrelease');
  const control=path.join(root,'quietshift.project.json');
  save(main,'import sys');
  init(root,{kind:'python',id:'test.rc',entry:'start.py'});
  fs.linkSync(main,path.join(root,'alias.py'));
  assert.throws(()=>project(root),{code:'PATH'});
  fs.unlinkSync(path.join(root,'alias.py'));
  const doc=project(root).doc;
  for(const name of ['../extra.py','start.PY','a.studio.json','dev.session.json','p.key','notes.db','credentials.qsbak']){
    fs.writeFileSync(control,JSON.stringify({...doc,files:[...doc.files,name]}));
    assert.throws(()=>project(root));
  }
  fs.writeFileSync(control,JSON.stringify(doc));
  fs.writeFileSync(main,Buffer.alloc(4194295,32));
  fs.appendFileSync(main,'-----BEGIN PRIVATE KEY-----');
  await assert.rejects(build(root,out),{code:'SECRET'});
  assert(!fs.existsSync(out));
  fs.writeFileSync(main,'/v1/test.rc/'+'e'.repeat(64)+'/');
  await assert.rejects(build(root,out),{code:'SECRET'});
});
test('Import old Native SDK project without changing it and load Electron explicit lists',async t=>{
  const root=home(t);
  save(path.join(root,'app.py'),'pass');
  const old=path.join(root,'quietshift/config.json');
  save(old,{runtime:{appId:'old.rc'},image:{entry:'app.py',framework:'python',files:['app.py']}});
  const before=fs.readFileSync(old);
  assert.equal(init(root).id,'old.rc');
  assert.deepEqual(before,fs.readFileSync(old));
  const e=path.join(root,'electron');
  fs.cpSync(path.join(__dirname,'../engine/studio/sample'),e,{recursive:true});
  save(path.join(e,'package.json'),{main:'main.cjs',files:['main.cjs','index.html','editor.js','paper.css','vendor/LICENSE','vendor/markdown-it.umd.min.js']});
  init(e,{id:'demo.leaf'});
  const file=path.join(e,'leaf.qsrelease');
  await build(e,file);
  assert.equal((await bundle(file)).parts.length,7);
});
test('Trusted enrollment, exact installation identity, offline verification and guarded profile renewal',async t=>{
  const root=home(t),base=path.join(root,'install'),profile=path.join(root,'a.studio.json');
  const studio=await openStudio({root:path.join(root,'studio')});
  const id='rc.original';
  let config;
  try {
    studio.store.create({id,name:'Test',kind:'electron',example:true});
    await require('../engine/studio/admin.cjs').sample(studio.store,id,{title:'First',version:1,percent:100});
    config={...studio.config(studio.store.project(id)),ca:fs.readFileSync(studio.ca,'utf8')};
    save(profile,config);
    for(const endpoint of ['http://localhost/','https://example.org/','https://127.0.0.1/','file:///a',config.endpoint+'?token=']){
      assert.throws(()=>validate({...config,endpoint}));
    }
    const tls=require('node:tls'),prior=tls.getCACertificates('default');
    try {
      assert.equal((await provision(profile,base,{runtime:process.execPath,local:true})).base,1);
      await assert.rejects(provision(profile,base,{runtime:process.execPath}),{code:'EXISTS'});
    } finally {tls.setDefaultCACertificates(prior);}
  }finally{await studio.close();}
  assert.equal((await inspect(base)).confirmed,1);
  await refresh(base,profile);
  fs.writeFileSync(profile,JSON.stringify({...config,registration:{id:'1'.repeat(32),secret:'2'.repeat(64)}}));
  await assert.rejects(refresh(base,profile),{code:'DEVICE'});
  const blocks=path.join(base,'base/base.qsapp.blocks');
  fs.writeFileSync(path.join(blocks,fs.readdirSync(blocks)[0]),'damage');
  await assert.rejects(inspect(base));
  fs.writeFileSync(path.join(base,'studio.id'),'3'.repeat(32));
  await assert.rejects(inspect(base),{code:'DEVICE'});
});

test('Refresh preserves a registered identity through signing-key rotation and rejects stale trust',async t=>{
  const {serve,operator,command}=require('../admin.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qs-rotate-')),session=path.join(root,'session.session.json'),device=path.join(root,'A');
  const app=path.join(root,'app'),id='rotation.check',admin=await serve({root:path.join(root,'studio'),session,port:0,'feed-port':0});
  const api=operator(session),manage=(name,input,v={})=>command(name,input,{...v,session});
  const tls=require('node:tls'),prev=tls.getCACertificates('default');
  t.after(async()=>{tls.setDefaultCACertificates(prev);await admin.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:8});});
  save(path.join(app,'notes.py'),'print("initial")');
  init(app,{kind:'python',id,entry:'notes.py'});
  const payload=path.join(root,'test.qsrelease'),profile=path.join(root,'one.studio.json');
  await build(app,payload);
  await manage('create',app);
  const initial=await manage('publish',payload,{title:'Base'});
  await manage('enroll',id,{name:'First',out:profile});
  await provision(profile,device,{local:true,report:true,runtime:process.execPath});
  const installed=()=>JSON.parse(fs.readFileSync(path.join(device,'device.json')));
  const before=installed(),file=path.join(root,'trusted.studio.json');
  await api('trust',{id,action:'add',mode:'generate'});
  const both=await api('config',{id});
  assert.equal(both.publicKey.length,2);assert(!both.registration);
  save(file,both);
  assert.deepEqual(await refresh(device,file),{id,publicKeys:2,registered:true});
  assert.deepEqual(installed().config.registration,before.config.registration);
  assert.equal(installed().device,before.device);
  const other=path.join(root,'other.studio.json');
  await manage('enroll',id,{name:'Second',out:other});
  await assert.rejects(refresh(device,other),{code:'DEVICE'});
  const newKey=(await api('state',{id})).keys.find(k=>k.fingerprint!==initial.fingerprint);
  assert(newKey?.ready);
  await api('trust',{id,action:'sign',fingerprint:newKey.fingerprint,ack:true});
  const next=await manage('publish',payload,{title:'Rotated'});
  assert(next.signatureVerified && next.fingerprint===newKey.fingerprint);
  const second=path.join(root,'B');
  await assert.rejects(provision(profile,second,{local:true,runtime:process.execPath}));
  assert(!fs.existsSync(second));
  assert.equal((await provision(other,second,{local:true,runtime:process.execPath})).base,2);
  await api('trust',{id,action:'remove',fingerprint:initial.fingerprint});
  const single=path.join(root,'rotated.studio.json');
  save(single,await api('config',{id}));
  const prior=installed();
  await assert.rejects(refresh(device,single));
  assert.deepEqual(installed(),prior);
  assert.equal((await refresh(second,single)).publicKeys,1);
  assert.equal((await inspect(device)).base,1);
  assert.equal((await inspect(second)).base,2);
});
