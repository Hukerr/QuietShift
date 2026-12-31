'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto');
const lib=path.resolve(__dirname,'../quietshift-auto');
const {settings,serial,wire,sha}=require(lib+'/common.cjs');
const {SPEC,FORMAT,FILE,decode}=require(lib+'/components/manifest.cjs');
const {setup,release,bundle}=require(lib);

function fixture(t,system=true) {
  const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs 组件-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:6}));
  const root=path.join(dir,'app'),dest=path.join(dir,'install'),home=path.join(dir,'profile'),
    feed=path.join(dir,'feed'),key=path.join(dir,'key.pem');
  fs.mkdirSync(root);
  const source=path.join(feed,FILE);
  const write=(file,value)=>fs.writeFileSync(path.join(root,file),value);
  write('app.exe','app 10');
  write('start.exe','launcher 10');
  write('lib.dll',Buffer.alloc(262144,23));
  write('note.txt','shared');
  setup(root,'https://updates.invalid/pkg/latest.qsu',{id:'app.example',kind:'tauri',entry:'app.exe',key,
    sdk:'patch',sdkInterval:'45m',interval:'off'});
  const parts=[
    {id:'app',role:'app',version:'release',files:['app.exe'],requires:{launcher:'v0.2.10',lib:'v1.0.0'}},
    {id:'launcher',role:'launcher',version:'v0.2.10',files:['start.exe']},
    {id:'lib',role:'library',version:'v1.0.0',files:['lib.dll']},
    {id:'assets',role:'resource',version:'v1.0.0',files:['note.txt']}
  ];
  if(system) {
    write('worker.exe','legacy');
    parts[0].requires.admin='v0.2.10';
    parts.push({id:'admin',role:'admin',version:'v0.2.10',scope:'machine',files:['worker.exe']});
  }
  function stream() {
    write('app.exe','app 14');
    write('worker.exe','streaming');
    parts[0].requires.admin='v0.2.12';
    parts[4].version='v0.2.12';
    parts[1].version='v0.2.14';
    write('start.exe','launcher 14');
  }
  const save=()=>write(SPEC,JSON.stringify({format:FORMAT,components:parts}));
  const send=async (tag='v0.2.14')=>{save();return release(root,tag,feed,key);};
  const base=(tag='v0.2.10')=>{save();return bundle(root,tag,dest,key);};
  const raw=()=>fs.readFileSync(source);
  const config=settings(root);
  return {dir,root,home,feed,dest,source,key,parts,write,base,send,stream,raw,config};
}

test('0.2.14 cannot be signed with a 0.2.10 administrator or swapped in under an old serial',async t=>{
  const f=fixture(t);
  await f.send('v0.2.10');
  const original=f.raw();
  f.parts[0].requires.admin='v0.2.12';
  await a.rejects(f.send(),{code:'DEPENDENCY'});
  a.deepEqual(f.raw(),original);
  f.stream();
  a.equal((await f.send()).status,'published');
  const signed=f.raw();
  const next=decode(signed,f.config);
  a.equal(next.version,serial('v0.2.14'));
  a.equal(next.system.files[0].sha256,sha('streaming'));
  f.write('worker.exe','changed');
  await a.rejects(f.send('v0.2.15'),/组件版本/);
  await a.rejects(f.send(),/复用版本/);
  a.deepEqual(f.raw(),signed);
});

test('reject malformed dependencies, path collisions, credentials and authority changes',async t=>{
  const f=fixture(t);
  const p=f.parts;
  for(const entry of [
    {scope:'user'},{id:'lib'},{role:'superuser'},{requires:{app:'v0.2.10'}},{args:['--run']},
    {files:['../../worker.exe']},{files:['LIB.dll']},{files:['worker.exe','users.db']},
    {files:['worker.exe','capture.studio.json']},{files:['worker.exe','other/CON.txt']}
  ]) {
    const original=p[4];p[4]={...original,...entry};
    await a.rejects(f.send());
    p[4]=original;
  }
  f.stream();
  await f.send();
  const raw=f.raw();
  const {version,body}=wire.decode(raw,f.config.id,wire.publicKeys(f.config.publicKey));
  function sign(change) {
    const doc=JSON.parse(body);change(doc);
    return wire.encode(f.config.id,version,Buffer.from(JSON.stringify(doc)),crypto.createPrivateKey(fs.readFileSync(f.key)));
  }
  for(const edit of [
    d=>d.components[4].version='v0.2.10',d=>d.image.os='other',d=>d.authorization=null,
    d=>d.image.entries.pop(),d=>d.image.entries[4][1].sha256='0'.repeat(64),d=>d.image.entry='start.exe'
  ]) a.throws(()=>decode(sign(edit),f.config));
  raw[0]^=1;
  a.throws(()=>decode(raw,f.config),/signature/);
});

