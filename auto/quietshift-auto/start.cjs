'use strict';
const fs = require('node:fs');
const diagnostics = require('./diagnostics/index.cjs');
const path = require('node:path');
const {must,settings,data,verified,sdk,directory,wire} = require('./common.cjs');

function readBase(root, config=settings(root)) {
  const baseFile = path.join(root,'base.qsapp');
  const raw = data(path.join(root,'base.qsu'),16777216);
  const {version,body,tag} = verified(raw,config,baseFile+'.blocks');
  must(data(baseFile,16777216).equals(body), '初始程序校验失败。');
  return {config,baseFile,version,tag};
}

async function openAuto(root, options={}) {
  const session = diagnostics.begin(root,options);
  try {
    const app = await launch(fs.realpathSync.native(root),options,session);
    return session.attach(app);
  } catch(error) {
    session.log.error(error,'startup');
    throw error;
  }
}

async function launch(root, options, session) {
  const config = settings(root);
  session.log.step('base');
  const {baseFile,version} = readBase(root,config);
  const {kind,mode,id,publicKey} = config;
  session.log.step('configuration');
  const home = directory(session.home);
  const {onHost,tasks,checkInterval=900000,
    quietMs=800,idleTime=1100,observeMs=2500,initial=null} = options;
  must(Number.isInteger(checkInterval) && checkInterval>=100, '请使用有效的自动检查间隔。');
  // Test and offline distributors may supply an absolute path via trusted launcher code.
  // A downloaded asset never determines an endpoint, key, runtime or working directory.
  const updateUrl = options.source ?? config.url;
  must(wire.sourceKind(updateUrl)==='https'||path.isAbsolute(updateUrl),'请使用 HTTPS 或本地绝对路径。');
  const args = {appId:id,cacheDir:path.join(home,'cache'),updateUrl,baseFile,version,
    publicKey,checkInterval,quietMs,idleTime,observeMs,tasks,...session.callbacks(),
    initial:mode==='assist'?{state:{folder:directory(path.join(home,'data'))},bounds:null}:initial};
  session.log.step('runtime');
  const engine = require(sdk(kind));
  let runtime;
  if (kind!=='tauri') {
    const name = kind==='electron'?'electron':'python';
    const binary = name+(process.platform==='win32'?'.exe':'');
    runtime = fs.realpathSync.native(options.runtime || path.join(root,name,binary));
  }
  session.log.step('startup');
  if (kind==='electron') return new engine.QuietShift({...args,electron:runtime}).start();
  return engine.openNative({...args,frameworks:[kind],python:runtime,onHost});
}

if (require.main===module) {
  const args=process.argv.slice(2);
  if (['logs','report','preview'].includes(args[0])) {
    diagnostics.command(__dirname,args).then(result=>console.log(JSON.stringify(result,null,2)),
      e=>{console.error(e.message);process.exitCode=1;});
  } else {
    openAuto(__dirname,{runtime:args[0],onDiagnostic:({record,file})=>{
      console.error('QuietShift',record.stage,record.summary,file||'无法保存诊断日志');
    }}).catch(()=>{process.exitCode=1;});
  }
}
module.exports = {openAuto,readBase};
