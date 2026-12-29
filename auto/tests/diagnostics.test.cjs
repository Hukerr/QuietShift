'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {setImmediate:tick}=require('node:timers/promises');
const lib=path.resolve(__dirname,'../quietshift-auto'), diag=path.join(lib,'diagnostics');
const {journal,context,latest,list,MAX}=require(diag+'/journal.cjs');
const {serial}=require(lib);
const v1=serial('1.2.0'),v2=serial('1.2.1');
const secret='PRIVATE_CLIPBOARD_do-not-print';
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs logs 中文 '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  return {dir,folder:path.join(dir,'diagnostics'),framework:'tauri'};
}
test('quarantine keeps the failed version, stage and rollback outcome even after the desktop returns to idle',async t=>{
  const f=fixture(t);
  const log=journal(f);
  log.phase({phase:'idle',version:v1});
  log.release({type:'selected',version:v2});
  for (const phase of ['preparing','switching','observing','recovering','idle']) {
    log.phase({phase,version:['observing','recovering'].includes(phase)?v2:v1,state:secret});
  }
  log.release({type:'quarantined',version:v2});
  log.error(Error('Host '+v2+' exited (17)'));
  const row=latest(f.folder);
  a.equal(row.from,'v1.2.0');a.equal(row.to,'v1.2.1');
  a.equal(row.outcome,'restored');a.equal(row.where,'health');a.equal(row.exit,'17');
  a.equal(row.reason,'HOST_LOST');
  a(!JSON.stringify(row).includes(secret));
  a.deepEqual(row.history.slice(-3).map(e=>e.event),['recovering','idle','quarantined']);
  // A later signature failure cannot vouch for an unverified version.
  log.error(Error('Invalid bundle signature'));
  const sig=list(f.folder).map(n=>latest(f.folder,n.slice(0,-5))).find(r=>r.reason==='SIGNATURE');
  a.equal(sig.to,null);a.equal(sig.where,'verify');
});
test('network causes, timeout, HTTP stage, transfer counters and local SDK frames exclude arbitrary data',t=>{
  const f=fixture(t),log=journal(f);
  log.phase({phase:'idle',version:v1});
  const e=Object.assign(new TypeError('fetch failed',{cause:Object.assign(Error(secret),{code:'ENOTFOUND'})}),
    {path:'C:/'+secret,stack:'Error: '+secret+'\n    at open ('+secret+'/wire.cjs:12:3)\n    at '+secret+'.js:2:3'});
  const row=log.error(e).record;
  a.equal(row.reason,'NETWORK');a.equal(row.system,'ENOTFOUND');a.equal(row.platform,process.platform);
  a.deepEqual(row.frames,['wire.cjs:12:3']);
  a.equal(log.error(Error('Invalid update response, HTTP 404')).record.http,404);
  log.progress({version:v2,phase:'interrupted',totalBytes:90,downloadedBytes:2,body:secret});
  const bad=log.error(Error('Invalid resource response, HTTP 503')).record;
  a.equal(bad.to,'v1.2.1');a.equal(bad.reason,'HTTP_BLOCK');a.equal(bad.where,'download');
  a.equal(bad.transfer.downloadedBytes,2);
  a.equal(log.error(Error('Host timeout: snapshot')).record.method,'snapshot');
  a.equal(log.error(Error('Block request timed out')).record.reason,'TIMEOUT');
  a.equal(log.error(Object.assign(Error(secret),{name:secret,code:secret})).record.reason,'UNKNOWN');
  for(const file of list(f.folder)) {
    a(!fs.readFileSync(path.join(f.folder,file),'utf8').includes(secret));
    if(process.platform!=='win32') a.equal(fs.statSync(path.join(f.folder,file)).mode&0o777,0o600);
  }
});
test('bounded logs, cross-session cooldown, concurrent prompts, read-only storage and observers are isolated',async t=>{
  const f=fixture(t);
  let prompts=0;
  const opts={ask:()=>{prompts++;throw Error(secret);},onDiagnostic(){throw Error(secret);}};
  const log=journal(f,opts);
  log.step('check');
  for(let i=0;i<10;i++) log.error(Error('Invalid bundle signature'));
  log.error(Error('Block request timed out'));
  await tick();a.equal(prompts,1);
  const restart=journal(f,opts);restart.step('check');restart.error(Error('Invalid bundle signature'));
  await tick();a.equal(prompts,1);
  for(let i=0;i<MAX+4;i++) restart.error(Error('Invalid update response, HTTP '+(400+i)));
  await tick();a.equal(list(f.folder).length,MAX);
  a.throws(()=>latest(f.folder,'../malicious'));
  fs.writeFileSync(path.join(f.folder,'9999999999999-123456789abc.json'),'{');
  a.equal(latest(f.folder).format,1);
  const file=path.join(f.dir,'file');fs.writeFileSync(file,'mine');
  const broken=journal({...f,folder:file},opts);
  a.equal(broken.error(Error(secret)).file,null);
  a.doesNotThrow(()=>broken.error({get stack(){throw Error('broken');}}));
  a.equal(fs.readFileSync(file,'utf8'),'mine');
  a.equal(context(f.dir,f.dir).folder,f.folder);
});

