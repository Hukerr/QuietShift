'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {DatabaseSync} = require('node:sqlite');
const {createHash} = require('node:crypto');
const [root, python, probe, output] = process.argv.slice(2);
const {launch} = require(path.join(root, 'start.cjs'));
const receipt = {node:process.version, phases:[], hosts:[], events:[], frames:[]};
const sha = text=>createHash('sha256').update(text).digest('hex');
const clock=performance.now(), now=()=>Math.round(performance.now()-clock);
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qs-ledger-'));
const home=path.join(temp,'专用账本'), file=path.join(home,'application.db');
const feed=path.join(root,'quietshift/feed'), source=path.join(temp,'latest.qsu');
const copy=version=>fs.copyFileSync(path.join(feed,'versions',version+'.qsu'),source);
function probeWindows(...pids) {
  return JSON.parse(execFileSync(probe,['-B','-X','utf8',path.join(__dirname,'frame.py'),file+'.qs-lock',
                                       ...pids.map(String)],{encoding:'utf8'}));
}
function database() {
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return db.prepare('SELECT * FROM expenses ORDER BY id').all().map(row=>({...row}));
  } finally {db.close();}
}
async function until(fn, ms=12000) {
  const start=now();
  while(!await fn()){
    if(now()-start>ms) throw Error('Timeout '+fn);
    await delay(22);
  }
}
function edit(index){
  return {index, amount:['13.60','18.02','85.27','29.01'][index], note:'换乘地铁 · 🍵 '+index,
          draft:Array.from({length:96},(_,i)=>'票据 '+index+' / '+(i+1)+'  茶 🍵').join('\n')+'\n\n'};
}
function compact(row) {
  const {text,...rest}=row.pad;
  return {...row,pad:{...rest,sha256:sha(text),length:[...text].length}};
}
function same(a,b) {
  const {title,summary,...left}=a;
  const {title:other,summary:label,...right}=b;
  assert.deepEqual(left,right);
}
async function run(){
  let app;
  const options={python,home,source,interval:0,observeMs:2900,tray:false,
    onPhase:({phase,version,pid})=>{receipt.phases.push({at:now(),phase,version,pid}); console.log(phase,version,pid);},
    onHost:m=>receipt.hosts.push({...m,at:now()}),
    onRelease:({type,version})=>receipt.events.push({at:now(),type,version}),
    onError:e=>console.log('observer',e.message)};
  const job=async(op,extra={})=>(await app.job({op,...extra})).result;
  const match=(v,phase='idle')=>app.status().phase===phase && app.status().version===v;
  const send=async v=>{copy(v); await app.check();};
  async function snapshot(name, index, expected, inactive=[]) {
    await delay(125);
    const {version,pid}=app.status();
    const ui=await job('inspect'), input=edit(index), row=compact(ui);
    assert(ui.owner && !ui.transactional && ui.visible==='normal');
    assert.equal(ui.active,'.memo.scratch');
    assert.equal(ui.amount.text,input.amount);
    assert.equal(ui.note.text,input.note);
    assert.deepEqual(ui.note.selection,[1,5]);
    assert.equal(ui.note.caret,1);
    assert.equal(ui.pad.text,input.draft);
    assert.equal(ui.pad.caret,'32.2');
    assert.deepEqual(ui.pad.selection,['32.2','35.2']);
    assert.notEqual(ui.pad.top,'1.0');
    assert.equal(ui.filtered,'餐饮');
    assert.equal(ui.cat,'交通');
    assert.deepEqual(ui.tree.selection,['19']);
    assert.equal(ui.tree.focus,'19');
    assert.equal(ui.records,expected);
    assert.equal(database().length,expected);
    assert.equal(fs.readFileSync(path.join(home,'备忘.txt'),'utf8'),input.draft);
    const native=probeWindows(pid,...inactive);
    const live=native.windows.filter(w=>w.visible).sort((a,b)=>a.kind.localeCompare(b.kind));
    assert.equal(live.length,2);
    assert(live.every(w=>w.pid===pid) && native.blocked);
    assert.equal(live.find(w=>w.active)?.kind,'memo');
    if(receipt.frames.length) assert.deepEqual(live.map(w=>w.rect),receipt.frames[0].live.map(w=>w.rect));
    receipt.frames.push({name,index,at:now(),version,pid,row,live,lock:native.blocked});
    return row;
  }
  const waitCommit=async v=>until(()=>match(v) && receipt.events.some(e=>e.type==='activated'&&e.version===v));
  try {
    fs.cpSync(path.join(feed,'blocks'),path.join(temp,'blocks'),{recursive:true});
    app=await launch(options);
    assert(match(1));
    await job('sample');
    await job('edit',edit(0));
    const a=await snapshot('draft',0,48);
    const pid1=app.status().pid;
    await job('control',{what:'begin'});
    await send(2);
    await until(()=>match(1,'waiting'));
    const since=now();
    await delay(1020);
    const pid2=receipt.hosts.at(-1).pid;
    assert.notEqual(pid2,pid1);
    assert(match(1,'waiting') && (await job('inspect')).transactional);
    const pending=probeWindows(pid1,pid2);
    assert(pending.blocked && pending.windows.some(w=>w.pid===pid2) &&
           !pending.windows.some(w=>w.pid===pid2&&w.visible));
    receipt.guard={elapsed:now()-since,pending};
    await job('control',{what:'rollback'});
    await waitCommit(2);
    const b=await snapshot('confirmed',0,48);
    same(a,b);
    assert.notEqual(a.summary,b.summary);
    assert.equal(await job('add'),49);
    await job('edit',edit(1));
    const c=await snapshot('second',1,49);
    await send(3);
    await until(()=>match(3,'observing'));
    const pid3=app.status().pid;
    const d=await snapshot('trial',1,49,[pid2]);
    same(c,d);
    assert.notEqual(c.summary,d.summary);
    assert.equal(await job('add'),50);
    await job('edit',edit(2));
    const e=await snapshot('trial-edit',2,50,[pid2]);
    await until(()=>app.checkpoint().state.ui.fields['.memo.scratch']?.text===edit(2).draft);
    assert(match(3,'observing') && receipt.hosts.at(-1).pid===pid3);
    receipt.kill=now();
    process.kill(pid3);
    await until(()=>match(2) && app.status().pid===pid2 && receipt.events.some(e=>e.type==='quarantined'&&e.version===3));
    const f=await snapshot('recovered',2,50);
    same(e,f);
    assert.equal(c.summary,f.summary);
    const handles=i=>receipt.frames[i].live.map(w=>w.hwnd);
    assert.deepEqual(handles(5),handles(2));
    await send(3);
    await delay(400);
    assert.equal(receipt.hosts.length,3);
    await send(4);
    await waitCommit(4);
    const g=await snapshot('reissued',2,50);
    same(f,g);
    assert.equal(g.summary,f.summary);
    assert.equal((await job('status')).origin,2);
    assert.equal(await job('add'),51);
    await job('edit',edit(3));
    await job('export');
    receipt.csv=fs.readFileSync(path.join(home,'test.csv'),'utf8');
    assert.equal(receipt.csv.trim().split('\n').length,9);
    await job('control',{what:'delete'});
    const rows=database();
    assert.equal(rows.length,50);
    assert(!rows.some(x=>x.id===19));
    assert.equal(rows.filter(x=>x.category==='餐饮').length,7);
    for (let i=0;i<3;i++) {
      const row=rows.find(x=>x.id===49+i);
      assert.equal(row.amount_cents,Math.round(Number(edit(i).amount)*100));
      assert.equal(row.note,edit(i).note);
      assert.equal(row.category,'交通');
    }
    receipt.records=rows;
    await app.close();
    assert(!probeWindows().blocked);
    fs.rmSync(source);
    fs.rmSync(path.join(temp,'blocks'),{recursive:true});
    app=await launch(options);
    const cold=await job('inspect');
    assert(match(4) && cold.owner && cold.records===50);
    assert.equal(cold.pad.text,edit(3).draft);
    assert.deepEqual(database(),rows);
    receipt.cold={pid:app.status().pid,version:app.status().version,records:cold.records,sha256:sha(cold.pad.text)};
    await app.close();
    receipt.unlocked=!probeWindows().blocked;
    assert(receipt.unlocked);
    receipt.publicKey=fs.readFileSync(path.join(root,'quietshift/release.pem'),'utf8');
    receipt.releases=[2,3,4].map(v=>fs.readFileSync(path.join(feed,'versions',v+'.qsu')).toString('base64'));
    fs.writeFileSync(output,JSON.stringify(receipt,null,2)+'\n');
    console.log('PASS transaction wait, 2x HWND, focus, SQLite, Unicode, trial kill and rollback, export and restart');
  } finally {
    await app?.close();
    fs.rmSync(temp,{force:true,recursive:true,maxRetries:6,retryDelay:120});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
