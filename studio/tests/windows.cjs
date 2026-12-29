'use strict';
// Real Studio admin uploads, real SDK consumer and three different Electron hosts.
// The integration test never invokes check() or uses the lab endpoints.
const { QuietShift } = require('quietshift-electron');
const { workspace } = require('./requests.cjs');
const { install, connect, deviceId } = require('../client.cjs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const integration = path.join(__dirname,'../../integration');
const electron = process.env.QS_ELECTRON || path.join(__dirname,'../../dist/QuietShift-Leaf-0.6.0-win-x64/electron/electron.exe');
const read = name => fs.readFileSync(path.join(integration,name),'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
function windows() {
  return JSON.parse(execFileSync('python',['-B',path.join(integration,'tests/native.py'),'0'],{encoding:'utf8'}));
}
async function until(test) {
  const start=Date.now();
  while(!test()) {
    if (Date.now()-start>20000) throw Error('Timed out waiting for '+test.toString());
    await sleep(25);
  }
}
async function run() {
  assert.equal(process.platform,'win32');
  assert(!process.env.LEAF_FOREGROUND);
  const s=await workspace();
  const appId='com.example.leaf';
  const api=data=>s.api({id:appId,...data});
  let app,client;
  try {
    const files=Object.fromEntries(['main.cjs','index.html','paper.css','editor.js','vendor/LICENSE',
      'vendor/markdown-it.umd.min.js'].map(name=>[name,fs.readFileSync(path.join(integration,'leaf',name))]));
    files['hooks.js']=read('electron/templates/hooks.js').replace('    capture() {',read('tests/driver.js')+'\n    capture() {');
    const build=(version,part,percent=100)=>s.release(appId,version,'main.cjs',{...files,
      'editor.js':Buffer.concat([files['editor.js'],Buffer.from('\n'+read('tests/'+part+'.js'))])},{percent});
    await api({op:'create',name:'折页端到端验证',kind:'electron'});
    await build(1,'bytes');
    const config=await api({op:'config'});
    const cacheDir=path.join(s.root,'client');
    const uid=sha('studio-test-installed-device').slice(0,32);
    fs.mkdirSync(cacheDir);
    fs.writeFileSync(path.join(cacheDir,'studio.id'),uid);
    const device=deviceId(cacheDir);
    assert.equal(device,uid);
    const base=await install(config,path.join(s.root,'installation'),device);
    assert.equal(base.version,1);
    const errors=[], events=[],report={engine:process.version,editor:[],stats:null};
    client=connect(config,{device,telemetry:true,onReportError:e=>errors.push(e.message),
      onRelease:e=>events.push(e)});
    app=new QuietShift({...base,...client.options,electron,cacheDir,
      checkInterval:230,quietMs:150,observeMs:550,idleTime:400,onError:e=>errors.push(e.message)});
    await app.start();
    const state=()=>app.status();
    const job=async (op,fields={})=>(await app.job({op,...fields})).result;
    let draft='# Studio 交接实验\n'+'未保存内容 🌿 甲乙丙丁，后台更新。\n'.repeat(111);
    const first=windows().find(w=>w.visible && w.focused);
    assert(first && first.pid===state().pid);
    report.editor.push({version:1,pid:first.pid,hwnd:first.hwnd,rect:first.rect,focused:first.focused});
    await job('write',{text:draft,start:9,end:14,direction:'backward',scroll:193,preview:142});
    for (const v of [2,3]) {
      const pid=state().pid;
      await job('busy',{value:true});
      if (v===2) {
        await build(2,'lines',1);
        const level=parseInt(sha('quietshift/rollout/1\n'+appId+'\nr'+device).slice(0,12),16)%10000;
        assert(level>=100);
        await sleep(700);
        assert.equal(state().version,1);
        assert(!events.length);
        assert.equal((await api({op:'state',version:2})).stats.devices,0);
        report.initialPercent=1;
        report.bucket=level;
        await api({op:'rollout',version:2,percent:100,paused:false});
      } else {
        await api({op:'publish',fromVersion:1,version:3,percent:100,title:'恢复字节显示'});
      }
      await until(()=>state().phase==='waiting');
      const pair=windows(), hidden=pair.find(w=>w.pid!==pid && !w.visible);
      assert(hidden && pair.filter(w=>w.focused && w.visible && w.pid===pid).length===1);
      const added='在第 '+v+' 版等待时录入。';
      draft+=added;
      assert.equal((await job('type',{value:added})).state.draft,draft);
      const before=(await job('select',{start:12,end:21,direction:'backward',scroll:193,preview:142})).state;
      assert.equal(state().pid,pid);
      await job('busy',{value:false});
      await until(()=>state().updater.confirmedVersion===v && state().phase==='idle' &&
        events.some(e=>e.type==='activated'&&e.version===v));
      await client.flush();
      const row=await job('read');
      const after=windows().find(w=>w.visible && w.focused);
      assert(after && after.hwnd===hidden.hwnd && after.pid===state().pid && after.pid!==pid);
      assert.deepEqual(after.rect,first.rect);
      assert.deepEqual(row.state,before);
      assert.equal(row.state.draft,draft);
      assert.equal(row.feature,v===2?'lines':'bytes');
      assert.equal(row.edition,'第 '+v+' 版');
      assert(row.sandbox && row.focus && row.enabled);
      const signed=await api({op:'download',version:v});
      assert.deepEqual(fs.readFileSync(path.join(cacheDir,'current.qsu')),signed);
      report.editor.push({version:v,pid:after.pid,hwnd:after.hwnd,rect:after.rect,focused:after.focused,
        feature:row.feature,draft:sha(draft),start:before.start,end:before.end,direction:before.direction,
        scroll:before.scroll,preview:before.preview,signed:sha(signed),
        reused:state().transfer.reusedBytes,downloaded:state().transfer.downloadedBytes});
    }
    const {stats}=await api({op:'state'});
    assert.equal(stats.success,2);
    assert.equal(stats.reporting,1);
    assert.equal(stats.failed,0);
    assert.equal(stats.saved,report.editor.slice(1).reduce((n,v)=>n+v.reused,0));
    assert.equal(stats.downloaded,report.editor.slice(1).reduce((n,v)=>n+v.downloaded,0));
    assert.equal((await api({op:'state',lab:true})).stats.attempts,0);
    assert.deepEqual(errors,[]);
    report.stats={...stats,recent:stats.recent.map(({device,...row})=>row)};
    console.log('PASS',JSON.stringify(report));
    if(process.argv[2]) fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  } finally {
    try { await app?.close(); await client?.flush(); } finally { await s.finish(); }
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
