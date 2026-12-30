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
