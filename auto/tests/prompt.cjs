'use strict';
// The actual desktop prompt runs unmodified. Every external action below
// hits a local function, even if gh is logged in on the build machine.
const a=require('node:assert/strict');
const {ask,REPO,ISSUES}=require('../quietshift-auto/diagnostics/issue.cjs');
const {dialog}=require('../quietshift-auto/diagnostics/prompt.cjs');
const {journal,SDK}=require('../quietshift-auto/diagnostics/journal.cjs');
const fs=require('node:fs'),path=require('node:path');
const {serial,setup,bundle}=require('../quietshift-auto');
const [folder,command]=process.argv.slice(2);
async function main() {
  if(command==='auto') {
    const client=path.join(folder,'client'),root=path.join(folder,'source');
    const key=path.join(folder,'key.pem');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,'host.py'),'# offline fixture\n');
    setup(root,'https://offline.invalid/latest.qsu',{kind:'python',entry:'host.py',key});
    bundle(root,'v1.1.0',client,key);
    fs.appendFileSync(path.join(client,'base.qsapp'),'wrong bytes');
    const mod=require(path.join(client,'diagnostics/issue.cjs'));
    const send=mod.ask;
    const results=[];
    let calls=0;
    mod.ask=(row,file)=> {
      const work=send(row,file,{gh:'mock-gh',run:async()=>{calls++;return ISSUES+'/33';}});
      results.push(work);
      return work;
    };
    const {openAuto}=require(path.join(client,'start.cjs'));
    const home=path.join(folder,'local-user');
    await a.rejects(openAuto(client,{home}),/初始程序校验失败/);
    a.equal(results.length,1);
    a.deepEqual(await results[0],{status:'local'});
    await a.rejects(openAuto(client,{home}),/初始程序校验失败/);
    a.equal(results.length,1);
    a.equal(calls,0);
    console.log('PASS automatic dialog on corrupted installed base, Esc, cooldown on restart');
    return;
  }
  const first=serial('1.2.0'),trial=serial('1.2.1');
  const log=journal({folder,framework:'tauri'});
  log.phase({phase:'idle',version:first});
  log.release({type:'selected',version:trial});
  log.phase({phase:'observing',version:trial});
  log.phase({phase:'recovering',version:trial});
  log.phase({phase:'idle',version:first});
  log.release({type:'quarantined',version:trial});
  const {record,file}=log.error(Error('Host '+trial+' exited (17)'));
  a(file);a.equal(record.sdk,SDK);
  let calls=0;
  const result=await ask(record,file,{
    gh:command==='web'?null:'mock-github',
    dialog,
    async run(exe,args,input) {
      calls++;
      if(command==='web') {
        a(args.at(-1).startsWith(ISSUES+'/new?title='));return;
      }
      a.equal(exe,'mock-github');a(args.includes('repos/'+REPO+'/issues'));
      a(JSON.parse(input).body.includes('HOST_LOST'));
      return ISSUES+'/42';
    },
  });
  const expected={send:'sent',web:'draft'}[command]||'local';
  a.equal(result.status,expected);
  a.equal(calls,expected==='local'?0:1);
  console.log('PASS',command,result.status,calls);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
