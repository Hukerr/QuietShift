'use strict';
// Pass verified RC6 and 1.0.0 kits, optionally more historical kits. Use disposable, isolated state.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const a=require('node:assert/strict');
const root=path.resolve(__dirname,'../quietshift-auto');
const [rc6,v1,...other]=process.argv.slice(2).map(x=>fs.realpathSync.native(x));
const {sha}=require(root+'/common.cjs');
const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs-compat-'));
async function run(){
  a.equal(require(rc6+'/package.json').version,'1.0.0-rc.6');
  a.equal(require(v1+'/package.json').version,'1.0.0');
  const stable=require('../maintainer/runtime-files.json');
  const {BUNDLED}=require(root+'/bootstrap/format.cjs');
  const {publicKey,privateKey}=require('node:crypto').generateKeyPairSync('ed25519');
  const {sign}=require('../maintainer/pack.cjs');
  const candidate=sign(root,privateKey);
  const kits=[rc6,v1,...other];
  for(const kit of kits) {
    const old=require(kit+'/bootstrap/format.cjs');
    const archive=old.unpack(candidate,{key:publicKey});
    a.equal(archive.version,BUNDLED);
    a.equal(archive.files.size,stable.length);
    for(const name of stable) a(archive.files.get(name).equals(fs.readFileSync(path.join(root,name))),name);
    for(const setting of ['off','patch','compatible',old.BUNDLED,BUNDLED])
      a.equal(old.policy(setting).accepts(BUNDLED),['compatible',BUNDLED].includes(setting),setting);
    a.deepEqual(fs.readFileSync(path.join(kit,'bootstrap/trust.json')),fs.readFileSync(path.join(root,'bootstrap/trust.json')));
  }
  a.deepEqual(fs.readFileSync(path.join(v1,'start.cjs')),fs.readFileSync(path.join(root,'start.cjs')));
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
  for(const kit of kits){
    const offer=await require(kit+'/native.cjs').inspect(src,'v1.5.1',single);
    a.equal(offer.status,'available');a.equal(offer.sha256,sha(contents));a.equal(offer.resources,1);
    require(kit+'/common.cjs').verified(single,config,path.join(feed,'blocks'));
    const prior=require(kit+'/package.json').version;
    const install=path.join(dir,'bridge-'+prior),home=path.join(dir,'home-'+prior);
    const source=path.join(dir,'test.qsu');
    fs.writeFileSync(source,candidate);
    require(kit+'/bootstrap/install.cjs').bridge(src,install,'compatible');
    fs.writeFileSync(path.join(install,'bootstrap/trust.json'),JSON.stringify({format:'quietshift/sdk-trust/1',
      source,publicKey:publicKey.export({type:'spki',format:'pem'})}));
    const loader=require(install+'/bootstrap/loader.cjs');
    const run=()=>loader.inspect(install,'v1.5.1',{home,manifest:single});
    a.equal(offer.distinctBytes,undefined);
    const upgraded=await run();
    a.equal(upgraded.sdk,BUNDLED);
    a.equal(upgraded.distinctBytes,contents.length);
    a.equal(upgraded.sha256,offer.sha256);
    fs.unlinkSync(source);
    a.deepEqual(await run(),upgraded);
    a.equal(require(install+'/package.json').version,prior);
    console.log('PASS installed',prior,'->',upgraded.sdk,'offline, same app, distinctBytes',upgraded.distinctBytes);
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
  console.log('PASS old readers, v1.0.0 bridge, patch isolation, signed runtime files',stable.length);
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
