'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const [folder,python,output,mode='success'] = process.argv.slice(2);
// This test deliberately kills the trial and checks the restored foreground.
process.env.QUIETSHIFT_NO_PROMPT='1';
const {run} = require(path.resolve(folder,'run.cjs'));

function inspect(pid,...args) {
  return JSON.parse(execFileSync(python,['-B','-X','utf8',path.join(__dirname,'window.py'),String(pid),...args],
    {windowsHide:true,timeout:6000}))[0];
}
async function until(condition,ms=14000) {
  const deadline = Date.now()+ms;
  while(Date.now() < deadline) {
    if(await condition()) return;
    await delay(24);
  }
  throw Error('Timed out '+condition);
}
async function test() {
  const events=[], start=performance.now();
  const elapsed=()=>Math.round(performance.now()-start);
  const {app,finished} = await run({publishAfter:2100,observe:v=>events.push({at:elapsed(),...v})});
  const capture = async () => (await app.job({})).result;
  try {
    const first = app.status().pid;
    const before=inspect(first);
    assert(before.active && before.visible);
    const initial=await capture();
    assert.equal(initial.version,'1.0');
    assert.equal(initial.extra,'');
    assert(initial.active && initial.focus);
    const note='还有一本书。';
    inspect(first,'type',note);
    await delay(200);
    const typed=await capture();
    console.log('typing',typed);
    assert.equal(typed.state.text,initial.state.text+note);
    if (mode==='photo') inspect(first,'photo',output+'-1.png');
    await until(()=>events.some(r=>r.published));
    // Continue typing across discovery, signature checks and background startup.
    for (const word of ['带','上','一','束','花','。']) {
      inspect(first,'type',word);
      await delay(260);
    }
    await until(()=>app.status().phase==='waiting',800);
    const old=await capture();
    assert.equal(old.state.text,typed.state.text+'带上一束花。');
    const second=events.filter(r=>r.host).at(-1).host.pid;
    assert.notEqual(first,second);
    assert.equal(app.status().pid,first);
    assert.equal(inspect(second).visible,false);
    await until(()=>app.status().phase==='observing');
    const handover=await capture(), after=inspect(second);
    assert.equal(handover.version,'2.0');
    assert(handover.focus && handover.active && after.active && after.visible);
    assert.deepEqual(handover.state,old.state);
    assert.deepEqual(before.rect,after.rect);
    assert.equal(handover.extra,[...old.state.text].length+' 字  ·  1 段');
    const suffix='好。';
    inspect(second,'type',suffix);
    await until(()=>app.checkpoint().state.text===old.state.text+suffix,650);
    if (mode==='crash') {
      assert.equal(app.status().phase,'observing');
      process.kill(second,'SIGKILL');
      await until(()=>events.some(e=>e.release==='quarantined'));
      const recovered=inspect(first);
      assert(recovered.active && recovered.visible);
      assert.equal(recovered.hwnd,before.hwnd);
      assert.equal(app.status().pid,first);
      await delay(900);
      assert.equal(events.filter(e=>e.host).length,2);
      const fault=events.find(e=>e.diagnostic)?.diagnostic;
      assert.equal(fault?.reason,'HOST_LOST');
      assert.equal(fault.where,'health');
      assert.equal(fault.from,'v1.0.0');
      assert.equal(fault.to,'v2.0.0');
      assert.equal(fault.outcome,'restored');
      assert(!JSON.stringify(fault).includes(note));
    } else {
      await until(()=>events.some(e=>e.release==='activated'));
      await until(async()=> (await capture()).status.includes('更新完成'));
      if (mode==='photo') inspect(second,'photo',output+'-2.png');
    }
    const final = await capture();
    assert.equal(final.state.text,old.state.text+suffix);
    assert.equal(final.state.start,final.state.text.length);
    assert.equal(final.version,mode==='crash'?'1.0':'2.0');
    assert(final.active && final.focus);
    inspect(app.status().pid,'close');
    await finished;
    assert.equal(events.filter(e=>e.host).length,2);
    const report={mode,events,before,after,old,handover,final};
    fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
    console.log('PASS',JSON.stringify(report));
  } catch(e) {console.error(events);throw e;}
  finally { await app.close();await finished; }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