const {ask,preview,ISSUES,webDraft,REPO}=require(diag+'/issue.cjs');
const example={
  framework:'python',platform:'win32',arch:'x64',node:'24.22.3',where:'health',outcome:'restored',
  reason:'HOST_LOST',type:'Error',from:'v1.2.0',to:'v1.2.1',exit:'17',file:secret,token:secret,
  advice:'@everyone '+secret,summary:'[link]('+secret+')',env:{GH_TOKEN:secret},
};
test('public content is rebuilt from typed fields, never from arbitrary values in a log',()=>{
  const clean=preview(example);
  a(!JSON.stringify(clean).includes(secret));a.match(clean.body,/v1\.2\.0 → v1\.2\.1/);
  a.match(clean.body,/HOST_LOST/);
  const malicious=Object.fromEntries(Object.keys(example).map(k=>[k,'@\n'+secret]));
  for (const text of [secret,'__proto__','constructor',{},[secret],null,1]) {
    const doc=preview({...malicious,where:text,reason:text,outcome:text,http:text,method:text,system:text});
    a(!JSON.stringify(doc).includes(secret));a(!doc.body.includes('@'));
  }
  a.equal(REPO,'Hukerr/QuietShift');
  a.equal(ISSUES,'https://github.com/Hukerr/QuietShift/issues');
  const url=new URL(webDraft(clean));
  a.equal(url.searchParams.get('title'),clean.title);a.equal(url.searchParams.get('body'),clean.body);
});
test('closing, no gh, declining or unexpected input never runs a sender',async()=>{
  for(const choice of ['local','',true,'ok','cancel','yes','send']) {
    const calls=[];
    const r=await ask(example,null,{gh:choice==='send'?null:'gh',run:()=>calls.push(true),dialog:async()=>choice});
    a.equal(r.status,'local');a.equal(calls.length,0);
  }
});
test('explicit one-shot consent posts exactly the preview to the fixed repo, without login material',async()=>{
  const calls=[],screens=[];
  const row={...example,repository:'user/elsewhere'};
  const resp=await ask(row,'C:/private/'+secret,{gh:'fixture-gh',
    dialog:async m=>{
      screens.push(m);
      if (m.mode==='ask') {row.reason='UNKNOWN';return 'send';}
    },
    run:async(...args)=>{calls.push(args);return ISSUES+'/258';}});
  a.deepEqual(resp,{status:'sent',url:ISSUES+'/258'});
  a.equal(calls.length,1);
  const [exe,args,input]=calls[0];
  a.equal(exe,'fixture-gh');a.equal(args[0],'api');a(args.includes('POST'));
  a(args.includes('repos/Hukerr/QuietShift/issues'));a(args.includes('github.com'));
  a.deepEqual(JSON.parse(input),{title:screens[0].title,body:screens[0].body});
  a.deepEqual(JSON.parse(input),preview(example));
  a(!JSON.stringify(calls).includes(secret));a.equal(screens[1].mode,'sent');
});
test('web uses a draft only. Ambiguous receipts and failure never retry or fall back silently',async()=>{
  let opened;
  const web=await ask(example,null,{gh:null,dialog:async()=> 'web',run:(exe,args)=>{opened=args.at(-1);}});
  a.equal(web.status,'draft');a.equal(opened,webDraft(preview(example)));
  for(const answer of [undefined,'https://github.com/other/app/issues/7',ISSUES+'/4?q='+secret]) {
    let calls=0;
    const modes=[];
    const r=await ask(example,null,{gh:'fixture-gh',dialog:async m=>{modes.push(m.mode);return 'send';},
      run:async()=>{calls++;if(!answer)throw Error(secret);return answer;}});
    a.equal(calls,1);a.deepEqual(modes,['ask','failed']);a.deepEqual(r,{status:'failed'});
  }
});

