'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync,execFileSync,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {generateKeyPairSync}=require('node:crypto');
const {json,read,testProject,nextSDK}=require('./sdk-fixture.cjs');
const {BUNDLED,version,trust,unpack}=require('../quietshift-auto/bootstrap/format.cjs');
const {wire,sha,verified,address}=require('../quietshift-auto/common.cjs');
const pack=require('../maintainer/pack.cjs');
const [first,second,third]=[1,2,3].map(nextSDK);
const series=version(BUNDLED),minor=[series.major,series.minor+1,0].join('.');
const append=(dir,file,line)=>fs.appendFileSync(path.join(dir,file),'\n'+line+'\n');
const bytes=filename=>fs.readFileSync(filename);
const config='quietshift.auto.json',spec='quietshift.components.json';
const portable={format:'quietshift/components/1',components:[
  {id:'main',role:'app',version:'release',files:['app.exe']},
  {id:'broker',role:'admin',scope:'machine',version:'release',files:['broker.exe']}],
  portable:{legacy:true,sameImage:['broker']}};

function snapshot(root) {
  return fs.readdirSync(root,{recursive:true}).sort().flatMap(n=>{
    const file=path.join(root,n);
    return fs.statSync(file).isFile()?[[n,sha(bytes(file))]]:[];
  });
}

function project(t) {
  const f=testProject(t),kit=path.join(f.src,'quietshift-auto');
  fs.cpSync(pack.root,kit,{recursive:true});
  json(path.join(kit,'bootstrap/trust.json'),f.trusted);
  const tools=path.join(f.tmp,'tools-v1.qsu');
  const policy=path.join(f.src,'quietshift.tools.json');
  const env={...process.env,CI:'true',HOME:f.tmp,USERPROFILE:f.tmp,LOCALAPPDATA:f.tmp,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(f.tmp,'no-config'),GIT_ALLOW_PROTOCOL:'file',
    QUIETSHIFT_SIGNING_KEY:'secret-marker',GH_TOKEN:'secret-marker',GITHUB_TOKEN:'secret-marker'};
  const opts={cwd:f.src,env,windowsHide:true,timeout:60000,encoding:'utf8'};
  function command(args,code=0,more={}) {
    const child=spawnSync(process.execPath,args,{...opts,...more});
    a.equal(child.status,code,child.stderr+child.stdout);
    a.doesNotMatch(child.stdout+child.stderr,/secret-marker|BEGIN PRIVATE KEY/);
    return child.stdout?JSON.parse(child.stdout):null;
  }
  const cli=(...args)=>command([kit,...args]);
  const build=(tag,dest)=>cli('bundle',tag,dest,'--key',f.key);
  const release=tag=>cli('release',tag,f.out,'--key',f.key);
  const offer=(v,mutate,adapters)=>{
    const raw=f.make(v,'',mutate);
    const builder=pack.sign(f.build,f.keys.privateKey,pack.tools,adapters);
    fs.writeFileSync(f.trusted.source,raw);
    fs.writeFileSync(tools,builder);
    return {raw,builder};
  };
  return {...f,kit,policy,opts,tools,command,cli,buildApp:build,release,offer};
}

// Change behavior observably while leaving the public v1 manifest format,
// signatures and the client's source tree intact. Check process isolation too.
function differentPlan(dir) {
  const codec=path.join(dir,'sdk/quietshift-native/shared/blocks.cjs');
  fs.writeFileSync(codec,fs.readFileSync(codec,'utf8').replace('if (end > MIN) {',
    'if (end > MIN) { end = MIN; } else if (false) {'));
  append(dir,'tools/worker.cjs',`
    if(process.env.QUIETSHIFT_SIGNING_KEY || process.env.GH_TOKEN || process.env.GITHUB_TOKEN ||
      process.env.HOME || process.env.USERPROFILE || process.permission.has('fs.write') ||
      process.permission.has('child') || process.permission.has('fs.read',process.execPath)) process.exit(7);
  `);
}