const {openComponents}=require(lib);
const {create}=require(lib+'/components/slots.cjs');
const at=(set,id)=>set.components.find(c=>c.id===id);
const text=(set,id)=>fs.readFileSync(at(set,id).entry,'utf8');
const options=f=>({source:f.source,home:f.home});
function fakeService(f,permit) {
  return packet=>{
    const key=crypto.createPublicKey(f.config.publicKey);
    a(crypto.verify(null,packet.message,key,packet.signature));
    const [domain,id,target,version,description]=packet.message.toString().split('\n');
    a.equal(domain,'quietshift/protected/1');
    a.equal(id,f.config.id);
    a.equal(target,f.config.target);
    a(+version>=serial('v0.2.10'));
    a.equal(sha(description),packet.digest);
    if(!permit()) return false;
    const folder=path.join(f.dest,'component-machine',packet.digest);
    fs.mkdirSync(folder,{recursive:true});
    for(const {name,size,sha256} of JSON.parse(description)) {
      const spec=packet.files.find(file=>file.name===name);
      const raw=Buffer.concat(spec.blocks.map(([size,hash])=>packet.read(size,hash)));
      a.equal(raw.length,size);a.equal(sha(raw),sha256);
      fs.writeFileSync(path.join(folder,name),raw,{flag:'wx',mode:0o700});
    }
    return true;
  };
}

test('0.2.10 → 0.2.14 replaces launcher and worker together, reuses dependencies and never repeats a declined prompt',async t=>{
  const f=fixture(t);
  f.base();
  f.stream();
  await f.send();
  let prompts=0;
  const opt={...options(f),installMachine:fakeService(f,()=>++prompts>1)};
  let m=await require(path.join(f.dest,'components/index.cjs')).openComponents(f.dest,opt);
  const old=m.current();
  a.equal(old.tag,'v0.2.10');
  a.equal(text(old,'admin'),'legacy');
  await a.rejects(openComponents(f.dest,opt),/already in use/);
  a.equal((await m.stage()).status,'declined');
  a.equal((await m.stage()).status,'declined');
  a.equal(m.current(),old);
  a.equal(m.status().last.reusedBytes,262144+6);
  await m.close();
  m=await openComponents(f.dest,opt);
  a.equal((await m.stage()).status,'declined');
  a.equal(prompts,1);
  const result=await m.stage({retryAuthorization:true});
  a.deepEqual(result.diff,{changed:['app','launcher','admin'],removed:[],machine:true});
  a.equal(m.current().tag,'v0.2.10');
  a.equal(text(result.set,'admin'),'streaming');
  a.equal(text(result.set,'launcher'),'launcher 14');
  a.equal(prompts,2);
  await a.rejects(m.confirm(old.hash,true));
  await a.rejects(m.confirm(result.set.hash,false));
  await m.confirm(result.set.hash,true);
  a.equal(m.current().tag,'v0.2.14');
  a.equal(text(old,'admin'),'legacy');
  a.equal(text(old,'launcher'),'launcher 10');
  f.write('app.exe','next');
  await f.send('v0.2.15');
  const next=await m.stage();
  a.equal(next.diff.machine,false);
  a.equal(prompts,2);
  a.equal(m.status().last.localBytes,4);
  await m.confirm(next.set.hash,true);
  await m.close();
  fs.rmSync(f.feed,{recursive:true});
  m=await openComponents(f.dest,opt);
  a.equal(text(m.current(),'admin'),'streaming');
  a.equal(m.current().tag,'v0.2.15');
  await m.close();
});

