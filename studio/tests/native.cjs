'use strict';
// Use the verified 0.7.0 Weave build or the local 0.7.1 build from tests/tauri.py.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { openNative } = require('quietshift-native');
const image = require('quietshift-native/image.cjs');
const wire = require('quietshift/engine/wire.cjs');
const { workspace } = require('./requests.cjs');
const { sha } = require('../common.cjs');
const { connect, install, deviceId } = require('../client.cjs');

const root=path.join(__dirname,'../..');
const previous=path.join(root,'dist/QuietShift-Weave-0.7.0-win-x64');
function probe(pid,...commands) {
  const env={...process.env,PYTHONPATH:path.join(root,'integration/tests')};
  return JSON.parse(execFileSync('python',['-B',path.join(root,'platforms/tests/probe.py'),String(pid),...commands],{env}));
}
function weave(folder) {
  if (process.argv[3]) return fs.readFileSync(process.argv[3]);
  const where=path.join(previous,'quietshift');
  const raw=fs.readFileSync(path.join(where,'feed/versions/2.qsu'));
  const keys=wire.publicKeys(fs.readFileSync(path.join(where,'release.pem'),'utf8'));
  const {body,version}=wire.decode(raw,'quietshift.weave',keys);
  assert.equal(version,2);
  const doc=image.parseImage(body,2);
  assert.equal(doc.framework,'tauri');
  const file=image.unpack(doc,folder,[path.join(where,'feed/blocks')]);
  return fs.readFileSync(file);
}
async function run(s,kind) {
  const id='studio.'+kind;
  const api=data=>s.api({id,...data});
  const home=path.join(s.root,'apps-'+kind);
  fs.mkdirSync(home);
  const tk=kind==='python';
  const file=tk?'paper.py':'weave.exe';
  const raw=tk?fs.readFileSync(path.join(root,'platforms/example/paper.py')):weave(home);
  const color=Buffer.from(tk?'#a24531':'#269782');
  const release=v=>s.release(id,v,file,{[file]:raw,'accent.txt':v===1?'#dedddd':color});
  await api({op:'create',name:'织笺',kind});
  await release(1);
  const config=await api({op:'config'});
  const cacheDir=path.join(home,'cache');
  const device=deviceId(cacheDir);
  const base=await install(config,path.join(home,'base'),device);
  const errors=[],events=[],report={kind,program:sha(raw),windows:[]};
  const connection=connect(config,{device,telemetry:true,onReportError:e=>{throw e;},
    onRelease:e=>events.push(e)});
  let app;
  try {
    app=await openNative({...base,...connection.options,frameworks:[kind],
      python:tk?path.join(previous,'python/python.exe'):undefined,
      cacheDir,quietMs:80,checkInterval:250,idleTime:300,observeMs:1000,onError:e=>errors.push(e.message)});
    const status=()=>app.status();
    const until=async fn=>{
      const start=Date.now();
      while(!fn()){
        if (status().failed || Date.now()-start>18000) {
          const {pid,version,phase}=status();
          const scene=await job('inspect').catch(()=>null);
          throw Error(JSON.stringify({fn:String(fn),pid,version,phase,windows:pid?probe(pid):[],
            active:scene?.active,focused:scene?.focused,events:events.map(e=>e.type),errorCount:errors.length}));
        }
        await delay(30);
      }
    };
    const job=async (op,data)=>(await app.job({op,...data})).result;
    let state={schema:1,text:'云端 🍃 桌面交接，未保存的文字',start:2,end:8,backward:true};
    async function check(version,origin,phase) {
      const current=status();
      const {pid}=current;
      const scene=await job('inspect');
      assert.equal(current.phase,phase);
      assert.equal(current.version,version);
      assert(scene.active && scene.focused && scene.framework===kind);
      assert.deepEqual(scene.state,state);
      assert.equal(scene.origin,origin);
      const [w]=probe(pid);
      assert(w?.visible && w.active);
      if (report.windows.length) assert.deepEqual(w.rect,report.windows[0].rect);
      report.windows.push({version,origin,phase,...w,draft:sha(state.text)});
      return w;
    }
    await job('edit',{state});
    const first=await check(1,1,'idle');
    for (const v of [2,3]) {
      await job('hold',{enabled:true});
      if (v===2) await release(2);
      else await api({op:'publish',version:3,title:'签发回退',percent:100,fromVersion:1});
      await until(()=>status().phase==='waiting');
      state={...state,text:state.text+' · v'+v+' 正在等我写完'};
      assert.deepEqual(await job('edit',{state}),state);
      if (!tk && process.argv[3]) {
        const pid=status().pid;
        const mode=v===2?'minimize':'hide';
        const window=cmd=>{
          if(mode==='minimize') return probe(pid,cmd);
          execFileSync('python',['-B',path.join(__dirname,'visibility.py'),String(pid),cmd]);
        };
        window(mode);
        await until(()=>mode==='minimize'?probe(pid)[0].minimized:!probe(pid)[0].visible);
        await job('hold',{enabled:false});
        const start=Date.now();
        await delay(650);
        const [w]=probe(pid);
        assert(mode==='minimize'?w.minimized:!w.visible);
        assert.equal(status().phase,'waiting');
        assert.equal(status().pid,pid);
        (report.waits??=[]).push({mode,pid,version:v,phase:status().phase,
          ms:Date.now()-start,minimized:w.minimized,visible:w.visible,active:w.active});
        window('restore');
      } else await job('hold',{enabled:false});
      if (!tk && v===2) {
        await until(()=>status().phase==='observing');
        const trial=await check(2,2,'observing');
        assert.notEqual(trial.pid,first.pid);
        process.kill(trial.pid);
        await until(()=>status().phase==='idle' && events.some(e=>e.type==='quarantined'));
        const recovered=await check(1,1,'idle');
        assert.deepEqual(recovered,first);
      } else {
        await until(()=>status().phase==='idle' && events.some(e=>e.version===v && e.type==='activated'));
        const w=await check(v,v===2?2:1,'idle');
        assert.notEqual(w.pid,first.pid);
        const qsu=await api({op:'download',version:v});
        assert.deepEqual(qsu,fs.readFileSync(path.join(cacheDir,'current.qsu')));
      }
      await connection.flush();
    }
    const {stats}=await api({op:'state'});
    assert.equal(stats.attempts,2);
    assert.equal(stats.reporting,1);
    assert.equal(stats.success,tk?2:1);
    assert.equal(stats.failed,tk?0:1);
    assert.deepEqual(stats.reasons,tk?[]:[{reason:'health',n:1}]);
    assert.equal(stats.recent[0].version,3);
    assert.equal(stats.recent[0].downloaded,0);
    assert.equal(stats.recent[1].downloaded,color.length);
    assert.equal(stats.recent[1].reused,raw.length);
    assert.equal((await api({op:'state',lab:true})).stats.attempts,0);
    if (tk) assert.deepEqual(errors,[]);
    report.stats={...stats,recent:stats.recent.map(({device,...row})=>row)};
    console.log('PASS',kind,JSON.stringify(report));
    return report;
  } finally { await app?.close();await connection.flush(); }
}
async function main() {
  assert.equal(process.platform,'win32');
  const s=await workspace();
  try {
    const out=[await run(s,'python'),await run(s,'tauri')];
    if (process.argv[2]) fs.writeFileSync(process.argv[2],JSON.stringify(out,null,2)+'\n',{flag:'wx'});
  } finally { await s.finish(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
