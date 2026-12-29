'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const wire = require('quietshift/engine/wire.cjs');
const { workspace, requests } = require('./requests.cjs');
const { openStudio } = require('../server.cjs');
const { install, installed, connect, deviceId } = require('../client.cjs');
const { bucket } = require('../feed.cjs');
const { sha,token } = require('../common.cjs');
const id='tests.myapp';
const code=(msg='original')=>'# '+msg+'\nprint("🪴")\n';

async function setup(t,kind='python') {
  const s=await workspace();
  t.after(()=>s.finish());
  const api=(data,status,file)=>s.api({id,...data},status,file);
  await api({op:'create',name:'Studio 测试',kind});
  const config=await api({op:'config'});
  const publish=(version,percent=100)=>s.release(id,version,'app.py',
    {'app.py':code('release'+version),'文档/数据.txt':'r'.repeat(60000)},{percent});
  return {...s,api,publish,config,client:(device=token())=>config.endpoint+device+'/'};
}
async function bundle(config,url,version,opts) {
  const r=await fetch(url+'latest.qsu',opts);
  assert.equal(r.status,200);
  const raw=Buffer.from(await r.arrayBuffer());
  const b=wire.decode(raw,config.appId,wire.publicKeys(config.publicKey));
  assert.equal(b.version,version);
  assert.equal(r.headers.get('etag'),'"'+sha(raw)+'"');
  return {raw,doc:JSON.parse(b.body)};
}
test('administration is local, separate from the read channel, and requires a fresh capability',async t=>{
  const {host,root,request,config,api,client}=await setup(t);
  const entry=await fetch('http://'+host+'/');
  assert.equal(entry.status,200);
  assert.match(entry.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert(!(await entry.text()).includes(config.endpoint));
  for (const [change,code] of [[{Origin:'http://attacker.invalid'},403],[{Authorization:''},401],
    [{Authorization:'Bearer wrong'},401],[{'content-type':'text/plain'},415]]) {
    const req=await request({op:'state'},null,change);
    assert.equal(req.status,code);
  }
  const badHost=http.get('http://'+host+'/',{headers:{host:'attacker.invalid'}});
  const [res]=await once(badHost,'response');
  res.resume();
  assert.equal(res.statusCode,403);
  await assert.rejects(openStudio({root}),/in use/);
  await api({op:'create',name:'again',kind:'python'},409);
  await api({op:'create',id:'../wrong',name:'other',kind:'tauri'},400);
  assert.equal((await fetch(new URL('/api',config.endpoint))).status,404);
  assert.equal((await fetch(client()+'latest.qsu')).status,404);
  const data=JSON.stringify(await api({op:'state'}));
  assert(!data.includes('PRIVATE KEY'));
  assert(!data.includes(config.endpoint.split('/').at(-2)));
  assert(!JSON.stringify(config).includes('PRIVATE KEY'));
  await api({op:'sample',version:1,title:'forbidden',percent:100},400);
});

test('real uploads, signature, stable cohorts, pause, partial promotion and first-offer pinning',async t=>{
  const {client,api,publish,config}=await setup(t);
  await publish(1);
  const known=new Set();
  for(let i=0;known.size<3;i++) {
    const uid=sha('station'+i).slice(0,32),b=bucket(id,'r'+uid);
    const name=b<2000?'early':b<6000?'middle':'last';
    if (![...known].some(x=>x.name===name)) known.add({name,uid});
  }
  const clients=Object.fromEntries([...known].map(x=>[x.name,client(x.uid)]));
  const {raw:v1}=await bundle(config,clients.early,1);
  await publish(2,20);
  const {raw:v2,doc}=await bundle(config,clients.early,2);
  assert(!v1.equals(v2));
  await bundle(config,clients.middle,1);
  const active=doc.entries[0][1].blocks[0][1];
  const block='blocks/'+active+'.qsb';
  assert.equal((await fetch(clients.middle+block)).status,404);
  const resp=await fetch(clients.early+block);
  assert.equal(sha(Buffer.from(await resp.arrayBuffer())),active);
  const limited=await fetch(clients.early+block,{headers:{ Range:'bytes=3-7','If-Range':'"'+active+'"' }});
  assert.equal(limited.status,206);
  assert.deepEqual(Buffer.from(await limited.arrayBuffer()),Buffer.from(code('release2')).subarray(3,8));
  assert.equal((await fetch(clients.early+block,{headers:{Range:'bytes=99999-'}})).status,416);
  assert.equal((await fetch(clients.early+block,{headers:{Range:'bytes=1-','If-Range':'"different"'}})).status,200);
  assert.equal((await fetch(clients.early+'latest.qsu',{headers:{'If-None-Match':'"'+sha(v2)+'"'}})).status,304);
  const rollout=(percent,paused=false,status=200)=>api({op:'rollout',version:2,percent,paused},status);
  await rollout(10,false,400);
  await rollout(20,true);
  const newcomer=Array.from({length:200},(_,i)=>sha('other'+i).slice(0,32)).find(x=>bucket(id,'r'+x)<2000);
  await bundle(config,client(newcomer),1);
  await bundle(config,clients.early,2);
  await rollout(60);
  await bundle(config,clients.middle,2);
  await bundle(config,clients.last,1);
  await bundle(config,client(newcomer),2);
  await rollout(100);
  await bundle(config,clients.last,2);
  await rollout(100,true,409);
  const a=await api({op:'files',version:1}),b=await api({op:'files',version:2});
  assert.notEqual(a[0].hash,b[0].hash);
  assert.deepEqual(a[1],b[1]);
});

test('a signed native reissue carries the old program and origin with a higher serial',async t=>{
  const {api,config,client,publish}=await setup(t);
  await publish(1);
  const url=client();
  const {doc:v1}=await bundle(config,url,1);
  await publish(2,5);
  await api({op:'publish',percent:100,title:'先维持稳定版',version:3},409);
  const release=await api({op:'publish',percent:100,fromVersion:1,version:3,title:'先维持稳定版'});
  const {doc,raw}=await bundle(config,url,3);
  assert.deepEqual(doc,{...v1,version:3});
  assert.equal(sha(raw),release.hash);
  assert.deepEqual(raw,await api({op:'download',version:3}));
  const state=await api({op:'state'});
  assert.equal(state.releases[0].fromVersion,1);
  assert.equal(state.releases[0].written,0);
  await api({op:'edit',name:'归档',archived:true});
  await api({op:'stage'},409);
  await bundle(config,url,3);
  await api({op:'edit',name:'恢复',archived:false});
  await publish(4);
});

test('each admin project scopes its upload and keys, and file names never designate an outside path',async t=>{
  const {api,publish,root}=await setup(t);
  await api({op:'create',id:'tests.other',kind:'python',name:'乙',first:98});
  const {stage}=await api({op:'stage'});
  for(const name of ['../keys/xxx','src/../../temp','C:/file','a\\b','.env','priv.PEM','key.pfx','backup.qsbak','private/A.STUDIO.json','abc:foo','CON.txt','a/...']) {
    await api({stage,name},400,Buffer.from('bad'));
  }
  await api({stage,name:'docs/a.txt'},200,Buffer.from(code()));
  await api({id:'tests.other',stage,name:'b.txt'},409,Buffer.from(code()));
  await api({stage,name:'DOCS/A.TXT'},400,Buffer.from('conflict'));
  await api({op:'discard',stage});
  await api({op:'discard',stage:'../../keys'},409);
  assert.equal(fs.readdirSync(path.join(root,'keys')).length,2);
  await api({op:'stage',id:'unknown'},404);
  await publish(1);
  const a=await api({op:'state'}),b=await api({id:'tests.other',op:'state'});
  assert.equal(b.releases.length,0);
  assert.notEqual(a.keys[0].fingerprint,b.keys[0].fingerprint);
  assert.equal(a.releases[0].version,1);
});

test('concurrent double submission and invalid release files leave the last good feed intact',async t=>{
  const {api,client,config,store,publish,release}=await setup(t);
  await publish(1);
  const t1=(await api({op:'stage'})).stage;
  const t2=(await api({op:'stage'})).stage;
  for(const stage of [t1,t2])await api({stage,name:'file.py'},200,Buffer.from(code(stage)));
  const p=stage=>store.publish(id,{entry:'file.py',version:2,title:'parallel',percent:100,stage});
  const concurrent=await Promise.allSettled([p(t1),p(t2)]);
  assert.equal(concurrent[0].status,'fulfilled');
  assert.equal(concurrent[1].reason.status,409);
  await api({op:'discard',stage:t2});
  const r=store.latest(id);
  const raw=store.signed(r);
  await assert.rejects(release(id,3,'app.py',{'app.py':'-----BEGIN PRIVATE KEY-----\n...'}));
  assert.deepEqual((await bundle(config,client(),2)).raw,raw);
  const fp=store.bundle(id,r.hash);
  const changed=Buffer.from(raw);
  changed[changed.length-1]^=7;
  fs.writeFileSync(fp,changed);
  assert.equal((await fetch(client()+'latest.qsu')).status,400);
  fs.writeFileSync(fp,raw);
  const first=store.release(id,1);
  fs.writeFileSync(store.bundle(id,first.hash),changed);
  await api({op:'publish',version:3,percent:100,fromVersion:1,title:'拒绝受损历史包'},400);
  assert.deepEqual((await bundle(config,client(),2)).raw,raw);
});

test('external signing, public-only trust, staged rotation and reference replacement checks',async t=>{
  const {api,publish,store,config,client}=await setup(t);
  await publish(1);
  const old=store.project(id).signer;
  const pair=crypto.generateKeyPairSync('ed25519');
  const pem=pair.publicKey.export({type:'spki',format:'pem'});
  const secret=pair.privateKey.export({type:'pkcs8',format:'pem'});
  const trust=(data,status=200)=>api({op:'trust',...data},status);
  await trust({action:'add',mode:'public',pem:secret},400);
  await trust({action:'add',mode:'public',pem});
  const fp=store.keys(id).find(k=>k.pem===pem).fingerprint;
  const sign={action:'sign',fingerprint:fp,ack:true};
  await trust(sign,400);
  const file=path.join(store.vault,'external.pem');
  fs.writeFileSync(file,secret);
  await trust({action:'add',mode:'external',alias:'../external'},400);
  await trust({action:'add',mode:'external',alias:'external'});
  await trust({...sign,ack:false},400);
  await trust(sign);
  await trust({action:'remove',fingerprint:old},400);
  const both=await api({op:'config'});
  assert.equal(both.publicKey.length,2);
  await publish(2,40);
  await trust({action:'remove',fingerprint:old},400);
  await api({op:'rollout',percent:100,paused:false,version:2});
  const {raw}=await bundle(both,client(),2);
  assert.throws(()=>wire.decode(raw,id,wire.publicKeys(config.publicKey)),/signature/);
  await trust({action:'remove',fingerprint:old});
  assert.deepEqual((await api({op:'config'})).publicKey,[pem]);
  await trust({action:'remove',fingerprint:fp},400);
  const other=crypto.generateKeyPairSync('ed25519').privateKey;
  fs.writeFileSync(file,other.export({type:'pkcs8',format:'pem'}));
  await assert.rejects(publish(3));
  assert.equal(store.latest(id).version,2);
  assert.equal(store.keys(id).find(k=>k.fingerprint===fp).ready,false);
  fs.writeFileSync(file,secret);
  await api({op:'publish',fromVersion:1,version:3,title:'旧内容新签名',percent:100});
  await bundle({appId:id,publicKey:pem},client(),3);
});

test('event reports are opt-in, deduplicated, bounded, scoped per device and separated from validation',async t=>{
  const {api,publish,config,client,root}=await setup(t);
  await publish(1);
  const uid=deviceId(path.join(root,'store'));
  const station=client(uid);
  const post=async (d,target=station)=>(await fetch(target+'events',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)})).status;
  const data={version:1,attempt:token(),result:'success',duration:73,reused:602,downloaded:0,resumed:10,reason:''};
  assert.equal(await post(data),403);
  await bundle(config,station,1);
  assert.equal(await post(data),400);
  const total=(await api({op:'state'})).releases[0].total;
  data.downloaded=total-data.reused-data.resumed;
  assert.equal(await post(data),200);
  assert.equal(await post(data),200);
  assert.equal(await post({...data,duration:72}),409);
  assert.equal(await post({...data,attempt:token(),duration:-1}),400);
  assert.equal(await post({...data,attempt:token(),result:'failure',reason:'secret details'}),400);
  assert.equal(await post({...data,attempt:token(),downloaded:total}),400);
  assert.equal(await post(data,client()),403);
  assert.equal(await post({...data,attempt:token(),result:'failure',reason:'activation'}),200);
  const noMetrics=connect(config,{device:uid});
  noMetrics.options.onProgress({phase:'starting',version:1,downloadedBytes:total,reusedBytes:0,resumedBytes:0});
  noMetrics.options.onRelease({type:'activated',version:1});
  await noMetrics.flush();
  assert.deepEqual(await api({op:'lab',count:4,fault:true}),{activated:3,quarantined:1});
  const a=(await api({op:'state'})).stats;
  assert.equal(a.attempts,2);
  assert.equal(a.avgMs,73);
  assert.equal(a.saved,612);
  assert.equal(a.reporting,1);
  assert.equal(a.reasons[0].reason,'activation');
  const lab=(await api({op:'state',lab:true})).stats;
  assert.equal(lab.failed,1);
  assert.equal(lab.success,3);
  assert.equal(lab.reasons[0].reason,'health');
  assert.deepEqual(await api({op:'lab',count:4,fault:false}),{unchanged:4});
});

