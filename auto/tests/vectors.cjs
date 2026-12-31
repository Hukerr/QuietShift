'use strict';
// Reproducible, public test key. Not an application trust root.
// node vectors.cjs > vectors.json for implementations in other languages.
const crypto = require('node:crypto');
const {wire,serial,sha} = require('../quietshift-auto/common.cjs');
const sets = require('../quietshift-auto/components/manifest.cjs');
const codec = require('../quietshift-auto/sdk/quietshift-native/blocks.cjs');
const seed = crypto.createHash('sha256').update('public QuietShift conformance data/1').digest();
const privateKey = crypto.createPrivateKey({type:'pkcs8',format:'der',
  key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed])});
const pub = crypto.createPublicKey(privateKey);
const config = {id:'example.conformance',kind:'tauri',target:process.platform+'-'+process.arch,
  publicKey:pub.export({type:'spki',format:'pem'})};
const publicBytes = pub.export({type:'spki',format:'der'}).subarray(-32).toString('base64');
const raw = value => Buffer.from(JSON.stringify(value));
const b64 = value => value.toString('base64');
function sample(tag) {
  const components = [
    {id:'main',role:'app',version:tag,scope:'user',files:['Note.exe'],requires:{admin:'v1.0.0',service:'v1.0.0'}},
    {id:'admin',role:'admin',version:tag,scope:'machine',files:['Worker.exe'],requires:{}},
    {id:'service',role:'service',version:tag,scope:'machine',files:['Standby.exe'],requires:{admin:'v1.0.0'}},
    {id:'data',role:'resource',version:'v1.0.0',scope:'user',files:['lang/中文.txt'],requires:{}},
  ];
  const files = components.map(c=>Buffer.from(c.id+c.version));
  const entries = components.map((c,i)=>{
    const size=files[i].length,sha256=sha(files[i]);
    return [c.files[0],{size,sha256,blocks:[[size,sha256]]}];
  });
  const version=serial(tag);
  const image = {format:'quietshift/native/1',version,origin:version,os:process.platform,
    arch:process.arch,framework:'tauri',entry:'Note.exe',entries};
  return {version,files,doc:{format:'quietshift/components/1',components,image,launch:'app'}};
}
function signed(s,mutate=()=>{},key=config.id) {
  mutate(s.doc.components,s.doc.image.entries,s.files,s.doc);
  const machine=[];
  for(const c of s.doc.components)if(c.scope==='machine'){
    for(const [i,name] of c.files.entries()){
      const f=s.doc.image.entries.find(e=>e[0]===name)?.[1]??{};
      machine.push({name,size:f.size,sha256:f.sha256,exec:!i&&sets.executable(c.role)});
    }
  }
  const message=Buffer.from(['quietshift/protected/1',key,config.target,s.version,JSON.stringify(machine)].join('\n'));
  s.doc.authorization??=machine.length?b64(crypto.sign(null,message,privateKey)):null;
  return wire.encode(key,s.version,raw(s.doc),privateKey);
}
function vectors() {
  const previous=signed(sample('v1.5.1'));
  const cases=[];
  function add(name,accept=false,mutate,tag='v1.5.2'){
    const s=sample(tag);
    const bytes=signed(s,mutate,name==='identity'?'wrong.identity':config.id);
    if(name==='signature')bytes[5]^=1;
    cases.push({name,accept,raw:b64(bytes),contents:s.files.map(b64)});
  }
  add('ok',true);
  add('unchanged',true,undefined,'v1.5.1');
  add('signature');
  add('identity');
  add('file',false,(c,e,f)=>f[0][0]^=1);
  add('block',false,(c,e)=>e[1][1].blocks[0][1]='0'.repeat(64));
  add('digest',false,(c,e)=>e[0][1].sha256='0'.repeat(64));
  add('length',false,(c,e,f)=>f[0]=Buffer.concat([f[0],Buffer.alloc(1)]));
  add('escape',false,(c,e)=>e[3][0]=c[3].files[0]='../win.ini');
  add('device',false,(c,e)=>e[3][0]=c[3].files[0]='com1.txt');
  add('collision',false,(c,e)=>e[3][0]=c[3].files[0]='note.exe');
  add('missing',false,(c,e,f)=>{c.splice(2,1);e.splice(2,1);f.splice(2,1);});
  add('minimum',false,c=>c[0].requires.admin='v1.5.3');
  add('service-dependency',false,c=>c[2].requires.data='v1.0.0');
  add('role',false,c=>c[1].role='service');
  add('scope',false,(c,e)=>{c[3].scope='machine';e[3][0]=c[3].files[0]='lang/en.txt';});
  add('elevation',false,c=>c[1].scope='user');
  add('serial-downgrade',false,undefined,'v1.5.0');
  add('component-downgrade',false,c=>c[2].version='v1.5.0');
  add('rewrite-release',false,c=>c[0].requires.admin='v1.5.0','v1.5.1');
  add('rewrite-component',false,(c,e,f)=>{
    const bytes=f[3]=Buffer.from('modified');const size=bytes.length,sha256=sha(bytes);
    e[3][1]={size,sha256,blocks:[[size,sha256]]};
  });
  add('authorization',false,(c,e,f,d)=>d.authorization=b64(Buffer.alloc(64)));
  add('bad-platform',false,(c,e,f,d)=>d.image.arch='other');
  add('unexpected-field',false,(c,e,f,d)=>d.command='untrusted');
  add('invalid-tag',false,c=>c[2].version='v01.0.0');
  return {format:'quietshift/conformance/1',config,publicBytes,previous:b64(previous),cases};
}
function js(v) {
  const old=sets.decode(Buffer.from(v.previous,'base64'),v.config);
  return v.cases.map(test=>{
    try{
      const next=sets.decode(Buffer.from(test.raw,'base64'),v.config);
      sets.compare(old,next);
      next.image.entries.forEach(([,file],i)=>{
        const content=Buffer.from(test.contents[i],'base64');
        if(content.length!==file.size)throw Error('size');
        let off=0;
        codec.assemble(file,(n,hash)=>{
          const bytes=content.subarray(off,off+n);
          if(sha(bytes)!==hash)throw Error('block');
          off+=n;return bytes;
        });
      });
      return true;
    }catch{return false;}
  });
}
if(require.main===module) {
  const result=vectors();
  require('node:assert/strict').deepEqual(js(result),result.cases.map(c=>c.accept));
  process.stdout.write(JSON.stringify(result));
}
module.exports={js,vectors};