test('invalid signature, damaged block, busy owner, bad application publisher and failed health cannot promote',async t=>{
  const f=fixture(t,false);
  f.base();
  f.write('app.exe','next host');
  await f.send();
  const events=[];
  let busy=true,trusted=false;
  const m=await openComponents(f.dest,{...options(f),canSwitch:()=>!busy,
    verifySet:set=>set.tag==='v0.2.10'||trusted,
    backup:()=>!!events.push('backup'),restore:()=>!!events.push('restored'),health:()=>false});
  const signed=f.raw(),bad=Buffer.from(signed);bad[99]^=1;
  fs.writeFileSync(f.source,bad);
  await a.rejects(m.stage(),/signature/);
  fs.writeFileSync(f.source,signed);
  const block=path.join(f.feed,'blocks',sha('next host')+'.qsb');
  fs.writeFileSync(block,'bad block');
  await a.rejects(m.stage(),/block/);
  fs.writeFileSync(block,'next host');
  a.equal((await m.stage()).status,'busy');
  busy=false;
  await a.rejects(m.stage(),/原生签名/);
  trusted=true;
  await a.rejects(m.update(()=>!!events.push('show')),/健康/);
  a.deepEqual(events,['backup','show','restored']);
  a.equal((await m.stage()).status,'blocked');
  a.equal(m.current().tag,'v0.2.10');
  await m.close();
});

test('service coordination fails closed, unwinds uncommitted operations, verifies the whole slot again at commit',async t=>{
  const f=fixture(t);
  f.parts[4].role='service';
  f.base();
  f.stream();
  await f.send();
  const log=[];
  const opt={...options(f),installMachine:fakeService(f,()=>true)};
  await a.rejects(openComponents(f.dest,opt),/服务适配器/);
  const services={
    activate:s=>!!log.push('start '+s.tag),health:()=>false,restore:s=>!!log.push('restore '+s.tag)
  };
  const m=await openComponents(f.dest,{...opt,services,restore:()=>true});
  await a.rejects(m.update(()=>true),/服务健康/);
  a.deepEqual(log,['start v0.2.14','restore v0.2.10']);
  await f.send('v0.2.15');
  services.health=()=>true;
  await a.rejects(m.update(s=>{
    fs.writeFileSync(path.join(s.root,'rogue.dll'),'extra');
    return true;
  }),/未知/);
  a.equal(m.current().tag,'v0.2.10');
  a.equal(log.at(-1),'restore v0.2.10');
  await m.close();
});

test('OS process death during trial leaves the old set selected and rolls back before the next cold launch',async t=>{
  const f=fixture(t,false);
  f.base();
  f.write('app.exe','new contents');
  await f.send();
  const attempt=path.join(f.dir,'attempt');
  const child=require('node:child_process').spawnSync(process.execPath,['-e',`
    const [modulePath,dest,home,source,attempt]=process.argv.slice(1);
    require(modulePath).openComponents(dest,{home,source}).then(async m=>{
      const x=await m.stage();
      require('node:fs').writeFileSync(attempt,x.set.tag);
      process.exit(71);
    })
  `,lib,f.dest,f.home,f.source,attempt],{windowsHide:true});
  a.equal(child.status,71,child.stderr.toString());
  const log=[];
  const m=await openComponents(f.dest,{...options(f),restore:(old,next,why)=>!!log.push([old.tag,next.tag,why])});
  a.deepEqual(log,[['v0.2.10','v0.2.14','interrupted']]);
  a.equal(m.current().tag,'v0.2.10');
  a.equal((await m.stage()).status,'blocked');
  await f.send('v0.2.15');
  const r=await m.stage();
  await m.confirm(r.set.hash,true);
  await m.close();
  fs.writeFileSync(r.set.entry,'damaged');
  const cold=await openComponents(f.dest,options(f));
  a.equal(cold.current().tag,'v0.2.10');
  a.equal(cold.status().high,serial('v0.2.15'));
  await cold.close();
});

