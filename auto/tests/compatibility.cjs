'use strict';
// Pass the two *verified* released tool directories. Use disposable, isolated application state.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const a=require('node:assert/strict');
const root=path.resolve(__dirname,'../quietshift-auto');
const [rc6,v1]=process.argv.slice(2).map(x=>fs.realpathSync.native(x));
const {sha}=require(root+'/common.cjs');
const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs-compat-'));
async function run(){
  a.equal(require(rc6+'/package.json').version,'1.0.0-rc.6');
  a.equal(require(v1+'/package.json').version,'1.0.0');
  const stable=require('../maintainer/runtime-files.json');
  a.equal(stable.length,49);
  const {BUNDLED}=require(root+'/bootstrap/format.cjs');
  a.equal(BUNDLED,'1.1.0');
  const legacy=require(v1+'/bootstrap/format.cjs');
  for(const setting of ['off','patch','compatible','1.0.0','1.1.0'])
    a.equal(legacy.policy(setting).accepts(BUNDLED),['compatible',BUNDLED].includes(setting),setting);
  for(const name of [...stable,'start.cjs','bootstrap/trust.json']){
    const current=fs.readFileSync(path.join(root,name));
    const previous=fs.readFileSync(path.join(v1,name));
    if(name==='package.json'){
      a.deepEqual(JSON.parse(current),{...JSON.parse(previous),version:BUNDLED});
    }else a.deepEqual(current,previous,name);
  }
  const src=path.join(dir,'src'),feed=path.join(dir,'feed'),key=path.join(dir,'local.pem');
  const old=path.join(dir,'old');
  fs.mkdirSync(src);
  const entry='main.exe',contents=Buffer.from('new binary: data only');
  fs.writeFileSync(path.join(src,entry),'old version');
  require(rc6).setup(src,'https://example.invalid/latest.qsu',{id:'test.legacy',kind:'tauri',entry,key});
  const read=name=>fs.readFileSync(path.join(feed,name));
  const config=require(v1+'/common.cjs').settings(src);
  await require(rc6).release(src,'v1.5.1',feed,key);
  const spec={format:'quietshift/components/1',components:[
    {id:'main',role:'app',version:'release',files:[entry],requires:{agent:'v1.5.2'}},
    {id:'agent',role:'admin',scope:'machine',version:'release',files:['worker.exe']} ]};
  const write=()=>fs.writeFileSync(path.join(src,'quietshift.components.json'),JSON.stringify(spec));
  write();
  require(v1+'/bootstrap/install.cjs').bridge(src,old);
  spec.portable={legacy:true,sameImage:['agent']};write();
  fs.writeFileSync(path.join(src,entry),contents);
  await require(root).release(src,'v1.5.2',feed,key);
  const single=read('latest.qsu'),group=read('components.qsu');
  for(const kit of [rc6,v1]){
    const offer=await require(kit+'/native.cjs').inspect(src,'v1.5.1',single);
    a.equal(offer.status,'available');a.equal(offer.sha256,sha(contents));a.equal(offer.resources,1);
    require(kit+'/common.cjs').verified(single,config,path.join(feed,'blocks'));
  }
  const manifest=require(v1+'/components/manifest.cjs').decode(group,config);
  a.equal(manifest.tag,'v1.5.2');
  a.equal(manifest.system.files[0].sha256,sha(contents));
  const env={...process.env,LOCALAPPDATA:dir,HOME:dir,USERPROFILE:dir};
  const inspect=()=>spawnSync(process.execPath,[root,'doctor','--installed',old,'--expect','bridge',
    '--manifest',path.join(feed,'components.qsu'),'--latest',path.join(feed,'latest.qsu')],{env,cwd:src,encoding:'utf8'});
  const report=inspect();
  a.equal(report.status,1);
  a.deepEqual(JSON.parse(report.stdout).errors,['TOOL_VERSION']);
  a.equal(JSON.parse(report.stdout).installed.versionMatches,false);
  a(JSON.parse(report.stdout).findings.some(x=>x.code==='LEGACY_VERIFIER'&&x.level==='Info'));
  fs.appendFileSync(path.join(old,'components/manifest.cjs'),'/* changed */');
  const corrupt=inspect();
  a.equal(corrupt.status,1);a(JSON.parse(corrupt.stdout).errors.includes('COMPONENTS'));
  console.log('PASS RC6 + stable old readers, v1.0.0 bridge, patch isolation, unchanged runtime except version',stable.length);
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
