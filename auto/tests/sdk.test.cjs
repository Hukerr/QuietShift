'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const crypto=require('node:crypto');
const {testProject,read}=require('./sdk-fixture.cjs');
const {unpack,trust,policy,version,ID,BUNDLED}=require('../quietshift-auto/bootstrap/format.cjs');
const {verify,advance}=require('../maintainer/pack.cjs');
const store=require('../quietshift-auto/bootstrap/store.cjs');
const {wire}=require('../quietshift-auto/common.cjs');
const {switchboard}=require('../quietshift-auto/bootstrap/switch.cjs');

// Keep fixtures newer than the installed launcher when the next release runs CI.
const base=version(BUNDLED);
const series=(offset,patch=0)=>[base.major,base.minor+offset,patch].join('.');
const [firstSDK,secondSDK,thirdSDK]=[1,2,3].map(n=>series(0,base.patch+n));

function opts(f) {
  const authority=trust(f.trusted,read(f.config).publicKey);
  return {authority,folder:path.join(f.home,'runtime-v1',authority.identity),rule:policy('compatible')};
}
function env(f) {
  return {...process.env,HOME:f.tmp,USERPROFILE:f.tmp,LOCALAPPDATA:f.tmp,QUIETSHIFT_NO_PROMPT:'1'};
}

test('pinned ABI, numeric SDK ordering, exact pin, compatible, off and patch',()=>{
  let last=0;
  for(const v of ['1.0.0-rc.4','1.0.0-rc.14','1.0.0','1.0.1','1.0.10','1.1.0','1.10.0','2.0.0']) {
    const n=version(v).n;
    a(n>last);last=n;
  }
  const comp=policy('compatible'),patch=policy('patch'),pin=policy(secondSDK);
  a(!policy().enabled && !policy('off').accepts('1.0.1'));
  a(comp.accepts(series(1)) && !comp.accepts('2.0.0') && !comp.accepts('1.3.0-rc.2'));
  a(patch.accepts(firstSDK) && !patch.accepts(series(1)));
  a(pin.accepts(secondSDK) && !pin.accepts(thirdSDK) && !pin.accepts(firstSDK));
  for(const v of ['^1','*','old','1.00.0','2.1.0','1.0.0-rc.3','1.0.1\n',false,null]) a.throws(()=>policy(v));
});

test('SDK consent survives installation and cannot share a signing key with the application',t=>{
  const f=testProject(t);
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[require.resolve('../quietshift-auto'),'sdk',...args],
    {cwd:f.src,env:env(f),stdio:'pipe'}));
  a.equal(cli('status').policy,'compatible');
  a.equal(cli('patch').policy,'patch');
  a.throws(()=>cli('2.0.1'));
  a.equal(cli('off').enabled,false);
  a.equal(cli(secondSDK).policy,secondSDK);
  a.equal(read(f.config).sdk,'compatible');
  a(!fs.existsSync(path.join(f.app,'publish.cjs')));
  a.throws(()=>trust(f.trusted,f.trusted.publicKey),/independent/);
  for(const source of ['http://feed','https://a:pass@host/test','//server/path','../x','https://test/a?key=b'])
    a.throws(()=>trust({...f.trusted,source}));
  a.equal(f.start().sdkStatus(f.app,{home:f.home}).current,null);
  a(!fs.existsSync(f.home));
});

test('only a signed runtime for this ABI and Node, with an unambiguous source tree, can be loaded',t=>{
  const f=testProject(t),sig=opts(f).authority;
  const raw=f.make('1.0.1'),image=verify(raw,sig.key,f.build);
  a.equal(image.version,'1.0.1');
  a(!image.files.has('start.cjs') && !image.files.has('bootstrap/trust.json'));
  const damaged=Buffer.from(raw);damaged[damaged.length-1]^=1;
  const body=wire.decode(raw,ID,[sig.key]).body;
  const number=image.n;
  for(const bad of [damaged,fs.readFileSync(path.join(f.app,'base.qsu')),
    wire.encode('test.sdk',number,body,f.keys.privateKey),
    wire.encode(ID,number+1,body,f.keys.privateKey),
    wire.encode(ID,number,body,crypto.createPrivateKey(fs.readFileSync(f.key)))])
    a.throws(()=>unpack(bad,sig));
  for(const edit of [d=>d.node='99.0.0',d=>d.api=2,d=>d.version='2.0.0',
    d=>d.files.push(d.files[1]),d=>d.files[2][1]+='!',d=>d.files=[],d=>d.files.push(['sdk/b.js/c.cjs',''],['sdk/b.js','']),
    ...['start.cjs','bootstrap/trust.json','sdk/../editor.cjs','sdk\\ghost.cjs','sdk/CON.cjs','sdk/node_modules/pkg/index.js',
      'sdk/a//b.py','sdk/D.py','sdk/t.exe','sdk/a.cjs:stream.js','sdk/\0.py','sdk/b./foo.py'].map(n=>d=>d.files.push([n,'']))])
    a.throws(()=>unpack(f.changed(raw,edit),sig));
  a.equal(advance(image,image),'unchanged');
  a.throws(()=>advance(image,unpack(f.make('1.0.0'),sig)));
  a.throws(()=>advance(image,unpack(f.make('1.0.1','// changed'),sig)));
});