const {execFileSync}=require('node:child_process');
const qs=require(lib);
function install(t) {
  const {dir}=fixture(t),root=path.join(dir,'project'),home=path.join(dir,'user');
  const app=path.join(dir,'app'),key=path.join(dir,'sign.pem');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root,'main.py'),'# first release\n');
  qs.setup(root,'https://example.invalid/latest.qsu',{key,kind:'python',entry:'main.py'});
  qs.bundle(root,'v1.2.0',app,key);
  const env={...process.env,QUIETSHIFT_NO_PROMPT:'1',LOCALAPPDATA:home,HOME:home,USERPROFILE:home};
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,args,{cwd:app,env,encoding:'utf8'}));
  return {home,app,root,key,dir,cli,env};
}
test('installed launcher diagnoses damaged base offline, logs by id, safe report and dry-run preview',t=>{
  const {app,home,env,cli}=install(t);
  a.equal(cli('start.cjs','logs').record,null);
  const signed=path.join(app,'base.qsu');
  const raw=fs.readFileSync(signed);raw[0]^=1;fs.writeFileSync(signed,raw);
  a.throws(()=>execFileSync(process.execPath,['start.cjs'],{cwd:app,env,stdio:'pipe'}),
    e=>e.status===1 && String(e.stderr).includes('签名校验失败'));
  const {ids,record,folder}=cli('start.cjs','logs');
  a(folder.startsWith(home));a.equal(record.framework,'python');
  a.equal(record.where,'base');a.equal(record.reason,'SIGNATURE');
  a.equal(record.outcome,'stopped');a.equal(record.prompted,false);
  a.equal(ids.length,1);a.deepEqual(cli('start.cjs','logs',ids[0]).record,record);
  a.deepEqual(cli('start.cjs','report'),{status:'local',...preview(record)});
  a.equal(cli('start.cjs','preview').demo,true);
  a.equal(cli('start.cjs','logs').ids.length,1);
  a(!JSON.stringify(record).includes(home));a(!JSON.stringify(record).includes(app));
  for(const name of ['prompt.ps1','prompt.cjs','issue.cjs','journal.cjs','index.cjs','reason.cjs'])
    a(fs.readFileSync(path.join(app,'diagnostics',name)).equals(fs.readFileSync(path.join(diag,name))));
});
test('broken configuration and missing runtime are recorded without hiding the original startup error',async t=>{
  const {app,home}=install(t);
  const reporter=require(path.join(app,'start.cjs'));
  const captured=[];
  const options={home,prompt:false,onDiagnostic(v){captured.push(v);throw Error('ignore me');}};
  await a.rejects(reporter.openAuto(app,options),{code:'ENOENT'});
  a.equal(captured[0].record.where,'runtime');a.equal(captured[0].record.reason,'MISSING');
  fs.writeFileSync(path.join(app,'quietshift.auto.json'),secret);
  await a.rejects(reporter.openAuto(app,options),/UTF-8/);
  a.equal(captured[1].record.where,'configuration');
  a(!fs.readFileSync(captured[1].file,'utf8').includes(secret));
});
test('manual rejection is logged once and original callbacks and private methods still work',async t=>{
  const f=fixture(t),err=Error('Invalid bundle signature');
  const diagnostics=require(diag+'/index.cjs');
  const notices=[],raw=[];
  const session=diagnostics.begin(f.dir,{home:f.dir,prompt:false,onError:e=>raw.push(e),onDiagnostic:x=>notices.push(x)});
  const hooks=session.callbacks();
  const original=class {#n=21;status(){return this.#n;}async check(){throw err;}};
  hooks.onPhase({phase:'idle',version:v1});
  const opened=session.attach(new original());
  a(opened instanceof original);a.equal(opened.status(),21);
  await a.rejects(opened.check(),e=>e===err);
  hooks.onError(err);a.deepEqual(raw,[err]);a.equal(notices.length,1);
  a.equal(notices[0].record.where,'verify');
  const native=session.attach(Object.freeze({async check(){throw Error('Invalid resource response, HTTP 502');}}));
  await a.rejects(native.check(),/502/);
  a.equal(notices[1].record.http,502);
});

test('integration CLI records signing and setup failures locally, excluding paths and signing secrets', t=>{
  const {dir,root,env}=install(t);
  const {spawnSync}=require('node:child_process');
  const local={...env,QUIETSHIFT_SIGNING_KEY:secret};
  delete local.CI;delete local.GITHUB_ACTIONS;
  const failed=spawnSync(process.execPath,[lib,'bundle','v1.2.3',path.join(dir,'install')],{cwd:root,env:local});
  a.equal(failed.status,1);
  const result=JSON.parse(execFileSync(process.execPath,[lib,'logs'],{cwd:root,env:local}));
  a.equal(result.record.where,'bundle');a.equal(result.record.reason,'SIGNING');
  a.equal(result.record.outcome,'unfinished');a(!JSON.stringify(result.record).includes(secret));
  a(!JSON.stringify(result.record).includes(dir));
  const ci=spawnSync(process.execPath,[lib,'init','bad-repo'],{cwd:root,env:{...local,CI:'true'}});
  a.equal(ci.status,1);
  a.equal(list(result.folder).length,1);
  const setup=spawnSync(process.execPath,[lib,'init','bad-repo'],{cwd:root,env:local});
  a.equal(setup.status,1);
  a.equal(latest(result.folder).where,'init');
});
test('external processes receive no signing keys, automation credentials or inherited app secrets',async()=>{
  const {execute}=require(diag+'/issue.cjs');
  const names=['QUIETSHIFT_SIGNING_KEY','GITHUB_TOKEN','GH_TOKEN','GH_ENTERPRISE_TOKEN','QS_SECRET'];
  const prior=names.map(k=>process.env[k]);
  try {
    for (const k of names) process.env[k]=secret;
    const text=await execute(process.execPath,['-e','console.log(JSON.stringify(Object.keys(process.env)))']);
    for (const k of names) a(!JSON.parse(text).includes(k));
  } finally {
    names.forEach((k,i)=>{if(prior[i]===undefined) delete process.env[k];else process.env[k]=prior[i];});
  }
});
