'use strict';
// Two independent installations of the actual Tk application. Every health
// result comes from the installed Native SDK. No event or decision is injected.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const assert=require('node:assert/strict');
const {openNative}=require('quietshift-native');
const wire=require('quietshift/engine/wire.cjs');
const {workspace,requests}=require('./requests.cjs');
const {openStudio}=require('../server.cjs');
const {deviceId,install,installed,connect}=require('../client.cjs');
const {sha,token}=require('../common.cjs');
const root=path.resolve(__dirname,'../..');
const python=path.join(root,'dist/QuietShift-Weave-0.7.0-win-x64/python/python.exe');
const paper=fs.readFileSync(path.join(root,'platforms/example/paper.py'));
const id='studio.safety';
async function until(fn) {
  const start=Date.now();
  while(!await fn()){
    if(Date.now()-start>20000)throw Error('Timeout waiting for '+fn);
    await delay(25);
  }
}
function probe(pid) {
  const env={...process.env,PYTHONPATH:path.join(root,'integration/tests')};
  return JSON.parse(execFileSync('python',['-B',path.join(root,'platforms/tests/probe.py'),String(pid)],{env}))[0];
}
async function run() {
  assert.equal(process.platform,'win32');
  const service=await workspace();
  const {root:work}=service;
  const feedPort=+new URL(service.feed).port;
  const evidence={platform:process.platform,engine:process.version,program:sha(paper),cycles:[],manifests:[]};
  let s=service,current;
  const api=(op,d={})=>requests(s).api({op,id,...d});
  const publish=v=>requests(s).release(id,v,'paper.py',{'paper.py':paper,'accent.txt':'#a2400'+v});
  async function provision(name){
    const cfg=await api('enroll',{name});
    const dir=path.join(work,name);
    const device=deviceId(dir,cfg.registration);
    await install(cfg,path.join(dir,'base'),device);
    return {dir,device,cfg};
  }
  async function open({dir,device,cfg}){
    const cacheDir=path.join(dir,'client');
    const box=path.join(dir,'outbox');
    const base=await installed(cfg,path.join(dir,'base'));
    const releases=[];
    const link=connect(cfg,{device,telemetry:true,outboxDir:box,onRelease:e=>releases.push(e)});
    const host=await openNative({...base,...link.options,cacheDir,python,frameworks:['python'],
      quietMs:50,idleTime:120,observeMs:1400,checkInterval:0,onError:()=>{}});
    const job=async(op,args={})=>(await host.job({op,...args})).result;
    const status=()=>host.status();
    async function observe(version,document,phase='idle'){
      const {pid}=status(),v=await job('inspect'),w=probe(pid);
      assert.equal(status().phase,phase);
      assert.equal(status().version,version);
      assert(w && w.active && w.visible && w.pid===pid);
      assert(v.active && v.focused && v.framework==='python');
      assert.deepEqual(v.state,document);
      return {pid,hwnd:w.hwnd,rect:w.rect,active:w.active,phase,version,origin:v.origin,draft:sha(document.text)};
    }
    async function update(v){
      assert.equal(await host.check(),v);
      await until(()=>releases.some(r=>r.type==='activated'&&r.version===v));
      assert.equal((await link.flush()).pending,0);
      assert.deepEqual(fs.readFileSync(path.join(cacheDir,'current.qsu')),await api('download',{version:v}));
    }
    current={link,box,host,status,job,observe,update,releases};
    return current;
  }
  async function close() {
    if(!current)return;
    const client=current;
    current=null;
    await client.host.close();
    return client.link.close();
  }
  async function offered(cfg){
    const response=await fetch(cfg.endpoint+token()+'/latest.qsu');
    const bundle=wire.decode(Buffer.from(await response.arrayBuffer()),id,wire.publicKeys(cfg.publicKey));
    return bundle.version;
  }
  try {
    await api('create',{kind:'python',name:'织笺联调'});
    await publish(1);
    const a=await provision('A'),b=await provision('B');
    evidence.pem=a.cfg.publicKey[0];
    const start=performance.now();
    const time=()=>Math.round(performance.now()-start);
    for(const [v,mode] of [[2,'pause'],[4,'rollback']]){
      const cycle={version:v,mode,started:time(),trace:[]};
      const doc={schema:1,text:'写到一半的 🌿 备忘 · v'+v,start:2,end:8,backward:true};
      const first=await open(a);
      if(v===4)await first.update(3);
      await first.job('edit',{state:doc});
      cycle.first=await first.observe(v-1,doc);
      await api('policy',{mode,threshold:50,minimum:2,ack:true});
      await publish(v);
      await first.update(v);
      cycle.confirmed=await first.observe(v,doc);
      assert.equal((await api('state')).guard.samples,1);
      assert.equal((await api('state')).guard.failures,0);
      cycle.good= time();
      await close();
      const other=await open(b);
      await other.job('edit',{state:doc});
      const prior=await other.observe(v-1,doc);
      cycle.trace.push(prior);
      assert.equal(await other.host.check(),v);
      await until(()=>other.status().phase==='observing');
      const trial=await other.observe(v,doc,'observing');
      assert.notEqual(trial.pid,prior.pid);
      cycle.trace.push(trial);
      await s.close();
      cycle.outage=time();
      assert.equal(other.status().phase,'observing');
      process.kill(trial.pid);
      await until(()=>other.status().phase==='idle' && other.releases.some(r=>r.type==='quarantined'));
      const restored=await other.observe(v-1,doc);
      assert.deepEqual(restored,prior);
      cycle.trace.push(restored);
      cycle.local=time();
      assert.equal((await other.link.flush()).pending,1);
      const files=fs.readdirSync(other.box,{recursive:true}).filter(f=>f.endsWith('.json'));
      assert.equal(files.length,1);
      const disk=JSON.parse(fs.readFileSync(path.join(other.box,files[0])));
      assert.equal(disk.reason,'health');
      assert.equal(disk.version,v);
      cycle.disk={pending:1,reason:disk.reason,version:v};
      if(v===2) {
        // Recreate the full desktop client offline. No in-memory queue survives.
        assert.equal((await close()).pending,1);
        await open(b);
        await current.job('edit',{state:doc});
        cycle.reopened=await current.observe(1,doc);
        assert.equal(current.link.reportStatus().pending,1);
      }
      cycle.online=time();
      s=await openStudio({root:work,feedPort});
      await until(()=>current.link.reportStatus().pending===0);
      assert(!fs.readdirSync(other.box,{recursive:true}).some(f=>f.endsWith('.json')));
      await until(async()=>{const state=await api('state');return v===2?state.guard?.state==='paused':state.releases[0].version===5;});
      cycle.decision=time();
      const record=await api('state');
      const d=record.decisions.find(r=>r.version===v);
      assert.equal(d.samples,2);assert.equal(d.failures,1);
      assert.equal(d.state,v===2?'paused':'restored');
      cycle.guard=d;
      cycle.newDevice=await offered(b.cfg);
      if(v===2) {
        assert.equal(cycle.newDevice,1);
        assert.equal(record.releases[0].paused,1);
        await api('publish',{version:3,fromVersion:1,percent:100,title:'人工恢复 v1'});
      } else {
        assert.equal(cycle.newDevice,5);
        assert.equal(record.releases[0].fromVersion,3);
        const actions=record.audit.filter(r=>r.action==='自动回退');
        assert.equal(actions.length,1);
        assert.equal(actions[0].actor,'系统');
        cycle.action=actions[0];
      }
      // Both hosts can accept the higher reissue without losing the active draft.
      await current.update(v+1);
      const fixed=await current.observe(v+1,doc);
      cycle.trace.push(fixed);
      assert.equal(fixed.origin,1);
      cycle.finished=time();
      evidence.cycles.push(cycle);
      console.log('PASS',mode,'v'+v,prior.pid,'→',trial.pid,'→',restored.pid,'→',fixed.pid,
        'replay to decision',cycle.decision-cycle.online,'ms');
      await close();
    }
    const a2=await open(a);
    await a2.update(5);
    assert.equal((await a2.job('inspect')).origin,1);
    await close();
    const end=await api('state');
    const {stats}=end;
    assert.equal(stats.reporting,2);
    assert.equal(stats.success,6);
    assert.equal(stats.failed,2);
    assert.equal(stats.attempts,8);
    assert.equal(end.releases.length,5);
    evidence.series=stats.series;
    for(let version=1;version<=5;version++)
      evidence.manifests.push((await api('download',{version})).toString('base64'));
    if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(evidence,null,2)+'\n',{flag:'wx'});
    console.log('PASS 2 registered installations, 5 releases, 8 terminal events, 2 health failures');
  } finally {
    try {await close();} finally {await s.close();await service.finish();}
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