test('legacy migration fetches only the trusted setup, first verifies publisher, persists decline, retries only by request',async t=>{
  const f=fixture(t);
  const {bridge}=require(lib+'/bootstrap/install.cjs');
  f.stream();
  f.write('install.exe','standalone');
  f.parts.push({id:'setup',role:'migration',version:'release',files:['install.exe']});
  await f.send();
  bridge(f.root,f.dest);
  let count=0,trusted=false;
  const opt={...options(f),legacyTag:'v0.2.10',migration:{
    verify(setup) {
      a.equal(setup.tag,'v0.2.14');
      a.equal(sha(fs.readFileSync(setup.file)),setup.sha256);
      return trusted;
    },
    install(setup) {
      a.equal(fs.readFileSync(setup.file,'utf8'),'standalone');
      return ++count>1;
    }
  }};
  const installed=require(path.join(f.dest,'components/index.cjs'));
  let manager=await installed.openComponents(f.dest,opt);
  await a.rejects(manager.stage(),/发布者/);
  a.equal(manager.status().refused,false);
  a.equal(count,0);
  trusted=true;
  a.equal((await manager.stage()).status,'declined');
  a.equal(manager.status().last.totalBytes,10);
  a.equal(manager.current().tag,'v0.2.10');
  await manager.close();
  manager=await openComponents(f.dest,opt);
  a.equal((await manager.stage()).status,'declined');
  a.equal(count,1);
  a.equal((await manager.stage({retryAuthorization:true})).status,'migrated');
  a.equal((await manager.stage()).status,'migrated');
  a.equal(manager.current().legacy,true);
  a.equal(count,2);
  await manager.close();
  a(!fs.readdirSync(path.join(f.home,'components')).some(n=>n.startsWith('.setup-')));
});

test('installed component sets skip installer bytes, honor native checks before consent and recover a bad cold boot',async t=>{
  const f=fixture(t);
  f.base();
  f.stream();
  f.write('install.exe','unneeded');
  f.parts.push({id:'setup',role:'migration',version:'release',files:['install.exe']});
  await f.send();
  fs.unlinkSync(path.join(f.feed,'blocks',sha('unneeded')+'.qsb'));
  let calls=0,valid=false;
  const opts={...options(f),verifyMachine(folder,tag,files){
    a.equal(tag,'v0.2.14');
    a.deepEqual(files,['worker.exe']);
    return valid;
  },installMachine:fakeService(f,()=>++calls===1)};
  let m=await openComponents(f.dest,opts);
  await a.rejects(m.stage(),/发布者/);
  a.equal(m.status().refused,false);
  a.equal(calls,0);
  valid=true;
  const candidate=await m.stage();
  a.equal(candidate.set.components.length,5);
  await m.confirm(candidate.set.hash,true);
  await m.close();
  m=await openComponents(f.dest,opts);
  a.equal(m.current().tag,'v0.2.14');
  a.equal((await m.failedBoot()).tag,'v0.2.10');
  a.equal((await m.stage()).status,'blocked');
  a.equal(calls,1);
  await m.close();
});

test('Windows publisher pin verifies real Authenticode and rejects a different signer without executing anything',
  {skip:process.platform!=='win32'},async ()=>{
    const {execute,system32}=require(lib+'/diagnostics/issue.cjs');
    const ps=system32('WindowsPowerShell/v1.0/powershell.exe');
    // Read the embedded certificate without building a second trust chain on a cold runner.
    // The installer below still has to pass Windows Authenticode validation.
    const pin=await execute(ps,['-NoProfile','-NonInteractive','-Command',
      '$ErrorActionPreference="Stop";'+
      '$file=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()));'+
      '$cert=[Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile($file);'+
      '[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($cert.GetRawCertData())).Replace("-","").ToLowerInvariant()'],
    Buffer.from(process.execPath).toString('base64'));
    a.match(pin,/^[0-9a-f]{64}$/);
    const setup={file:process.execPath,sha256:sha(fs.readFileSync(process.execPath))};
    const {windowsInstaller}=require(lib);
    const never=()=>a.fail();
    a(await windowsInstaller(pin,never).verify(setup));
    await a.rejects(windowsInstaller('0'.repeat(64),never).verify(setup));
    await a.rejects(windowsInstaller(pin,never).verify({...setup,sha256:'0'.repeat(64)}));
  });