test('a corrupt block prevents client installation, and a fresh client cannot overwrite an existing base',async t=>{
  const {store,root,config,publish}=await setup(t);
  await publish(1);
  const device=token();
  const dir=path.join(root,'newinstall');
  const pathBlocks=path.join(store.folder(id),'blocks');
  const file=path.join(pathBlocks,fs.readdirSync(pathBlocks)[0]);
  const good=fs.readFileSync(file);
  fs.writeFileSync(file,Buffer.alloc(good.length));
  await assert.rejects(install(config,dir,device));
  assert(!fs.existsSync(dir));
  fs.writeFileSync(file,good);
  const base=await install(config,dir,device);
  assert.equal(base.version,1);
  const digest=sha(fs.readFileSync(base.baseFile));
  await publish(2);
  await assert.rejects(install(config,dir,device),/EEXIST/);
  assert.equal(sha(fs.readFileSync(base.baseFile)),digest);
  assert.throws(()=>connect({...config,endpoint:'http://localhost/'},{device}));
  assert.deepEqual(await installed(config,dir),base);
  await assert.rejects(installed({...config,appId:'other'},dir));
  await assert.rejects(installed({...config,kind:'tauri'},dir));
  fs.appendFileSync(base.baseFile,'x');
  await assert.rejects(installed(config,dir),/Mismatched/);
});