test('frozen application and CLI acquire a changed build plan, runtime and native source on normal builds',t=>{
  const f=project(t);
  const input=Buffer.alloc(512*1024,0x31);
  fs.writeFileSync(path.join(f.src,f.entry),input);
  json(path.join(f.src,spec),portable);
  f.cli('tools','compatible');
  const cfg=read(path.join(f.src,config));
  const before=snapshot(f.src);
  const pair=()=>require('../quietshift-auto/components/manifest.cjs').verifyPair(
    bytes(path.join(f.out,'components.qsu')),bytes(path.join(f.out,'latest.qsu')),cfg);
  a.equal(f.release('1.0.1').tools.source,'bundled');
  a.equal(pair().image.entries[0][1].blocks.length,1);
  const adapters=path.join(f.tmp,'adapters');
  fs.cpSync(path.join(pack.root,'../native'),adapters,{recursive:true});
  append(adapters,'quietshift.go','const AutomatedBuildProbe = 17');
  append(adapters,'quietshift.rs','pub const AUTOMATED_BUILD_PROBE: usize = 17;');
  const {raw,builder}=f.offer(first,differentPlan,adapters);
  const signed=pack.verifyPair(raw,builder,f.keys.publicKey,f.build,adapters);
  const result=f.release('1.0.2');
  a.equal(result.tools.version,first);
  a.equal(result.tools.sha256,signed.kit.hash);
  const record=pair(),entry=record.image.entries[0][1];
  a.deepEqual(entry.blocks.map(b=>b[0]),[131072,131072,131072,131072]);
  a.deepEqual(record.image.entries[1][1],entry);
  a.equal(entry.sha256,sha(input));
  verified(bytes(path.join(f.out,'latest.qsu')),cfg,path.join(f.out,'blocks'));
  const go=path.join(f.tmp,'generated'),rust=path.join(f.tmp,'rust'),app=path.join(f.tmp,'bundle');
  const prepared=f.cli('tools','prepare','go',go);
  a.equal(prepared.version,first);
  a.equal(prepared.bridgeVersion,first);
  a.match(fs.readFileSync(path.join(go,'native/quietshift.go'),'utf8'),/AutomatedBuildProbe/);
  a(!fs.existsSync(path.join(go,'native/acl')));
  a.equal(f.cli('tools','native','rust',rust).version,first);
  a.match(fs.readFileSync(path.join(rust,'quietshift.rs'),'utf8'),/AUTOMATED_BUILD_PROBE/);
  a.equal(f.buildApp('1.0.3',app).tools.version,first);
  for(const base of [app,path.join(go,'bridge')]) {
    for(const name of ['tools','native','quietshift.tools.json','publish.cjs','index.cjs'])
      a(!fs.existsSync(path.join(base,name)),name);
    a.deepEqual(read(path.join(base,config)),cfg);
    a.deepEqual(read(path.join(base,'bootstrap/trust.json')),f.trusted);
    for(const [name,data] of signed.sdk.files) a(bytes(path.join(base,name)).equals(data),name);
    a.equal(f.cli('doctor','--installed',base).installed.signedTools,first);
  }
  append(app,'sdk/auto/components.cjs','// changed');
  a.deepEqual(f.command([f.kit,'doctor','--installed',app],1).errors,['SDK_FILES']);
  a.deepEqual(snapshot(f.src),before);
});

test('tool policy is separate, bounded, signed, offline capable and fails closed on an unavailable pin',async t=>{
  const f=project(t);
  const check=()=>f.cli('tools','check');
  const info=()=>f.cli('tools','status');
  const {builder,raw}=f.offer(first);
  a(!check().enabled);
  a(!fs.existsSync(path.join(f.tmp,'.quietshift/tools-v1')));
  f.cli('tools','patch');
  const foreign=generateKeyPairSync('ed25519');
  for(const bad of [raw,pack.sign(f.build,foreign.privateKey,pack.tools),builder.subarray(1)]) {
    fs.writeFileSync(f.tools,bad);
    a.equal(check().source,'bundled');
    a.equal(info().high,null);
  }
  f.offer(minor);
  a.equal(check().state,'incompatible');
  f.offer(first);
  const twins=await Promise.all([1,2].map(()=>promisify(execFile)(process.execPath,
    [f.kit,'tools','check'],f.opts).then(r=>JSON.parse(r.stdout))));
  a(twins.every(r=>r.version===first && r.sha256===sha(builder)),JSON.stringify(twins));
  fs.unlinkSync(f.tools);
  a.equal(check().version,first);
  f.offer(first,differentPlan);
  a.equal(check().state,'rejected');
  a.equal(check().sha256,sha(builder));
  f.offer(second,dir=>append(dir,'tools/worker.cjs','process.exit(7);'));
  a.equal(check().version,first);
  a.equal(info().blocked,second);
  a.equal(check().state,'quarantined');
  f.offer(first);
  a.equal(check().state,'older');
  f.cli('tools',third);
  f.command([f.kit,'tools','check'],1);
  f.offer(third);
  a.equal(check().version,third);
  f.cli('tools','compatible');
  f.cli('sdk','off');
  const base=path.join(f.tmp,'off');
  a.equal(f.buildApp('1.0.0',base).tools.version,third);
  a.equal(read(path.join(base,'package.json')).version,BUNDLED);
  a.equal(read(path.join(base,config)).sdk,'off');
  f.cli('tools','off');
  a.equal(info().enabled,false);
  a(!f.release('2.0.0').tools);
  json(f.policy,{...read(f.policy),source:'https://example.org/other'});
  a.deepEqual(f.command([f.kit,'doctor'],1).errors,['TOOLS_POLICY']);
  f.command([f.kit,'release','2.0.1',f.out,'--key',f.key],1);
});

