'use strict';
// Exercise public RC1 exports (also against an offline npm installation).
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const lib=path.resolve(process.argv[4]||path.join(__dirname,'..'));
const {serve,operator,command}=require(path.join(lib,'admin.cjs'));
const qs=require(lib);
const sha=data=>createHash('sha256').update(data).digest('hex');
const leaf=path.join(root,'integration');
const read=name=>fs.readFileSync(path.join(leaf,'tests',name+'.js'),'utf8');
const electron=process.env.QS_ELECTRON||path.join(root,'dist/QuietShift-Leaf-0.6.0-win-x64/electron/electron.exe');
function probe(pid,web){
  const script=path.join(root,web?'integration/tests/native.py':'platforms/tests/probe.py');
  const [row]=JSON.parse(execFileSync('python',['-B',script,String(pid)],{
    env:{...process.env,PYTHONPATH:path.join(root,'integration/tests')}}));
  assert(row && row.visible && row.active && !row.minimized);
  return row;
}
function prepare(folder,kind,id) {
  fs.mkdirSync(folder);
  if(kind==='electron'){
    fs.cpSync(path.join(leaf,'leaf'),folder,{recursive:true});
    const project=qs.init(folder,{kind,id});
    assert.equal(project.files,7);
    const hooks=path.join(folder,'quietshift-hooks.source.js');
    fs.writeFileSync(hooks,fs.readFileSync(hooks,'utf8').replace('    capture() {',read('driver')+'\n    capture() {'));
    const editor=path.join(folder,'editor.js'),source=fs.readFileSync(editor,'utf8');
    return n=>fs.writeFileSync(editor,source+'\n'+read(n===1?'bytes':'lines'));
  }
  const entry=kind==='python'?'paper.py':'weave.exe';
  fs.copyFileSync(kind==='python'?path.join(root,'platforms/example/paper.py'):process.argv[3],path.join(folder,entry));
  const color=path.join(folder,'accent.txt');
  fs.writeFileSync(color,'#f4f4f4');
  qs.init(folder,{id,kind,entry,files:['accent.txt']});
  return n=>fs.writeFileSync(color,n===1?'#dedddd':'#477ca9');
}
async function validate(tmp,session,kind){
  const id='rc.'+kind,web=kind==='electron';
  const project=path.join(tmp,kind),home=project+'-client';
  const api=operator(session);
  const admin=(cmd,input,o={})=>command(cmd,input,{session,...o});
  const write=prepare(project,kind,id);
  const file=project+'.studio.json';
  const runtime=web?electron:kind==='tauri'?undefined:
    process.env.QS_PYTHON||path.join(root,'dist/QuietShift-Assist-0.9.8-win-x64/python/python.exe');
  const report={kind,windows:[],hashes:[],signed:[],transfers:[],receipts:[]};
  async function upload(n){
    write(n);
    const out=project+n+'.qsrelease';
    const result=await qs.build(project,out);
    const r=await admin('publish',out,{title:'Edition '+n});
    assert.equal(r.indexSha256,result.indexSha256);assert.equal(r.version,n);
    assert(r.signatureVerified);
    report.receipts.push(r);
  }
  await admin('create',project,{name:id});
  await upload(1);
  await admin('enroll',id,{name:'window test',out:file});
  report.publicKey=JSON.parse(fs.readFileSync(file,'utf8')).publicKey[0];
  const base=await qs.provision(file,home,{local:true,report:true,runtime});
  assert.equal(base.kind,kind);
  assert.equal(base.mode,'standard');
  const events=[],errors=[];
  const app=await qs.openClient(home,{local:true,quietMs:120,idleTime:400,checkInterval:240,observeMs:700,
    onError:e=>errors.push(e),onRelease:e=>events.push(e)});
  const status=app.status;
  const job=async (op,args={})=>(await app.job({op,...args})).result;
  async function until(test){
    const start=Date.now();
    while(!test()){
      if(errors.length)throw errors[0];
      if(Date.now()-start>25000)throw Error('Timeout in '+kind+' '+status().phase);
      await delay(30);
    }
  }
  let draft='# QuietShift RC1\n'+'正在编辑的文件 🌱，保留当前选择。\n'.repeat(web?90:1);
  const selection={start:9,end:14,direction:'backward',scroll:193,preview:142};
  let expected;
  async function edit(){
    if(web) expected=(await job('write',{...selection,text:draft})).state;
    else {
      expected={schema:1,text:draft,start:3,end:11,backward:true};
      assert.deepEqual(await job('edit',{state:expected}),expected);
    }
  }
  async function view(v) {
    const pid=status().pid;
    const w=probe(pid,web);
    const row=await job(web?'read':'inspect');
    assert.equal(status().version,v);
    assert.deepEqual(row.state,expected);
    if(web){
      assert(row.sandbox && row.focus && row.enabled);
      assert.equal(row.feature,v===2?'lines':'bytes');
      assert.equal(row.state.draft,draft);
      assert.equal(row.state.direction,'backward');
      assert(row.state.scroll>0 && row.state.preview>0);
    } else {
      assert(row.active && row.focused && row.framework===kind);
      assert.equal(row.origin,v===3?1:v);
    }
    if(v>1){
      assert.deepEqual(w.rect,report.windows[0].rect);
      assert.notEqual(pid,report.windows.at(-1).pid);
    }
    const {draft:_draft,text:_text,...state}=expected;
    report.windows.push({version:v,pid,hwnd:w.hwnd,rect:w.rect,focused:w.active,draft:sha(draft),
      state,feature:web?row.feature:row.origin});
    const raw=await api('download',{id,version:v});
    assert.deepEqual(raw,fs.readFileSync(path.join(home,v===1?'base/base.qsu':'cache/current.qsu')));
    report.hashes.push(sha(raw));
    report.signed.push(raw.toString('base64'));
  }
  try {
    await assert.rejects(qs.openClient(home),{code:'BUSY'});
    await assert.rejects(qs.refresh(home,file),{code:'BUSY'});
    await edit();await view(1);
    for(const n of [2,3]){
      const before=status().pid;
      const busy=value=>web?job('busy',{value}):job('hold',{enabled:value});
      await busy(true);
      if(n===2) await upload(n);
      else await admin('rollback',id,{title:'恢复第 1 版',from:1});
      await until(()=>status().phase==='waiting');
      draft+='\n更新到 '+n+' 前的最后一笔。';
      await edit();
      assert.equal(status().pid,before);
      assert.equal(status().phase,'waiting');
      await busy(false);
      await until(()=>status().phase==='idle' && events.some(e=>e.type==='activated'&&e.version===n));
      assert.equal((await app.flush()).pending,0);
      await view(n);
      const {downloadedBytes,reusedBytes,verifiedBytes}=status().transfer;
      assert(reusedBytes>0);
      if(n===2)assert(downloadedBytes>0);
      else assert.equal(downloadedBytes,0);
      report.transfers.push({downloadedBytes,reusedBytes,verifiedBytes});
    }
    assert.deepEqual(errors,[]);
    report.stats=(await admin('status',id)).stats;
    assert.equal(report.stats.attempts,2);assert.equal(report.stats.success,2);
    assert.equal(report.stats.reporting,1);
  } finally {await app.close();}
  await qs.refresh(home,file);
  console.log('PASS',kind,report.windows.map(w=>w.pid),report.stats);
  return {home,report};
}
async function run(){
  assert.equal(process.platform,'win32');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qs RC1 '));
  const session=path.join(temp,'ops.session.json');
  let ctx;
  try {
    ctx=await serve({root:path.join(temp,'studio'),port:0,'feed-port':0,session});
    const cases=[];
    for(const kind of ['electron','tauri','python'])cases.push(await validate(temp,session,kind));
    await ctx.close();
    for(const {home,report} of cases){
      const app=await qs.openClient(home,{local:true,checkInterval:60000});
      try {
        assert.equal(app.status().version,3);
        const web=report.kind==='electron';
        const row=(await app.job({op:web?'read':'inspect'})).result;
        assert.equal(web?row.feature:row.origin,web?'bytes':1);
        const w=probe(app.status().pid,web);
        report.offline={pid:w.pid,active:w.active,version:3};
      } finally {await app.close();}
    }
    fs.writeFileSync(process.argv[2],JSON.stringify(cases.map(c=>c.report),null,2)+'\n',{flag:'wx'});
    console.log('PASS offline restart from the confirmed reissue, all 3 frameworks');
  } finally {
    await ctx?.close();
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:6});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
