#!/usr/bin/env node
'use strict';
const {parseArgs}=require('node:util');
const {setTimeout:wait}=require('node:timers/promises');
const {must,redact,json}=require('./support.cjs');
const {build,init,scan,provision,inspect,refresh,openClient}=require('./index.cjs');
const version=require('./package.json').version;
const print=data=>console.log(JSON.stringify(data));
const help=`QuietShift `+version+`
接入
  qs scan Python包目录 [--python 路径]
  qs init 项目目录 [--id 应用ID] [--kind electron|python|tauri --entry 入口 --file 资源]
  qs init Python包目录 --id 应用ID --kind assist --out 新项目目录 [--python 路径]
  qs build 项目目录 --out 文件.qsrelease
管理
  qs studio [--root 数据目录] [--port 管理端口 --feed-port 更新端口] [--open]
  qs create 项目目录 --name 应用名
  qs preflight 文件.qsrelease
  qs publish 文件.qsrelease --title 标题 [--percent 比例 --notes 说明]
  qs enroll 应用ID --name 设备名 --out 设备.studio.json
  qs retire 设备.studio.json --ack
  qs policy 应用ID --mode off|pause|rollback --minimum 台数 --threshold 百分比 [--ack]
  qs rollout 应用ID --version 序号 --percent 比例 [--pause]
  qs rollback 应用ID --from 历史序号 --title 标题
  qs status 应用ID
  qs stop
  管理命令均支持 --session 路径.session.json
设备
  qs install 配置.studio.json --device 新目录 [--runtime 运行时 --report --packages 依赖目录 --tray 本地设置.json]
  qs start 设备目录 [--interval 毫秒]
  qs inspect 设备目录
  qs refresh 设备目录 --profile 配置.studio.json
  qs --version`;
const names={
  scan:'python',init:'id kind entry file out python',build:'out',studio:'root port feed-port open session',
  create:'name session',preflight:'session',publish:'title notes percent session',enroll:'name out session',
  retire:'ack session',policy:'mode minimum threshold ack session',rollout:'version percent pause session',rollback:'from title session',
  status:'session',stop:'session',install:'device runtime report packages tray',start:'interval',
  inspect:'',refresh:'profile'
};
function options(cmd,args){
  must(Object.hasOwn(names,cmd),'未知命令。运行 qs --help 查看用法。','USAGE');
  const schema=Object.fromEntries(names[cmd].split(' ').filter(Boolean).map(k=>[k,{
    type:['ack','pause','open','report'].includes(k)?'boolean':'string',multiple:k==='file'}]));
  let parsed;
  try {parsed=parseArgs({args,options:schema,allowPositionals:true,strict:true,tokens:true});}
  catch {must(false,'选项或参数错误。运行 qs --help 查看用法。','USAGE');}
  const used=new Set();
  for(const t of parsed.tokens)if(t.kind==='option'){
    must(!used.has(t.name)||t.name==='file','同一个选项不能重复。','USAGE');
    used.add(t.name);
  }
  const {values:v,positionals:p}=parsed;
  must(p.length===(['studio','stop'].includes(cmd)?0:1),'位置参数数量不正确。运行 qs --help 查看用法。','USAGE');
  for(const name of ['interval','minimum','threshold','version','from','percent','port','feed-port']){
    if(Object.hasOwn(v,name)){
      must(/^(0|[1-9][0-9]*)$/.test(v[name])&&Number.isSafeInteger(+v[name]),'请检查整数参数 --'+name+'。','USAGE');
      v[name]=+v[name];
    }
  }
  return [p[0],v];
}
async function main([cmd,...args]){
  if(!cmd||cmd==='--help'||cmd==='help')return console.log(help);
  if(cmd==='--version')return console.log(version);
  const [major,minor]=process.versions.node.split('.').map(Number);
  must((major>24||major===24&&minor>=5) && typeof require('node:tls').setDefaultCACertificates==='function',
    '请使用 Node 24.5 或更高版本，或使用随包运行时。','VERSION');
  const [input,v]=options(cmd,args);
  process.umask(0o077);
  switch(cmd){
    case 'scan':{
      const report=scan(input,v.python);
      if(!report.ready)process.exitCode=2;
      return print(report);
    }
    case 'init':return print(init(input,{...v,files:v.file}));
    case 'build':return print(await build(input,v.out));
    case 'install':
      must(v.device,'请用 --device 指定设备目录。');
      return print(await provision(input,v.device,{...v,tray:v.tray?json(v.tray):false,local:true}));
    case 'inspect':return print(await inspect(input));
    case 'refresh':
      must(v.profile,'请指定 --profile 配置文件。');
      return print(await refresh(input,v.profile));
    case 'start':{
      const app=await openClient(input,{local:true,checkInterval:v.interval,
        onPhase:({phase,version,pid})=>print({phase,version,pid}),
        onReportError:()=>console.warn('结果待补报，请检查网络和设备凭据。'),
        onError:e=>console.warn('更新或运行异常',redact(e).code)});
      let stopped=false;
      for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{stopped=true;});
      try {
        while(!stopped && !app.status().closed && !app.status().failed)await wait(200);
        if(app.status().failed)process.exitCode=1;
      } finally {const result=await app.close();if(result)print(result);}
      break;
    }
    default:{
      const result=await require('./admin.cjs').command(cmd,input,v);
      if(result)print(result);
    }
  }
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{
  console.error(JSON.stringify(redact(error)));process.exitCode=1;
});
