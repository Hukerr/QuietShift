'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {must,settings,data,verified,sdk,directory,sha,wire} = require('./common.cjs');

function readBase(root) {
  const config = settings(root);
  const baseFile = path.join(root,'base.qsapp');
  const raw = data(path.join(root,'base.qsu'),16777216);
  const {version,body,tag} = verified(raw,config,baseFile+'.blocks');
  must(data(baseFile,16777216).equals(body), '初始程序校验失败。');
  return {config,baseFile,version,tag};
}

async function openAuto(root, options={}) {
  root = fs.realpathSync.native(root);
  const {config,baseFile,version} = readBase(root);
  const {kind,mode,id,publicKey,target} = config;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(),'.local','share');
  const home = directory(path.resolve(options.home || path.join(local,'QuietShift','Auto',
    'app-'+id+'-'+sha(publicKey+target).slice(0,12))));
  const {onError=()=>{},onPhase,onRelease,onProgress,onHost,tasks,checkInterval=900000,
    quietMs=800,idleTime=1100,observeMs=2500,initial=null} = options;
  must(Number.isInteger(checkInterval) && checkInterval>=100, '请使用有效的自动检查间隔。');
  // Test and offline distributors may supply an absolute path via trusted launcher code.
  // A downloaded asset never determines an endpoint, key, runtime or working directory.
  const updateUrl = options.source ?? config.url;
  must(wire.sourceKind(updateUrl)==='https'||path.isAbsolute(updateUrl),'请使用 HTTPS 或本地绝对路径。');
  const args = {appId:id,cacheDir:path.join(home,'cache'),updateUrl,baseFile,version,
    publicKey,checkInterval,quietMs,idleTime,observeMs,tasks,onError,onPhase,onRelease,onProgress,
    initial:mode==='assist'?{state:{folder:directory(path.join(home,'data'))},bounds:null}:initial};
  const engine = require(sdk(kind));
  let runtime;
  if (kind!=='tauri') {
    const name = kind==='electron'?'electron':'python';
    const binary = name+(process.platform==='win32'?'.exe':'');
    runtime = fs.realpathSync.native(options.runtime || path.join(root,name,binary));
  }
  if (kind==='electron') return new engine.QuietShift({...args,electron:runtime}).start();
  return engine.openNative({...args,frameworks:[kind],python:runtime,onHost});
}

if (require.main===module) {
  openAuto(__dirname,{runtime:process.argv[2],onError:e=>console.error('QuietShift',e.message)})
    .catch(e=>{ console.error('无法启动应用',e.message); process.exitCode=1; });
}
module.exports = {openAuto,readBase};
