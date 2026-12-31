'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const {execFileSync,execFile} = require('node:child_process');
const asyncFile = require('node:util').promisify(execFile);
const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
const lib = path.resolve(__dirname,'../quietshift-auto');
const {serial,releaseTag,readBase} = require(lib);
const {verified,sha} = require(lib+'/common.cjs');
const {parseEvent} = require(lib+'/github.cjs');
const read = p => fs.readFileSync(p,'utf8');
const parse = p => JSON.parse(read(p));
function fixture(t, kind='python') {
  const d = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs 自动 '));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true,maxRetries:5}));
  const root = path.join(d,'client');
  const key = path.join(d,'key.pem');
  const origin = path.join(d,'origin.git');
  const install = path.join(d,'my app');
  const feed = path.join(d,'public');
  fs.mkdirSync(root);
  const dir = path.join(root,'quietshift-auto');
  fs.cpSync(lib,dir,{recursive:true});
  const env = {...process.env, HOME:d, USERPROFILE:d, LOCALAPPDATA:d, QUIETSHIFT_NO_PROMPT:'1', GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:path.join(d,'no-config'),
    GIT_TERMINAL_PROMPT:'0', GIT_ALLOW_PROTOCOL:'file', GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'user@example.org',
    GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'user@example.org'};
  delete env.QUIETSHIFT_SIGNING_KEY;
  const opts = {cwd:root,env,stdio:['ignore','pipe','pipe'],windowsHide:true};
  const cmd = (...args)=>JSON.parse(execFileSync(process.execPath,['quietshift-auto',...args],opts));
  const git = (...args)=>execFileSync('git',args,opts).toString().trim();
  const entry = kind==='python'?'main.py':kind==='electron'?'index.cjs':'main.exe';
  const p = path.join(root,entry);
  fs.writeFileSync(p,'# example program, release 1\n');
  if (kind==='electron') {
    fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({main:entry,files:[entry,'index.html']}));
    fs.writeFileSync(path.join(root,'index.html'),'<body>Demo</body>');
  }
  const setup = (destination='quite/app',k=key)=>cmd('init',destination,'--key',k,...(kind==='electron'?[]:['--kind',kind,'--entry',entry]));
  const config = ()=>parse(path.join(root,'quietshift.auto.json'));
  const release = tag => cmd('release',tag,feed,'--key',key);
  const bundle = tag => cmd('bundle',tag,install,'--key',key);
  function repo(){
    setup();
    git('init','--bare',origin);
    git('init','--initial-branch=main');git('add','--all');git('commit','-m','Initial source');
    git('remote','add','origin',origin);
  }
  function publish(tag, patch={},override={}) {
    const file = path.join(d,tag+'.json');
    fs.writeFileSync(file, JSON.stringify({action:'published',repository:{full_name:'quite/app',private:false},
      release:{tag_name:tag,prerelease:false,draft:false,...patch}}));
    return asyncFile(process.execPath,['quietshift-auto','github'],{...opts,env:{...env,
      GITHUB_EVENT_NAME:'release',GITHUB_REPOSITORY:'quite/app',GITHUB_EVENT_PATH:file,
      GITHUB_REF:'refs/tags/'+tag,GITHUB_SHA:git('rev-parse','HEAD'),
      QUIETSHIFT_SIGNING_KEY:read(key),...override}}).then(r=>JSON.parse(r.stdout));
  }
  const head = 'refs/heads/quietshift-updates';
  function verifyRemote(version) {
    const cat = name=>execFileSync('git',['--git-dir='+origin,'show',head+':'+name],opts);
    const raw=cat('latest.qsu');
    const record=verified(raw,config());
    a.equal(record.version,serial(version));
    const image=JSON.parse(record.body);
    for(const [name,file] of image.entries) {
      if(name===image.page)continue;
      const chunks=file.blocks.map(([n,h])=>{
        const block=cat('blocks/'+h+'.qsb');
        a.equal(sha(block),h);a.equal(block.length,n);
        return block;
      });
      a.equal(sha(Buffer.concat(chunks)),file.sha256);
    }
    return record;
  }
  return {d,root,dir,key,p,feed,origin,install,git,cmd,setup,config,bundle,release,repo,publish,verifyRemote,head};
}

