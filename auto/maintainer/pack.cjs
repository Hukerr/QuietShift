'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const format=require('../quietshift-auto/bootstrap/format.cjs');
const {need,version,trust}=format;
const {encode}=require('../quietshift-auto/sdk/quietshift/engine/wire.cjs');
const {data,fresh}=require('../quietshift-auto/sdk/support.cjs');
const root=path.resolve(__dirname,'../quietshift-auto');
const pinned=trust(require('../quietshift-auto/bootstrap/trust.json'));
const names=require('./runtime-files.json');
const tools=require('../quietshift-auto/tools/format.cjs');
const native=path.resolve(__dirname,'../native');

function body(dir=root,channel=format,adapters=native) {
  const list=channel===tools?[...new Set([...names,...tools.required])].sort():names;
  const files=list.map(name=>{
    if(channel===format) format.entryName(name);
    const file=name.startsWith('native/')?path.join(adapters,name.slice(7)):path.join(dir,name);
    const bytes=data(file,1048576);
    need(!/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(bytes.toString()),'private material');
    return [name,bytes.toString('base64')];
  });
  const meta=JSON.parse(data(path.join(dir,'package.json')));
  need(meta.engines.node==='>=24.5.0','Node requirement');
  return {format:channel.FORMAT,api:1,version:meta.version,node:'24.5.0',files};
}
function sign(dir,privateKey,channel=format,adapters) {
  const doc=body(dir,channel,adapters);
  const key=crypto.createPublicKey(privateKey);
  const raw=encode(channel.ID,version(doc.version).n,Buffer.from(JSON.stringify(doc)),privateKey);
  channel.unpack(raw,{key});
  return raw;
}
function verify(raw,key=pinned.key,dir=root,channel=format,adapters) {
  const release=channel.unpack(raw,{key});
  if(dir) {
    const expected=body(dir,channel,adapters);
    need(expected.version===release.version && expected.files.length===release.files.size &&
      expected.files.every(([n,b])=>release.files.get(n)?.toString('base64')===b),'source mismatch');
    const canonical=Buffer.from(JSON.stringify(expected));
    need(raw.subarray(64).equals(Buffer.concat([Buffer.from('quietshift/1\n'+channel.ID+'\n'+release.n+'\n'),canonical])),
      'noncanonical payload');
  }
  return release;
}

function verifyPair(runtime,builder,key=pinned.key,source=root,adapters) {
  const sdk=verify(runtime,key,source);
  const kit=verify(builder,key,source,tools,adapters);
  need(sdk.n===kit.n && [...sdk.files].every(([name,bytes])=>kit.files.get(name)?.equals(bytes)),
    'runtime and build tools disagree');
  return {sdk,kit};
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
  need(['sign','check','sign-tools','check-tools'].includes(op) && file && !other.length,
    'use sign|check|sign-tools|check-tools FILE [vX.Y.Z]');
  const channel=op.endsWith('-tools')?tools:format;
  if(tag) need(tag==='v'+format.BUNDLED,'tag mismatch');
  if(op.startsWith('sign')) {
    need(!process.env.CI && !process.env.GITHUB_ACTIONS,'sign only on the release workstation');
    const key=require('./key.cjs').openKey();
    need(crypto.createPublicKey(key).equals(pinned.key),'wrong signing identity');
    const raw=sign(root,key,channel);
    verify(raw,pinned.key,root,channel);
    fs.writeFileSync(fresh(file),raw,{flag:'wx',mode:0o600,flush:true});
  }
  const release=verify(read(file),pinned.key,root,channel);
  console.log(JSON.stringify({sdk:release.version,format:channel.FORMAT,bytes:release.raw.length,
    sha256:release.hash,files:release.files.size}));
}
function read(file) {return data(file,4194304);}
if(require.main===module) {
  try {cli(process.argv.slice(2));}
  catch(e) {console.error(e.message);process.exitCode=1;}
}
module.exports={body,sign,verify,verifyPair,advance,read,pinned,root,tools};
