'use strict';
// Run independently of Studio. Use only trusted configuration and runtime paths.
// Administration and the lab never spawn this program.
const path = require('node:path');
const fs = require('node:fs');
const {connect,deviceId,install,installed} = require('./client.cjs');

async function run([profile,folder,runtime,flag,...rest]) {
  if (!profile || !folder || !runtime || rest.length || flag && flag!=='--report')
    throw Error('用法 node run-client.cjs 配置文件 设备目录 运行时路径 [--report]。Tauri 的运行时位置填写 -');
  const config=JSON.parse(fs.readFileSync(profile,'utf8'));
  const exe=runtime==='-' ? null : path.resolve(runtime);
  if (config.kind==='tauri' ? exe : !exe || !fs.statSync(exe).isFile()) throw Error('请指定可信的客户端运行时');
  const home=path.resolve(folder);
  const provision=path.join(home,'install');
  const cacheDir=path.join(home,'cache');
  const device=deviceId(home,config.registration);
  let resolveClosed;
  const closed=new Promise(done=>{resolveClosed=done;});
  const link=connect(config,{device,telemetry:flag==='--report',outboxDir:path.join(home,'reports'),
    onReportError:()=>console.error('本次更新结果未能送达'),
    onPhase({phase,version,pid,failed}){
      console.log(JSON.stringify({phase,version,pid}));
      if (failed) process.exitCode=1;
      if (phase==='closed') resolveClosed();
    }});
  const base=await (fs.existsSync(provision)?installed(config,provision):install(config,provision,device));
  const params={...link.options,...base,cacheDir,checkInterval:3000,
    onError:e=>{
      const code=e.cause?.code || e.code || e.name;
      console.error(['ECONNREFUSED','ENETUNREACH','ETIMEDOUT','ENOTFOUND'].includes(code)
        ? '更新源暂时无法访问，保留本地版本' : '应用或更新异常', code);
    }};
  let app;
  if (config.kind==='electron') {
    const {QuietShift}=require('quietshift-electron');
    app=await new QuietShift({...params,electron:exe}).start();
  } else {
    const {openNative}=require('quietshift-native');
    app=await openNative({...params,frameworks:[config.kind],python:exe});
  }
  for (const name of ['SIGINT','SIGTERM']) process.once(name,()=>void app.close());
  await closed;
  await app.close();
  const status=await link.close();
  if (status?.pending) console.log('待补交更新结果',status.pending);
  if (status?.rejected || status?.lost) console.error('请检查设备凭据和本地上报队列',status);
}
if (require.main===module) run(process.argv.slice(2)).catch(e=>{
  console.error('启动失败', e.message.startsWith('用法 ')?e.message:
    '请检查配置、信任公钥、证书、设备目录和运行时。', e.code || e.name);
  process.exitCode=1;
});
