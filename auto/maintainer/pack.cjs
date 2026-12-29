'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const format=require('../quietshift-auto/bootstrap/format.cjs');
const {ID,FORMAT,need,unpack,version,trust}=format;
const {encode}=require('../quietshift-auto/sdk/quietshift/engine/wire.cjs');
const {data,fresh}=require('../quietshift-auto/sdk/support.cjs');
const root=path.resolve(__dirname,'../quietshift-auto');
const pinned=trust(require('../quietshift-auto/bootstrap/trust.json'));
const names=require('./runtime-files.json');

function body(dir=root) {
  const files=names.map(name=>{
    format.entryName(name);
    const bytes=data(path.join(dir,name),1048576);
    need(!/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(bytes.toString()),'private material');
    return [name,bytes.toString('base64')];
  });
  const meta=JSON.parse(data(path.join(dir,'package.json')));
  need(meta.engines.node==='>=24.5.0','Node requirement');
  return {format:FORMAT,api:1,version:meta.version,node:'24.5.0',files};
}
function sign(dir,privateKey) {
  const doc=body(dir);
  const key=crypto.createPublicKey(privateKey);
  const raw=encode(ID,version(doc.version).n,Buffer.from(JSON.stringify(doc)),privateKey);
  unpack(raw,{key});
  return raw;
}
function verify(raw,key=pinned.key,dir=root) {
  const release=unpack(raw,{key});
  if(dir) {
    const expected=body(dir);
    need(expected.version===release.version && expected.files.length===release.files.size &&
      expected.files.every(([n,b])=>release.files.get(n)?.toString('base64')===b),'source mismatch');
    const canonical=Buffer.from(JSON.stringify(expected));
    need(raw.subarray(64).equals(Buffer.concat([Buffer.from('quietshift/1\n'+ID+'\n'+release.n+'\n'),canonical])),
      'noncanonical payload');
  }
  return release;
}

function advance(old,release) {
  if(!old) return 'published';
  need(old.n<=release.n,'newer version is already live');
  if(old.n===release.n) {
    need(release.hash===old.hash,'conflicting version');
    return 'unchanged';
  }
  return 'published';
}

function cli([op,file,tag,...other]) {
  need(['sign','check'].includes(op) && file && !other.length,'use sign|check FILE [vX.Y.Z]');
  if(tag) need(tag==='v'+format.BUNDLED,'tag mismatch');
  if(op==='sign') {
    need(!process.env.CI && !process.env.GITHUB_ACTIONS,'sign only on the release workstation');
    const key=require('./key.cjs').openKey();
    need(crypto.createPublicKey(key).equals(pinned.key),'wrong signing identity');
    const raw=sign(root,key);
    verify(raw);
    fs.writeFileSync(fresh(file),raw,{flag:'wx',mode:0o600,flush:true});
  }
  const release=verify(read(file));
  console.log(JSON.stringify({sdk:release.version,format:FORMAT,bytes:release.raw.length,
    sha256:release.hash,files:release.files.size}));
}
function read(file) {return data(file,4194304);}
if(require.main===module) {
  try {cli(process.argv.slice(2));}
  catch(e) {console.error(e.message);process.exitCode=1;}
}
module.exports={body,sign,verify,advance,read,pinned,root};