test('isolated laboratory validates an Electron and a native image without executing application code',async t=>{
  const {api,release,root}=await setup(t,'tauri');
  const marker=path.join(root,'marker');
  await assert.rejects(release(id,1,'desk.exe',{'desk.exe':'malformed runtime','meta.txt':'keep'}),/Tauri/);
  const native='studio.native';
  await api({op:'create',id:native,kind:'python',name:'native'});
  await release(native,1,'entry.py',{'entry.py':'raise Exception("do not run")','meta.txt':'keep'});
  assert.deepEqual(await api({id:native,op:'lab',count:1}),{activated:1});
  const example='studio.leaf1';
  await api({op:'create',id:example,kind:'electron',name:'示例',example:true});
  const ex=data=>api({id:example,...data});
  for (const version of [1,2]) {
    await ex({op:'sample',version,title:'示例',percent:100});
    assert.deepEqual(await ex({op:'lab',count:2}),{activated:2});
  }
  const r=await ex({op:'state'});
  assert.equal(r.projects.find(p=>p.id===example).example,1);
  assert(r.releases[0].written>0 && r.releases[0].written<r.releases[0].total);
  const before=await ex({op:'files',version:1}),after=await ex({op:'files',version:2});
  assert.deepEqual(after.filter((a,i)=>a.hash!==before[i].hash).map(a=>a.name),['paper.css']);
  await release(example,3,'main.cjs',{'main.cjs':'require("fs").writeFileSync('+JSON.stringify(marker)+',"test")',
    'index.html':'<body></body>','hooks.js':'void 0;'});
  assert.deepEqual(await ex({op:'lab',count:1}),{activated:1});
  assert(!fs.existsSync(marker));
});