test('canonical tags order by numeric SemVer and forbid prerelease labels',()=>{
  const tags = ['0.0.0','0.0.1','0.2.0','0.10.0','1.0.0','1.999999.999999','2.0.0','2026.12.28'];
  let last = 0;
  for (const tag of tags) {
    a(serial(tag)>last);
    last = serial(tag);
    a.equal(releaseTag(last),'v'+tag);
    a.equal(serial('v'+tag),last);
  }
  for(const tag of ['vv1.0.0','v01.2.3','1.2.3-beta','1.2.3; echo','1.2','1.1000000.0','9999.0.0','1.0.A']) {
    a.throws(()=>serial(tag));
  }
});

for (const kind of ['electron','tauri','python']) test(kind+' image, offline base and signed block feed',t=>{
  const f = fixture(t,kind);
  const url='https://example.org/my-app/latest.qsu';
  a.equal(f.setup(url).url,url);
  a(!fs.existsSync(path.join(f.root,'.github')));
  const start=f.bundle('v1.0.0');
  const {baseFile,tag}=readBase(f.install);
  a.equal(tag,'v1.0.0');
  const check = ()=>verified(fs.readFileSync(path.join(f.feed,'latest.qsu')),f.config(),path.join(f.feed,'blocks'));
  a.equal(f.release('v1.0.0').sha256,start.sha256);
  a.equal(check().tag,tag);
  a.equal(f.release('1.0.0').status,'unchanged');
  fs.appendFileSync(f.p,'# second\n');
  a.throws(()=>f.release('v1.0.0'),/标签/);
  a.equal(check().hash,start.sha256);
  const next=f.release('v1.1.0');
  a.equal(f.release('v1.0.9').status,'older');
  a.equal(check().hash,next.sha256);
  a.notEqual(check().hash,start.sha256);
  fs.appendFileSync(baseFile,'corrupted');
  a.throws(()=>readBase(f.install),/校验/);
  const alt=path.join(f.d,'bad.pem');
  fs.writeFileSync(alt,'not a key');
  a.throws(()=>f.cmd('release','v1.2.0',f.feed,'--key',alt));
  a.equal(check().hash,next.sha256);
  fs.copyFileSync(f.key,f.p);
  a.throws(()=>f.release('v2.0.0'),kind==='electron' ? /Electron 文件清单/ : /private key/i);
  a.equal(check().hash,next.sha256);
  for(const dir of [f.install,f.feed,f.root]) {
    const files=fs.readdirSync(dir,{recursive:true}).filter(n=>fs.statSync(path.join(dir,n)).isFile());
    for(const name of files)if(path.join(dir,name)!==f.p) a(!fs.readFileSync(path.join(dir,name)).includes(read(f.key).trim()));
  }
});

test('setup never overwrites existing workflow, config or private files',t=>{
  const f=fixture(t);
  const file=path.join(f.root,'.github/workflows/quietshift.yml');
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'other');
  a.throws(()=>f.setup());
  a.equal(read(file),'other');
  fs.unlinkSync(file);
  a.throws(()=>f.setup('quite/app',path.join(f.root,'demo.key')));
  a.throws(()=>f.setup('https://server.invalid/not-an-update'));
  a.throws(()=>f.setup('http://server.invalid/latest.qsu'));
  a.throws(()=>f.setup('owner/../other'));
  const config=f.setup();
  const privateBytes=read(f.key);
  a(!JSON.stringify(config).includes(privateBytes.split('\n')[1]));
  a.throws(()=>f.setup());
  a.equal(read(f.key),privateBytes);
  const script=read(file);
  a.match(script,/types: \[published\]/);
  a.match(script,/github.event.release.prerelease == false/);
  a.match(script,/run: node quietshift-auto github/);
  a.match(script,/actions\/checkout@[a-f0-9]{40}/);
  a.match(script,/actions\/setup-node@[a-f0-9]{40}/);
  a(!script.includes('__RUNNER__'));
  a.equal(config.url,'https://raw.githubusercontent.com/quite/app/quietshift-updates/latest.qsu');
});

