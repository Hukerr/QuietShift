'use strict';
const {fixture,json,nextSDK}=require('./sdk-fixture.cjs');
const {BUNDLED}=require('../quietshift-auto/bootstrap/format.cjs');
const next=nextSDK(1);
const qs=require('../quietshift-auto');
const {once}=require('node:events');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs'),path=require('node:path'),https=require('node:https');
const a=require('node:assert/strict');
const [tmp,hosts,python,out]=process.argv.slice(2);
const read=fs.readFileSync;
const inspect=(pid,...args)=>JSON.parse(execFileSync(python,['-B','-X','utf8',path.join(__dirname,'window.py'),
  String(pid),...args],{windowsHide:true,timeout:5000}))[0];
async function until(fn) {
  for(let n=0;n<300;n++) {
    const value=await fn();
    if(value) return value;
    await delay(60);
  }
  throw Error('Native component transition timed out');
}

async function run() {
  let f,sdk,serverOn=true,blocks=0,interrupt=false,resumed=0,fault,initialOffer,polls=0;
  const split=32769;
  const server=https.createServer({key:read(path.join(tmp,'tls-key.pem')),cert:read(path.join(tmp,'loopback.pem'))},
    (req,res)=>{
      const match=/^\/blocks\/([a-f0-9]{64}\.qsb)$/.exec(req.url);
      if(!serverOn || !f || !['/sdk','/components.qsu'].includes(req.url) && !match) {
        res.writeHead(404);return res.end();
      }
      if(match && fault==='stall') return;
      if(req.url==='/components.qsu') polls++;
      const value=req.url==='/sdk'?sdk:req.url==='/components.qsu' && initialOffer ?
        initialOffer : read(path.join(f.out,req.url));
      if(!match && req.url==='/components.qsu' && fault==='redirect') {
        res.writeHead(302,{Location:'/untrusted'});return res.end();
      }
      if(match && fault==='encoding') {
        res.writeHead(200,{'Content-Encoding':'gzip'});return res.end();
      }
      if(match && fault==='range' && req.headers.range) {
        res.writeHead(206,{'Content-Range':'bytes 0-0/1'});return res.end('X');
      }
      if(match && interrupt && value.length>split) {
        interrupt=false;
        blocks+=split;
        res.writeHead(200,{'Content-Length':value.length,'Connection':'close'});
        res.write(value.subarray(0,split));
        return setTimeout(()=>res.destroy(),180);
      }
      if(match && req.headers.range) {
        a.equal(req.headers.range,'bytes='+split+'-');
        a.equal(req.headers['if-range'],'"'+match[1].slice(0,-4)+'"');
        resumed+=split;
        blocks+=value.length-split;
        res.writeHead(206,{'Content-Range':'bytes '+split+'-'+(value.length-1)+'/'+value.length,
          'Content-Length':value.length-split});
        return res.end(value.subarray(split));
      }
      if(match) blocks+=value.length;
      res.end(value);
    });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='https://127.0.0.1:'+server.address().port;
  let app;
  const installed=path.join(tmp,'native');
  const set=(n)=>{
    const tag='v'+n+'.0.0';
    fs.copyFileSync(path.join(hosts,'v'+n+'.exe'),path.join(f.src,'app.exe'));
    // Launch the real Tauri image as the versioned launcher. It implements
    // the same window and job protocol. All other entries stay pinned to it.
    fs.copyFileSync(path.join(hosts,'v'+n+'.exe'),path.join(f.src,'launcher.exe'));
    fs.writeFileSync(path.join(f.src,'data.txt'),'unchanged release content');
    json(path.join(f.src,'quietshift.components.json'),{format:'quietshift/components/1',launch:'launcher',components:[
      {id:'desktop',role:'app',files:['app.exe'],requires:{entry:tag},version:'release'},
      {id:'entry',role:'launcher',files:['launcher.exe'],version:'release'},
      {id:'asset',role:'resource',files:['data.txt'],version:'v1.0.0'}
    ]});
    return tag;
  };
  try {
    f=fixture(tmp,url+'/sdk');
    sdk=f.make(next,";module.exports.openDesktop=(...args)=>{require('node:fs').writeFileSync("+
      JSON.stringify(path.join(tmp,'proof'))+","+JSON.stringify(next)+");return openDesktop(...args)};");
    qs.bundle(f.src,set(1),installed,f.key);
    const config=path.join(installed,'quietshift.auto.json');
    json(config,{...JSON.parse(read(config)),checkInterval:'off',url:url+'/latest.qsu'});
    json(path.join(installed,'bootstrap/trust.json'),f.trusted);
    await qs.release(f.src,set(2),f.out,f.key);
    const kit=require(path.join(installed,'start.cjs'));
    const evidence=[];
    const proof={bundled:BUNDLED,
      key:JSON.parse(read(config)).publicKey,
      seed:read(path.join(installed,'component-base.qsu')).toString('base64'),
      next:read(path.join(f.out,'components.qsu')).toString('base64')
    };
    for(const crash of [true,false]) {
      const home=path.join(tmp,crash?'rollback':'success');
      let events=[],errors=[],diagnostics=[],transactions=[];
      // Keep the fault injection inside probation even when starting two
      // Python window probes on a busy Windows runner.
      const start=()=>kit.openAuto(installed,{home,idleTime:300,observeMs:crash?5000:1100,prompt:false,
        onDiagnostic:({record})=>diagnostics.push(record),
        backup:()=>!!transactions.push('backup'),
        restore:()=>!!transactions.push('restore:'+app.status().phase),
        onPhase:s=>events.push({phase:s.phase,pid:s.pid}),onError:e=>errors.push(e.message)});
      serverOn=true;
      app=await start();
      const before=inspect(app.status().pid,'type','版本一起切换。');
      a.equal(app.checks.status().enabled,false);
      const capture=async()=>(await app.job({})).result;
      await until(async()=>(await capture()).state.text.endsWith('版本一起切换。'));
      const saved=(await capture()).state;
      await until(()=>app.sdk.status().active===next);
      a.equal(app.sdk.status().host,BUNDLED);
      a.equal(app.status().pid,before.pid);
      const transferred=blocks;
      resumed=0;
      if(!crash) {
        fault='redirect';
        await a.rejects(app.check(),/HTTP 302/);
        fault='encoding';
        await a.rejects(app.check(),/resource response/);
        fault=null;
        interrupt=true;
        await a.rejects(app.check());
        a(!interrupt);
        fault='range';
        await a.rejects(app.check(),/resource response/);
        fault=null;
        const controller=new AbortController();
        fault='stall';
        const chunk=require('../quietshift-auto/components/https.cjs').fetchBlock(
          new URL('/blocks/'+'f'.repeat(64)+'.qsb',url),{signal:controller.signal});
        setTimeout(()=>controller.abort(),40);
        await a.rejects(chunk,{name:'AbortError'});
        fault=null;
        a.equal(app.status().pid,before.pid);
        a.equal(app.status().components.trial,null);
        a.deepEqual((await capture()).state,saved);
      }
      const work=app.check().then(x=>x,e=>({error:e.message}));
      const candidate=await until(()=>app.status().phase==='observing' && app.status());
      const trial=inspect(candidate.pid,'image');
      a.notEqual(trial.pid,before.pid);
      a.deepEqual(saved,(await capture()).state);
      a.equal(candidate.components.active.tag,'v1.0.0');
      a.equal(candidate.components.trial.tag,'v2.0.0');
      a.equal(candidate.components.trial.launch,'launcher');
      a.equal(trial.image,'launcher.exe');
      a.equal(resumed,crash?0:split);
      a.equal(candidate.components.last.sdk,next);
      a.equal(candidate.components.last.resources.missingBytes,7326210);
      a.equal(candidate.components.last.resumedBytes,resumed);
      a.equal(candidate.components.last.downloadedBytes+resumed,blocks-transferred);
      a.equal(blocks-transferred,7326210);
      if(crash) {
        inspect(candidate.pid,'type','继续。');
        await until(async()=>(await capture()).state.text.endsWith('继续。'));
        a.equal(app.status().phase,'observing','fault injection missed the trial');
        a.equal(app.status().components.trial.tag,'v2.0.0');
        process.kill(candidate.pid,'SIGKILL');
      }
      const result=await work;
      if(crash) a(result.error);
      else a.equal(result,'activated');
      a.deepEqual(transactions,crash?['backup','restore:recovering']:['backup']);
      if(crash) a(diagnostics.some(d=>d.where==='health' && d.outcome==='restored' && d.to==='v2.0.0'));
      const after=inspect(app.status().pid);
      a.equal(after.hwnd,crash?before.hwnd:trial.hwnd);
      a.deepEqual(after.rect,before.rect);
      a(after.active && after.visible && after.focus);
      const finalText=(await capture()).state.text;
      a.equal(finalText,saved.text+(crash?'继续。':''));
      const tag=crash?'v1.0.0':'v2.0.0';
      const final=app.status().components.active;
      a.equal(final.tag,tag);
      a.equal(final.components.find(c=>c.id==='entry').version,tag);
      const bytes=app.status().components.last;
      await app.close();
      serverOn=false;
      fs.rmSync(path.join(tmp,'proof'),{force:true});
      app=await start();
      a.equal(app.status().components.active.tag,tag);
      a.equal(read(path.join(tmp,'proof'),'utf8'),next);
      a.equal(app.checks.status().enabled,false);
      const cold=inspect(app.status().pid,'image');
      const activeSDK=app.sdk.status().active;
      a.equal(activeSDK,next);
      await app.close();
      evidence.push({before,trial,after,cold,crash,bytes,tag,activeSDK,events,transactions,
        networkBytes:blocks-transferred,retained:saved,finalText,
        diagnostic:crash?diagnostics.find(d=>d.where==='health')?.outcome:null});
      console.log('PASS',tag,'launcher & app',before.pid,trial.pid,after.pid,cold.pid,'HTTPS',bytes.downloadedBytes);
    }
    // Separate from the manual fault injections. Let the unmodified startup
    // check see the old release, then publish while the app is already open.
    // No app.check() calls or foreground UI actions trigger this transition.
    serverOn=true;
    initialOffer=read(path.join(installed,'component-base.qsu'));
    polls=0;
    const decisions=[];
    app=await kit.openAuto(installed,{home:path.join(tmp,'automatic'),idleTime:300,observeMs:800,
      checkInterval:'1s',checkJitter:0,prompt:false,onRelease:r=>decisions.push(r.type)});
    await until(()=>polls>0 && app.checks.status().lastSuccessAt);
    const before=inspect(app.status().pid,'type','定时检查。');
    await until(async()=>(await app.job({})).result.state.text.endsWith('定时检查。'));
    const state=(await app.job({})).result.state;
    const beforePublish=polls;
    initialOffer=null;
    await until(()=>app.status().components.active.tag==='v2.0.0' && app.status().phase==='idle');
    const after=inspect(app.status().pid,'image');
    a(polls>beforePublish && after.pid!==before.pid && after.focus && after.active);
    const restored=(await app.job({})).result.state;
    a.deepEqual(restored,state);
    a.deepEqual(decisions,['selected','activated']);
    const automatic={before,after,beforePublish,polls,decisions,state,restored,intervalMs:app.checks.status().intervalMs,
      version:app.status().components.active.tag};
    await app.close();
    console.log('PASS automatic running update, no manual checks',before.pid,after.pid,polls);
    fs.writeFileSync(out,JSON.stringify({...proof,runs:evidence,automatic},null,2)+'\n');
  } finally {await app?.close();server.close();server.closeAllConnections();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