test('server restart preserves keys, paused allocations, previous releases and workspace exclusivity',async t=>{
  const s=await setup(t);
  await s.publish(1);
  await s.publish(2,60);
  const uid=Array.from({length:80},(_,n)=>sha('c'+n).slice(0,32)).find(d=>bucket(id,'r'+d)<6000);
  const {raw}=await bundle(s.config,s.client(uid),2);
  await s.api({op:'rollout',version:2,percent:60,paused:true});
  const port=Number(new URL(s.feed).port);
  const dir=path.join(s.root,'work','stage-'+token());
  fs.mkdirSync(dir);
  await s.close();
  const next=await openStudio({root:s.root,feedPort:port});
  try {
    const a=requests(next);
    assert.notEqual(next.token,s.token);
    assert.equal((await a.request({op:'state'},null,{Authorization:'Bearer '+s.token})).status,401);
    assert.deepEqual(await a.api({id,op:'config'}),s.config);
    assert.deepEqual((await bundle(s.config,s.client(uid),2)).raw,raw);
    assert(!fs.existsSync(dir));
  } finally { await next.close(); }
});

test('a new workspace can be stopped before creating any projects',async t=>{
  const s=await workspace();
  t.after(()=>s.finish());
  await s.api({op:'stop',confirm:false},400);
  await s.api({op:'stop',confirm:true});
  await s.close();
  assert.throws(()=>s.store.db.prepare('SELECT 1'));
});