test('a plain init discovers GitHub from local origin, keeps paths and credentials private',t=>{
  for (const origin of ['git@github.com:my-org/Desk.git','https://github.com/my-org/Desk/',
    'ssh://git@github.com/my-org/Desk.git']) {
    const f=fixture(t,'electron');
    f.git('init','--initial-branch=main');
    f.git('remote','add','origin',origin);
    const info=f.cmd('init');
    a.equal(info.id,'app.my-org.desk');
    a.equal(info.url,'https://raw.githubusercontent.com/my-org/Desk/quietshift-updates/latest.qsu');
    a.equal(f.config().repository,'my-org/Desk');
    a.equal(info.keyFile,path.join(f.d,'.quietshift/auto-signing/app.my-org.desk.pem'));
    a(fs.existsSync(info.keyFile));
    a.equal(f.cmd('bundle','v1.0.0',f.install).tag,'v1.0.0');
    a.equal(readBase(f.install).config.id,info.id);
  }
  const f=fixture(t,'electron');
  f.git('init','--initial-branch=main');
  f.git('remote','add','origin','https://do-not-copy@github.com/owner/repo.git');
  a.throws(()=>f.cmd('init'),e=>!String(e).includes('do-not-copy') && /owner\/repo/.test(e.message));
  a(!fs.existsSync(path.join(f.root,'quietshift.auto.json')));
});

test('published event -> isolated Git origin -> Ed25519 feed, stale, concurrent and duplicate runs',async t=>{
  const f=fixture(t);
  f.repo();
  a.equal((await f.publish('v2.0.0-beta',{prerelease:true})).status,'skipped');
  a.equal((await f.publish('v2.0.0',{draft:true})).status,'skipped');
  a.equal(f.git('ls-remote','origin'),'');
  const first=await f.publish('v1.0.1');
  a.equal(first.sha256,f.verifyRemote('1.0.1').hash);
  a.equal((await f.publish('1.0.1')).status,'unchanged');
  a.equal((await f.publish('v0.9.9')).status,'older');
  fs.appendFileSync(f.p,'# new content\n');f.git('commit','-am','second');
  await a.rejects(f.publish('1.0.1'),/标签/);
  const both=await Promise.all([f.publish('v1.0.2'),f.publish('v1.0.3')]);
  a.equal(both[1].status,'published');
  f.verifyRemote('v1.0.3');
  a.equal(f.git('status','--porcelain'),'');
  a.equal(f.git('branch','--show-current'),'main');
  a.equal(f.git('ls-remote','--heads','origin').split('\n').length,1);
  const tree=f.git('--git-dir='+f.origin,'ls-tree','-r','--name-only',f.head).split('\n');
  a(tree.length>=3 && tree.every(n=>/^(?:latest\.qsu|blocks\/[a-f0-9]{64}\.qsb)$/.test(n)));
  a.throws(()=>parseEvent({action:'edited'},'quite/app'));
  await a.rejects(f.publish('1.1.0',{},{GITHUB_SHA:'0'.repeat(40)}));
  await a.rejects(f.publish('1.1.0',{},{GITHUB_REPOSITORY:'other/repo'}));
  await a.rejects(f.publish('1.1.0',{},{QUIETSHIFT_SIGNING_KEY:''}));
  f.verifyRemote('v1.0.3');
});

test('pre-existing unrelated branch stays intact',async t=>{
  const f=fixture(t);f.repo();
  f.git('push','origin','HEAD:'+f.head);
  const old=f.git('ls-remote','origin');
  await a.rejects(f.publish('1.0.0'),/无关/);
  a.equal(f.git('ls-remote','origin'),old);
});