test('a valid worker with a broken installer or runtime cannot displace the last healthy version',async t=>{
  const f=project(t);
  f.cli('tools','compatible');
  const before=snapshot(f.src);
  const refresh=()=>f.start().refreshSDK(f.app,{home:f.home});
  const status=()=>f.start().sdkStatus(f.app,{home:f.home});
  f.offer(first);
  a.equal(f.cli('tools','check').version,first);
  a.equal((await refresh()).active,first);
  const broken=[
    ['start.cjs','delete module.exports.openAuto;'],
    ['components/bridge.cjs',"require('../tools/worker.cjs');"],
    ['runtime.cjs','delete module.exports.components;'],
    ['runtime.cjs','delete module.exports.openDesktop;'],
    ['runtime.cjs','module.exports.health=()=>new Promise(()=>{});']
  ];
  for(const [i,[file,damage]] of broken.entries()) {
    const v=nextSDK(i+2);
    f.offer(v,dir=>append(dir,file,damage));
    const bridge=path.join(f.tmp,'recovered-'+v);
    const result=f.cli('bridge',bridge);
    a.equal(result.tools.version,first);
    a.equal(result.tools.state,'quarantined');
    a.equal(f.cli('tools','status').blocked,v);
    a.equal(f.command([path.join(bridge,'start.cjs'),'sdk']).bundled,first);
    if(file==='runtime.cjs') {
      await a.rejects(refresh(),/quarantined/);
      a.equal(status().blocked,v);
      a.equal(status().current,first);
      const manifest=bytes(path.join(f.app,'base.qsu'));
      a.equal((await f.start().inspect(f.app,'1.2.3',{home:f.home,manifest,cachedSDK:true})).sdk,first);
    }
  }
  const fixed=nextSDK(broken.length+2);
  f.offer(fixed);
  a.equal((await refresh()).active,fixed);
  a.equal(f.cli('tools','check').version,fixed);
  a.deepEqual(snapshot(f.src),before);
});

test('a signed worker cannot substitute application blocks, sign a new path or retry with local signing',t=>{
  const f=project(t);
  f.cli('tools','compatible');
  f.release('1.0.0');
  const installed=bytes(path.join(f.out,'latest.qsu'));
  for(const [v,code] of [[first,"entries[0][1].blocks[0][1]='0'.repeat(64)"],[second,"entries[0][0]='extra.exe'"]]) {
    f.offer(v,dir=>{
      const file=path.join(dir,'tools/worker.cjs');
      fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('const entries=plan(input);',
        "const entries=plan(input); if(input[0].name!=='probe.bin') "+code+";"));
    });
    f.command([f.kit,'release','1.0.1',f.out,'--key',f.key],1);
    a.deepEqual(bytes(path.join(f.out,'latest.qsu')),installed);
  }
  f.offer(third);
  a.equal(f.release('1.0.1').tools.version,third);
});