test('process exit in the release transaction leaves the previous live feed and a reusable serial',async t=>{
  const s=await setup(t);
  await s.publish(1);
  const url=s.client();
  const {raw}=await bundle(s.config,url,1);
  const feedPort=Number(new URL(url).port);
  await s.close();
  const {status,stderr}=require('node:child_process').spawnSync(process.execPath,
    [path.join(__dirname,'crash.cjs'),s.root,id],{timeout:25000,encoding:'utf8'});
  assert.equal(status,72,stderr);
  const restarted=await openStudio({root:s.root,feedPort});
  try {
    const api=requests(restarted);
    assert.deepEqual((await bundle(s.config,url,1)).raw,raw);
    assert.equal((await api.api({id,op:'state'})).releases.length,1);
    assert.equal(fs.readdirSync(path.join(s.root,'work')).length,0);
    await api.release(id,2,'app.py',{'app.py':code('replacement')});
    const {doc}=await bundle(s.config,url,2);
    assert.equal(doc.entries[0][1].sha256,sha(code('replacement')));
  } finally { await restarted.close(); }
});

test('an operator-provided certificate serves real clients and never exposes the admin API or local lab',async t=>{
  const s=await setup(t);
  await s.publish(1);
  const origin=s.feed;
  const feedPort=Number(new URL(origin).port);
  await s.close();
  const cert=path.join(s.root,'private.crt'),key=path.join(s.root,'private.key');
  require('node:child_process').execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes',
    '-days','1','-keyout',key,'-out',cert,'-subj','/CN=StudioTest',
    '-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
  await assert.rejects(openStudio({root:s.root,bind:'0.0.0.0'}));
  await assert.rejects(openStudio({root:s.root,origin:'http://localhost',cert,key}));
  const deployed=await openStudio({root:s.root,origin,cert,key,feedPort});
  try {
    const tls=require('node:tls');
    tls.setDefaultCACertificates([fs.readFileSync(cert,'ascii')]);
    const api=requests(deployed);
    assert.equal((await api.api({id,op:'state'})).local,false);
    await api.api({id,op:'lab',count:4},400);
    const r=await fetch(origin+'/api',{headers:{authorization:'Bearer '+deployed.token}});
    assert.equal(r.status,404);
    assert.equal((await fetch(origin+'/')).status,404);
    const cfg=await api.api({id,op:'config'});
    assert.deepEqual(cfg,s.config);
    const result=await install(cfg,path.join(s.root,'private-client'),token());
    assert.equal(result.version,1);
  } finally { await deployed.close(); }
});

