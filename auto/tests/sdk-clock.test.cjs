'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {setImmediate:turn,setTimeout:sleep}=require('node:timers/promises');
const {createSDKClock,sdkInterval}=require('../quietshift-auto/bootstrap/sdk-clock.cjs');
const store=require('../quietshift-auto/bootstrap/store.cjs');
const {testProject,json,read}=require('./sdk-fixture.cjs');

function simulate({interval=sdkInterval(),run,pending=()=>false,connected=true}={}) {
  let now=500,notify;
  const pendingTimers=new Map(),calls=[],errors=[];
  const c=createSDKClock({interval,run:()=>{calls.push(now);return run?.(calls.length);},
    report:err=>errors.push(err.message),pending},{
    set(fn,ms){a.equal(pendingTimers.size,0);pendingTimers.set(fn,now+ms);return fn;},
    clear:fn=>pendingTimers.delete(fn),
    watch(_,cb){notify=cb;cb(connected);return ()=>{notify=null;};}
  });
  c.start();
  async function tick(ms=0) {
    const end=now+ms;
    for(let i=0;;i++) {
      await turn();
      a(i<100);
      const entry=pendingTimers.entries().next().value;
      if(!entry||entry[1]>end)break;
      pendingTimers.delete(entry[0]);now=entry[1];entry[0]();
    }
    now=end;
  }
  const link=(...args)=>notify(...args);
  return {...c,calls,errors,tick,link,pendingTimers};
}

test('the SDK clock has a one-hour default, trusted per-app duration and backwards-compatible JS override',t=>{
  const f=testProject(t);
  const cfg=read(f.config);
  const interval=(c,o)=>store.options(c,f.home,o).interval;
  a.equal(interval(cfg),3600000);
  a.equal(interval({...cfg,checkInterval:'off',checksUI:true}),3600000);
  a.equal(interval({...cfg,sdkInterval:'6h'}),21600000);
  a.equal(interval({...cfg,sdkInterval:'6h'},{sdkInterval:'45m'}),2700000);
  a.equal(interval(cfg,{sdkInterval:325}),325);
  a.equal(interval(cfg,{sdkInterval:2147483647}),2147483647);
  for(const s of ['off','0h','2','2h\n','169h','DEFAULT','1.5h','',42,null,true,{},[]])
    a.throws(()=>interval({...cfg,sdkInterval:s}));
  for(const bad of [null,99,NaN,Infinity,0,2147483648]) a.throws(()=>interval(cfg,{sdkInterval:bad}));
  a(!store.options({...cfg,sdk:'off',sdkInterval:'1m'},f.home).rule.enabled);
});

test('startup, hour boundary, disconnect, reconnect storms and shutdown use one SDK alarm',async()=>{
  const c=simulate();
  await c.tick(3599999);
  a.deepEqual(c.calls,[500]);
  await c.tick(1);
  a.deepEqual(c.calls,[500,3600500]);
  c.link(false);await c.tick(86400000);a.equal(c.calls.length,2);
  c.link(true);c.link(true);c.link(true);await c.tick();
  a.equal(c.calls.length,3);
  c.setOnline(false);c.link(false);c.link(true);await c.tick(7200000);
  a.equal(c.calls.length,3);
  c.setOnline(null);await c.tick();a.equal(c.calls.length,4);
  a.throws(()=>c.setOnline('true'));
  await c.close();await c.tick(7200000);
  a.equal(c.calls.length,4);a.equal(c.pendingTimers.size,0);
  await a.rejects(c.check());
  const none=simulate({connected:false});
  await none.tick(7200000);a.equal(none.calls.length,0);
  none.link(true);await none.tick();a.equal(none.calls.length,1);
  await none.close();
});

test('SDK reconnect during a failed in-flight request retries once, successful requests absorb it',async()=>{
  for(const success of [false,true]) {
    const gate=Promise.withResolvers();
    const c=simulate({run:n=>n===1?gate.promise:null});
    await c.tick();a(c.checking());
    const manual=c.check();
    c.link(false);c.link(true);c.link(true);
    await c.tick(7200000);a.equal(c.calls.length,1);
    if(success) {gate.resolve();await manual;}
    else {gate.reject(Error('offline'));await a.rejects(manual);}
    await c.tick();
    a.equal(c.calls.length,success?1:2);a.deepEqual(c.errors,success?[]:['offline']);
    await c.tick(3599999);a.equal(c.calls.length,success?1:2);
    await c.tick(1);a.equal(c.calls.length,success?2:3);
    await c.close();
  }
  const c=simulate({run:n=>{if(n===1)throw Error('link');}});
  await c.tick();c.link(true,true);await c.tick();
  a.equal(c.calls.length,2);
  c.link(true,true);await c.tick();a.equal(c.calls.length,2);
  await c.close();
});