test('GitHub Release can advance a complete native set without moving the legacy host',async t=>{
  const f=fixture(t,'tauri');
  f.repo();
  a.equal((await f.publish('v0.2.10')).status,'published');
  const blob=file=>execFileSync('git',['--git-dir='+f.origin,'show',f.head+':'+file]);
  const old=blob('latest.qsu');
  const {decode}=require(lib+'/components/manifest.cjs');
  fs.writeFileSync(path.join(f.root,'quietshift.components.json'),JSON.stringify({
    format:'quietshift/components/1',components:[
      {id:'desktop',role:'app',version:'release',files:['main.exe'],requires:{worker:'v0.2.12'}},
      {id:'worker',role:'admin',scope:'machine',version:'v0.2.12',files:['worker.exe']}
    ]
  }));
  fs.writeFileSync(path.join(f.root,'worker.exe'),'signed new helper');
  f.git('add','.'); f.git('commit','-m','Add component feed');
  a.equal((await f.publish('v0.2.14')).status,'published');
  a.equal((await f.publish('v0.2.14')).status,'unchanged');
  a.deepEqual(blob('latest.qsu'),old);
  const record=decode(blob('components.qsu'),f.config());
  a.equal(record.tag,'v0.2.14');
  a.equal(record.system.files[0].name,'worker.exe');
  for(const [,spec] of record.image.entries) for(const [size,digest] of spec.blocks) {
    const bytes=blob('blocks/'+digest+'.qsb');
    a.equal(bytes.length,size);
    a.equal(sha(bytes),digest);
  }
});

test('one verified release gives the old client one standalone host, then only advances complete sets',async t=>{
  const f=fixture(t,'tauri');
  f.repo();
  await f.publish('v0.2.10');
  const {deliverVerified}=require(lib+'/github.cjs');
  const payload=path.join(f.d,'verified');
  fs.mkdirSync(payload);
  const spec='quietshift.components.json';
  const config={format:'quietshift/components/1',legacyBridge:{tag:'v0.2.15',file:'bridge.exe'},components:[
    {id:'app',role:'app',version:'release',files:['main.exe'],requires:{worker:'v0.2.12'}},
    {id:'worker',role:'admin',scope:'machine',version:'v0.2.12',files:['worker.exe']},
    {id:'setup',role:'migration',version:'release',files:['setup.exe']}
  ]};
  fs.writeFileSync(path.join(f.root,spec),JSON.stringify(config));
  // Match a workstation that keeps its source tree, signed artifacts
  // and temporary Git transport in three independent directories.
  const transport=path.join(f.d,'transport');
  f.git('init','-q',transport);
  f.git('-C',transport,'remote','add','origin',f.origin);
  const run=tag=>deliverVerified(transport,tag,payload,f.root);
  const head=()=>f.git('ls-remote','origin',f.head);
  const before=head();
  for(const file of ['quietshift.auto.json','quietshift.project.json']) {
    fs.copyFileSync(path.join(f.root,file),path.join(payload,file));
  }
  const original=process.env.QUIETSHIFT_SIGNING_KEY;
  process.env.QUIETSHIFT_SIGNING_KEY=read(f.key);
  t.after(()=>{if(original===undefined)delete process.env.QUIETSHIFT_SIGNING_KEY;else process.env.QUIETSHIFT_SIGNING_KEY=original;});
  const write=(name,value)=>fs.writeFileSync(path.join(payload,name),value);
  write('main.exe','modern only');
  write('worker.exe','worker');
  write('setup.exe','signed setup');
  a.throws(()=>run('v0.2.15'));
  write(spec,JSON.stringify(config));
  write('quietshift.auto.json',JSON.stringify({...f.config(),id:'wrong.project'}));
  a.throws(()=>run('v0.2.15'));
  write('quietshift.auto.json',JSON.stringify(f.config()));
  a.throws(()=>run('v0.2.15'));
  a.equal(head(),before);
  write('bridge.exe','standalone legacy');
  const local=()=>require(lib).release(payload,'v0.2.15',f.feed,f.key);
  const first=await local();
  const published=run('v0.2.15');
  a.equal(published.status,'published');
  a.equal(published.legacySha256,first.legacySha256);
  a.equal(published.sha256,first.sha256);
  a.deepEqual(fs.readdirSync(transport),['.git']);
  a.throws(()=>deliverVerified(transport,'v0.2.15',payload));
  const old=f.verifyRemote('v0.2.15');
  a.equal(old.hash,published.legacySha256);
  const image=JSON.parse(old.body);
  a.equal(image.entry,'main.exe');
  a.equal(image.entries.length,1);
  a.equal(image.entries[0][1].sha256,sha('standalone legacy'));
  const blob=name=>execFileSync('git',['--git-dir='+f.origin,'show',f.head+':'+name]);
  for(const name of ['latest.qsu','components.qsu']) a.deepEqual(blob(name),fs.readFileSync(path.join(f.feed,name)));
  a.equal(verified(blob('latest.qsu'),f.config(),path.join(f.feed,'blocks')).tag,'v0.2.15');
  const {decode}=require(lib+'/components/manifest.cjs');
  a.equal(decode(blob('components.qsu'),f.config()).image.entries[0][1].sha256,sha('modern only'));
  const accepted=head();
  a.equal(run('v0.2.15').status,'unchanged');
  write('bridge.exe','changed');
  a.throws(()=>run('v0.2.15'));
  await a.rejects(local());
  a.equal(head(),accepted);
  fs.unlinkSync(path.join(payload,'bridge.exe'));
  a.equal(run('v0.2.16').status,'published');
  a.equal(decode(blob('components.qsu'),f.config()).tag,'v0.2.16');
  a.equal(f.verifyRemote('v0.2.15').hash,old.hash);
  const kept=head();
  fs.unlinkSync(path.join(f.root,spec));
  fs.unlinkSync(path.join(payload,spec));
  a.throws(()=>run('v0.2.17'),/quietshift.components/);
  a.equal(head(),kept);
});

