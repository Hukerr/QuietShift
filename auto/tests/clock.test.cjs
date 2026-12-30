'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {execFileSync}=require('node:child_process');
const {testProject,read,json}=require('./sdk-fixture.cjs');
const {duration,delayFor,preferences,PRESETS}=require('../quietshift-auto/bootstrap/policy.cjs');
const {createClock}=require('../quietshift-auto/bootstrap/clock.cjs');

function simulation({choice='default',interval='1m',jitter=0,random=()=>0.5,run,save}={}) {
  let time=100,watch,network,id=0,active=0;
  const calls=[],errors=[],timers=new Map(),states=[];
  const store={read:()=>choice,save:save??(async value=>{choice=value;}),
    watch:fn=>{watch=fn;return ()=>{watch=null;};},
    resolve(value){
      const intervalMs=duration(value==='default'?interval:value);
      return {choice:value,defaultInterval:interval,intervalMs,enabled:Boolean(intervalMs)};
    }};
  const clock=createClock({store,jitter,report:e=>errors.push(e.message),onChange:s=>states.push(s),
    run:async()=>{
      a.equal(++active,1);calls.push(time);
      try {return await run?.(calls.length);}
      finally {active--;}
    }},{
    now:()=>time,random,set(fn,ms){timers.set(++id,{at:time+ms,fn});return id;},
    clear(key){timers.delete(key);},watch(source,fn){network=fn;return ()=>{network=null;};},
  });
  clock.start();
  async function tick(ms=0) {
    const until=time+ms;
    for(let i=0;;i++) {
      await new Promise(resolve=>setImmediate(resolve));
      a(i<500 && timers.size<=1);
      const [entry]=timers;
      if(!entry || entry[1].at>until) break;
      time=entry[1].at;
      timers.delete(entry[0]);
      entry[1].fn();
    }
    time=until;
  }
  return {...clock,...clock.controls,timers,calls,errors,tick,states,
    change:value=>{choice=value;watch?.();},link:(...args)=>network?.(...args)};
}

test('typed durations and jitter stay bounded, with backwards-compatible millisecond options',()=>{
  a.deepEqual(PRESETS.map(v=>duration(v)),[60000,300000,900000,1800000,3600000,21600000,86400000,0]);
  a.equal(duration('7s'),7000);
  a.equal(duration('168h'),604800000);
  a.equal(duration(237,true),237);
  for(const value of [undefined,null,'default',0,300,NaN,{},'01m','-5s','',true,'1d','5','1h\n','3600s ', '1.2s',
    '1680h','604801s','0s','0m','∞','one','1e4s']) a.throws(()=>duration(value));
  for(const value of [99,2147483648,Infinity]) a.throws(()=>duration(value,true));
  a.equal(delayFor(0,2),null);
  a.equal(delayFor(60000,0,'normal',0.1,()=>0.999999),66000);
  a.equal(delayFor(900000,0,'normal',0.1,()=>0),900000);
  a.equal(delayFor(900000,0,'normal',0.1,()=>0.999999),960000);
  a.equal(delayFor(900000,1,'online',0.1,()=>0.999999),2000);
  a.equal(delayFor(3600000,200,'normal',0),86400000);
  a.equal(delayFor(2147483647,999,'normal'),2147483647);
  for(const v of [NaN,-1,0.51,'0',null]) a.throws(()=>delayFor(1000,0,'normal',v));
  for(const v of ['pending','',null]) a.throws(()=>delayFor(1000,0,v));
});