test('waiting for idle retries a local candidate offline, without extra downloads',async()=>{
  let pending=false,gets=0;
  const c=simulate({pending:()=>pending,run:n=>{
    if(!pending) gets++;
    pending=n<3;
  }});
  await c.tick();c.link(false);
  await c.tick(5000);a.equal(gets,1);a.deepEqual(c.calls,[500,1000,1500]);
  c.link(true);await c.tick();a.equal(gets,2);
  await c.close();
});

test('only the developer CLI can set SDK timing, and configuration never grants permission',t=>{
  const f=testProject(t);
  const src=path.join(f.tmp,'new');
  fs.mkdirSync(src);fs.writeFileSync(path.join(src,'app.exe'),'fixture');
  const cli=require.resolve('../quietshift-auto');
  const file=path.join(src,'quietshift.auto.json');
  const invoke=(cmd,...args)=>JSON.parse(execFileSync(process.execPath,[cmd,...args],
    {cwd:src,timeout:10000,stdio:'pipe',env:{...process.env,HOME:f.tmp,USERPROFILE:f.tmp,LOCALAPPDATA:f.tmp,CI:'1'}}));
  const setup=v=>invoke(cli,'init','https://example.org/test/latest.qsu','--kind','tauri','--entry','app.exe',
    '--key',f.key,'--interval','5m','--checks-ui','--sdk-interval',v);
  a.throws(()=>setup('off'));
  a(!fs.existsSync(file) && !fs.existsSync(path.join(src,'quietshift.project.json')));
  setup('3h');
  const saved=read(file);
  a.equal(saved.sdkInterval,'3h');a.equal(saved.sdk,undefined);
  a(!invoke(cli,'sdk','status').enabled);
  a.equal(invoke(cli,'sdk','interval').intervalMs,10800000);
  a.throws(()=>invoke(cli,'sdk','interval','0s'));
  a.deepEqual(read(file),saved);
  invoke(cli,'sdk','compatible');
  invoke(cli,'sdk','interval','30m');
  const edited=read(file);
  a.deepEqual(edited,{...saved,sdk:'compatible',sdkInterval:'30m'});
  const bundle=path.join(f.tmp,'shipped');
  invoke(cli,'bundle','v1.0.0',bundle,'--key',f.key);
  const entry=path.join(bundle,'start.cjs');
  const config=path.join(bundle,'quietshift.auto.json');
  a.deepEqual(read(config),edited);
  a.throws(()=>invoke(entry,'sdk','interval','5m'));
  a.throws(()=>invoke(entry,'native','--sdk-plan'));
  a.throws(()=>invoke(entry,'checks','sdk','1s'));
  const app=invoke(entry,'checks','off');
  a.equal(app.defaultInterval,'5m');a.equal(app.intervalMs,0);
  for(const ret of [app,invoke(entry,'sdk'),invoke(entry,'checks','status')]) {
    a(!JSON.stringify(ret).includes('30m'));
    a(!Object.hasOwn(ret,'sdkInterval'));
  }
  a.deepEqual(read(config),edited);
  invoke(cli,'bridge','../bridge','--sdk-interval','2h');
  a.equal(read(path.join(f.tmp,'bridge','quietshift.auto.json')).sdkInterval,'2h');
  a.deepEqual(read(file),edited);
  const bridge=path.join(f.tmp,'bridge','start.cjs');
  const plan=()=>invoke(bridge,'native','--sdk-plan');
  a.deepEqual(plan(),{format:'quietshift/sdk-plan/1',enabled:true,intervalMs:7200000});
  invoke(bridge,'checks','1s');
  a.equal(plan().intervalMs,7200000);
  a.equal(invoke(cli,'sdk','interval','default').intervalMs,3600000);
  invoke(cli,'bridge','../no-override');
  const installed=path.join(f.tmp,'no-override','start.cjs');
  a.equal(invoke(installed,'native','--sdk-plan').intervalMs,3600000);
  a(!Object.hasOwn(read(file),'sdkInterval'));
  json(file,{...edited,sdkInterval:1});
  a.throws(()=>invoke(cli,'bridge','../broken'));
  a.throws(()=>invoke(cli,'bundle','v1.0.0','../broken','--key',f.key));
  a(!fs.existsSync(path.join(f.tmp,'broken')));
});