test('developer doctor distinguishes component packages, checks protected files and never executes a launcher',async t=>{
  const f=fixture(t);
  f.base();
  const check=code=>{
    const r=require('node:child_process').spawnSync(process.execPath,[lib,'doctor','--installed',f.dest,'--expect','components'],
      {cwd:f.root,windowsHide:true,encoding:'utf8'});
    a.equal(r.status,code,r.stdout+r.stderr);
    return JSON.parse(r.stdout);
  };
  const info=check(0);
  a.equal(info.installed.components.count,5);
  a(info.installed.requiresMachineAdapter);
  a.equal(info.project.components.machine,true);
  const dir=path.join(f.dest,'component-machine');
  fs.writeFileSync(path.join(dir,fs.readdirSync(dir)[0],'worker.exe'),'modified');
  a(check(1).errors.includes('COMPONENT_BASE'));
  f.parts[4].requires={unknown:'v1.0.0'};
  await a.rejects(f.send());
  a.deepEqual(check(1).errors,['COMPONENT_CONFIG']);
});

test('an installation can be built before its signed installer exists and continue the same release offline',async t=>{
  const f=fixture(t);
  const {bridge}=require(lib+'/bootstrap/install.cjs');
  f.stream();
  f.parts.push({id:'setup',role:'migration',version:'release',files:['setup.exe']});
  const fresh=path.join(f.dir,'fresh');
  f.base('v0.2.14'); // setup.exe is built from this folder, so cannot be part of itself
  const seed=decode(fs.readFileSync(path.join(f.dest,'component-base.qsu')),f.config);
  a(!seed.components.some(c=>c.role==='migration'));
  f.write('setup.exe','standalone');
  await f.send();
  bridge(f.root,fresh);
  const old=await openComponents(fresh,{...options(f),legacyTag:'v0.2.10',migration:{verify:()=>true,install:()=>true}});
  a.equal((await old.stage()).status,'migrated');
  await old.close();
  const installed=await openComponents(f.dest,options(f));
  a.equal(installed.current().tag,'v0.2.14');
  a.equal((await installed.stage()).status,'unchanged');
  await installed.close();
  const clean=await openComponents(f.dest,{source:f.source,home:path.join(f.dir,'new-user')});
  a.equal((await clean.stage()).status,'unchanged');
  await clean.close();
  f.write('app.exe','other binary');
  const conflict=path.join(f.dir,'conflict');
  bundle(f.root,'v0.2.14',conflict,f.key);
  await a.rejects(openComponents(conflict,options(f)),/基线/);
});

test('a bridge that owns the startup path can move to user-only slots and recover its previous native host',async t=>{
  const f=fixture(t,false);
  const {bridge}=require(lib+'/bootstrap/install.cjs');
  await f.send('v0.2.12');
  bridge(f.root,f.dest);
  const opts={...options(f),legacyTag:'v0.2.10'};
  const manager=await openComponents(f.dest,opts);
  const first=await manager.stage();
  a.equal(first.status,'trial');
  a(manager.current().legacy);
  await manager.confirm(first.set.hash,true);
  await manager.close();
  fs.rmSync(f.feed,{recursive:true});
  const restart=await openComponents(f.dest,opts);
  a.equal(restart.current().tag,'v0.2.12');
  a((await restart.failedBoot()).legacy);
  await restart.close();
});

test('the legacy and component pointers for the same migration release can hand over exactly once',async t=>{
  const f=fixture(t);
  const {bridge}=require(lib+'/bootstrap/install.cjs');
  f.stream();
  f.write('setup.exe','setup 14');
  f.parts.push({id:'setup',role:'migration',version:'release',files:['setup.exe']});
  await f.send();
  bridge(f.root,f.dest);
  let calls=0;
  const m=await openComponents(f.dest,{...options(f),legacyTag:'v0.2.14',
    migration:{verify:()=>true,install:()=>++calls===1}});
  try {
    a.equal((await m.stage()).status,'migrated');
    a.equal((await m.stage()).status,'migrated');
    a.equal(calls,1);
  } finally {await m.close();}
});