test('a killed trial cannot replace the last healthy copy or revive on the next cold start',async t=>{
  const f=testProject(t),cfg=opts(f);
  const current=await store.open(cfg);
  try {
    await a.rejects(store.open(cfg),/already in use/);
    await current.stage(f.make(firstSDK));
    await current.begin(current.info().pending);
    await current.accept();
    await current.stage(f.make(secondSDK));
  } finally {await current.close();}
  const result=spawnSync(process.execPath,['-e',
    "const s=require(process.argv[1]),c=JSON.parse(process.argv[2]);s.open({folder:c.folder,rule:{accepts:()=>true}}).then(async x=>{await x.begin(x.info().pending);process.exit(61)})",
    require.resolve('../quietshift-auto/bootstrap/store.cjs'),JSON.stringify({folder:cfg.folder})],
    {windowsHide:true,env:env(f)});
  a.equal(result.status,61);
  const next=await store.open(cfg);
  try {
    const state=next.info();
    a.equal(state.current.version,firstSDK);a.equal(state.blocked.version,secondSDK);
    a.equal(state.pending,null);
    a.equal((await next.stage(f.make(secondSDK))).type,'quarantined');
    a.equal((await next.stage(f.make(firstSDK))).type,'older');
    await a.rejects(next.stage(f.make(secondSDK,'// changed')),/different bytes/);
    await next.stage(f.make(thirdSDK));
    await next.begin(next.info().pending);
    await next.accept();
    a.equal(next.info().previous.version,firstSDK);
  } finally {await next.close();}
});

test('handover waits for application checks, pending releases and observation, with one owner at shutdown',async()=>{
  let closes=0,finished=0,phase='idle',pending=false,resolve;
  const results=[];
  const target={close:async()=>closes++,status:()=>({phase,updater:{}})};
  const runtime=version=>({channel:async(p,open)=>{
    const view=await open({});
    return {status:()=>({queuedVersion:pending?32:null}),close:()=>view.close(),
      check:async()=>{results.push(version);if(version===1)await new Promise(done=>resolve=done);}};
  }});
  const board=switchboard(runtime(1),async()=>finished++);
  const session=await board.open({intervalMs:0,onError:()=>{}},async()=>target);
  const first=session.check();
  await delay(5);a(!board.idle());a(!board.swap(runtime(2),async()=>{}));resolve();await first;
  pending=true;a(!board.idle());pending=false;
  phase='observing';a(!board.idle());phase='idle';
  await a.rejects(board.swap(runtime(2),async()=>{throw Error('disk full');}),/disk full/);
  a(board.idle());
  const active=board.swap(runtime(3),async()=>delay(10));
  const next=session.check();
  a(await active);await next;
  a.deepEqual(results,[1,3]);a.equal(closes,0);
  await Promise.all([session.close(),session.close()]);a.equal(closes,1);a.equal(finished,1);
});