test('one timer reschedules from completion, including already-due checks, reset and manual mode',async()=>{
  const c=simulation({interval:'15m'});
  await c.tick(4000);a.deepEqual(c.calls,[100]);
  a.equal((await c.set('5s')).nextCheckAt,5100);
  await c.tick(999);a.equal(c.calls.length,1);
  await c.tick(1);a.deepEqual(c.calls,[100,5100]);
  await c.set('24h');await c.tick(100000);
  a.equal(c.calls.length,2);
  await c.set('1m');await c.tick();a.equal(c.calls.length,3);
  a.equal((await c.reset()).intervalMs,900000);
  await c.set('off');await c.tick(86400000);
  a.equal(c.calls.length,3);
  c.setOnline(false);c.setOnline(true);
  await c.tick(180000);a.equal(c.calls.length,3);
  await c.check();a.equal(c.calls.length,4);
  a.equal(c.status().nextCheckAt,null);
  c.change('15s');await c.tick();a.equal(c.calls.length,5);
  await c.close();await c.tick(180000);a.equal(c.calls.length,5);
  a.equal(c.timers.size,0);
  a.throws(()=>c.setOnline(false));await a.rejects(c.set('5m'));await a.rejects(c.check());
});

test('failures back off, offline cancels the timer and a recovered link checks once',async()=>{
  const c=simulation({interval:'1s',run:n=>{if(n<=3)throw Error('lost');}});
  await c.tick(6000);
  a.deepEqual(c.calls,[100,2100,6100]);
  a.deepEqual(c.errors,['lost','lost','lost']);
  a.equal(c.status().failures,3);
  a.equal(c.status().nextCheckAt,14100);
  c.link(false);await c.tick(100000);
  a.equal(c.calls.length,3);
  a.equal(c.status().nextCheckAt,null);
  c.link(true);c.link(true);await c.tick();
  a.equal(c.status().failures,0);a.equal(c.calls.length,4);
  a.equal(c.status().lastSuccessAt,106100);
  c.link(true,true);await c.tick(1000);a.equal(c.calls.length,5);
  c.setOnline(false);c.link(true,true);await c.tick(4000);a.equal(c.calls.length,5);
  c.setOnline(null);await c.tick();a.equal(c.calls.length,6);
  await c.close();
});

test('jitter spreads startup and subsequent polls without delaying a manual check',async()=>{
  const c=simulation({jitter:0.1});
  a.equal(c.status().nextCheckAt,1100);
  await c.tick(400);a.equal(c.calls.length,0);
  await c.check();
  await c.tick(62000);a.deepEqual(c.calls,[500]);
  await c.tick(1000);a.deepEqual(c.calls,[500,63500]);
  c.setOnline(false);c.setOnline(true);
  a.equal(c.status().nextCheckAt,64500);
  await c.close();
});

test('a setting changed during a download applies to its completion, a new link does not duplicate success',async()=>{
  const gate=Promise.withResolvers();
  const c=simulation({run:()=>gate.promise});
  await c.tick();
  const checks=[c.check(),c.check()];
  c.setOnline(false);c.setOnline(true);
  await c.set('off');await c.tick(90000);
  a.equal(c.calls.length,1);
  gate.resolve(42);a.deepEqual(await Promise.all(checks),[42,42]);
  await c.tick(540000);a.equal(c.calls.length,1);a.equal(c.timers.size,0);
  await c.close();
});

test('a failed in-flight request spanning reconnection gets only one immediate retry',async()=>{
  const gate=Promise.withResolvers();
  const c=simulation({run:n=>n===1?gate.promise:null});
  await c.tick();c.setOnline(false);c.setOnline(true);
  gate.reject(Error('lost'));
  await c.tick();
  a.deepEqual(c.calls,[100,100]);
  a.equal(c.status().failures,0);
  a.equal(c.status().nextCheckAt,60100);
  await c.close();
});

test('edits are serialized, storage failure keeps the old schedule, corrupt preferences fail closed',async t=>{
  const f=testProject(t);
  const opts={home:f.home,checkInterval:'15m'};
  const store=preferences(f.app,opts);
  const log=[];
  fs.mkdirSync(f.home);
  const name=path.join(f.home,'checks.json');
  json(name,{format:1,interval:'1'});
  const c=createClock({store,run:()=>a.fail(),report:e=>log.push(e)});
  t.after(()=>c.close());
  c.start();
  a(c.controls.status().invalid);
  a(!c.controls.status().enabled);
  a.equal(log.length,1);
  c.controls.setOnline(false);
  await Promise.all(['6h','1m','15s','off'].map(x=>c.controls.set(x)));
  a.deepEqual(read(name),{format:1,interval:'off'});
  a.equal(preferences(f.app,opts).read(),'off');
  a.equal(c.controls.status().choice,'off');
  a(!c.controls.status().invalid);
  a.equal(preferences(f.app,{home:path.join(f.tmp,'other')}).read(),'default');
  await c.controls.reset();
  a.equal(store.read(),'default');
  await c.close();
  const bad=simulation({save:async()=>{throw Error('disk');}});
  await a.rejects(bad.set('off'),/disk/);
  a.equal(bad.status().intervalMs,60000);
  await bad.close();
});