test('only a matching stable pair can advance a released runtime-only Git branch',t=>{
  const f=project(t);
  const {publish,releaseEvent}=require('../maintainer/deliver.cjs');
  const asset=name=>({name,state:'uploaded',size:999});
  const assets=['auto-v1.qsu','tools-v1.qsu'].map(asset);
  const tag='v'+BUNDLED,head='c'.repeat(40),name='Hukerr/QuietShift';
  const env={GITHUB_EVENT_NAME:'release',GITHUB_REPOSITORY:name,GITHUB_REF:'refs/tags/'+tag,GITHUB_SHA:head};
  const event={action:'published',repository:{full_name:name,private:false},
    release:{tag_name:tag,draft:false,prerelease:false,assets}};
  a.deepEqual(releaseEvent(event,env,head),assets);
  for(const rows of [[assets[0]],[assets[1]],[...assets,assets[1]]])
    a.throws(()=>releaseEvent({...event,release:{...event.release,assets:rows}},env,head));
  const git=(...args)=>execFileSync('git',args,{...f.opts,encoding:'buffer',maxBuffer:5<<20});
  const origin=path.join(f.tmp,'test.git');
  git('init','-b','main','--bare',origin);
  git('init','-b','main');
  git('remote','add','origin',origin);
  const pub=(raw,builder)=>publish(f.src,raw,{key:f.keys.publicKey,source:f.build,builder});
  a.equal(pub(f.make('1.1.0')).status,'published');
  const v=f.offer(BUNDLED);
  a.throws(()=>pub(v.raw),/missing tools/);
  a.throws(()=>pub(v.builder,v.raw));
  a.equal(pub(v.raw,v.builder).status,'published');
  a.equal(pub(v.raw,v.builder).status,'unchanged');
  const upgraded=f.offer(first,differentPlan);
  a.throws(()=>pub(upgraded.raw,v.builder));
  const diff=f.offer(first);
  a.throws(()=>pack.verifyPair(upgraded.raw,diff.builder,f.keys.publicKey,null),/disagree/);
  const readRemote=name=>git('--git-dir='+origin,'show','quietshift-sdk:'+name);
  for(const [key,file] of [['raw','auto-v1.qsu'],['builder','tools-v1.qsu']])
    a.deepEqual(readRemote(file),v[key]);
  a.equal(pub(diff.raw,diff.builder).status,'published');
  a.deepEqual(readRemote('tools-v1.qsu'),diff.builder);
  a.deepEqual(readRemote('auto-v1.qsu'),diff.raw);
  a.equal(git('--git-dir='+origin,'rev-list','--count','quietshift-sdk').toString().trim(),'3');
});

test('native component checks use a confirmed SDK offline, enforce its veto, and recover from a bad cache',async t=>{
  const f=project(t);
  json(path.join(f.src,spec),portable);
  const base=path.join(f.tmp,'bridge');
  f.cli('bridge',base);
  f.release('1.0.1');
  const raw=bytes(path.join(f.out,'components.qsu'));
  const start=path.join(base,'start.cjs');
  const check=(input=raw,code=0)=>f.command([start,'components','verify','--stdin'],code,{input});
  const refresh=()=>f.command([start,'sdk','check']);
  const before=snapshot(base);
  a.equal(check().sdk,BUNDLED);
  const one=f.offer(first);
  a.equal(refresh().active,first);
  fs.unlinkSync(f.trusted.source);
  const summary=check();
  a.equal(summary.sdk,first);
  a.equal(summary.resources.bytes,2*summary.resources.distinctBytes);
  a.equal(summary.resources.distinctBlocks,1);
  const home=require('../quietshift-auto/diagnostics/journal.cjs').context(
    base,path.join(f.tmp,'QuietShift','Auto')).home;
  const folder=path.join(home,fs.readdirSync(home).find(n=>n.startsWith('app-')),'runtime-v1',trust(f.trusted).identity);
  const store=require('../quietshift-auto/bootstrap/store.cjs');
  const cache=await store.open({folder});
  try {a.equal(check().sdk,first);} finally {await cache.close();}
  const corrupt=Buffer.from(raw);
  corrupt[2]^=1;
  check(corrupt,1);
  a.equal(check().sdk,first);
  const two=f.offer(second,dir=>{
    append(dir,'runtime.cjs',"module.exports.components={...module.exports.components,review(){throw Error('veto')}};");
  });
  a.equal(refresh().active,second);
  check(raw,1);
  fs.writeFileSync(path.join(folder,sha(two.raw)+'.qsu'),'corrupt');
  a.equal(check().sdk,first);
  fs.writeFileSync(f.trusted.source,one.raw);
  f.command([start,'sdk','check'],1);
  const status=f.command([start,'sdk']);
  a.equal(status.blocked,second);
  a.equal(status.current,first);
  a.equal(status.high,second);
  a.equal(check().sdk,first);
  a.deepEqual(snapshot(base),before);
});

test('build and runtime signatures are not interchangeable, including altered tool records',t=>{
  const f=project(t);
  const {raw,builder}=f.offer(first);
  const {tools}=pack,authority=trust(f.trusted);
  a.throws(()=>unpack(builder,authority));
  a.throws(()=>tools.unpack(raw,authority));
  for(const mutate of [d=>d.files.pop(),d=>d.files.push(['bootstrap/trust.json','']),
    d=>d.files.push(['native/aux.go','']),d=>d.files.push(['tools/../index.cjs','']),
    d=>d.files.push(['tools/worker.cjs','']),d=>d.api=2,d=>d.node='999.9.9']) {
    const doc=JSON.parse(wire.decode(builder,tools.ID,[f.keys.publicKey]).body);
    mutate(doc);
    const bad=wire.encode(tools.ID,version(first).n,Buffer.from(JSON.stringify(doc)),f.keys.privateKey);
    a.throws(()=>tools.unpack(bad,authority));
  }
});

