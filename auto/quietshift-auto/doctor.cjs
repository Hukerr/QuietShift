'use strict';
// Developer CLI only. Parse data, never require an installed or application module.
const fs=require('node:fs');
const path=require('node:path');
const {parseArgs}=require('node:util');
const {data,json,must,settings,sha}=require('./common.cjs');
const {BUNDLED,policy,trust}=require('./bootstrap/format.cjs');
const {DEFAULT,sdkInterval}=require('./bootstrap/sdk-clock.cjs');
const app=require('./bootstrap/policy.cjs');

function describe(c) {
  const {setting,enabled}=policy(c.sdk);
  if(enabled) trust(require('./bootstrap/trust.json'),c.publicKey);
  const intervalMs=sdkInterval(c.sdkInterval);
  must(c.checksUI===undefined || typeof c.checksUI==='boolean','checksUI');
  return {
    sdk:{policy:setting,enabled,interval:c.sdkInterval??DEFAULT,intervalMs,
      source:c.sdkInterval===undefined?'default':'sdkInterval'},
    application:{intervalMs:app.duration(c.checkInterval===undefined?app.DEFAULT:c.checkInterval),
      checksUI:c.checksUI??false}
  };
}

const {inspectSource}=require('./host-check.cjs');

function checkInstall(dir,c,project,errors) {
  const dest=settings(dir);
  const info=describe(dest);
  const pkg=json(path.join(dir,'package.json'));
  const at=name=>path.join(dir,name);
  // A released bridge remains usable for native/1. Only recognize this exact
  // pair from the original 1.0.0 kit, never arbitrary files with that version.
  const previous={
    'components/bridge.cjs':'8c6b2742508997c440545cf57c9c8fed790cae14f3dbf16b71fa46eabb153928',
    'components/manifest.cjs':'d1f8bd75c368e3738bc0d5ada27bbafa29b5956d21a073d5513f5635486423d1'
  };
  const same=name=>{
    try {
      const bytes=data(at(name));
      if(Object.hasOwn(previous,name) && pkg.version==='1.0.0' && sha(bytes)===previous[name]){
        info.legacyVerifier=true;
        return true;
      }
      return bytes.equals(data(path.join(__dirname,name)));
    }catch{return false;}
  };
  if(pkg.name!=='quietshift-auto' || pkg.version!==BUNDLED) errors.push('TOOL_VERSION');
  if(['id','kind','target','mode','publicKey','url','repository'].some(k=>dest[k]!==c[k])) errors.push('IDENTITY');
  if(info.sdk.policy!==project.sdk.policy) errors.push('SDK_POLICY');
  if(info.sdk.intervalMs!==project.sdk.intervalMs) errors.push('SDK_INTERVAL');
  if(info.application.intervalMs!==project.application.intervalMs ||
    info.application.checksUI!==project.application.checksUI) errors.push('APP_CHECKS');
  if(!same('bootstrap/trust.json')) errors.push('SDK_TRUST');
  if(!['start.cjs','bootstrap/loader.cjs','bootstrap/install.cjs','bootstrap/sdk-clock.cjs',
      'bootstrap/policy.cjs','bootstrap/store.cjs','bootstrap/clock.cjs'].every(same)) errors.push('BOOTSTRAP');
  const hasBase=['base.qsu','base.qsapp','base.qsapp.blocks'].some(n=>fs.existsSync(at(n)));
  let layout='unknown';
  const grouped=fs.existsSync(at('component-base.qsu'));
  if(grouped || project.components) {
    const files=['manifest.cjs','slots.cjs','machine.cjs','index.cjs','desktop.cjs','windows.cjs','installer.ps1','bridge.cjs','https.cjs'];
    const all=files.every(f=>same('components/'+f));
    if(!all || info.legacyVerifier && !Object.entries(previous).every(([name,hash])=>sha(data(at(name)))===hash))
      errors.push('COMPONENTS');
    const machine=require('./components/machine.cjs');
    try {
      const pin=machine.policy(dir);
      if(pin) machine.gate(dir,pin);
      info.gatePinned=Boolean(pin);
    } catch {errors.push('GATE');}
  }
  if(grouped) {
    layout='components';
    try {
      must(!hasBase && project.components,'layout');
      const record=require('./components/manifest.cjs').decode(data(at('component-base.qsu'),16777216),dest);
      require('./sdk/quietshift-native/blocks.cjs').copy(record.image,[at('component-base.blocks')]);
      if(record.system) must(require('./components/machine.cjs').ready(dir,record),'machine');
      info.components={tag:record.tag,count:record.components.length,launch:record.launch,machine:Boolean(record.system)};
      if(record.system && !info.gatePinned) info.requiresMachineAdapter=true;
    } catch {errors.push('COMPONENT_BASE');}
  } else if(hasBase) {
    if(project.components) errors.push('LAYOUT');
    layout='bundle';
    try {require('./runtime.cjs').readBase(dir,dest);}
    catch {errors.push('APP_BASE');}
  } else if(dest.kind==='tauri') layout='bridge';
  else errors.push('APP_BASE');
  return {layout,versionMatches:pkg.version===BUNDLED,...info};
}

