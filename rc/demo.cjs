'use strict';
// Run only in the Windows kit. The operator selects the second edition in Studio.
const path=require('node:path');
const fs=require('node:fs');
const {setTimeout:wait}=require('node:timers/promises');
const {command,serve,openBrowser}=require('./rc/admin.cjs');
const {openClient,provision}=require('./rc/index.cjs');
const {must,redact}=require('./rc/support.cjs');
const id='quietshift.demo.ledger';
async function demo(){
  process.umask(0o077);
  for(const name of ['QS_FEED_BIND','QS_FEED_ORIGIN','QS_TLS_KEY','QS_TLS_CERT','QS_FEED_CONNECTIONS'])delete process.env[name];
  const dir=path.join(process.env.LOCALAPPDATA,'QuietShift','RC1-Demo');
  fs.mkdirSync(dir,{recursive:true});
  const home=fs.mkdtempSync(path.join(dir,'run-'));
  const session=path.join(home,'demo.session.json');
  const ctx=await serve({root:path.join(home,'studio'),session,port:0,'feed-port':0});
  let client;
  try {
    const manage=(name,param,opts={})=>command(name,param,{session,...opts});
    const pkg=path.join(__dirname,'示例更新');
    const device=path.join(home,'device'),out=path.join(home,'demo.studio.json');
    await manage('create',path.join(__dirname,'简账项目'),{name:'简账 · 本机发布体验'});
    const initial=await manage('publish',path.join(pkg,'01-支出总览.qsrelease'),{title:'简账 · 支出总览'});
    must(initial.version===1 && initial.signatureVerified,'示例基线验签未通过。');
    await manage('enroll',id,{name:'简账体验客户端',out});
    const install=await provision(out,device,{runtime:path.join(__dirname,'python/python.exe'),report:true,local:true});
    must(install.mode==='assist','请检查随包的简账项目。');
    client=await openClient(device,{local:true,checkInterval:700,quietMs:300,observeMs:1500});
    must((await client.job({op:'sample'})).result===true,'无法创建示例数据。');
    if(!process.argv.includes('--no-browser'))openBrowser(ctx.url);
    while(!client.status().closed && !client.status().failed)await wait(250);
    must(!client.status().failed,'简账已意外退出。');
  } finally {
    try{await client?.close();}finally{await ctx.close();}
  }
}
demo().catch(e=>{console.error(redact(e).message);process.exitCode=1;});
