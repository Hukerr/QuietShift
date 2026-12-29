'use strict';
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {spawn,execFileSync} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const {setTimeout:wait} = require('node:timers/promises');
const path = require('node:path');
const fs = require('node:fs');
const {openNative,openProject} = require('quietshift-native');
const {openTasks} = require('quietshift');
const {DatabaseSync} = require('node:sqlite');
const [python, observer, output] = process.argv.slice(2);
const root = path.resolve('quietshift');
const feed = path.join(root,'feed');
const live = path.join(feed,'latest.qsu');
const eventsDir = path.resolve('events');
const cacheDir = path.resolve('client');
const baseFile = path.join(root,'base.qsapp');
const publicKey = fs.readFileSync(path.join(root,'release.pem'),'utf8');
const sha = b=>createHash('sha256').update(b).digest('hex');
const history = n=>fs.readFileSync(path.join(feed,'versions',n+'.qsu'));
const expose = n=>fs.writeFileSync(live,history(n));
const elapsed = ()=>Math.round(performance.now());
const proof = {node:process.version, platform:process.platform, arch:process.arch, hosts:[], phases:[], releases:[],
  samples:[], downloads:[], http:[], errors:[], windows:[], rejected:[], publicKey,bundles:{}};
for(let i=2;i<=8;i++) proof.bundles[i]=history(i).toString('base64');
const date = ()=>({ms:elapsed()});
const options = {appId:'quietshift.weave', baseFile, publicKey, python, checkInterval:0,
  timeoutMs:6500,observeMs:850,idleTime:350,quietMs:30,jobTimeoutMs:5000};
const probe = (pid, ...args)=>JSON.parse(execFileSync(observer,['-B','probe.py',String(pid),...args]));
const status = phase=>[phase.phase,phase.version,phase.pid];
const inspect = async app=>(await app.job({op:'inspect'})).result;
function reject(message){proof.rejected.push(message);}
async function until(fn,ms=12500) {
  const start = performance.now();
  while(performance.now()-start<ms) {
    const value = await fn();
    if(value) return value;
    await wait(40);
  }
  throw Error('Timed out waiting for ' + fn.toString().slice(0,140));
}

async function checks() {
  expose(2);
  const strict = await openNative({...options,frameworks:['python'],cacheDir:path.resolve('strict'),updateUrl:live});
  try {
    const damaged = history(2);
    damaged[22] ^= 1;
    fs.writeFileSync(live,damaged);
    await assert.rejects(strict.check(), /signature/);
    reject('bad signature');
    expose(2);
    await assert.rejects(strict.check(),/not enabled/);
    reject('framework policy');
    assert.equal(strict.status().version,1);
    assert.equal((await inspect(strict)).worker,null);
  } finally { await strict.close(); }
  const copy = await openProject({cacheDir:path.resolve('damaged'),python,checkInterval:0});
  const file = path.join(feed,'blocks',JSON.parse(history(2).subarray(64).toString().split('\n').at(-1)).entries[0][1].blocks[0][1]+'.qsb');
  const original = fs.readFileSync(file);
  try {
    fs.writeFileSync(file,Buffer.alloc(original.length));
    await assert.rejects(copy.check(), /damaged/);
    assert.equal(copy.status().updater.highestVersion,1);
    reject('damaged block');
  } finally {fs.writeFileSync(file,original);await copy.close();}
}

