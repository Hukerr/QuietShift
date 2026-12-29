'use strict';
const fs=require('node:fs'),path=require('node:path');
const {settings,CONFIG,directory,must}=require('../common.cjs');
const {fresh,save}=require('../sdk/support.cjs');
const {policy,trust}=require('./format.cjs');
const {commit}=require('../sdk/quietshift/engine/wire.cjs');
const {context}=require('../diagnostics/journal.cjs');
const store=require('./store.cjs');

function checked(config,setting) {
  const {enabled}=policy(setting);
  if(enabled) trust(require('./trust.json'),config.publicKey);
  return setting;
}

async function configure(root,setting) {
  root=fs.realpathSync.native(root);
  const config=settings(root);
  config.sdk=checked(config,setting);
  await commit(path.join(root,CONFIG),Buffer.from(JSON.stringify(config,null,2)+'\n'));
  return status(root);
}
function status(root,overrides) {
  const config=settings(root);
  const opts=store.options(config,context(root,overrides?.home).home,overrides);
  return store.inspect(opts);
}

const bootFiles=['format.cjs','install.cjs','store.cjs','probe.cjs','loader.cjs','switch.cjs','trust.json'];
const diagFiles=['index.cjs','issue.cjs','reason.cjs','journal.cjs','prompt.cjs','prompt.ps1'];
function copy(dest) {
  directory(dest);
  for(const file of ['common.cjs','start.cjs','runtime.cjs','native.cjs','package.json','sdk','LICENSE',
    ...bootFiles.map(f=>'bootstrap/'+f),...diagFiles.map(f=>'diagnostics/'+f)]) {
    fs.cpSync(path.join(__dirname,'..',file),path.join(dest,file),{recursive:true,force:false,errorOnExist:true});
  }
}
function bridge(root,output,setting) {
  const config=settings(root);
  must(config.kind==='tauri','原生助手需要现有的单可执行文件项目配置。');
  config.sdk=checked(config,setting??config.sdk??'off');
  const dest=fresh(output);
  const tmp=fs.mkdtempSync(path.join(path.dirname(dest),'.bridge-'));
  try {
    copy(tmp);
    save(path.join(tmp,CONFIG),config);
    fs.renameSync(tmp,dest);
    return {id:config.id,policy:config.sdk,output:dest,entry:'start.cjs'};
  } finally {fs.rmSync(tmp,{force:true,recursive:true,maxRetries:3});}
}
module.exports={copy,checked,configure,status,bridge};
