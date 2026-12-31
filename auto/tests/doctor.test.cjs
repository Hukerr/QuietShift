'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {testProject,read,json}=require('./sdk-fixture.cjs');
const {bridge}=require('../quietshift-auto/bootstrap/install.cjs');
const {BUNDLED}=require('../quietshift-auto/bootstrap/format.cjs');
const kit=path.resolve(__dirname,'../quietshift-auto');

function run(f,code,...args) {
  const child=spawnSync(process.execPath,[kit,'doctor',...args],{cwd:f.src,timeout:10000,
    env:{...process.env,HOME:f.tmp,USERPROFILE:f.tmp,LOCALAPPDATA:f.tmp,QUIETSHIFT_SIGNING_KEY:'secret-marker'},
    encoding:'utf8',windowsHide:true});
  a.equal(child.status,code,child.stderr+child.stdout);
  a.equal(child.stderr,'');
  a.doesNotMatch(child.stdout,/secret-marker|example\.org|PUBLIC KEY|test\.sdk/);
  const report=JSON.parse(child.stdout);
  a.equal(report.format,'quietshift/doctor/1');
  a.equal(report.toolVersion,BUNDLED);
  a.equal(report.scope,'static');
  return report;
}

test('doctor is read-only, distinguishes SDK permission from cadence and keeps app checks separate',t=>{
  const f=testProject(t),cfg=path.join(f.src,'quietshift.auto.json');
  const config=read(cfg);
  delete config.sdk;
  json(cfg,{...config,checkInterval:'off',checksUI:true,sdkInterval:'5m'});
  const before=fs.readFileSync(cfg),contents=fs.readdirSync(f.tmp);
  const {project,errors}=run(f,0);
  a.deepEqual(errors,[]);
  a.deepEqual(project.sdk,{policy:'off',enabled:false,interval:'5m',intervalMs:300000,source:'sdkInterval'});
  a.deepEqual(project.application,{intervalMs:0,checksUI:true});
  a.deepEqual(fs.readFileSync(cfg),before);
  a.deepEqual(fs.readdirSync(f.tmp),contents);
  json(cfg,{...config,sdk:'patch'});
  a.deepEqual(run(f,0).project.sdk,{policy:'patch',enabled:true,interval:'1h',intervalMs:3600000,source:'default'});
});

test('doctor verifies signed bundles and never runs a supplied launcher or accepts alternate SDK trust',t=>{
  const f=testProject(t);
  const args=['--installed',f.app,'--expect','bundle'];
  a.deepEqual(run(f,1,...args).errors,['SDK_TRUST']);
  fs.copyFileSync(path.join(kit,'bootstrap/trust.json'),path.join(f.app,'bootstrap/trust.json'));
  const clean=run(f,0,...args);
  a.equal(clean.installed.layout,'bundle');
  a.deepEqual(clean.errors,[]);
  const base=path.join(f.app,'base.qsu'),raw=fs.readFileSync(base);
  raw[0]^=1;
  fs.writeFileSync(base,raw);
  fs.writeFileSync(path.join(f.app,'start.cjs'),"require('node:fs').writeFileSync('EXECUTED','secret-marker')");
  a.deepEqual(run(f,1,...args).errors,['BOOTSTRAP','APP_BASE']);
  a(!fs.existsSync(path.join(f.src,'EXECUTED')));
  a(!fs.existsSync(path.join(f.app,'EXECUTED')));
});

test('doctor compares native bridge output with the project even after build overrides and old SDKs',t=>{
  const f=testProject(t),dir=path.join(f.tmp,'打包 结果');
  bridge(f.src,dir);
  const check=['--installed',dir,'--expect','bridge'];
  const report=run(f,0,...check);
  a.equal(report.installed.sdk.intervalMs,3600000);
  a.deepEqual(run(f,1,'--installed',dir,'--expect','bundle').errors,['LAYOUT']);
  const cfg=path.join(dir,'quietshift.auto.json');
  json(cfg,{...read(cfg),id:'secret-marker',sdk:'off',sdkInterval:'6h',checkInterval:'1m'});
  fs.unlinkSync(path.join(dir,'bootstrap/sdk-clock.cjs'));
  const pkg=path.join(dir,'package.json');
  json(pkg,{...read(pkg),version:'0.1.0'});
  const old=run(f,1,...check);
  a.deepEqual(old.errors,['TOOL_VERSION','IDENTITY','SDK_POLICY','SDK_INTERVAL','APP_CHECKS','BOOTSTRAP']);
  a.equal(old.installed.versionMatches,false);
  a.equal(old.installed.sdk.intervalMs,21600000);
  const override=path.join(f.tmp,'override');
  bridge(f.src,override,'compatible','30m');
  a.deepEqual(run(f,1,'--installed',override).errors,['SDK_INTERVAL']);
});

