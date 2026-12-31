'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {generateKeyPairSync}=require('node:crypto');
const {root,sign}=require('../maintainer/pack.cjs');
const qs=require('../quietshift-auto');
const {wire}=require('../quietshift-auto/common.cjs');
const {ID,version,BUNDLED}=require('../quietshift-auto/bootstrap/format.cjs');
const base=version(BUNDLED);
const nextSDK=n=>[base.major,base.minor,base.patch+n].join('.');

const json=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file));
function fixture(tmp,source,kind='tauri',initial) {
  const keys=generateKeyPairSync('ed25519');
  const trusted={format:'quietshift/sdk-trust/1',source:source||path.join(tmp,'auto-v1.qsu'),
    publicKey:keys.publicKey.export({type:'spki',format:'pem'})};
  const home=path.join(tmp,'home'),app=path.join(tmp,'installed');
  const src=path.join(tmp,'project'),out=path.join(tmp,'feed');
  const key=path.join(tmp,'developer.pem');
  const build=path.join(tmp,'upstream');
  const entry=kind==='tauri'?'app.exe':'app.py';
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src,entry),initial||'test image, never executed');
  qs.setup(src,'https://example.org/client/latest.qsu',{kind,entry,key,id:'test.sdk',sdk:'compatible'});
  qs.bundle(src,initial?'1.0.0':'1.2.3',app,key);
  json(path.join(app,'bootstrap/trust.json'),trusted);
  const start=()=>require(path.join(app,'start.cjs'));
  const config=path.join(app,'quietshift.auto.json');
  function make(v,extra='',mutate) {
    fs.cpSync(root,build,{recursive:true});
    const meta=path.join(build,'package.json');
    json(meta,{...read(meta),version:v});
    if(extra) fs.appendFileSync(path.join(build,'runtime.cjs'),'\n'+extra+'\n');
    mutate?.(build);
    return sign(build,keys.privateKey);
  }
  function changed(raw,edit) {
    const {body}=wire.decode(raw,ID,[keys.publicKey]);
    const doc=JSON.parse(body);
    edit(doc);
    return wire.encode(ID,version(doc.version).n,Buffer.from(JSON.stringify(doc)),keys.privateKey);
  }
  const publish=(...args)=>fs.writeFileSync(trusted.source,make(...args));
  return {app,src,out,entry,key,keys,start,trusted,config,home,tmp,make,publish,changed,build};
}
function testProject(t,source) {
  const tmp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qs runtime '));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5}));
  return fixture(tmp,source);
}
module.exports={fixture,testProject,read,json,nextSDK};
