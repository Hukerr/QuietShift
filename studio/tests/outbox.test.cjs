'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {workspace,requests}=require('./requests.cjs');
const {openStudio}=require('../server.cjs');
const {connect}=require('../client.cjs');
const id='test.retry';
async function setup(t) {
  const s=await workspace();
  t.after(()=>s.finish());
  await s.api({op:'create',id,name:'补报',kind:'python'});
  await s.release(id,1,'first.py',{'first.py':'print(1)'});
  const profile=await s.api({op:'enroll',id,name:'现场设备'});
  const device=profile.registration.id;
  const offer=await fetch(profile.endpoint+device+'/latest.qsu');
  assert.equal(offer.status,200);
  await offer.body.cancel();
  const outboxDir=path.join(s.root,'offline');
  const options={device,outboxDir,telemetry:true};
  const event=(q,size=8)=>{
    q.options.onProgress({phase:'starting',version:1,reusedBytes:0,resumedBytes:0,downloadedBytes:size});
    q.options.onRelease({type:'activated',version:1});
  };
  const restart=async()=>{
    const n=await openStudio({root:s.root,feedPort:Number(new URL(s.feed).port)});
    t.after(()=>n.close());
    return {...n,...requests(n)};
  };
  return {...s,profile,options,event,outboxDir,restart};
}
async function wait(link) {
  for(let n=0;n<100;n++){
    if (!link.reportStatus().pending) return;
    await delay(50);
  }
  assert.fail('Did not automatically replay');
}
test('an offline event survives process recreation and retries when HTTPS comes back',async t=>{
  const {close,profile,options,restart,event,outboxDir}=await setup(t);
  await close();
  const q=connect(profile,options);
  event(q);
  const first=await q.close();
  assert.equal(first.pending,1);
  const [dir]=fs.readdirSync(outboxDir);
  const [file]=fs.readdirSync(path.join(outboxDir,dir));
  const body=fs.readFileSync(path.join(outboxDir,dir,file),'utf8');
  assert(!body.includes(profile.endpoint));
  assert(!body.includes(profile.registration.secret));
  assert(!body.includes(profile.registration.id));
  // Move the event clock back rather than waiting for the delayed counter's one-minute threshold.
  const delayed={...JSON.parse(body),completedAt:Date.now()-70000};
  fs.writeFileSync(path.join(outboxDir,dir,file),JSON.stringify(delayed));
  const q2=connect(profile,options);
  assert.equal((await q2.flush()).pending,1);
  const s=await restart();
  try {
    await wait(q2);
    const v=await s.api({op:'state',id});
    assert.equal(v.stats.attempts,1);
    assert.equal(v.stats.success,1);
    assert.equal(v.stats.delayed,1);
    assert.equal((await s.api({op:'state',id,lab:true})).stats.delayed,0);
    assert.equal((await s.api({op:'state',id,version:2})).stats.delayed,0);
    assert.equal(s.store.one('SELECT attempt FROM events').attempt,JSON.parse(body).attempt);
    assert.deepEqual(fs.readdirSync(path.join(outboxDir,dir)),[]);
  } finally { await q2.close();await s.close(); }
});
test('lost acknowledgment retries the same receipt, malformed records are isolated and reporting stays optional',async t=>{
  const {api,profile,options,event,outboxDir}=await setup(t);
  const original=fetch;
  const off=connect(profile,{...options,telemetry:false});
  event(off);
  assert.equal(off.reportStatus(),null);
  assert(!fs.existsSync(outboxDir));
  const q=connect(profile,options);
  global.fetch=async(...args)=>{
    const res=await original(...args);
    await res.json();
    throw Error('acknowledgment lost');
  };
  try {
    event(q);
    assert.equal((await q.close()).pending,1);
  } finally { global.fetch=original; }
  assert.equal((await api({op:'state',id})).stats.attempts,1);
  const folder=path.join(outboxDir,fs.readdirSync(outboxDir)[0]);
  fs.writeFileSync(path.join(folder,'1000000000000-'+'0'.repeat(32)+'.json'),'{');
  const q2=connect(profile,options);
  await wait(q2);
  assert.equal((await q2.flush()).rejected,1);
  assert.equal((await api({op:'state',id})).stats.attempts,1);
  event(q2,7);
  event(q2);
  await wait(q2);
  assert.equal((await q2.close()).rejected,2);
  assert.equal((await api({op:'state',id})).stats.attempts,2);
});
test('an unwritable outbox surfaces failure without throwing into the update',async t=>{
  const {api,profile,options,event,outboxDir}=await setup(t);
  fs.writeFileSync(outboxDir,'occupied');
  let errors=0;
  const q=connect(profile,{...options,onReportError(){errors++;throw Error('callback');}});
  event(q);
  const result=await q.close();
  assert(errors);
  assert(!result.durable);
  await wait(q);
  assert.equal(q.reportStatus().volatile,0);
  assert.equal((await api({op:'state',id})).stats.attempts,1);
});