test('explicit host inputs locate Go, Rust and UI migration hints without copying source',t=>{
  const f=testProject(t);
  const inputs={
    '更新.go':'// secret-marker\ngo watch(ctx,6*time.Hour)\nWatchSDK(ctx,dir,links,refresh)\nInspectCached(ctx,x)',
    'launcher.rs':'const BUNDLED: &str = "1.0.0-rc.5";\nlet d = 6 * 3600;\nrefresh_sdk(dir)',
    'view.svelte':'<p>每 6 小时独立检查 SDK 更新</p>\nconst o = {sdkInterval:"1h"}'
  };
  for(const [key,code] of Object.entries(inputs)) fs.writeFileSync(path.join(f.src,key),code);
  const hints=run(f,0,...Object.keys(inputs).flatMap(n=>['--host',n])).host;
  a.deepEqual(hints.map(r=>r.argument),[1,2,3]);
  a.deepEqual(hints.map(r=>Object.fromEntries(r.signals.map(s=>[s.code,s.line]))),[
    {SIX_HOUR_LITERAL:2,NATIVE_PLAN:3,CACHE_ONLY:4},
    {BUNDLED_PIN:1,SIX_HOUR_LITERAL:2,SDK_REFRESH:3},{INTERVAL_TEXT:1,INTERVAL_OVERRIDE:2}
  ]);
});

test('invalid settings, missing installs and unsafe host paths give stable JSON errors',t=>{
  const f=testProject(t);
  for(const args of [['--host','../secret-marker.go'],['--host','app.exe'],['--host','missing.js']])
    a.deepEqual(run(f,1,...args).errors,['HOST_INPUT']);
  a.deepEqual(run(f,1,'--expect','bridge').errors,['ARGUMENTS']);
  a.deepEqual(run(f,1,'--installed','secret-marker').errors,['INSTALL_CONFIG']);
  const cfg=path.join(f.src,'quietshift.auto.json');
  json(cfg,{...read(cfg),sdkInterval:'secret-marker'});
  a.deepEqual(run(f,1).errors,['PROJECT_CONFIG']);
  fs.unlinkSync(cfg);
  a.deepEqual(run(f,1).errors,['PROJECT_CONFIG']);
  a(!fs.existsSync(cfg));
});