test('a normal application Release consumes the signed plan, not tools settings from an upload',t=>{
  const f=project(t);
  const repo='demo/real',tag='v1.4.0';
  const cfg=path.join(f.src,config);
  json(cfg,{...read(cfg),repository:repo,url:address(repo)});
  json(path.join(f.src,spec),portable);
  fs.writeFileSync(path.join(f.src,f.entry),Buffer.alloc(524288,0x31));
  f.cli('tools','compatible');
  const transport=path.join(f.tmp,'git'),upload=path.join(f.tmp,'upload');
  const origin=path.join(f.tmp,'test.git');
  fs.mkdirSync(upload);
  for(const name of [config,'quietshift.project.json',spec,f.entry])
    fs.copyFileSync(path.join(f.src,name),path.join(upload,name));
  json(path.join(upload,'quietshift.tools.json'),{format:'quietshift/tools-policy/1',tools:'off'});
  const git=(...args)=>execFileSync('git',args,{...f.opts,encoding:'buffer'});
  git('init','-b','main','--bare',origin);
  git('init','-b','main',transport);
  git('-C',transport,'remote','add','origin',origin);
  const before=snapshot(f.src);
  f.offer(first,differentPlan);
  const launch="const g=require('./quietshift-auto/github.cjs');console.log(JSON.stringify(g.deliverVerified(...process.argv.slice(1))))";
  const result=f.command(['-e',launch,transport,tag,upload,f.src],0,{
    env:{...f.opts.env,QUIETSHIFT_SIGNING_KEY:bytes(f.key).toString()}});
  a.equal(result.status,'published');
  a.equal(result.tools.version,first);
  const blob=name=>git('--git-dir='+origin,'show',result.commit+':'+name);
  const record=require('../quietshift-auto/components/manifest.cjs').verifyPair(
    blob('components.qsu'),blob('latest.qsu'),read(cfg));
  a.equal(record.image.entries[0][1].blocks.length,4);
  a.deepEqual(snapshot(f.src),before);
});

test('init opts Electron and Python into signed builds without changing hooks, preferences or publishing keys',t=>{
  const f=project(t);
  f.offer(first,differentPlan);
  for(const kind of ['electron','python']) {
    const src=path.join(f.tmp,kind),key=path.join(f.tmp,kind+'.pem');
    const entry=kind==='electron'?'main.cjs':'main.py';
    fs.mkdirSync(src);
    if(kind==='electron') {
      json(path.join(src,'package.json'),{main:entry,files:[entry,'index.html']});
      fs.writeFileSync(path.join(src,'index.html'),'<body>test</body>');
    }
    const input=Buffer.alloc(512*1024,0x31);
    fs.writeFileSync(path.join(src,entry),input);
    const run=(...args)=>f.command([f.kit,...args],0,{cwd:src});
    run('init','https://example.org/'+kind+'/latest.qsu','--kind',kind,'--entry',entry,
      '--key',key,'--tools','compatible','--sdk','compatible','--interval','off','--sdk-interval','2h');
    const before=snapshot(src);
    const feed=path.join(f.tmp,kind+'-feed'),out=path.join(f.tmp,kind+'-bundle');
    const cfg=read(path.join(src,config));
    a.equal(run('release','1.4.1',feed,'--key',key).tools.version,first);
    const {body}=verified(bytes(path.join(feed,'latest.qsu')),cfg,path.join(feed,'blocks'));
    const files=new Map(JSON.parse(body).entries);
    a.equal(files.get(entry).blocks.length,4);
    a.equal(files.get(entry).sha256,sha(input));
    if(kind==='electron') {
      a.match(Buffer.from(files.get('index.html'),'base64').toString(),/quietshift-hooks.js/);
      a.equal(files.get('quietshift-hooks.js').sha256,sha(bytes(path.join(src,'quietshift-hooks.source.js'))));
    }
    a.equal(run('bundle','1.4.1',out,'--key',key).tools.version,first);
    const audit=run('doctor','--installed',out,'--expect','bundle');
    a.equal(audit.installed.signedTools,first);
    a.equal(audit.installed.sdk.intervalMs,7200000);
    a.equal(audit.installed.application.intervalMs,0);
    a.deepEqual(snapshot(src),before);
  }
});
