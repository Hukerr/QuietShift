'use strict';
// Black-box double-click entry point test, with browser launch suppressed in the test desktop.
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { spawn,execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { requests } = require('./requests.cjs');

const project=path.resolve(__dirname,'../..');
const cwd=path.resolve(process.argv[2] || path.join(project,'dist/QuietShift-Studio-0.9.0-win-x64'));
const electron=process.env.QS_ELECTRON || path.join(project,'dist/QuietShift-Leaf-0.6.0-win-x64/electron/electron.exe');
const op=(pid,...args)=>JSON.parse(execFileSync('python',['-B',path.join(project,'integration/tests/native.py'),String(pid),...args]));
const node=path.join(cwd,'runtime/node.exe');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qs-portable-'));
const base=path.join(folder,'服务工作空间');
const legacy=path.join(base,'QuietShift','Studio');
const home=path.join(base,'QuietShift','Studio-0.9');
const env={...process.env,LOCALAPPDATA:base,QS_STUDIO_PORT:0,QS_FEED_PORT:0,QS_STUDIO_OPEN:0};
delete env.QS_STUDIO_HOME;
delete env.NODE_PATH;
let server,client,api;
const wait=async fn=>{
  const start=Date.now();
  while(!fn()) {
    if (Date.now()-start>20000) throw Error('Timeout waiting for '+fn);
    await delay(70);
  }
};
async function connect(){
  // Exercise the shipped .cmd from the unpacked product without a global node path.
  const p=server=spawn(process.env.ComSpec,['/d','/c','start.cmd'],
    {cwd,env:{...env,PATH:path.join(process.env.SystemRoot,'System32')},windowsHide:true,
      stdio:['ignore','pipe','inherit']});
  let result;
  createInterface({input:p.stdout}).on('line',s=>{
    if (s.startsWith('http://127.0.0.1:')) result=new URL(s);
  });
  await wait(()=>result || p.exitCode!==null);
  assert(result && result.hash.length===65,'Missing local management capability');
  const req=requests({host:result.host,token:result.hash.slice(1)});
  api=(arg,status)=>req.api({id:'studio.leaf1',...arg},status);
}
async function stop(){
  if (server?.exitCode===null && api) {
    await api({op:'stop',confirm:true});
    await wait(()=>server.exitCode!==null);
    assert.equal(server.exitCode,0);
  }
}
async function open(profile,version){
  const state=[];
  const child=client=spawn(node,[path.join(cwd,'run-client.cjs'),profile,path.join(folder,'设备'),electron,'--report'],
    {cwd:folder,env:{...env,NODE_EXTRA_CA_CERTS:path.join(home,'tls/localhost.pem')},
      stdio:['ignore','pipe','inherit']});
  createInterface({input:child.stdout}).on('line',s=>{if(s.startsWith('{'))state.push(JSON.parse(s));});
  async function active(number) {
    await wait(()=>child.exitCode!==null || state.some(x=>x.version===number && x.phase==='idle'));
    assert.equal(child.exitCode,null,JSON.stringify(state));
    const pid=state.find(x=>x.version===number && x.phase==='idle').pid;
    const [window]=op(pid);
    assert(window?.active && window.visible);
    return pid;
  }
  const first=await active(version);
  return {first,active};
}
async function quit(pid) {
  const done=once(client,'close');
  op(pid,'close');
  await wait(()=>client.exitCode!==null);
  assert.equal((await done)[0],0);
}
async function main(){
  fs.mkdirSync(legacy,{recursive:true});
  fs.writeFileSync(path.join(legacy,'studio.sqlite'),'previous-workspace');
  await connect();
  assert.equal((await api({op:'state'})).root,home);
  assert.equal((await api({op:'state'})).projects.length,0);
  await api({op:'create',example:true,kind:'electron',name:'折页示例 1'});
  await api({op:'sample',version:1,title:'第一版',percent:100});
  await api({op:'policy',mode:'pause',minimum:2,threshold:50});
  const config=await api({op:'enroll',name:'便携包设备'});
  const token=await api({op:'grant',name:'便携包观察员',role:'observer',hours:1});
  assert.equal(token.token.length,64);
  const profile=path.join(folder,'config.json');
  fs.writeFileSync(profile,JSON.stringify(config));
  const c=await open(profile,1);
  const release={version:2,title:'第二版',percent:100};
  const {manifest,fingerprint}=await api({op:'preflight',sample:true,...release});
  assert.equal((await api({op:'state'})).releases.length,1);
  await api({op:'sample',...release,manifest,fingerprint});
  const pid=await c.active(2);
  assert.notEqual(c.first,pid);
  await quit(pid);
  const stats=(await api({op:'state'})).stats;
  assert.equal(stats.success,1);
  assert.equal(stats.devices,1);
  assert.equal(stats.failed,0);
  await stop();
  const again=await open(profile,2);
  await quit(again.first);
  await connect();
  const old=await api({op:'state'});
  assert.equal(old.stats.success,1);
  assert.deepEqual(old.releases.map(r=>r.version),[2,1]);
  assert.deepEqual((await api({op:'config'})).publicKey,config.publicKey);
  assert.equal(old.guard.samples,1);
  assert.equal(old.guard.failures,0);
  assert.equal(old.members[0].id,token.id);
  const pass=require('node:crypto').randomBytes(24).toString('hex');
  const {name}=await api({op:'backup',pass});
  assert.equal((await api({op:'verifyBackup',name,pass})).versions,2);
  const {dest}=await api({op:'restore',name,pass});
  assert(fs.existsSync(path.join(dest,'studio.sqlite')));
  await stop();
  assert.equal(fs.readFileSync(path.join(legacy,'studio.sqlite'),'utf8'),'previous-workspace');
  console.log('PASS independent default home, preview, registered vote, member, encrypted backup and restore');
  console.log('PASS bundled node, sample via run-client, v1',c.first,'v2',pid,'offline v2',again.first,
    'restart retained project, signature and device results');
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  if (client?.exitCode===null) client.kill();
  await stop().catch(()=>{});
  if (server?.exitCode===null) server.kill();
  fs.rmSync(folder,{recursive:true,force:true,maxRetries:10,retryDelay:100});
});