function scan(t,files) {
  const f=testProject(t);
  for(const [name,source] of Object.entries(files)) fs.writeFileSync(path.join(f.src,name),source);
  return run(f,0,...Object.keys(files).flatMap(n=>['--host',n]));
}
test('doctor distinguishes app options, test fixtures and comments from SDK schedules',t=>{
  const result=scan(t,{
    'app.js':"const checkChoices = ['default','1m','5m','15m','30m','1h','6h','24h','off'];\nconst appUpdateInterval = 21600000;",
    'index.html':'<label>应用更新</label><option value="6h">6 小时</option>',
    'sdk_test.go':'func TestTimer(){watchSDK(ctx,6*time.Hour)}',
    'good.go':'// old WatchSDK(ctx,6*time.Hour)\nfunc WatchSDK(ctx Context){\n invoke(ctx, []string{"native", "--sdk-plan"})\n}\nfunc start(){WatchSDK(ctx, dir, links, refresh)}',
    'other.rs':'let app_check_interval = 6 * 3600;\nwatch_sdk(dir,rx,refresh_sdk);'
  });
  a(!result.host.some(h=>h.signals.some(s=>s.code==='SIX_HOUR_LITERAL')));
  a(result.findings.every(x=>x.level!=='Error'&&x.level!=='Warning'));
  a(result.findings.some(x=>x.level==='Passed'&&x.code==='NATIVE_PLAN'));
  a(result.findings.some(x=>x.level==='Info'&&x.code==='TEST_SOURCE'));
});
test('real hardcoded SDK timers, app gates, UI leaks and duplicate watches remain visible',t=>{
  const result=scan(t,{
    'scheduler.go':'func start(){\n if !appUpdatesEnabled { return }\n go qs.WatchSDK(ctx,dir,ch,refresh)\n go qs.WatchSDK(ctx,dir,links,refresh)\n}\nfunc CheckAppUpdate(){\n qs.RefreshSDK(ctx,dir)\n}\nfunc poll(){\n sdkPeriod := 6*time.Hour\n time.NewTicker(sdkPeriod)\n}',
    'settings.vue':'<div>QuietShift SDK 每 6 小时检查一次</div>\n<span>{{sdkUpdateStatus}} {{sdkLogs}}</span>',
    'worker.js':'setInterval(() => refreshSDK(), 21600000);',
  });
  const warnings=result.findings.filter(x=>x.level==='Warning').map(x=>x.code);
  for(const c of ['SIX_HOUR_LITERAL','SDK_GATED_BY_APP','DUPLICATE_SDK_TIMER','SDK_PER_APP_CHECK',
    'INTERVAL_TEXT','SDK_UI_STATE'])a(warnings.includes(c),c);
  a(result.host[0].signals.find(x=>x.code==='SIX_HOUR_LITERAL').line===10);
  a(result.host[2].signals.find(x=>x.code==='SIX_HOUR_LITERAL').line===1);
  a.equal(result.errors.length,0);
});
test('doctor distinguishes adapter declarations, signed metadata and untrusted runtime observations',t=>{
  const {vectors}=require('./vectors.cjs');
  const v=vectors(),f=testProject(t);
  json(path.join(f.src,'quietshift.auto.json'),{...read(path.join(f.src,'quietshift.auto.json')),
    id:v.config.id,publicKey:v.config.publicKey});
  const bytes=Buffer.from(v.cases[0].raw,'base64');
  fs.writeFileSync(path.join(f.src,'components.qsu'),bytes);
  const doc=JSON.parse(bytes.subarray(64).toString().split('\n').slice(3).join('\n'));
  const evidence={format:'quietshift/native-probe/1',id:v.config.id,target:v.config.target,
    digest:require('node:crypto').createHash('sha256').update(bytes).digest('hex'),
    observed:doc.components.slice(0,3).map(({id,role,version},i)=>({
      id,role,version,sha256:doc.image.entries[i][1].sha256,healthy:true}))};
  const probe=path.join(f.src,'probe.json'),def=path.join(f.src,'adapter.json');
  json(def,{format:'quietshift/adapter/1',kind:'custom',acl:true,authorization:true,receipts:true,
    health:true,rollback:true,services:true});
  const args=['--manifest','components.qsu','--adapter','adapter.json'];
  const declared=run(f,0,...args);
  a.equal(declared.native.osVerified,false);
  a.equal(declared.native.probe,'missing');
  a(declared.findings.some(x=>x.code==='ADAPTER_DECLARED'&&x.level==='Info'));
  json(probe,evidence);
  args.push('--probe','probe.json');
  const ok=run(f,0,...args);
  a.equal(ok.native.probe,'matched');
  a.equal(ok.native.osVerified,false);
  a(ok.findings.some(x=>x.source==='runtime-probe'&&x.level==='Passed'));
  for(const [index,patch,code] of [
    [1,{version:'v1.0.0'},'PROTECTED_VERSION'],
    [2,{healthy:false},'COMPONENT_UNHEALTHY'],
    [0,{sha256:'0'.repeat(64)},'COMPONENT_DIGEST'],
    [1,{version:'v0.9.0'},'LIVE_DEPENDENCY'],
    [1,{role:'launcher'},'COMPONENT_ROLE']
  ]){
    const item=structuredClone(evidence);
    Object.assign(item.observed[index],patch);
    json(probe,item);
    const report=run(f,1,...args);
    a(report.errors.includes(code),code);
    a(report.findings.some(x=>x.source==='runtime-probe'&&x.level==='Error'&&x.code===code));
  }
  json(probe,{...evidence,observed:evidence.observed.slice(0,1)});
  a(run(f,1,...args).errors.includes('MISSING_RECEIPT'));
  json(probe,{...evidence,digest:'f'.repeat(64)});
  a(run(f,1,...args).errors.includes('PROBE_BINDING'));
  bytes[0]^=1;
  fs.writeFileSync(path.join(f.src,'components.qsu'),bytes);
  a(run(f,1,...args).errors.includes('SIGNED_MANIFEST'));
});

test('keeps independent app timers distinct and detects a second SDK timer in another module',t=>{
  const result=scan(t,{
    'app.ts':'setInterval(checkAppUpdates, 6 * 60 * 60 * 1000);\n// setInterval(refreshSDK,21600000)',
    'boot.ts':'setInterval(refreshSDK, 6 * 60 * 60 * 1000);',
    'network.js':'if (config.checkUpdates) setInterval(() => sdk.check(), period);',
  });
  a.deepEqual(result.host[0].signals,[]);
  for(const code of ['SDK_GATED_BY_APP','DUPLICATE_SDK_TIMER','SIX_HOUR_LITERAL'])
    a(result.findings.some(x=>x.level==='Warning'&&x.code===code),code);
});

test('nearby app timers, inline tests and concise SDK callbacks keep separate evidence',t=>{
  const ok=scan(t,{
    'both.js':'function start(){\n  setInterval(checkForUpdates,21600000);\n  setInterval(refreshSDK, plan.intervalMs);\n}',
    'feature.rs':'#[cfg(test)]\nmod tests {\n  #[test]\n  fn clock(){watch_sdk(ctx, 6 * 3600)}\n}',
    'options.html':'<select name="period">\n<option>6 小时</option>\n</select>'
  });
  a.deepEqual(ok.findings.filter(f=>f.level==='Warning'||f.code==='SIX_HOUR_LITERAL'),[]);
  const bad=scan(t,{
    'timer.js':'function checkForUpdates(){\n  setInterval(refreshSDK, 21600000); setInterval(refreshSDK, 6000);\n}',
    'view.js':'document.body.textContent = sdkUpdateLogs;'
  });
  for(const code of ['SIX_HOUR_LITERAL','DUPLICATE_SDK_TIMER','SDK_PER_APP_CHECK','SDK_UI_STATE'])
    a(bad.findings.some(f=>f.code===code&&f.level==='Warning'),code);
});
