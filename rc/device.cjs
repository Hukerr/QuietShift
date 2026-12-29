'use strict';
const path=require('node:path');
const fs=require('node:fs');
const tls=require('node:tls');
const {X509Certificate}=require('node:crypto');
const wire=require('quietshift/engine/wire.cjs');
const {claim}=require('quietshift/engine/owner.cjs');
const {connect,deviceId,install,installed}=require('./engine/studio/client.cjs');
const {must,fresh,save,appId,json,exists,target,data}=require('./support.cjs');

function validate(config) {
  const {endpoint,kind,publicKey,registration,ca}=config;
  const id=appId(config.appId);
  must(['python','tauri','electron'].includes(kind) && (!config.target || config.target===(kind==='electron'?'electron':target)),
    '应用框架或目标平台不匹配。');
  let url;
  try {url=new URL(endpoint);}catch {}
  must(url?.protocol==='https:' && url.origin+url.pathname===endpoint &&
    url.pathname.startsWith('/v1/'+id+'/') && /^[a-f0-9]{64}\/$/.test(url.pathname.slice(5+id.length)),
    '请输入可信 Studio 导出的 HTTPS 通道配置。','SOURCE');
  must(Array.isArray(publicKey)&&publicKey.every(k=>typeof k==='string'&&k.startsWith('-----BEGIN PUBLIC KEY-----')),
    '需要受信任的 Ed25519 公钥。');
  if(ca!==undefined) {
    let cert;
    try {cert=new X509Certificate(ca);}catch {}
    must(url.hostname==='127.0.0.1' && typeof ca==='string' && cert?.toString()===ca &&
      cert.checkIP('127.0.0.1') && cert.verify(cert.publicKey),'仅接受同机 Studio 导出的本机证书。','CERT');
  }
  if(registration!==undefined) must(registration && /^[0-9a-f]{32}$/.test(registration.id) &&
    /^[0-9a-f]{64}$/.test(registration.secret),'登记凭据无效。');
  try {connect(config,{device:registration?.id||'0'.repeat(32)});}
  catch {must(false,'请检查设备登记、公钥数量和 Ed25519 格式。');}
  return config;
}
// Only for a dedicated launcher. Do not silently modify process TLS in library mode.
function trustLocal(config) {
  validate(config);
  if(!config.ca) return;
  const prior=tls.getCACertificates('default');
  if(!prior.includes(config.ca)) tls.setDefaultCACertificates([...prior,config.ca]);
}
function runtimeFor(kind,runtime) {
  if(kind==='tauri'){
    must(!runtime,'Tauri 直接使用已验签的程序，无需提供运行时。');
    return null;
  }
  must(runtime,'请通过 --runtime 指定本机信任的运行时。');
  const file=fs.realpathSync.native(runtime);
  must(fs.statSync(file).isFile(),'运行时必须是文件。');
  return file;
}
function checkBase(config,base) {
  const body=data(base.baseFile,16777216);
  const doc=config.kind==='electron'?require('quietshift-electron/image.cjs').parseImage(body,base.version):
    require('quietshift-native/image.cjs').parseImage(body,base.version);
  const prefix=config.kind==='electron'?'quietshift-electron':'quietshift-native';
  require(prefix+'/blocks.cjs').copy(doc,[base.baseFile+'.blocks']);
  return config.kind==='python' && doc.entry==='image/adapter.py' &&
    doc.entries.some(([name])=>name==='image/quietshift_assist/runtime.py')?'assist':'standard';
}
async function provision(profile,directory,{runtime,report=false,packages,tray=false,local=false}={}) {
  const config=validate(json(profile));
  must(typeof report==='boolean','请明确指定是否回报。');
  const exe=runtimeFor(config.kind,runtime);
  if(local)trustLocal(config);
  const root=fresh(directory);
  const tmp=fs.mkdtempSync(path.join(path.dirname(root),'.qs-provision-'));
  try {
    const dir=path.join(tmp,'client');
    const device=deviceId(dir,config.registration);
    const base=await install(config,path.join(dir,'base'),device);
    const mode=checkBase(config,base);
    must(mode==='assist'||(!packages&&!tray),'仅 Assist 项目允许本机扩展包与托盘配置。');
    const site=packages?fs.realpathSync.native(packages):null;
    must(!site||fs.statSync(site).isDirectory(),'请提供已审核的 Python 第三方包目录。');
    fs.mkdirSync(path.join(dir,'data'),{mode:0o700});
    save(path.join(dir,'device.json'),{format:'quietshift/device/1',config,device,mode,report,
      runtime:exe,packages:site,tray});
    must(!exists(root),'设备目录已存在。','EXISTS');
    fs.renameSync(dir,root);
    return {id:config.appId,kind:config.kind,mode,base:base.version,report,registered:!!config.registration};
  } finally {fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6});}
}
function readSettings(root) {
  must(!path.relative(root,fs.realpathSync.native(root)),'设备目录不得链接。','PATH');
  const d=json(path.join(root,'device.json'));
  must(d.format==='quietshift/device/1' && typeof d.report==='boolean','请使用 qs install 创建独立的设备目录。');
  validate(d.config);
  must(/^[a-f0-9]{32}$/.test(d.device) && (!d.config.registration || d.device===d.config.registration.id) &&
    data(path.join(root,'studio.id'),32).toString()===d.device,'安装标识和登记配置不一致，请核对原设备目录。','DEVICE');
  return d;
}
async function acquire(root) {
  try {return await claim(root);}catch {must(false,'设备目录已占用或不可写，请勿重复启动。','BUSY');}
}
async function refresh(directory,profile) {
  const root=path.resolve(directory);
  const release=await acquire(root);
  try {
    const d=readSettings(root);
    const c=validate(json(profile));
    const old=d.config;
    must(c.appId===old.appId && c.kind===old.kind && c.endpoint===old.endpoint &&
      (!c.registration || old.registration && c.registration.id===d.device && c.registration.secret===old.registration.secret),
      '请使用同一应用、端点、设备的可信配置。','DEVICE');
    if(old.registration)c.registration=old.registration;
    checkBase(c,await installed(c,path.join(root,'base')));
    for(const name of ['current','trial','queued','download','next']){
      const file=path.join(root,'cache',name+'.qsu');
      if(exists(file)) wire.decode(await wire.readLocal(file),c.appId,wire.publicKeys(c.publicKey));
    }
    await wire.commit(path.join(root,'device.json'),Buffer.from(JSON.stringify({...d,config:c},null,2)+'\n'));
    return {id:c.appId,publicKeys:c.publicKey.length,registered:!!c.registration};
  } finally {await release();}
}
async function inspect(directory) {
  const root=path.resolve(directory);
  const {config,mode,report}=readSettings(root);
  const base=await installed(config,path.join(root,'base'));
  must(checkBase(config,base)===mode,'本地模式与已签名基线不一致。');
  const current=path.join(root,'cache/current.qsu');
  let version=base.version;
  if(exists(current)) version=wire.decode(await wire.readLocal(current),config.appId,wire.publicKeys(config.publicKey)).version;
  const dir=path.join(root,'reports');
  const list=exists(dir)?fs.readdirSync(dir,{recursive:true}):[];
  return {id:config.appId,kind:config.kind,mode,base:base.version,confirmed:version,
    report,registered:!!config.registration,pending:list.filter(f=>f.endsWith('.json')).length,
    rejected:list.filter(f=>f.endsWith('.rejected')).length};
}
async function openClient(directory,options={}) {
  const root=path.resolve(directory);
  const d=readSettings(root);
  const {config,device,mode}=d;
  const {checkInterval=3000,observeMs=2500,quietMs=450,idleTime=750,tasks,
    onPhase,onProgress,onRelease,onReportError,onHost,onError=()=>{},local=false}=options;
  must(Number.isInteger(checkInterval)&&checkInterval>=100,'自动检查间隔至少为 100 ms。');
  const unlock=await acquire(root);
  let link,owner,host,closing;
  function close(){
    return closing??=(async()=>{
      try {try {await host?.close();} finally {await owner?.close();}}
      finally {try {await link?.close();} finally {await unlock();}}
      return link?.reportStatus();
    })();
  }
  try {
    if(local)trustLocal(config);
    const base=await installed(config,path.join(root,'base'));
    must(checkBase(config,base)===mode,'本地接入模式与签名基线不一致。');
    const runtime=runtimeFor(config.kind,d.runtime);
    const folder=path.join(root,'data');
    must(fs.lstatSync(folder).isDirectory() && !path.relative(folder,fs.realpathSync.native(folder)),'应用数据目录不可用。');
    if(mode==='assist' && d.tray && process.platform==='win32') {
      const {shell,bind}=require('./engine/assist/quietshift_assist/assets/shell.cjs');
      owner=bind(cb=>shell(runtime,cb,d.tray));
    }
    link=connect(config,{device,telemetry:d.report,outboxDir:path.join(root,'reports'),
      onPhase:s=>{owner?.phase(s);return onPhase?.(s);},onProgress,onRelease,onReportError});
    const initial=mode==='assist'?{state:{folder,...(d.packages?{packages:d.packages}:{})},bounds:null}:options.initial;
    const args={...base,...link.options,cacheDir:path.join(root,'cache'),initial,checkInterval,
      observeMs,quietMs,idleTime,tasks,onError};
    if(config.kind==='electron'){
      const {QuietShift}=require('quietshift-electron');
      host=await new QuietShift({...args,electron:runtime}).start();
    } else {
      const {openNative}=require('quietshift-native');
      host=await openNative({...args,frameworks:[config.kind],python:runtime,onHost});
    }
    owner?.attach(host);
    return Object.freeze({close,status:()=>host.status(),checkpoint:()=>host.checkpoint(),
      job:data=>host.job(data),check:()=>host.check(),flush:link.flush,reportStatus:link.reportStatus});
  } catch(e){await close();throw e;}
}
module.exports={provision,inspect,refresh,openClient,validate,trustLocal};
