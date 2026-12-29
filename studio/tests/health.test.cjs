'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const wire=require('quietshift/engine/wire.cjs');
const {setTimeout:delay}=require('node:timers/promises');
const {workspace,requests}=require('./requests.cjs');
const {openStudio}=require('../server.cjs');
const {token}=require('../common.cjs');
const {connect,deviceId}=require('../client.cjs');
const id='app.safety';
async function scenario(t,mode='rollback') {
  const s=await workspace();
  t.after(()=>s.finish());
  const api=(o,status)=>s.api({id,...o},status);
  const publish=v=>s.release(id,v,'start.py',{'start.py':'print('+v+')'});
  await api({op:'create',kind:'python',name:'safety'});
  const policy={op:'policy',minimum:2,threshold:50,mode,ack:true};
  await api({...policy,minimum:1},400);
  if (mode==='rollback')await api({...policy,ack:false},400);
  await api(policy);
  await publish(1);
  await publish(2);
  const config=await api({op:'config'});
  const state=()=>api({op:'state'});
  const fresh=async cfg=>{
    const uid=cfg?.registration.id || token();
    const url=config.endpoint+uid+'/';
    const raw=Buffer.from(await (await fetch(url+'latest.qsu')).arrayBuffer());
    return wire.decode(raw,id,wire.publicKeys(config.publicKey));
  };
  const enroll=async name=>{
    const cfg=await api({op:'enroll',name});
    assert.equal((await fresh(cfg)).version,2);
    return cfg;
  };
  const send=async(cfg,reason='',secret=cfg.registration.secret,attempt=token())=>{
    const {id:uid}=cfg.registration;
    const payload={version:2,result:reason?'failure':'success',reason,duration:300,
      attempt,downloaded:8,reused:0,resumed:0};
    const response=await fetch(cfg.endpoint+uid+'/events',{method:'POST',headers:{'Content-Type':'application/json',
      ...(secret?{authorization:'Bearer '+secret}:{})},body:JSON.stringify(payload)});
    const code=response.status;
    await response.body.cancel();
    return code;
  };
  const until=async condition=>{
    for(let i=0;i<250;i++){const v=await state(); if (condition(v)) return v;await delay(20);}
    assert.fail('waiting for health state');
  };
  return {...s,api,config,state,enroll,fresh,send,until,publish};
}
test('a vote requires separate enrollment, distinct devices and a terminal app outcome',async t=>{
  const {api,state,send,enroll,config,root,fresh,publish}=await scenario(t,'pause');
  const a=await enroll('first'), b=await enroll('second'), c=await enroll('revoked');
  const path1=path.join(root,'device');
  assert.equal(deviceId(path1,a.registration),a.registration.id);
  assert.throws(()=>deviceId(path1,b.registration));
  assert.throws(()=>connect(a,{device:b.registration.id}));
  assert(!JSON.stringify(await state()).includes(a.registration.secret));
  await api({op:'revoke',device:c.registration.id});
  assert.equal(await send(c,'health'),403);
  assert.equal(await send(b,'health',''),403);
  assert.equal(await send(b,'health',a.registration.secret),403);
  await api({op:'lab',count:3,fault:true});
  const anonymous={...config,registration:{id:token()}};
  await fresh(anonymous);
  assert.equal(await send(anonymous,'activation',''),200);
  assert.equal(await send(b,'transfer'),200);
  assert.equal((await state()).guard.samples,0);
  for(const reason of ['health','activation',''])assert.equal(await send(a,reason),200);
  assert.equal((await state()).guard.samples,1);
  assert.equal(await send(b),200);
  const v=await state();
  assert.equal(v.guard.state,'paused');
  assert.equal(v.guard.failures,1);
  assert.equal(v.guard.samples,2);
  assert.equal((await fresh()).version,1);
  assert.equal((await fresh(a)).version,2);
  await assert.rejects(publish(3));
  await api({op:'resolve',version:2,action:'resume',ack:false},409);
  await api({op:'resolve',version:2,action:'resume',ack:true});
  assert.equal((await fresh()).version,2);
  await publish(3);
});
test('automatic recovery signs one higher serial, including duplicate and late reports',async t=>{
  const {api,enroll,state,until,fresh,send}=await scenario(t);
  const a=await enroll('A'),b=await enroll('B'),c=await enroll('C');
  const key=token();
  const link=connect(a,{device:a.registration.id,telemetry:true});
  link.options.onProgress({phase:'starting',version:2,downloadedBytes:8,reusedBytes:0,resumedBytes:0});
  link.options.onPhase({phase:'observing',version:2});
  link.options.onRelease({type:'quarantined',version:2});
  await link.flush();
  assert.equal((await state()).guard.failures,1);
  await Promise.all(Array.from({length:5},async()=>assert.equal(await send(b,'',undefined,key),200)));
  const v=await until(s=>s.releases[0].version===3);
  assert.equal(v.guard,null);
  assert.equal(v.releases[0].fromVersion,1);
  assert.equal(v.stats.attempts,2);
  assert.equal(await send(c,'health'),200);
  const doc=JSON.parse((await fresh()).body);
  assert.equal(doc.origin,1);
  assert.equal(doc.version,3);
  assert.equal((await state()).releases.length,3);
  assert.equal((await api({op:'state'})).audit.filter(r=>r.action==='自动回退').length,1);
});
test('signer failure freezes new allocations; the operator can retry without another vote',async t=>{
  const {api,enroll,send,store,until,fresh}=await scenario(t);
  const a=await enroll('A'),b=await enroll('B');
  const file=path.join(store.vault,store.keys(id)[0].alias+'.pem');
  fs.renameSync(file,file+'.test');
  await send(a,'activation');
  await send(b,'health');
  const s=await until(v=>v.guard?.state==='failed');
  assert.equal(s.releases.length,2);
  assert.equal((await fresh()).version,1);
  fs.renameSync(file+'.test',file);
  await api({op:'resolve',action:'retry',version:2,ack:true});
  await until(v=>v.releases[0].version===3);
});
test('a durable pending decision replays once on startup',async t=>{
  const s=await scenario(t);
  const a=await s.enroll('A'),b=await s.enroll('B');
  await s.health.drain();
  await s.send(a,'health'); await s.send(b,'activation');
  assert.equal((await s.state()).guard.state,'pending');
  await s.close();
  const next=await openStudio({root:s.root});
  try {
    const api=requests(next);
    for(let n=0;n<100 && next.store.latest(id).version<3;n++) await delay(30);
    const v=await api.api({op:'state',id});
    assert.deepEqual(v.releases.map(r=>r.version),[3,2,1]);
    assert.equal(v.releases[0].fromVersion,1);
  } finally {await next.close();}
});