test('native API swaps only the SDK, rejects a bad probe, preserves the high-water mark and boots offline',async t=>{
  const f=testProject(t);
  const events=[];
  const manifest=fs.readFileSync(path.join(f.app,'base.qsu'));
  const current=()=>f.start().inspect(f.app,'1.2.3',{home:f.home,manifest,onSDK:e=>events.push(e.type)});
  const revision=v=>"module.exports.inspect=async(...args)=>({...await inspect(...args),proof:'"+v+"'})";
  const snapshot=()=>f.start().sdkStatus(f.app,{home:f.home});
  f.publish(firstSDK,revision('one'));
  const first=await current();
  a.equal(first.proof,'one');a.equal(first.sdk,firstSDK);
  f.publish(secondSDK,'module.exports.health=()=>false');
  a.deepEqual(await current(),first);
  a(events.includes('rollback'));
  a.equal(snapshot().blocked,secondSDK);
  f.publish(thirdSDK,revision('three'));
  a.equal((await current()).proof,'three');
  a.equal(snapshot().previous,firstSDK);
  const cfg=opts(f);
  const state=read(path.join(cfg.folder,'state.json'));
  fs.rmSync(f.trusted.source);
  a.equal((await current()).sdk,thirdSDK);
  fs.writeFileSync(path.join(cfg.folder,state.current.hash+'.qsu'),'corrupt');
  a.equal((await current()).sdk,firstSDK);
  a.equal(snapshot().blocked,thirdSDK);
  a.equal(snapshot().high,thirdSDK);
  a.equal(read(f.config).sdk,'compatible');
  a.equal(read(path.join(f.app,'package.json')).version,BUNDLED);
});

test('stable GitHub releases only promote a matching signed artifact; history never moves backwards',t=>{
  const f=testProject(t);
  const {publish,releaseEvent}=require('../maintainer/deliver.cjs');
  const name='Hukerr/QuietShift',tag='v1.0.1',head='c'.repeat(40);
  const asset={name:'auto-v1.qsu',state:'uploaded',size:20000};
  const env={GITHUB_EVENT_NAME:'release',GITHUB_REPOSITORY:name,GITHUB_SHA:head,GITHUB_REF:'refs/tags/'+tag};
  const event={action:'published',repository:{full_name:name,private:false},
    release:{tag_name:tag,prerelease:false,draft:false,assets:[asset]}};
  a.deepEqual(releaseEvent(event,env,head,'1.0.1'),asset);
  for(const patch of [{tag_name:'v1.2.3'},{draft:true},{prerelease:true},{assets:[]},
    {assets:[asset,asset]},{assets:[{...asset,size:2**24}]}])
    a.throws(()=>releaseEvent({...event,release:{...event.release,...patch}},env,head,'1.0.1'));
  a.throws(()=>releaseEvent(event,{...env,GITHUB_SHA:'b'.repeat(40)},head,'1.0.1'));
  a.throws(()=>releaseEvent(event,env,head,'1.0.1-rc.2'));
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,stdio:'pipe',env:envForGit});
  const envForGit={...process.env,GIT_CONFIG_GLOBAL:path.join(f.tmp,'none'),GIT_CONFIG_NOSYSTEM:'1'};
  const remote=path.join(f.tmp,'public.git');
  git(f.tmp,'init','-b','main','--bare',remote);
  git(f.src,'init','-b','main');
  git(f.src,'remote','add','origin',remote);
  const opts={source:f.build,key:f.keys.publicKey};
  const promote=(raw,more)=>publish(f.src,raw,{...opts,...more});
  const show=()=>git(remote,'show','quietshift-sdk:auto-v1.qsu');
  const one=f.make('1.0.1');
  a.equal(promote(one,{initial:true}).status,'published');
  a.deepEqual(show(),one);
  a.equal(promote(one).status,'unchanged');
  a.throws(()=>promote(f.make('1.0.0')),/newer/);
  a.throws(()=>promote(f.make('1.0.1','// relabel')),/conflicting/);
  const two=f.make('1.0.2');
  a.throws(()=>promote(one),/mismatch/);
  const altered=Buffer.from(two);altered[12]^=4;
  a.throws(()=>promote(altered),/signature/i);
  a.deepEqual(show(),one);
  a.equal(promote(two).status,'published');
  a.deepEqual(show(),two);
  a.equal(git(remote,'rev-list','--count','quietshift-sdk').toString().trim(),'2');
  a.equal(git(remote,'ls-tree','--name-only','quietshift-sdk').toString().trim(),'auto-v1.qsu');
  a(!fs.existsSync(path.join(f.src,asset.name)));
});