function doctor(root,args) {
  const report={format:'quietshift/doctor/1',toolVersion:BUNDLED,scope:'static',errors:[],findings:[]};
  function add(code,level,source,pos={}){
    report.findings.push({level,code,source,...pos});
    if(level==='Error'&&!report.errors.includes(code))report.errors.push(code);
  }
  let step='ARGUMENTS';
  try {
    const {values}=parseArgs({args,options:{installed:{type:'string'},expect:{type:'string'},host:{type:'string',multiple:true},
      manifest:{type:'string'},latest:{type:'string'},adapter:{type:'string'},probe:{type:'string'}}});
    const sources=values.host??[];
    must(sources.length<=32 && values.installed!=='','arguments');
    if(values.expect!==undefined) must(values.installed && ['bundle','bridge','components'].includes(values.expect),'expect');
    root=fs.realpathSync.native(root);
    step='PROJECT_CONFIG';
    const config=settings(root);
    report.project={kind:config.kind,target:config.target,...describe(config)};
    if(fs.existsSync(path.join(root,'quietshift.components.json'))) {
      step='COMPONENT_CONFIG';
      report.project.components=require('./components/manifest.cjs').inspect(root,config);
    }
    if(values.installed!==undefined) {
      step='INSTALL_CONFIG';
      report.installed=checkInstall(path.resolve(root,values.installed),config,report.project,report.errors);
      if(report.installed.legacyVerifier)add('LEGACY_VERIFIER','Info','static');
      if(values.expect && report.installed.layout!==values.expect) report.errors.push('LAYOUT');
    }
    step='HOST_INPUT';
    report.host=sources.map((name,i)=>inspectSource(root,name,i,add));
    // Multiple host languages often share a project (e.g. Tauri + WebView).
    // Treat timers in different files of one runtime as a hint, not proof.
    const byLanguage=new Map();
    for(const h of report.host)if(h.timers){
      const name=path.resolve(root,sources[h.argument-1]);
      const language=path.extname(name).toLowerCase().replace(/^\.(?:[cm]?[jt]sx?|vue|svelte)$/,'.js');
      const first=byLanguage.get(language);
      if(!first)byLanguage.set(language,name);
      else if(first!==name && !report.findings.some(f=>f.code==='DUPLICATE_SDK_TIMER'))
        add('DUPLICATE_SDK_TIMER','Warning','source',{argument:h.argument,line:h.timers[0]});
    }
    step='ADAPTER_INPUT';
    require('./adapter-check.cjs').adapter(root,config,values,report,add);
  } catch {
    // No paths, application source, secrets, URLs or raw errors in this report.
    report.errors.push(step);
  }
  for(const code of report.errors)if(!report.findings.some(f=>f.code===code))add(code,'Error','static');
  if(report.project&&!report.errors.length)add('CONFIG_VALID','Passed','static');
  report.summary=Object.fromEntries(['Error','Warning','Info','Passed'].map(level=>
    [level,report.findings.filter(f=>f.level===level).length]));
  if(report.errors.length) process.exitCode=1;
  return report;
}
module.exports={doctor};