test('broken installed SDK timing is contained and silent while the trusted application starts',async t=>{
  const f=testProject(t);
  json(f.config,{...read(f.config),sdkInterval:'bad'});
  const faults=[];
  const runtime=require(path.join(f.app,'runtime.cjs'));
  t.mock.method(runtime,'openAuto',async()=>({ok:true}));
  const app=await f.start().openAuto(f.app,{home:f.home,onDiagnostic:e=>faults.push(e.record)});
  a(app.ok);a.equal(app.sdk,undefined);
  a.equal(faults.length,1);a.equal(faults[0].where,'sdk');a.equal(faults[0].prompted,false);
});

test('automatic network recovery uses the SDK source even when the application clock is disabled',async t=>{
  const f=testProject(t,'https://updates.example.org/sdk');
  const cfg={...read(f.config),checkInterval:'off',sdkInterval:'1h',checksUI:true};
  json(f.config,cfg);
  const data=f.make(require('../quietshift-auto/bootstrap/format.cjs').BUNDLED);
  const desktop=require(path.join(f.app,'sdk/quietshift-native/desktop/index.cjs'));
  t.mock.method(desktop,'openDesktop',async ({baseVersion})=>({
    job:async()=>{},checkpoint:()=>null,status:()=>({phase:'idle',updater:{highestVersion:baseVersion}}),close:async()=>{}
  }));
  let nic=[],sample,stopped=false;
  const calls=[],faults=[],ui=[];
  t.mock.method(require('node:os'),'networkInterfaces',()=>({adapter:nic}));
  const original=setInterval;
  t.mock.method(globalThis,'setInterval',(fn,n,...other)=>{
    if(n!==10000)return original(fn,n,...other);
    sample=fn;
    return {unref(){}};
  });
  const clear=clearInterval;
  t.mock.method(globalThis,'clearInterval',id=>{if(id?.unref && !id._onTimeout)stopped=true;else clear(id);});
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    if(calls.length===1)throw Error('fetch failed');
    return new Response(data);
  });
  const app=await f.start().openAuto(f.app,{home:f.home,source:path.join(f.tmp,'app.qsu'),
    onDiagnostic:e=>faults.push(e.record),onCheckSchedule:info=>ui.push(info)});
  const wait=async n=>{
    for(let i=0;i<200 && (calls.length<n||app.sdk.status().checking);i++) await sleep(10);
    a.deepEqual(calls,Array(n).fill(f.trusted.source));
  };
  try {
    a.equal(app.checks.status().choice,'default');
    a.equal(app.checks.status().intervalMs,0);
    await sleep(40);await wait(0);
    nic=[{address:'192.0.2.3'}];sample();await wait(1);
    a.equal(faults[0].where,'sdk');a(!faults[0].prompted);
    nic=[];sample();nic=[{address:'192.0.2.4'}];sample();sample();await wait(2);
    await app.checks.set('5m');await app.checks.set('off');await sleep(40);await wait(2);
    a(ui.every(row=>!Object.keys(row).some(k=>k.toLowerCase().includes('sdk'))));
    a.deepEqual(read(f.config),cfg);
  } finally {await app.close();}
  a(stopped);
});

test('background SDK faults and tentative hosts never ask the user, even if logging fails',async t=>{
  const f=testProject(t);
  const {journal}=require('../quietshift-auto/diagnostics/journal.cjs');
  const blocked=path.join(f.tmp,'not-a-directory');
  fs.writeFileSync(blocked,'occupied');
  for(const folder of [path.join(f.tmp,'logs'),blocked]) {
    let prompts=0,trial=true;
    const log=journal({folder,framework:'python'},{ask:()=>{prompts++;},inSDKTrial:()=>trial});
    log.step('startup');
    a(!log.error(Error('trial failed'),'startup').record.prompted);
    trial=false;
    log.step('sdk');
    a(!log.error(Error('fetch failed'),'sdk').record.prompted);
    await turn();
    a.equal(prompts,0);
    log.step('check');
    a(log.error(Error('Invalid bundle signature'),'check').record.prompted);
    await turn();
    a.equal(prompts,1);
  }
});
