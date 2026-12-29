'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:pause}=require('node:timers/promises');
const cli=path.join(__dirname,'../cli.cjs');
function invoke(cwd,args,ok=true) {
  const p=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:30000});
  assert(!p.error);
  assert.doesNotMatch(p.stdout+p.stderr,/Bearer |\/v1\/|"secret":|"token":|PRIVATE KEY/);
  assert.equal(p.status,ok?0:1,p.stderr);
  return JSON.parse(ok?p.stdout:p.stderr);
}
test('Public CLI: new workspace, inspection, signed publication, enrollment, HTTPS install, freeze, rollout and recovery',async t=>{
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'qs 测试 '));
  const session='op.session.json',file=path.join(cwd,session),id='test.rc';
  assert.equal(invoke(cwd,['status',id,'--session',session],false).code,'ENOENT');
  const svc=spawn(process.execPath,[cli,'studio','--root','root','--port','0','--feed-port','0','--session',session],{cwd,stdio:['ignore','pipe','pipe']});
  const done=once(svc,'close');
  t.after(async()=>{
    if(svc.exitCode===null)svc.kill();
    await done;
    fs.rmSync(cwd,{recursive:true,force:true,maxRetries:10});
  });
  for(let i=0;i<400 && !fs.existsSync(file) && svc.exitCode===null;i++)await pause(50);
  assert(fs.existsSync(file));
  const run=(...args)=>invoke(cwd,args);
  const admin=(...args)=>run(...args,'--session',session);
  const fail=(...args)=>invoke(cwd,[...args,'--session',session],false);
  fs.writeFileSync(path.join(cwd,'main.py'),'print("hello")');
  run('init','.','--id',id,'--kind','python','--entry','main.py');
  run('build','.','--out','python.qsrelease');
  assert.equal(admin('create','.','--name','程序').id,id);
  const a=admin('preflight','python.qsrelease');
  assert.equal(admin('status',id).version,null);
  const b=admin('publish','python.qsrelease','--title','一');
  assert.equal(a.manifest,b.manifest);assert(b.signatureVerified);
  admin('enroll',id,'--name','设备甲','--out','a.studio.json');
  assert.equal(fail('enroll',id,'--name','重试','--out','a.studio.json').code,'EXISTS');
  assert.equal(admin('status',id).registered,1);
  run('install','a.studio.json','--device','client','--runtime',process.execPath);
  assert.equal(run('inspect','client').report,false);
  const opts=['policy',id,'--mode','rollback','--minimum','2','--threshold','25'];
  assert.equal(fail(...opts).code,'STUDIO_400');
  admin(...opts,'--ack');
  const v=admin('publish','python.qsrelease','--title','二','--percent','15');
  assert(v.signatureVerified);
  assert.equal(v.version,2);
  admin('rollout',id,'--version','2','--percent','15','--pause');
  assert.equal(admin('status',id).history[0].paused,1);
  admin('rollout',id,'--version','2','--percent','100');
  assert.equal(admin('rollback',id,'--from','1','--title','回退').version,3);
  assert.equal(admin('status',id).history[0].fromVersion,1);
  assert.equal(fail('retire','a.studio.json').code,'CONFIG');
  assert.equal(admin('retire','a.studio.json','--ack').ok,true);
  assert.equal(admin('status',id).registered,0);
  assert.equal(admin('stop').ok,true);
  assert.equal((await done)[0],0);
  assert(!fs.existsSync(file));
  assert.equal(run('inspect','client').base,1);
});
test('Invalid or repeated flags and unknown commands never echo values',()=>{
  for(const args of [['publish','x','--bogus','hidden'],['status','a','b'],['publish','x','--title','hidden','--title','hidden'],['constructor'],['policy','x','--minimum','1.3']]){
    const result=invoke(process.cwd(),args,false);
    assert.equal(result.code,'USAGE');
    assert(!result.message.includes('hidden'));
  }
});

test('An incompatible Assist project returns full findings with exit 2 and no side effects',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qs-scan-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'widget.py'),"open('must-not-run','w')\n");
  const r=spawnSync(process.execPath,[cli,'scan',root,'--python',process.env.PYTHON||'python'],
    {encoding:'utf8',cwd:root,timeout:12000});
  assert.equal(r.status,2,r.stderr);
  const report=JSON.parse(r.stdout);
  assert.equal(report.ready,false);
  assert(report.findings.some(e=>e.code==='STARTUP' && e.file==='widget.py' && e.line===1));
  assert(report.findings.some(e=>e.code==='ROOT'));
  assert.deepEqual(fs.readdirSync(root),['widget.py']);
});
