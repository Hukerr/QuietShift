'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {workspace}=require('./requests.cjs');
const id='checks.one';
async function project(t,kind='electron') {
  const s=await workspace();
  t.after(()=>s.finish());
  const api=(op,args={},status)=>s.api({id,op,...args},status);
  await api('create',{name:'预检',kind,example:kind==='electron'});
  const stage=(await api('stage')).stage;
  const upload=(name,body)=>s.api({stage,id,name},200,Buffer.from(body));
  const input={stage,version:1,title:'准备',percent:100,entry:kind==='electron'?'main.cjs':'app.py',
    page:'index.html',hooks:'hooks.js'};
  return {...s,api,input,upload};
}
test('preflight validates staged dependencies without running the app or changing the live feed',async t=>{
  const {api,input,upload,store,root}=await project(t);
  const marker=path.join(root,'should-not-exist');
  await upload('index.html','<body><script src="editor.js"></script></body>');
  await upload('hooks.js','void 0;');
  await upload('main.cjs','require("./local.cjs");require("fs").writeFileSync('+JSON.stringify(marker)+',"test");');
  assert.match((await api('preflight',input,400)).error,/缺少本地依赖/);
  await upload('editor.js','void 0;');await upload('local.cjs','void 0;');
  const proof=await api('preflight',input);
  assert.equal(proof.files,5);
  assert.equal(proof.manifest.length,64);
  assert(proof.dependencies.includes('editor.js') && proof.dependencies.includes('local.cjs'));
  assert(!store.latest(id));
  assert.deepEqual(fs.readdirSync(path.join(store.folder(id),'blocks')),[]);
  assert(!fs.existsSync(marker));
  await api('publish',{...input,manifest:proof.manifest,fingerprint:proof.fingerprint});
  assert.equal(store.latest(id).version,1);
  await api('preflight',input,409);
  assert(!fs.existsSync(marker));
});
test('a modified preview or substituted signer cannot silently pass publication',async t=>{
  const {api,input,upload,store}=await project(t,'python');
  await upload('app.py','from .tool import view');
  await api('preflight',input,400);
  await upload('tool.py','view=1');
  const proof=await api('preflight',input);
  const key=path.join(store.vault,store.keys(id)[0].alias+'.pem');
  fs.renameSync(key,key+'.offline');
  await api('preflight',input,400);
  fs.renameSync(key+'.offline',key);
  await upload('added.txt','changed');
  await api('publish',{...input,manifest:proof.manifest,fingerprint:proof.fingerprint},409);
  assert(!store.latest(id));
});
test('sample preview is reproducible and the publish endpoint repeats all checks without preview',async t=>{
  const {store,api,upload,input}=await project(t);
  const args={version:1,percent:100,title:'一次'};
  const a=await api('preflight',{...args,sample:true});
  assert.deepEqual(await api('preflight',{...args,sample:true}),a);
  assert(!store.latest(id));
  await upload('index.html','<body><script src="missing.js"></script></body>');
  await upload('hooks.js','void 0;');await upload('main.cjs','void 0;');
  await api('publish',input,400);
  assert(!store.latest(id));
  await api('sample',{...args,manifest:a.manifest,fingerprint:a.fingerprint});
});