async function main() {
  await checks();
  const child = spawn(process.execPath,[require.resolve('quietshift-native/bin.cjs'),'serve',
    '--cert',path.resolve('../loopback.pem'),'--key',path.resolve('../tls-key.pem'),'--port','0'],
    {stdio:['ignore','pipe','inherit']});
  const lines = createInterface({input:child.stdout});
  let app, service, url, draft;
  lines.on('line',line=>{
    const row=JSON.parse(line);
    if (row.url) url=row.url;
    else proof.http.push(row);
  });
  const worker=path.resolve('weave.cjs');
  async function boot(initial=null) {
    service = openTasks({directory:eventsDir,worker});
    app = await openNative({...options,initial,cacheDir,frameworks:['python','tauri'],updateUrl:url,
      tasks:{service,types:['panorama'],allowSubmit:true},
      onHost:h=>proof.hosts.push({...date(),...h}),
      onPhase:s=>{console.log(...status(s));proof.phases.push({...date(),phase:s.phase,pid:s.pid,version:s.version});},
      onRelease:e=>proof.releases.push({...date(),...e}),
      onProgress:e=>{if(e.phase==='verified') proof.downloads.push({...date(),...e});},
      onError:e=>{console.log('application:',e.message);proof.errors.push(String(e.message));}
    });
  }
  async function sample(version,expected,tag) {
    const st=app.status();
    assert.equal(st.version,version);
    const view=await until(async()=>{
      const row=await inspect(app);
      return row.next>0 && row.next>= (proof.samples.at(-1)?.next||0) && row.focused && row;
    });
    assert(view.active);
    assert.equal(view.framework,expected);
    if(draft) assert.deepEqual(view.state,draft);
    const rows=probe(st.pid);
    assert.equal(rows.length,1);
    const window=rows[0];
    console.log('window',version,window,view.next,view.worker);
    assert(window.visible && window.active && !window.minimized);
    if(proof.windows.length) window.rect.forEach((v,i)=>assert(Math.abs(proof.windows[0].rect[i]-v)<=2,'outer frame drift'));
    proof.windows.push({version,...window});
    const {weave,...info}=view;
    proof.samples.push({...date(),version,pid:st.pid,tag,...info});
    return {window,view};
  }
  async function edit(text, start=2, end=7) {
    draft={schema:1,text,start,end,backward:true};
    assert.deepEqual((await app.job({op:'edit',state:draft})).result,draft);
    await until(()=>app.checkpoint()?.state?.text===text);
  }
  const idle=v=>until(()=>app.status().version===v && app.status().phase==='idle' &&
    app.status().updater.confirmedVersion===v);
  const queue=async v=>{expose(v);assert.equal(await app.check(),v);};
  async function guard(label) {
    await assert.rejects(app.job({op:'cancel',key:'sunset'}),/denied/);
    assert.equal((await app.job({op:'get',key:'hidden'})).result,null);
    assert.equal((await app.job({op:'get',key:'sunset'})).result.key,'sunset');
    reject(label+' private read + cancel');
  }
  async function kill(v,back,framework) {
    const old=app.status().pid;
    await queue(v);
    await until(()=>app.status().phase==='observing' && app.status().version===v);
    const pid=app.status().pid;
    assert.notEqual(pid,old);
    await edit('第 '+v+' 版 🍃 试用中刚写下的草稿\n旧窗口接回 🇨🇳', 3, 10);
    const bad=await sample(v,framework==='tauri'?'python':'tauri','trial');
    assert(!probe(old).some(w=>w.visible));
    assert.equal(bad.window.pid,pid);
    assert.equal(app.status().phase,'observing');
    process.kill(pid,'SIGKILL');
    await idle(back);
    assert.equal(app.status().pid,old);
    const restored=await sample(back,framework,'recovered');
    assert.equal(restored.window.hwnd,proof.windows.at(-3).hwnd);
    assert.equal(app.status().updater.highestVersion,v);
    assert.equal(await app.check(),null);
  }

  try {
    await until(()=>url);
    await boot();
    service.submit({key:'hidden',type:'private',input:'access control'});
    await edit('写给 🍃 远方的信\n从 Python 出发，抵达 Tauri。');
    await sample(1,'python','base');
    await guard('python');
    for (const v of [2,3,4]) {
      const before=app.status();
      await app.job({op:'hold',enabled:true});
      await queue(v);
      await until(()=>app.status().phase==='waiting');
      const candidate=proof.hosts.at(-1);
      assert.equal(candidate.version,v);
      const hidden=probe(candidate.pid);
      assert(!hidden.some(x=>x.visible));
      proof.hosts.at(-1).hidden=hidden.length;
      await edit(draft.text+'\n第 '+(v-1)+' 版预热时继续写 ✍️',4,12);
      await sample(v-1,v===3?'tauri':'python','prewarm');
      assert.equal(app.status().pid,before.pid);
      await app.job({op:'hold',enabled:false});
      await idle(v);
      const {view}=await sample(v,v===3?'python':'tauri','confirmed');
      assert.equal(view.origin,v===4?2:v);
      assert.equal(view.worker,proof.samples[0].worker);
      assert.equal(view.created,false);
      assert(view.next>proof.samples.at(-2).next);
      if (v===2) await guard('tauri');
      if (v===4) assert.equal(app.status().transfer.downloadedBytes,0);
    }
    await kill(5,4,'tauri');
    await queue(6);
    await until(()=>proof.releases.some(x=>x.type==='quarantined' && x.version===6));
    await idle(4);
    assert.equal(app.status().updater.highestVersion,6);
    reject('broken Python initialization');
    await queue(7);
    await idle(7);
    await sample(7,'python','confirmed');
    await kill(8,7,'python');
    const state=app.checkpoint();
    assert.deepEqual(state.state,draft);
    await app.close();
    child.kill();
    await once(child,'close');
    service.close();
    const sql=new DatabaseSync(path.join(eventsDir,'tasks.sqlite'),{readOnly:true});
    const query=sql.prepare("SELECT workerPid,seq,state FROM tasks WHERE key='sunset'");
    const before=query.get();
    const start=elapsed();
    await wait(850);
    const after=query.get();
    proof.gap={before,after,ms:elapsed()-start};
    sql.close();
    assert.equal(before.workerPid,after.workerPid);
    assert(after.seq>before.seq);
    await boot(state);
    await sample(7,'python','offline');
    assert.equal(app.status().updater.highestVersion,8);
    await until(()=>service.get('sunset').state==='completed',35000);
    await until(async()=> (await inspect(app)).phase==='completed');
    const done=await sample(7,'python','done');
    assert.equal(done.view.next,320);
    proof.result=service.get('sunset').result;
    assert.equal(sha(done.view.weave),proof.result.sha256);
    proof.panorama=done.view.weave;
    assert.equal(service.list(20,['panorama']).length,1);
    assert.equal(proof.samples.filter(x=>x.created).every(x=>x.version===1),true);
    assert(proof.samples.every(x=>x.worker===proof.samples[0].worker));
    assert.equal(proof.errors.length,3);
    assert.deepEqual(proof.releases.filter(x=>x.type==='activated').map(x=>x.version),[2,3,4,7]);
    assert.deepEqual(proof.releases.filter(x=>x.type==='quarantined').map(x=>x.version),[5,6,8]);
    assert(proof.http.some(h=>h.status===304));
    fs.writeFileSync(output,JSON.stringify(proof,null,2)+'\n');
    console.log('PASS one complete panorama',proof.result,proof.gap);
  } finally {
    if (child.exitCode===null && child.signalCode===null) child.kill();
    await app?.close();
    try { if(service?.get('sunset')?.state==='running') service.cancel('sunset'); } catch {}
    service?.close();
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