const portableSpec=()=>({
  format:'quietshift/components/1',portable:{legacy:true,sameImage:['worker','standby']},components:[
    {id:'main',role:'app',files:['main.exe'],version:'release',requires:{worker:'v1.5.2'}},
    {id:'worker',role:'admin',scope:'machine',version:'release',files:['protected/worker.exe']},
    {id:'standby',role:'service',scope:'machine',version:'release',files:['protected/standby.exe']}
  ]
});
test('portable Release publishes the same image for both generations in one atomic Git update',async t=>{
  const f=fixture(t,'tauri');f.repo();
  await f.publish('v1.5.1');
  const write=v=>fs.writeFileSync(path.join(f.root,'quietshift.components.json'),JSON.stringify(v));
  write(portableSpec());
  fs.writeFileSync(f.p,require('node:crypto').randomBytes(1234567));
  f.git('add','.');f.git('commit','-m','portable');
  const head=()=>f.git('--git-dir='+f.origin,'rev-parse',f.head);
  const first=head();
  const hook=path.join(f.origin,'hooks','pre-receive');
  fs.writeFileSync(hook,'#!/bin/sh\nexit 1\n',{mode:0o755});
  await a.rejects(f.publish('v1.5.2'),/Git push/);
  a.equal(head(),first);
  f.verifyRemote('v1.5.1');
  fs.unlinkSync(hook);
  const r=await f.publish('v1.5.2');
  a.equal(r.status,'published');
  const current=head();
  a.equal(f.git('--git-dir='+f.origin,'rev-parse',f.head+'^'),first);
  const blob=name=>execFileSync('git',['--git-dir='+f.origin,'show',f.head+':'+name]);
  const record=require(lib+'/components/manifest.cjs').decode(blob('components.qsu'),f.config());
  const single=f.verifyRemote('v1.5.2');
  const image=JSON.parse(single.body);
  a.equal(r.legacySha256,single.hash);
  a.equal(image.entries.length,1);
  a.equal(record.hash,r.sha256);
  a.equal(record.version,single.version);
  a.equal(record.system.files.length,2);
  for(const [,spec] of record.image.entries) a.deepEqual(spec,image.entries[0][1]);
  a.equal(record.image.entries[0][1].sha256,sha(fs.readFileSync(f.p)));
  const names=f.git('--git-dir='+f.origin,'ls-tree','-r','--name-only',f.head).split('\n');
  a.equal(names.length,new Set(image.entries[0][1].blocks.map(b=>b[1])).size+3);
  a.equal((await f.publish('v1.5.2')).status,'unchanged');
  await a.rejects(f.publish('v1.5.1'),/worker/);
  fs.appendFileSync(f.p,'changed');
  await a.rejects(f.publish('v1.5.2'));
  fs.mkdirSync(path.join(f.root,'protected'));fs.writeFileSync(path.join(f.root,'protected/worker.exe'),'wrong');
  await a.rejects(f.publish('v1.5.3'));
  a.equal(head(),current);
  fs.unlinkSync(path.join(f.root,'protected/worker.exe'));
  a.equal((await f.publish('v1.5.3')).status,'published');
  f.verifyRemote('v1.5.3');
  a.equal((await f.publish('v1.5.2')).status,'older');
  const now=head();
  for(const patch of [{legacy:false},{sameImage:['worker','worker']},{sameImage:['main']},{sameImage:['unknown']}]) {
    const spec=portableSpec();Object.assign(spec.portable,patch);write(spec);
    await a.rejects(f.publish('v1.5.4'));
  }
  a.equal(head(),now);
});

