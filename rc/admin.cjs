'use strict';
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {must,appId,target,exists,json,save,data,fresh,sha}=require('./support.cjs');
const {bundle,project}=require('./project.cjs');
const {validate}=require('./device.cjs');
const base=path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.local/share'),'QuietShift','RC1');
const defaults={root:path.join(base,'studio'),session:path.join(base,'operator.session.json')};
function sessionPath(value=defaults.session){
  must(value.endsWith('.session.json'),'请指定私有路径，文件名以 .session.json 结尾。');
  return path.resolve(value);
}
function operator(file){
  const {format,host,token,pid}=json(sessionPath(file));
  must(format==='qs-operator/1' && Number.isSafeInteger(pid) && pid>0,'请使用受信任的 Studio 会话。','SESSION');
  try {process.kill(pid,0);}catch {must(false,'Studio 会话已失效，请重新启动。','SESSION');}
  must(/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host) && /^[a-f0-9]{64}$/.test(token),
    '仅支持本机 Studio 会话。请检查 --session 路径。');
  async function api(op,d={},blob) {
    const headers={authorization:'Bearer '+token,'content-type':'application/json'};
    const body={...d,op};
    if(blob)headers['x-qs-file']=Buffer.from(JSON.stringify(d)).toString('base64url');
    const res=await fetch('http://'+host+(blob?'/upload':'/api'),{method:'POST',headers,
      body:blob||JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(600000)});
    if(!res.ok){
      const msg=await res.json().catch(()=>({}));
      must(false,msg.error||'Studio 操作未完成，请重试。','STUDIO_'+res.status);
    }
    return op==='download'?Buffer.from(await res.arrayBuffer()):res.json();
  }
  return api;
}
function openBrowser(url){
  const win=process.platform==='win32';
  const exe=win?path.join(process.env.SystemRoot,'System32/rundll32.exe'):process.platform==='darwin'?'open':'xdg-open';
  const child=spawn(exe,win?['url.dll,FileProtocolHandler',url]:[url],{windowsHide:true,stdio:'ignore',detached:true});
  child.on('error',()=>console.warn('无法打开浏览器，请使用 qs studio --open 重新启动。'));
  child.unref();
}
async function serve(v={}){
  // Administrative CLI calls are HTTP clients. Only the server needs node:sqlite.
  const {openStudio}=require('./engine/studio/server.cjs');
  const env=process.env;
  const root=path.resolve(v.root||defaults.root),session=sessionPath(v.session);
  const ctx=await openStudio({root,port:v.port??17370,feedPort:v['feed-port']??17371,
    bind:env.QS_FEED_BIND,cert:env.QS_TLS_CERT,key:env.QS_TLS_KEY,origin:env.QS_FEED_ORIGIN,
    feedConnections:Number(env.QS_FEED_CONNECTIONS||128)});
  try {
    const original=ctx.config,baseClose=ctx.close;
    ctx.config=(p,test=false)=>({...original(p,test),target:p.kind==='electron'?'electron':target,
      ...(!test && ctx.ca?{ca:data(ctx.ca).toString('ascii')}:{})});
    if(exists(session)){
      const old=json(session);
      must(old.format==='qs-operator/1' && old.root===root && Number.isSafeInteger(old.pid) && old.pid>0,
        '会话文件属于其他工作区，请指定新的 --session。','SESSION');
      let dead=false;
      try {process.kill(old.pid,0);}catch(e){dead=e.code==='ESRCH';}
      must(dead,'会话仍被占用，请核对 Studio 实例。','SESSION');
      fs.unlinkSync(session);
    }
    save(session,{format:'qs-operator/1',root,host:ctx.host,pid:process.pid,token:ctx.token});
    let close;
    ctx.close=()=>close??=(async()=>{
      try {await baseClose();} finally {
        if(exists(session) && json(session).token===ctx.token) fs.unlinkSync(session);
      }
    })();
    return ctx;
  } catch(e){await ctx.close();throw e;}
}
async function state(api,id) {
  const s=await api('state',{id:appId(id)});
  must(s.active===id,'当前 Studio 没有此应用，请先用 qs create 创建，或检查 --session。','PROJECT');
  const app=s.projects.find(p=>p.id===id);
  return {app,s,version:app.version===null?app.first:app.version+1};
}
async function upload(api,file,options={},dry=false){
  const {id,kind,target:machine,parts,entry,page,hooks,checksum}=await bundle(file);
  const {s,app,version}=await state(api,id);
  must(app.kind===kind && (machine==='electron'||machine===s.platform),'项目框架或目标系统与 Studio 不一致。','PLATFORM');
  must(dry||options.title,'请用 --title 填写版本名称。');
  const {stage}=await api('stage',{id});
  try {
    for(const {file:blob,name} of parts)await api('upload',{id,stage,name},blob);
    const d={id,entry,page,hooks,stage,version,title:options.title||'预检',notes:options.notes||'',percent:options.percent??100};
    const proof=await api('preflight',d);
    const result={...proof,id,indexSha256:checksum};
    if(dry)return result;
    const {manifest,fingerprint}=proof;
    const receipt=await api('publish',{...d,manifest,fingerprint});
    const signed=await api('download',{id,version});
    const wire=require('quietshift/engine/wire.cjs');
    const key=s.keys.find(k=>k.fingerprint===fingerprint)?.pem;
    must(sha(signed)===receipt.hash && receipt.version===version,'已提交，回读摘要异常，请在 Studio 核验版本，勿直接重发。','RECEIPT');
    must(key,'预检使用的公钥不在原信任列表。已提交，请先核验。','RECEIPT');
    const decoded=wire.decode(signed,id,wire.publicKeys(key));
    must(decoded.version===version && sha(decoded.body)===manifest,'回读清单与预检不一致。','RECEIPT');
    return {...result,...receipt,signatureVerified:!!key};
  } finally {await api('discard',{id,stage}).catch(()=>{});}
}
async function command(cmd,input,v){
  if(cmd==='studio'){
    const ctx=await serve(v);
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>void ctx.close());
    if(v.open)openBrowser(ctx.url);
    return {studio:require('./package.json').version,admin:ctx.host,feed:ctx.feed,session:sessionPath(v.session)};
  }
  const api=operator(v.session);
  if(cmd==='stop') return api('stop',{confirm:true});
  if(cmd==='create'){
    const {doc:{id,kind}}=project(input);
    return api('create',{id,name:v.name||id,kind});
  }
  if(cmd==='publish'||cmd==='preflight') return upload(api,input,v,cmd==='preflight');
  if(cmd==='retire'){
    must(v.ack,'请用 --ack 确认撤销此设备的回报权限。');
    const config=validate(json(input));
    const id=config.appId;
    const scope=await api('config',{id});
    must(config.registration && config.endpoint===scope.endpoint,'请使用当前应用登记的设备配置。','DEVICE');
    return api('revoke',{id,device:config.registration.id});
  }
  const id=appId(input);
  if(cmd==='enroll'){
    must(v.name && v.out?.endsWith('.studio.json'),'请提供 --name 和 --out 设备.studio.json。');
    const output=fresh(v.out);
    const config=await api('enroll',{id,name:v.name});
    try {save(output,validate(config));}
    catch(e){await api('revoke',{id,device:config.registration.id}).catch(()=>{});throw e;}
    return {id,output,registered:true};
  }
  if(cmd==='policy')return api('policy',{id,mode:v.mode,minimum:v.minimum,threshold:v.threshold,ack:v.ack===true});
  if(cmd==='rollout')return api('rollout',{id,version:v.version,percent:v.percent,paused:!!v.pause});
  const {s,app,version}=await state(api,id);
  if(cmd==='rollback'){
    must(v.title && v.from,'请提供 --from 历史序号和 --title 名称。');
    return api('publish',{id,version,fromVersion:v.from,percent:100,title:v.title});
  }
  must(cmd==='status','未知命令。');
  const {attempts,success,failed,devices,reporting,reasons,series,downloaded,saved}=s.stats;
  return {id,kind:app.kind,version:app.version,registered:s.registered,policy:s.policy,guard:s.guard,decisions:s.decisions,
    history:s.releases.map(({version,percent,paused,fromVersion,hash})=>({version,percent,paused,fromVersion,hash})),
    stats:{attempts,success,failed,devices,reporting,reasons,series,downloaded,saved}};
}
module.exports={command,operator,upload,serve,openBrowser};