test('a standalone native bridge accepts a signed application over stdin and checks for SDK updates without it',t=>{
  const f=testProject(t);
  const bridge=path.join(f.tmp,'独立 服务');
  const run=(cwd,cmd,args,input)=>JSON.parse(execFileSync(process.execPath,[cmd,...args],
    {cwd,env:env(f),input,stdio:'pipe',timeout:20000}));
  const make=()=>run(f.src,require.resolve('../quietshift-auto'),['bridge',bridge,'--sdk','compatible']);
  a.equal(make().policy,'compatible');
  a.throws(make);
  a(!fs.existsSync(path.join(bridge,'base.qsu')));
  a(!fs.existsSync(path.join(bridge,'publish.cjs')));
  fs.writeFileSync(path.join(bridge,'bootstrap/trust.json'),JSON.stringify(f.trusted));
  const call=(args,bytes)=>run(f.tmp,path.join(bridge,'start.cjs'),args,bytes);
  const inspect=raw=>call(['native','v1.2.2','--stdin'],raw);
  const app=fs.readFileSync(path.join(f.app,'base.qsu'));
  f.publish(firstSDK);
  a.equal(call(['sdk','check']).active,firstSDK);
  a.equal(call(['sdk']).current,firstSDK);
  const ok=inspect(app);
  a.equal(ok.sdk,firstSDK);a.equal(ok.tag,'v1.2.3');a.equal(ok.status,'available');
  a.equal(ok.digest,crypto.hash('sha256',app));
  const bad=Buffer.from(app);bad[10]^=2;
  a.throws(()=>inspect(bad));
  a.equal(call(['sdk']).blocked,null);
  f.publish(secondSDK,'module.exports.inspect=async()=>({version:1})');
  a.equal(inspect(app).sdk,firstSDK);
  a.equal(call(['sdk']).blocked,secondSDK);
  f.publish(thirdSDK);
  a.equal(inspect(app).sdk,thirdSDK);
  a.equal(call(['sdk']).previous,firstSDK);
});

test('policy is enforced during download, offline startup and after switching to off',async t=>{
  const f=testProject(t);
  const start=f.start();
  const manifest=fs.readFileSync(path.join(f.app,'base.qsu'));
  const call=sdk=>start.inspect(f.app,'1.2.3',{home:f.home,manifest,sdk});
  f.publish(firstSDK);
  a.equal((await call('patch')).sdk,firstSDK);
  f.publish(series(1));
  a.equal((await call('patch')).sdk,firstSDK);
  a.equal((await call(secondSDK)).sdk,BUNDLED);
  f.publish(secondSDK);
  a.equal((await call(secondSDK)).sdk,secondSDK);
  f.publish(thirdSDK);
  a.equal((await call(secondSDK)).sdk,secondSDK);
  a.equal((await call('off')).sdk,BUNDLED);
  fs.rmSync(f.trusted.source);
  a.equal((await call('compatible')).sdk,secondSDK);
  a.equal(start.sdkStatus(f.app,{home:f.home}).high,secondSDK);
  const ctx={home:path.join(f.tmp,'never-written'),sdk:'off',onDiagnostic:()=>a.fail('disabled')};
  a.equal((await start.refreshSDK(f.app,ctx)).enabled,false);
  a(!fs.existsSync(ctx.home));
});

test('a seed can be revalidated without running it; two installations never share a pending release',async t=>{
  const f=testProject(t);
  const cfg=opts(f);
  const cache=await store.open(cfg);
  try {
    const raw=f.make(BUNDLED,"throw Error('the seed must never run')");
    a.equal((await cache.stage(raw)).type,'unchanged');
    a.deepEqual(cache.read(cache.info().high).raw,raw);
    a.equal(cache.info().pending,null);
    await cache.stage(f.make(firstSDK));
    a.equal((await cache.stage(raw)).type,'unchanged');
    a.equal(cache.info().high.version,firstSDK);
    a.equal(cache.info().pending.version,firstSDK);
    a.equal(f.start().sdkStatus(f.app,{home:path.join(f.tmp,'different')}).high,null);
  } finally {await cache.close();}
});

test('the SDK loader cannot turn a bad update configuration into an application outage',async t=>{
  const f=testProject(t);
  fs.writeFileSync(path.join(f.app,'bootstrap/trust.json'),'{}');
  const faults=[];
  const runtime=require(path.join(f.app,'runtime.cjs'));
  let boots=0;
  runtime.openAuto=async()=>{boots++;return {marker:42};};
  const app=await f.start().openAuto(f.app,{home:f.home,onDiagnostic:x=>faults.push(x.record)});
  a.equal(app.marker,42);
  a.equal(boots,1);a.equal(faults.length,1);
  a.equal(faults[0].where,'sdk');
  a.equal(faults[0].outcome,'rejected');
  a.equal(faults[0].reason,'SDK');
  a.equal(faults[0].prompted,false);
  a(!JSON.stringify(faults).includes(f.tmp));
});