test('batched assignments honor a pause before commit, isolate bad versions and never acknowledge failed writes',async t=>{
  const {createOffers}=require('../feed.cjs');
  const {api,store,enroll,send}=await scenario(t,'pause');
  const first=await enroll('first'),second=await enroll('second');
  const offer=createOffers(store);
  const outsider='r'+token();
  await send(first,'health');
  const v={version:2,reason:'',result:'success'};
  const before=offer(id,outsider,true);
  store.tx(()=>require('../health.cjs').vote(store,id,'r'+second.registration.id,v));
  assert.equal((await before).hash,store.release(id,1).hash);
  const file=store.bundle(id,store.release(id,2).hash);
  const bytes=fs.readFileSync(file);
  fs.writeFileSync(file,'damaged');
  const pair=await Promise.allSettled([offer(id,'r'+first.registration.id,true),offer(id,'r'+token(),true)]);
  assert.equal(pair[0].status,'rejected');
  assert.equal(pair[1].value.hash,store.release(id,1).hash);
  fs.writeFileSync(file,bytes);
  await api({op:'resolve',version:2,action:'resume',ack:true});
  const fail='r'+token(),ok='r'+token();
  store.db.exec("CREATE TRIGGER simulate_full BEFORE INSERT ON offers WHEN NEW.device='"+fail+"' BEGIN SELECT RAISE(ABORT,'storage full'); END;");
  const failed=await Promise.allSettled([offer(id,ok,true),offer(id,fail,true)]);
  assert(failed.every(v=>v.status==='rejected'&&/storage full/.test(v.reason.message)));
  for(const user of [ok,fail])assert(!store.one('SELECT * FROM devices WHERE device=?',user));
  store.db.exec('DROP TRIGGER simulate_full');
  const sig=t.mock.method(store,'signed');
  const entries=await Promise.all(Array.from({length:260},(_,i)=>offer(id,'r'+i.toString(16).padStart(32,'0'),true)));
  assert.equal(sig.mock.calls.length,3);
  assert(entries.every(r=>r.hash===store.latest(id).hash));
});
