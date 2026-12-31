'use strict';
// Run only under integration/tests/isolate.py. TLS trust is process-local.
const {fixture,read,nextSDK}=require('./sdk-fixture.cjs');
const [first,badHealth,fixed,deferred,badBoot]=[1,2,3,4,5].map(nextSDK);
const fs=require('node:fs'),path=require('node:path'),https=require('node:https');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {execFileSync}=require('node:child_process');
const a=require('node:assert/strict');
const qs=require('../quietshift-auto');
const {BUNDLED,DIGEST}=require('../quietshift-auto/bootstrap/format.cjs');
const [tmp,hosts,python,out]=process.argv.slice(2);
const inspect=(pid,...args)=>JSON.parse(execFileSync(python,['-B','-X','utf8',path.join(__dirname,'window.py'),
  String(pid),...args],{windowsHide:true,timeout:5000}))[0];
const events=[],calls=[],faults=[];
const time=performance.now();
const at=()=>Math.round(performance.now()-time);
const bytes=fs.readFileSync;

async function until(fn,ms=20000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {
    if(await fn())return;
    await delay(22);
  }
  throw Error('Timeout '+fn);
}

async function run() {
  let app,sdk,f,unavailable=false;
  const server=https.createServer({key:bytes(path.join(tmp,'tls-key.pem')),cert:bytes(path.join(tmp,'loopback.pem'))},
    (req,res)=>{
      const lib=req.url==='/sdk';
      const data=lib?sdk:req.url==='/app/latest.qsu' || /^\/app\/blocks\/[0-9a-f]{64}\.qsb$/.test(req.url)
        ?bytes(path.join(f.out,req.url.slice(5))):null;
      if(!data) return res.writeHead(404).end();
      const etag='"'+DIGEST(data)+'"';
      const status=lib && unavailable?503:req.headers['if-none-match']===etag?304:200;
      const part=lib?'sdk':req.url.endsWith('.qsu')?'app':'block';
      const check={at:at(),part,status};
      if(part==='app') check.sha=etag.slice(1,-1);
      calls.push(check);
      res.setHeader('ETag',etag);
      if(status===200)res.setHeader('Content-Length',data.length);
      res.writeHead(status);res.end(status===200?data:undefined);
    });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='https://127.0.0.1:'+server.address().port;
  const marker=path.join(tmp,'witness');
  // Only this test signs an instrumented runtime. Its live check writes a
  // witness on the very first REAL application poll performed by that version.
  const instrument=version=>"module.exports.channel=async(...args)=>{const c=await channel(...args);return {...c,check(){if(args[0].id==='test.sdk')require('node:fs').appendFileSync("+
    JSON.stringify(marker)+",'"+version+"\\n');return c.check()}}}";
  try {
    f=fixture(tmp,url+'/sdk','tauri',bytes(path.join(hosts,'v1.exe')));
    const installed=path.join(f.app,'base.qsu');
    const hash=DIGEST(bytes(installed));
    const initial=await qs.release(f.src,'v1.0.0',f.out,f.key);
    a.equal(initial.sha256,hash);
    const source=url+'/app/latest.qsu';
    const start=()=>f.start().openAuto(f.app,{source,home:f.home,checkInterval:235,
      quietMs:200,observeMs:1300,prompt:false,
      onHost:r=>events.push({at:at(),host:r.pid,tag:qs.releaseTag(r.version)}),
      onSDK:r=>{if(!['unchanged','quarantined'].includes(r.type))events.push({at:at(),sdk:r.type,version:r.version});},
      onRelease:r=>events.push({at:at(),app:r.type}),onError:e=>events.push({at:at(),error:e.name}),
      onDiagnostic:({record})=>faults.push(record)});
    sdk=f.make(first,instrument(first));
    const valid=Buffer.from(sdk);
    sdk[51]^=1;
    const capture=async()=>(await app.job({})).result;
    const seen=v=>fs.existsSync(marker)&&bytes(marker).toString().includes(v);
    const sdkCalls=()=>calls.filter(c=>c.part==='sdk');
    // Keep the real default, with no override and no SDK "check" call. Drive
    // trusted OS signals separately from the application timer.
    a(!Object.hasOwn(read(f.config),'sdkInterval'));
    const recoveries=[];
    const reconnect=async(status,hold=0)=>{
      await until(()=>!app.sdk.status().checking);
      const n=sdkCalls().length,offline=at();
      app.sdk.setOnline(false);
      await delay(hold);
      a.equal(sdkCalls().length,n);
      const online=at();
      for(let i=0;i<4;i++) app.sdk.setOnline(true);
      await until(()=>sdkCalls().length>n && !app.sdk.status().checking);
      a.equal(sdkCalls().length,n+1);
      a.equal(sdkCalls()[n].status,status);
      recoveries.push({offline,online,finished:at(),signals:4});
    };
    app=await start();
    const before=app.status();
    const v=before.version;
    const window=inspect(before.pid,'type','今晚去看星星。');
    await until(()=>faults.some(f=>f.reason==='SIGNATURE'));
    const typed=await capture();
    a(typed.state.text.endsWith('今晚去看星星。'));
    a.equal(app.sdk.status().active,BUNDLED);a(!fs.existsSync(marker));
    a.equal(sdkCalls().length,1);
    sdk=valid;
    await reconnect(200);
    await until(()=>seen(first));
    await reconnect(304);
    await until(()=>calls.some(c=>c.part==='sdk' && c.status===304));
    const handover=inspect(app.status().pid);
    a.equal(handover.hwnd,window.hwnd);
    a.equal(app.status().pid,before.pid);
    a.equal(app.status().version,v);
    a.equal(app.sdk.status().active,first);
    a.deepEqual((await capture()).state,typed.state);
    a(handover.active&&handover.visible&&window.active);
    await until(()=>!app.checks.status().checking);
    await app.checks.set('off');
    const quiet=calls.filter(c=>c.part==='app').length;
    const stoppedPolling={at:at(),...app.checks.status()};
    unavailable=true;
    await reconnect(503);
    unavailable=false;
    a.equal(app.sdk.status().active,first);
    a.equal(app.status().pid,before.pid);
    sdk=f.make(badHealth,'module.exports.health=()=>false');
    await reconnect(200,1100);
    await until(()=>app.sdk.status().blocked===badHealth);
    a.equal(app.sdk.status().active,first);
    a.equal(app.status().pid,before.pid);
    a.equal(events.filter(e=>e.host).length,1);
    a(!calls.some(c=>c.part==='app' && c.sha!==hash));
    a(!calls.some(c=>c.part==='block'));
    const fixedAt=at();
    const badCount=events.filter(e=>e.sdk==='rollback').length;
    a.equal(badCount,1);
    sdk=f.make(fixed,instrument(fixed));
    await reconnect(200);
    await until(()=>app.sdk.status().active===fixed);
    await delay(550);
    a.equal(app.checks.status().choice,'off');
    a.equal(app.checks.status().nextCheckAt,null);
    a.equal(calls.filter(c=>c.part==='app').length,quiet);
    a(!seen(fixed));
    const resumedPolling={at:at(),...await app.checks.reset()};
    await until(()=>seen(fixed));
    a.equal(app.status().pid,before.pid);
    a.equal(app.sdk.status().active,fixed);
    const held=await capture();
    a.deepEqual(held.state,typed.state);
    const restored=inspect(before.pid);
    a.equal(restored.hwnd,window.hwnd);
    const newAppAt=at();
    fs.copyFileSync(path.join(hosts,'v2.exe'),path.join(f.src,f.entry));
    await qs.release(f.src,'v2.0.0',f.out,f.key);
    await until(()=>app.status().phase==='observing');
    // This generation must wait for the simultaneous application trial.
    sdk=f.make(deferred,instrument(deferred));
    await reconnect(200);
    await until(()=>app.sdk.status().pending===deferred);
    a.equal(app.status().phase,'observing');
    a.equal(app.sdk.status().active,fixed);
    await until(()=>seen(deferred));
    a.equal(app.status().version,qs.serial('2.0.0'));
    a.equal(app.sdk.status().active,deferred);
    const newHost=inspect(app.status().pid);
    a(newHost.active && newHost.visible && newHost.hwnd!==window.hwnd);
    const upgraded=await capture();
    a.deepEqual(upgraded.state,typed.state);
    a.equal(upgraded.version,'2.0');
    const ids=events.filter(e=>e.host);
    a.equal(ids.length,2);
    a.equal(DIGEST(bytes(installed)),hash);
    // Hot polling can be healthy even if a later full host startup fails.
    // Fail *after* opening the desktop to exercise its lock and process cleanup.
    sdk=f.make(badBoot,instrument(badBoot)+
      ";module.exports.openAuto=async(...args)=>{await openAuto(...args);throw Error('cold failure')}");
    await reconnect(200);
    await until(()=>seen(badBoot));
    a.equal(app.sdk.status().active,badBoot);
    a.equal(app.sdk.status().host,BUNDLED);
    await app.checks.set('5m');
    a.equal(app.status().pid,newHost.pid);
    await app.close();
    await new Promise(resolve=>server.close(resolve));
    const offlineAt=at();
    app=await start();
    a.equal(app.sdk.status().host,deferred);
    a.equal(app.checks.status().choice,'5m');
    a.equal(app.checks.status().intervalMs,300000);
    a.equal(app.sdk.status().active,deferred);
    a.equal(app.sdk.status().blocked,badBoot);
    a.equal(events.filter(e=>e.sdk==='rollback'&&e.version===badBoot).length,1);
    // With a 5 minute user preference, allow the startup jitter to elapse.
    await until(()=>app.checks.status().failures===1 && bytes(marker).toString().trim().endsWith(deferred));
    const coldSDK=app.sdk.status();
    const timing={stoppedPolling,resumedPolling,cold:app.checks.status()};
    a.equal((await capture()).version,'2.0');
    a.equal(app.status().version,qs.serial('2.0.0'));
    const last=inspect(app.status().pid);
    a(last.active && last.visible);
    await app.close();
    a.equal(read(f.config).sdk,'compatible');
    a.equal(sdkCalls().length,1+recoveries.length);
    a(faults.filter(e=>e.where==='sdk').every(e=>e.prompted===false));
    const background={recoveries,prompts:faults.filter(e=>e.where==='sdk' && e.prompted).length};
    const proof={base:hash,bundled:BUNDLED,timing,background,typed:typed.state,held:held.state,upgraded:upgraded.state,
      fixedAt,newAppAt,offlineAt,window,handover,restored,newHost,last,events,calls,coldSDK,
      witness:bytes(marker).toString().trim().split('\n'),faults:faults.map(e=>[e.where,e.reason])};
    fs.writeFileSync(out,JSON.stringify(proof,null,2)+'\n');
    console.log('PASS startup and coalesced background SDK reconnects:',sdkCalls().map(r=>r.status));
    console.log('PASS paused application clock through SDK rollback, SDK upgrade and offline restart');
    console.log('PASS SDK only',ids[0].host,window.hwnd,'->',handover.hwnd,'->',restored.hwnd,
      'then application upgrade',ids[1].host,'and cold restore. SDK witnesses:',proof.witness);
  } finally {
    await app?.close();
    if(server.listening)server.close();
  }
}

run().catch(e=>{console.error(e,events.slice(-16),calls.slice(-8));process.exitCode=1;});