test('local portable failure restores both pointers and a killed publisher can finish safely',async t=>{
  const f=fixture(t,'tauri');f.setup();
  fs.writeFileSync(path.join(f.root,'quietshift.components.json'),JSON.stringify(portableSpec()));
  const api=require(lib+'/publish.cjs');
  const run=()=>api.release(f.root,'v1.5.3',f.feed,f.key);
  f.release('v1.5.2');
  const pair=()=>['components.qsu','latest.qsu'].map(n=>fs.readFileSync(path.join(f.feed,n)));
  const before=pair();
  const wire=require(lib+'/common.cjs').wire,commit=wire.commit;
  let failed=false;
  wire.commit=async(file,bytes)=>{
    if(path.basename(file)==='latest.qsu' && !failed) {failed=true; throw Error('disk full');}
    return commit(file,bytes);
  };
  try {await a.rejects(run(),/disk full/);} finally {wire.commit=commit;}
  a(failed);a.deepEqual(pair(),before);
  const js="const api=require('./quietshift-auto/publish.cjs'),w=require('./quietshift-auto/common.cjs').wire,c=w.commit;"+
    "w.commit=async(f,b)=>{await c(f,b);if(f.endsWith('components.qsu'))process.exit(76)};"+
    "api.release(process.cwd(),'v1.5.3',process.argv[1],process.argv[2])";
  const child=require('node:child_process').spawnSync(process.execPath,['-e',js,f.feed,f.key],{cwd:f.root,windowsHide:true});
  a.equal(child.status,76,String(child.stderr));
  a(!fs.existsSync(path.join(f.feed,'latest.qsu')));
  await run();
  a.equal((await run()).status,'unchanged');
  const [groups,old]=pair(),apiGroup=require(lib+'/components/manifest.cjs');
  a.equal(apiGroup.verifyPair(groups,old,f.config()).tag,'v1.5.3');
  a.throws(()=>apiGroup.verifyPair(groups,before[1],f.config()));
  old[0]^=1;a.throws(()=>apiGroup.verifyPair(groups,old,f.config()));
});