test('a trusted single-user bridge can adopt a same-tag set and return to its pre-migration baseline',async t=>{
  const f=fixture(t,false);
  const {bridge}=require(lib+'/bootstrap/install.cjs');
  await f.send();
  bridge(f.root,f.dest);
  const m=await openComponents(f.dest,{...options(f),legacyTag:'v0.2.14'});
  try {
    const r=await m.stage();
    a.equal(r.status,'trial');
    await m.confirm(r.set.hash,true);
    a.equal((await m.stage()).status,'unchanged');
    a((await m.failedBoot()).legacy);
    a.equal((await m.stage()).status,'blocked');
  } finally {await m.close();}
});

test('a release cannot send old users an earlier installer or back up mutable state without a restore handler',async t=>{
  const f=fixture(t,false);
  f.base();
  await a.rejects(openComponents(f.dest,{...options(f),backup:()=>true}),/恢复回调/);
  f.write('setup.exe','installer');
  f.parts.push({id:'setup',role:'migration',version:'v0.2.10',files:['setup.exe']});
  await a.rejects(f.send(),/迁移/);
});

test('full set never authorizes while busy, and carries changed runtimes, DLLs and a per-release SDK adapter through commit',async t=>{
  const f=fixture(t);
  const add=(id,role,file)=>{
    f.parts.push({id,role,files:[file],version:'v0.2.10'});
    f.write(file,'first '+id);
  };
  add('boot','bootstrap','boot.exe');
  add('watch','supervisor','watch.exe');
  add('runtime','runtime','runtime.exe');
  add('plugin','sdk','adapter.js');
  f.parts[4].files.push('helper.dll');
  f.write('helper.dll','old helper DLL');
  f.parts[0].requires.runtime='v0.2.10';
  f.base();
  f.stream();
  f.parts[0].requires.runtime='v0.2.14';
  f.write('helper.dll','new helper DLL');
  for(const c of f.parts.slice(5)) {
    c.version='v0.2.14';
    f.write(c.files[0],'second '+c.id);
  }
  await f.send();
  const events=[];
  let idle=false;
  const opts={...options(f),canSwitch:()=>idle,installMachine:fakeService(f,()=>!!events.push('authorized'))};
  const m=await openComponents(f.dest,opts);
  try {
    const old=m.current();
    a.equal((await m.stage()).status,'busy');
    a.deepEqual(events,[]);
    a.equal(m.status().refused,false);
    idle=true;
    const r=await m.stage();
    a.deepEqual(events,['authorized']);
    a.deepEqual(r.diff.changed,['app','launcher','admin','boot','watch','runtime','plugin']);
    const next=await m.confirm(r.set.hash,true);
    for(const {id} of f.parts.slice(5)) {
      a.equal(text(old,id),'first '+id);
      a.equal(text(next,id),'second '+id);
    }
    a.equal(fs.readFileSync(at(next,'admin').files[1],'utf8'),'new helper DLL');
    a.equal(fs.readFileSync(at(old,'admin').files[1],'utf8'),'old helper DLL');
  } finally {await m.close();}
});

test('on interrupted service transition retries recovery before exposing a desktop and never restores unverified paths',async t=>{
  const f=fixture(t);
  f.parts[4].role='service';
  f.base();
  f.stream();
  await f.send();
  const order=[];
  let ready=false;
  const opts={...options(f),installMachine:fakeService(f,()=>true),
    services:{activate:()=>!!order.push('activate'),health:()=>true,restore:(s,c)=>{
      order.push('service '+s.tag);
      a(!c.entry || c.tag==='v0.2.14');
      return ready;
    }},restore:(s,c,why)=>{
      order.push(why);
      a.equal(c.entry,undefined);
      return true;
    }};
  const m=await openComponents(f.dest,opts);
  const r=await m.stage();
  await a.rejects(m.rollback(r.set.hash),/服务恢复/);
  a(m.status().fatal);
  await m.close();
  fs.unlinkSync(r.set.receipt);
  await a.rejects(openComponents(f.dest,opts),/服务恢复/);
  ready=true;
  const restarted=await openComponents(f.dest,opts);
  a.equal(restarted.current().tag,'v0.2.10');
  a.equal((await restarted.stage()).status,'blocked');
  a.deepEqual(order,['activate','service v0.2.10','service v0.2.10','service v0.2.10','interrupted']);
  await restarted.close();
});
