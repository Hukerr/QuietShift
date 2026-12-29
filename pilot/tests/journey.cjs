'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { openNative } = require('quietshift-native');
const { openTasks } = require('quietshift');
const { bind } = require('./shell.cjs');
const [root, python, probePython] = process.argv.slice(2);
const { workspace } = require(path.join(root,'studio/tests/requests.cjs'));
const { connect, deviceId, install, installed } = require(path.join(root,'studio/client.cjs'));
const dir = __dirname, local = name => path.join(dir,name);
const folder = local('profile'), db = path.join(folder,'notes.sqlite3'), lock = path.join(folder,'writer.lock');
const tasks = local('tasks'), id = 'pilot.notebook';
const sha = data => createHash('sha256').update(data).digest('hex');
const ts = performance.now();
const now = () => Math.round(performance.now()-ts);
const report = { node:process.version, windows:[], phases:[], events:[], switches:[], owner:[], frames:[], manifests:[] };

function query(sql, file = db) {
  const reader = new DatabaseSync(file, { readOnly:true });
  try { return reader.prepare(sql).all().map(r=>({...r})); } finally { reader.close(); }
}
function disk() {
  return query('SELECT id,title,content,tags,deleted_at FROM notes ORDER BY id')
    .map(({content,...row})=>({...row,sha256:sha(content)}));
}
function frames(...pids) {
  return JSON.parse(execFileSync(probePython, ['-B', '-X','utf8', path.join(root,'pilot/tests/frame.py'),
    lock, ...pids.map(String)], { encoding:'utf8' }));
}
async function until(test, ms=14000) {
  const start=now();
  while(!await test()) {
    if(now()-start>ms) throw Error('Timed out: '+test);
    await delay(25);
  }
}

function relay(output) {
  let received = 0;
  function poll() {
    if(!fs.existsSync(local('reply'))) return;
    const replies=fs.readFileSync(local('reply'),'utf8').split('\n').slice(0,-1);
    while(received<replies.length) output(JSON.parse(replies[received++]));
  }
  const timer=setInterval(poll,16);
  return { write(data){ fs.appendFileSync(local('request'),JSON.stringify(data)+'\n'); },
    async close(){
      this.write({op:'close'});
      try { await until(()=>report.owner.some(e=>e.event==='closed'),3000); }
      finally { clearInterval(timer); }
    } };
}

function verifyTasks(service) {
  const rows = service.list();
  assert.equal(rows.length,2);
  const out = {};
  for (const row of rows) {
    const {type,key,workerPid}=row;
    const {result}=service.get(key);
    assert.equal(row.state,'completed',JSON.stringify(row));
    const receipt=JSON.parse(fs.readFileSync(path.join(tasks,key+'.receipt')));
    assert.deepEqual(receipt,{key,kind:type,pid:workerPid});
    const history = [];
    let page;
    do {
      page=service.read(key,history.length,64);
      for(const e of page.events) {
        assert.equal(e.seq,history.length+1);
        history.push(e.data);
      }
    } while(!page.done);
    if(type==='chat') {
      const bytes=fs.readFileSync(path.join(tasks,key+'.sse'),'utf8');
      const events=bytes.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trim());
      assert.equal(events.pop(),'[DONE]');
      const actual=events.map(e=>JSON.parse(e).choices[0].delta.content).filter(Boolean);
      assert.deepEqual(history,actual);
      assert.equal(result.finish,'complete');
      assert.equal(sha(actual.join('')),result.sha256);
    } else {
      assert(history.every((n,i)=>n>0 && (!i || n>history[i-1])));
      const raw=fs.readFileSync(path.join(tasks,key+'.bin'));
      assert.equal(raw.length,67108864);
      assert.equal(sha(raw),result.sha256);
      assert.equal(history.at(-1),raw.length);
    }
    out[type]={key,workerPid,result,history};
  }
  return out;
}