test('installed launcher runs its SDK clock with the app paused and notices external preference changes',async t=>{
  const f=testProject(t);
  const {BUNDLED}=require('../quietshift-auto/bootstrap/format.cjs');
  f.publish(BUNDLED);
  // Only replace the GUI boundary. The packaged entry point, signed base,
  // app channel, SDK clock, file watcher and subprocess CLI are real.
  let opened=0,closed=0;
  const desktop=require(path.join(f.app,'sdk/quietshift-native/desktop/index.cjs'));
  t.mock.method(desktop,'openDesktop',async ({baseVersion})=>{
    opened++;
    return {job:async()=>{},checkpoint:()=>null,
      status:()=>({phase:'idle',updater:{highestVersion:baseVersion}}),
      close:async()=>{closed++;}};
  });
  const env={...process.env,LOCALAPPDATA:f.home,HOME:f.home,USERPROFILE:f.home};
  const home=path.join(f.home,'QuietShift','Auto',path.basename(
    require('../quietshift-auto/diagnostics/journal.cjs').context(f.app).home));
  const cli=value=>JSON.parse(execFileSync(process.execPath,[path.join(f.app,'start.cjs'),'checks',value],{env}));
  const until=async test=>{
    const end=Date.now()+8000;
    while(!test()) {if(Date.now()>end)throw Error('deadline: '+test);await sleep(20);}
  };
  a.equal(cli('off').enabled,false);
  const events=[];
  const app=await f.start().openAuto(f.app,{source:path.join(f.tmp,'latest.qsu'),home,
    onSDK:e=>events.push(e),checkJitter:0,prompt:false});
  try {
    a.equal(opened,1);
    a(app.sdk.status().enabled);
    await until(()=>events.some(v=>v.type==='unchanged' && v.version===BUNDLED));
    a.equal(app.checks.status().lastCheckedAt,null);
    a.equal(app.checks.status().choice,'off');
    a.equal(cli('5m').intervalMs,300000);
    await until(()=>app.checks.status().lastSuccessAt!==null);
    const s=app.checks.status();
    a.equal(s.nextCheckAt-s.lastCheckedAt,300000);
    await app.checks.set('1m');
    a.equal(cli('status').choice,'1m');
    a.equal(app.checks.status().nextCheckAt-s.lastCheckedAt,60000);
  } finally {await app.close();}
  a.equal(closed,1);
  a(app.sdk.status().closed && app.checks.status().closed);
});

test('init, bundle and bridge honor developer defaults, CLI changes and opt-in UI',t=>{
  const f=testProject(t);
  const src=path.join(f.tmp,'source2'),key=path.join(f.tmp,'external.pem');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src,'app.exe'),'fixture');
  const invoke=(...args)=>JSON.parse(execFileSync(process.execPath,[path.resolve(__dirname,'../quietshift-auto'),...args],{
    cwd:src,windowsHide:true,stdio:'pipe',env:{...process.env,HOME:f.tmp,USERPROFILE:f.tmp,LOCALAPPDATA:f.tmp,CI:'1'},
  }));
  const config=path.join(src,'quietshift.auto.json');
  const setup=v=>invoke('init','https://example.org/test/latest.qsu','--key',key,'--kind','tauri',
    '--entry','app.exe','--interval',v,'--checks-ui');
  a.throws(()=>setup('0h'));
  a(!fs.existsSync(config) && !fs.existsSync(key));
  setup('20s');
  const saved=read(config);
  a.equal(saved.checksUI,true);a.equal(saved.checkInterval,'20s');
  a.equal(invoke('checks').intervalMs,20000);
  a.throws(()=>invoke('checks','3'));a.deepEqual(read(config),saved);
  a.equal(invoke('checks','5m').intervalMs,300000);
  invoke('bundle','v1.0.0','../inst','--key',key);
  a.deepEqual(read(path.join(f.tmp,'inst/quietshift.auto.json')),{...saved,checkInterval:'5m'});
  a.equal(invoke('checks','off').intervalMs,0);
  invoke('bridge','../bridge');
  a.equal(read(path.join(f.tmp,'bridge/quietshift.auto.json')).checkInterval,'off');
  a.equal(invoke('checks','default').defaultInterval,'15m');
  a(!Object.hasOwn(read(config),'checkInterval'));
  json(config,{...saved,checkInterval:'bad'});
  a.throws(()=>invoke('bridge','../refused'));
  a(!fs.existsSync(path.join(f.tmp,'refused')));
});

