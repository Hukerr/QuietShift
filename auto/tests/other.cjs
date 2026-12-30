'use strict';
// Only run on a temporary Windows desktop via integration/tests/isolate.py.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');
const qs = require('../quietshift-auto');
const {fixture,json}=require('./sdk-fixture.cjs');
const {BUNDLED,version:parse}=require('../quietshift-auto/bootstrap/format.cjs');
const root=path.resolve(__dirname,'../..');
const drivers=path.join(root,'integration/tests');
const text=name=>fs.readFileSync(path.join(drivers,name+'.js'),'utf8');
const probe=(pid,web)=>JSON.parse(execFileSync('python',['-B',path.join(root,web?'integration/tests/native.py':
  'platforms/tests/probe.py'),String(pid)],{env:{...process.env,PYTHONPATH:drivers}}))[0];
const tag='v1.1.0';

async function test(work,kind) {
  const web=kind==='electron';
  const base=path.join(work,kind), project=path.join(base,'source'), key=path.join(base,'issue.pem');
  const install=path.join(base,'app'), source=path.join(base,'feed/latest.qsu');
  const runtime=web ? process.env.QS_ELECTRON || path.join(root,'dist/QuietShift-Leaf-0.6.0-win-x64/electron/electron.exe')
    : process.env.QS_PYTHON || path.join(root,'dist/QuietShift-Assist-0.9.8-win-x64/python/python.exe');
  fs.mkdirSync(project,{recursive:true});
  const url='https://example.org/'+kind+'/latest.qsu';
  let edit;
  if (web) {
    fs.cpSync(path.join(root,'integration/leaf'),project,{recursive:true});
    qs.setup(project,url,{key,sdk:'compatible',checksUI:true});
    const hooks=path.join(project,'quietshift-hooks.source.js');
    fs.writeFileSync(hooks,fs.readFileSync(hooks,'utf8').replace('    capture() {',text('driver').replace('async onJob(data) {',`async onJob(data) {
      if(data.op==='checks') return window.quietshift.tasks.submit({
        key:'settings',type:'quietshift.checks',input:data.input
      });`)+'\n    capture() {'));
    const js=path.join(project,'editor.js'), original=fs.readFileSync(js,'utf8');
    edit=version=>fs.writeFileSync(js,original+'\n'+text(version===1?'bytes':'lines'));
  } else {
    const entry='paper.py';
    fs.copyFileSync(path.join(root,'platforms/example',entry),path.join(project,entry));
    qs.setup(project,url,{kind,entry,key,sdk:'compatible'});
    edit=version=>fs.appendFileSync(path.join(project,entry),'\n# revision '+version+'\n');
  }
  edit(1);
  qs.bundle(project,'v1.0.0',install,key);
  await qs.release(project,'v1.0.0',path.dirname(source),key);
  const fixtureDir=path.join(base,'publisher');
  fs.mkdirSync(fixtureDir);
  const issuer=fixture(fixtureDir);
  json(path.join(install,'bootstrap/trust.json'),issuer.trusted);
  const {major,minor,patch}=parse(BUNDLED);
  const revision=[major,minor,patch+1].join('.');
  issuer.publish(BUNDLED);
  const {openAuto}=require(path.join(install,'start.cjs'));
  const errors=[],events=[];
  const start=()=>openAuto(install,{source,runtime,home:path.join(base,'user'),checkInterval:230,sdkInterval:235,
    idleTime:350,quietMs:180,observeMs:650,onRelease:e=>events.push(e),onError:e=>errors.push(e)});
  let app=await start();
  const job=async(op,arg={})=>(await app.job({op,...arg})).result;
  const busy=value=>web?job('busy',{value}):job('hold',{enabled:value});
  const until=async condition=>{
    const start=Date.now();
    while(!condition()) {
      if(errors.length) throw errors[0];
      if(Date.now()-start>18000) throw Error('Timeout in '+kind+' '+app.status().phase);
      await delay(50);
    }
  };
  try {
    const pid=app.status().pid,w=probe(pid,web);
    assert(w.visible && w.active);
    await busy(true);
    if(web) {
      const report=await job('checks',{input:{action:'set',interval:'off'}});
      assert.equal(report.enabled,false);
      assert(!Object.keys(report).some(k=>/sdk/i.test(k)));
      const denied=await job('checks',{input:{action:'status',sdkInterval:'off'}});
      assert(!Object.keys(denied).some(k=>/sdk/i.test(k)));
      assert.equal(app.sdk.status().enabled,true);
      assert.equal(app.checks.status().nextCheckAt,null);
    } else await app.checks.set('off');
    issuer.publish(revision);
    await until(()=>app.sdk.status().active===revision);
    assert.equal(app.sdk.status().host,BUNDLED);
    assert.equal(app.status().pid,pid);
    assert.equal(app.status().version,qs.serial('1.0.0'));
    assert.deepEqual(events,[]);
    edit(2);
    await qs.release(project,tag,path.dirname(source),key);
    await delay(600);
    assert.equal(app.status().phase,'idle');
    assert.equal(events.length,0);
    assert.equal(app.checks.status().choice,'off');
    if(web) await job('checks',{input:{action:'set',interval:'1m'}});
    else await app.checks.set('1m');
    await until(()=>app.status().phase==='waiting');
    const draft='这个版本在我写东西的时候发布了。 🌱\n'.repeat(web ? 95:2);
    const state=web ? (await job('write',{text:draft,start:8,end:13,direction:'backward',scroll:171,preview:130})).state :
      await job('edit',{state:{schema:1,text:draft,start:3,end:8,backward:true}});
    assert.equal(web?state.draft:state.text,draft);
    assert.equal(app.status().pid,pid);
    await busy(false);
    await until(()=>events.some(e=>e.type==='activated'));
    const now=app.status();
    assert.equal(now.version,qs.serial(tag));
    const after=probe(now.pid,web);
    assert(after.visible && after.active && now.pid!==pid);
    assert.deepEqual(w.rect,after.rect);
    const view=await job(web?'read':'inspect');
    assert.deepEqual(view.state,state);
    if(web) assert(view.feature==='lines' && view.focus && view.sandbox && view.enabled);
    else assert(view.focused && view.active && view.origin===qs.serial(tag));
    assert.deepEqual(errors,[]);
    await app.close();
    app=await start();
    assert.equal(app.sdk.status().host,revision);
    assert.equal(app.status().version,now.version);
    assert.equal(app.checks.status().intervalMs,60000);
    if(web) assert.equal((await job('checks',{input:{action:'status'}})).choice,'1m');
    assert(probe(app.status().pid,web).active);
    console.log('PASS',kind,'SDK',revision,pid,'->',now.pid,qs.releaseTag(now.version),'state, focus, waiting, restart',app.status().pid);
  } finally {await app.close();}
}
async function main() {
  const tmp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs release '));
  try { for(const kind of ['electron','python']) await test(tmp,kind); }
  finally { fs.rmSync(tmp,{force:true,recursive:true,maxRetries:5}); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