async function run() {
  const studio=await workspace();
  const api=(op,data={})=>studio.api({id,op,...data});
  const source=local('release');
  const input=Object.fromEntries(fs.readdirSync(source,{recursive:true, withFileTypes:true})
    .filter(f=>f.isFile()).map(f=>{
      const file=path.join(f.parentPath,f.name);
      return [path.relative(source,file).split(path.sep).join('/'),fs.readFileSync(file)];
    }));
  async function publish(v) {
    if(v===5) await api('publish',{version:5,title:'回退到 v3',percent:100,fromVersion:3});
    else {
      input['edition.py']=fs.readFileSync(path.join(root,'pilot/app/editions',v+'.py'));
      await studio.release(id,v,'notes.py',input);
    }
    report.manifests.push((await api('download',{version:v})).toString('base64'));
    console.log('published',v,now());
  }
  const service=openTasks({directory:tasks,worker:local('worker.cjs')});
  let app, link, shell, peer, sampleTimer;
  const owner=e=>report.owner.push({ms:now(),...e});
  const job=async (op,args={})=>(await app.job({op,...args})).result;
  const current=()=>app.status();
  let sampling=false;
  async function sample() {
    if(sampling || !app || current().phase==='closed') return;
    sampling=true;
    try {
      const {pid,version,result:r}=await app.job({op:'inspect'});
      if(r.tasks.chat && r.tasks.file) report.frames.push([now(),version,pid,r.tasks.chat.seq,
        r.tasks.chat.text,r.tasks.file.seq,r.tasks.file.count]);
    } catch { /* the test deliberately kills one candidate */ }
    finally { sampling=false; }
  }
  async function record(name,expected,other) {
    const {pid,version,phase}=current();
    const r=await job('measure');
    const capture=frames(pid,...(other?[other]:[]));
    const visible=capture.windows.filter(w=>w.visible);
    assert.equal(visible.length,2,JSON.stringify(capture));
    assert(visible.every(w=>w.pid===pid));
    const main=visible.find(w=>w.kind==='note'),panel=visible.find(w=>w.kind==='assistant');
    assert(main.active && !panel.active && r.active,JSON.stringify(capture));
    assert(r.scene.writer && capture.blocked===32);
    if(report.windows.length){
      const first=report.windows[0];
      assert.deepEqual(main.rect,first.main.rect);
      assert.deepEqual(panel.rect,first.panel.rect);
    }
    if(expected){
      for(const field of ['text','insert','selection','focus','top','note','query','title','tags','preview','mode','theme','panes'])
        assert.deepEqual(r.state[field],expected[field],field);
      for (const field of ['open','geometry','prompt','cursor']) assert.deepEqual(r.state.panel[field],expected.panel[field]);
      for (const [kind,task] of Object.entries(expected.panel.tasks)) {
        const next=r.state.panel.tasks[kind];
        assert.equal(next.key,task.key);
        assert(next.seq>=task.seq && next.count>=task.count && next.text.startsWith(task.text));
      }
    }
    assert.deepEqual(r.scene.panes,report.layout.after);
    assert.equal(r.scene.text,sha(r.state.text));
    assert(r.preview.includes('出发'));
    const count=service.list().map(t=>[t.type,t.seq,t.workerPid,t.state]);
    const row={ms:now(),name,version,pid,phase,main,panel,denied:capture.blocked,
      scene:r.scene,prompt:r.state.panel.prompt,db:disk(),tasks:count};
    report.windows.push(row);
    console.log(name,version,pid,row.ms,count,JSON.stringify(r.scene).slice(0,255));
    return row;
  }
  try {
    report.control=disk();
    assert.equal(report.control.length,2);
    assert(report.control[0].deleted_at);
    await api('create',{kind:'python',name:'拾页'});
    await publish(1);
    const config=await api('config');
    report.pem=config.publicKey[0];
    const cacheDir=local('cache'),device=deviceId(cacheDir);
    const base=await install(config,local('base'),device);
    link=connect(config,{device,telemetry:true,onRelease:e=>report.events.push({ms:now(),type:e.type,v:e.version}),
      onPhase:s=>{report.phases.push([now(),s.pid,s.version,s.phase]);shell?.phase(s);}});
    const initial={state:{folder},bounds:null};
    const options={...base,...link.options,initial,cacheDir,python,frameworks:['python'],observeMs:1250,
      checkInterval:0,quietMs:50,idleTime:200,tasks:{service,types:['chat','file'],allowSubmit:true},
      onError:e=>console.log('host warning',e.message)};
    shell=bind(out=>peer=relay(out),owner);
    app=await openNative(options);
    shell.attach(app);
    await until(()=>report.owner.some(e=>e.event==='version'));
    assert(report.owner[0].tray && report.owner[0].hotkey,JSON.stringify(report.owner));
    assert.equal((await job('inspect')).text,report.control[1].sha256);
    await job('key',{key:'n'});
    await job('edit',{title:'新建后立即输入',suffix:'快速输入 🔖'});
    await delay(400);
    assert.equal((await job('inspect')).text,sha('快速输入 🔖'));
    await job('key',{key:'s'});
    assert.equal(disk().at(-1).sha256,sha('快速输入 🔖'));
    await job('recover');
    assert.equal(disk()[0].deleted_at,null);
    assert.equal((await job('inspect')).note,2);
    peer.write({op:'exercise'});
    await until(()=>report.owner.filter(e=>e.event==='delivered').length===2);
    assert.equal((await job('inspect')).panel,true);
    await job('sample');
    await until(()=>service.list().length===2 && service.list().every(t=>t.seq>5));
    sampleTimer=setInterval(sample,65);
    report.layout=await job('layout',{sizes:[252,355,451]});
    assert(report.layout.before[0]>=215 && report.layout.before[1]>=215 && report.layout.before[2]>=250);
    assert.deepEqual(report.layout.after,[252,355,451]);
    const prompt='下一条消息 🍃 暂不发送';
    await job('edit',{suffix:'\n起点 🪴',prompt,mark:true});
    const start=await record('origin');
    assert.notEqual(start.scene.text,report.control[1].sha256);
    let confirmed=start;
    for(const version of [2,3,4,5]) {
      await job('pause',{enabled:true});
      await publish(version);
      assert.equal(await app.check(),version);
      await until(()=>current().phase==='waiting');
      const before=current().pid;
      // Actual typed changes while the old writer is holding the handover.
      await job('edit',{suffix:'\n等候 v'+version+' · 🧭\n\n',mark:true});
      const expected=(await job('measure')).state;
      assert(expected.dirty && expected.selection.length===2 && expected.insert==='41.2');
      assert.equal(expected.panel.prompt,prompt);
      assert.equal(expected.panel.open,true);
      const waiting=await record('waiting',expected);
      assert.equal(waiting.pid,confirmed.pid);
      await job('pause',{enabled:false});
      await until(()=>current().phase==='observing' && current().version===version);
      const candidate=await record('trial',expected,before);
      assert.notEqual(candidate.pid,before);
      const t=report.phases.findLast(r=>r[3]==='switching')[0];
      const u=report.phases.findLast(r=>r[3]==='observing')[0];
      report.switches.push({version,ms:u-t});
      if(version===2 || version===4) {
        peer.write({op:'click'});
        await until(()=>report.owner.filter(e=>e.event==='tray').length===(version===2?2:3));
        assert.equal(current().phase,'observing');
      }
      if(version===4) {
        await job('edit',{suffix:'观察期内尚未保存的字 ✍️',mark:true});
        const last=(await job('measure')).state;
        assert(last.dirty && last.text!==expected.text);
        assert(await job('tentative'));
        const checkpoint=app.checkpoint();
        assert.equal(checkpoint.state.text,last.text);
        report.interrupted={ms:now(),sha256:sha(last.text),uncommitted:true,db:disk()};
        assert.equal(current().phase,'observing');
        process.kill(candidate.pid);
        await until(()=>current().phase==='idle' && current().pid===before);
        const restored=await record('recovered',last);
        assert.equal(restored.main.hwnd,confirmed.main.hwnd);
        assert.equal(restored.panel.hwnd,confirmed.panel.hwnd);
        assert.equal(restored.db[0].sha256,report.control[0].sha256);
        assert.equal(restored.scene.text,report.interrupted.sha256);
        await job('key',{key:'s'});
        assert.equal(disk()[1].sha256,restored.scene.text);
      } else {
        await until(()=>report.events.some(e=>e.type==='activated'&&e.v===version));
        assert.equal(current().phase,'idle');
        confirmed=await record('confirmed',expected);
        assert.equal(confirmed.pid,candidate.pid);
        assert.equal(confirmed.db[1].sha256,confirmed.scene.text);
        assert.equal(confirmed.scene.origin,version===5?3:version);
        assert.equal(fs.readFileSync(path.join(cacheDir,'current.qsu')).toString('base64'),report.manifests[version-1]);
      }
      await link.flush();
    }
    assert(report.windows.filter(w=>w.name==='trial').every(w=>w.tasks.every(t=>t[3]==='running')));
    await until(()=>service.list().every(t=>t.state==='completed'),80000);
    report.work=verifyTasks(service);
    assert.equal(report.work.chat.workerPid,report.work.file.workerPid);
    await until(async()=>Object.values((await job('inspect')).tasks).every(t=>t.state==='completed'));
    const final=await job('measure');
    assert.equal(sha(final.output),report.work.chat.result.sha256);
    assert.equal(final.scene.tasks.file.count,report.work.file.result.bytes);
    clearInterval(sampleTimer);
    await sample();
    let lastChat=0, lastFile=0;
    for(const [,version,,chat,hash,count,bytes] of report.frames) {
      assert(chat>=lastChat && count>=lastFile, 'Display regression v'+version);
      assert.equal(hash,sha(report.work.chat.history.slice(0,chat).join('')));
      assert.equal(bytes,count ? report.work.file.history[count-1] : 0);
      lastChat=chat;
      lastFile=count;
    }
    const backup=await job('backup');
    report.backup=sha(query('SELECT content FROM notes WHERE id=2',path.join(folder,'backups',backup))[0].content);
    assert.equal(report.backup,final.scene.text);
    const {stats}=await api('state');
    assert.equal(stats.attempts,4);
    assert.equal(stats.success,3);
    assert.equal(stats.failed,1);
    assert.deepEqual(stats.reasons,[{reason:'health',n:1}]);
    assert.equal(stats.recent[0].downloaded,0);
    report.stats={...stats,recent:stats.recent.map(({device,...r})=>r)};
    await app.close();
    await link.close();
    await shell.close();
    const sys=report.owner;
    assert(sys.find(r=>r.event==='exercise').conflict);
    assert.deepEqual(sys.filter(r=>r.event==='delivered').map(e=>[e.action,e.version]),
      [['raise',1],['assistant',1],['raise',2],['raise',3]]);
    assert(sys.at(-1).removed&&sys.at(-1).released);
    assert.deepEqual(sys.filter(r=>r.event==='version'&&r.accepted).map(r=>r.version),[1,2,3,5]);
    report.released = frames().blocked;
    assert.equal(report.released,0);
    await studio.close();
    const verified=await installed(config,local('base'));
    app=await openNative({...verified,initial,python,frameworks:['python'],cacheDir,appId:id,publicKey:config.publicKey,
      updateUrl:local('unavailable'),checkInterval:0,tasks:{service,types:['chat','file']}});
    assert.equal(current().version,5);
    await job('select',{note:2});
    await job('assistant');
    await until(async()=>{
      const {scene,output}=await job('measure');
      return scene.tasks.file?.count===67108864 && sha(output)===report.work.chat.result.sha256;
    });
    const offline=await job('inspect');
    assert.equal(offline.text,final.scene.text);
    assert.deepEqual(offline.tasks,final.scene.tasks);
    assert.equal(service.list().length,2);
    report.offline={pid:current().pid,scene:offline,db:disk(),integrity:query('PRAGMA integrity_check')[0].integrity_check};
    assert.equal(report.offline.integrity,'ok');
    console.log('PASS',report.switches,report.work.chat.result,report.work.file.result,report.frames.length);
    fs.writeFileSync(local('proof.json'),JSON.stringify(report,null,2)+'\n');
  } catch(e) {
    console.error(e,report.phases,report.events,report.owner);
    fs.writeFileSync(local('failed.json'),JSON.stringify(report,null,2));
    process.exitCode=1;
  } finally {
    clearInterval(sampleTimer);
    await app?.close();
    if(!report.owner.some(e=>e.event==='closed')) await shell?.close();
    for(const task of service.list()) if(['running','queued'].includes(task.state)) service.cancel(task.key);
    service.close();
    await link?.close();
    await studio.finish();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