test('window controls do not grant unrelated task permissions or reply to a different host',async()=>{
  const {controls}=require('../quietshift-auto/bootstrap/controls.cjs');
  const {taskBridge}=require('../quietshift-auto/sdk/quietshift-native/task-bridge.cjs');
  const {EventEmitter}=require('node:events');
  const gate=Promise.withResolvers();
  const board={checks:{status:()=>({choice:'1m'}),set:()=>gate.promise}};
  const receiver=taskBridge(controls(board));
  const replies=[];
  const child=()=>Object.assign(new EventEmitter(),{stdin:{writable:true,writableLength:0,
    write:s=>replies.push(JSON.parse(s))}});
  const first=child();
  receiver.attach(first,2);
  const send=(ticket,action,type='quietshift.checks')=>receiver.receive({
    op:'submit',ticket,request:{type,input:{action,interval:'5m'}}},2);
  send(1,'status');send(2,'set','mail');send(3,'set');send(4,'set');
  a.equal(replies[0].value.choice,'1m');
  a.equal(replies[1].error,'Task access denied');
  a(replies[2].error && replies[2].ticket===4);
  receiver.attach(child(),2);first.emit('close');
  gate.resolve({choice:'5m'});
  await sleep(0);
  a.equal(replies.length,3);
  send(5,'status');
  a.equal(replies.at(-1).ticket,5);
  const mixed=taskBridge(controls(board,{types:['mail'],service:{
    list:()=>[{type:'mail'}],submit(){a.fail();},get(){},cancel(){},read(){},
  }}));
  mixed.attach(child(),7);
  mixed.receive({op:'list',ticket:6},7);
  a.deepEqual(replies.at(-1).value,[{type:'mail'}]);
  mixed.receive({op:'submit',ticket:7,request:{type:'mail'}},7);
  a.equal(replies.at(-1).error,'Task access denied');
});

test('the automatic adapter monitor observes disconnected and changed links, never local feeds',t=>{
  const os=require('node:os');
  const {monitor}=require('../quietshift-auto/bootstrap/clock.cjs');
  let sample,stopped=false,rows=[];
  const events=[];
  const id={unref(){}};
  t.mock.method(os,'networkInterfaces',()=>({nic:rows,lo:[{internal:true,address:'127.0.0.1'}]}));
  t.mock.method(globalThis,'setInterval',(fn,period)=>{a.equal(period,10000);sample=fn;return id;});
  t.mock.method(globalThis,'clearInterval',h=>{a.equal(h,id);stopped=true;});
  const changed=(...args)=>events.push(args);
  for(const local of [path.resolve('local'), 'https://localhost/file','https://127.0.0.1/file','https://[::1]/file'])
    monitor(local,changed)();
  a(!sample);
  const stop=monitor('https://updates.example.org/latest.qsu',changed);
  a.deepEqual(events,[[false,false]]);
  rows=[{address:'192.0.2.1'},{address:'2001:db8::1'}];
  sample();rows.reverse();sample();
  rows=[{address:'192.0.2.10'}];sample();
  rows=[];sample();sample();
  a.deepEqual(events,[[false,false],[true,false],[true,true],[false,false]]);
  stop();
  a(stopped);
});