test('a version filter applies to the chart, device counts, durations and failures together',async t=>{
  const {api,publish}=await setup(t);
  await publish(1);
  assert.deepEqual(await api({op:'lab',count:3,fault:true}),{activated:2,quarantined:1});
  await publish(2);
  assert.deepEqual(await api({op:'lab',count:2}),{activated:2});
  const metrics=async version=>(await api({op:'state',lab:true,version})).stats;
  assert.deepEqual((await metrics()).series.map(r=>r.version),[2,1]);
  const rows=await metrics(2);
  assert.deepEqual(rows.series,[{version:2,ok:2,failed:0,skipped:0}]);
  assert.equal(rows.devices,2);
  assert.equal(rows.reasons.length,0);
  assert.equal(rows.recent.length,2);
  assert(rows.recent.every(x=>x.version===2));
  assert.equal(rows.avgMs,Math.round(rows.recent.reduce((s,e)=>s+e.duration,0)/2));
  assert.deepEqual((await metrics(1)).reasons,[{reason:'health',n:1}]);
  assert.deepEqual((await metrics(3)).series,[]);
});

test('a failed baseline commit leaves no partial installation and an immediate retry succeeds',async t=>{
  const {root,config,publish}=await setup(t);
  await publish(1);
  const uid=token(), dir=path.join(root,'brand-new');
  const commit=wire.commit;
  const spy=t.mock.method(wire,'commit',async function(file,data) {
    if(path.basename(file)==='install.json') {
      assert(!fs.existsSync(dir));
      throw Error('simulated full disk');
    }
    return commit(file,data);
  });
  await assert.rejects(install(config,dir,uid),/simulated full disk/);
  assert.equal(fs.existsSync(dir),false);
  spy.mock.restore();
  const attempts=await Promise.allSettled([install(config,dir,uid),install(config,dir,uid)]);
  const good=attempts.filter(r=>r.status==='fulfilled');
  assert.equal(good.length,1);
  assert.deepEqual(await installed(config,dir),good[0].value);
  assert(!fs.readdirSync(root).some(n=>n.startsWith('.qs-install-')));
  const file=path.join(dir,'base.qsu');
  const raw=fs.readFileSync(file);
  raw[raw.length-1]^=1;
  fs.writeFileSync(file,raw);
  await assert.rejects(installed(config,dir),/signature/);
});

test('the laboratory budgets both live images during rollout and freezes the plan only for that project',async t=>{
  const {store,api,publish,lab}=await setup(t);
  await publish(1);
  await publish(2,5);
  const stable=store.release(id,1).total;
  // Test the boundary without actually allocating a multi-gigabyte fixture.
  store.run('UPDATE releases SET total=? WHERE project=? AND version=1',2**30+1,id);
  await api({op:'lab',count:2},400);
  assert.equal((await api({op:'state',lab:true})).stats.devices,0);
  store.run('UPDATE releases SET total=? WHERE project=? AND version=1',stable,id);
  const first=lab(store.project(id),2,false);
  try {
    assert.throws(()=>store.rollout(id,{version:2,percent:100,paused:false}),e=>e.status===409);
    store.create({id:'other.app',name:'Other',kind:'python'});
    assert(store.project('other.app',true));
  } finally { await first; }
  assert.equal((await api({op:'state',lab:true})).stats.success,2);
  await api({op:'rollout',version:2,percent:100,paused:false});
});
