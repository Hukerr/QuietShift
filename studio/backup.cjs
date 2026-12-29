'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {createCipheriv,createDecipheriv,randomBytes,scryptSync,X509Certificate}=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {Readable}=require('node:stream');
const wire=require('quietshift/engine/wire.cjs');
const {ensure,Invalid,plain,sha,dir,token}=require('./common.cjs');
const Store=require('./store.cjs');
const MAGIC=Buffer.from('QSBACKUP1\n');
const LENGTH=MAGIC.length+16+12;
const safe=/^studio-\d{13}-[a-f0-9]{12}\.qsbak$/;
const names=/^(?:studio\.sqlite|keys\/[a-zA-Z0-9_-]{1,64}\.pem|tls\/(?:localhost\.pem|local\.json)|artifacts\/[a-f0-9]{64}\/(?:[a-f0-9]{64}\.qsu|blocks\/[a-f0-9]{64}\.qsb))$/;
function validate(pass) {
  ensure(typeof pass==='string' && pass.length>=12 && Buffer.byteLength(pass)<=256 &&
    !/[\r\n\0]/.test(pass),'备份口令需至少 12 个字符，最多 256 字节');
}
function key(pass,header) {
  validate(pass);
  return scryptSync(pass,header.subarray(MAGIC.length,-12),32,{N:32768,r:8,p:1,maxmem:67108864});
}
function input(file) {
  const st=fs.lstatSync(file);
  ensure(st.isFile() && st.nlink===1 && !path.relative(file,fs.realpathSync.native(file)),'备份仅支持独立的普通文件');
  return st.size;
}
function read(fd,n,offset) {
  const b=Buffer.alloc(n);
  for(let at=0;at<n;){
    const bytes=fs.readSync(fd,b,at,n-at,offset+at);
    ensure(bytes>0,'备份意外结束');
    at+=bytes;
  }
  return b;
}
function inspect(root,file) {
  // Use only the snapshot to enumerate immutable assets. A concurrent release
  // cannot change either that list or the content-addressed files it references.
  const db=new DatabaseSync(file,{readOnly:true});
  const s=Object.assign(Object.create(Store.prototype),{db,vault:path.join(root,'keys'),data:path.join(root,'artifacts')});
  const entries=new Map([['studio.sqlite',file]]);
  let projects=0,versions=0;
  try {
    ensure(s.one('PRAGMA integrity_check').integrity_check==='ok' && !s.one('PRAGMA foreign_key_check'),'备份数据库校验失败');
    for (const p of s.all('SELECT * FROM projects')) {
      projects++;
      wire.validateId(p.id);
      const keys=s.keys(p.id);
      ensure(keys.some(k=>k.trusted && k.ready && k.fingerprint===p.signer),'当前签名私钥缺失或不匹配');
      for(const k of keys) {
        ensure(s.material({mode:'public',pem:k.pem}).fingerprint===k.fingerprint,'签名公钥指纹不匹配');
        if(k.alias && k.ready) entries.set('keys/'+k.alias+'.pem',path.join(s.vault,k.alias+'.pem'));
      }
      const sdk=p.kind==='electron'?'quietshift-electron':'quietshift-native';
      const codec=require(sdk+'/image.cjs'),chunks=require(sdk+'/blocks.cjs');
      let version=p.first;
      for (const r of s.all('SELECT * FROM releases WHERE project=? ORDER BY version',p.id)) {
        ensure(r.version===version++ && /^[a-f0-9]{64}$/.test(r.hash),'历史序号或摘要错误');
        versions++;
        const raw=s.signed(r);
        const image=codec.parseImage(wire.decode(raw,p.id,wire.publicKeys(s.pem(r))).body,r.version);
        ensure((image.framework||'electron')===p.kind,'发布目标不匹配');
        const prefix='artifacts/'+sha(p.id)+'/';
        entries.set(prefix+r.hash+'.qsu',s.bundle(p.id,r.hash));
        const blocks=path.join(s.folder(p.id),'blocks');
        const index=new Set(s.all('SELECT hash FROM objects WHERE project=? AND version=?',p.id,r.version).map(b=>b.hash));
        const refs=new Set(image.entries.flatMap(([,f])=>typeof f==='string'?[]:f.blocks.map(b=>b[1])));
        ensure(refs.size===index.size && [...refs].every(h=>index.has(h)),'资源索引不完整');
        ensure(chunks.copy(image,[blocks]).resourceBytes===r.total,'资源大小错误');
        for(const h of refs) entries.set(prefix+'blocks/'+h+'.qsb',path.join(blocks,h+'.qsb'));
      }
    }
    // Include unused but valid references stored by an administrator in the key vault.
    if(fs.existsSync(s.vault))for(const alias of s.aliases())
      entries.set('keys/'+alias+'.pem',path.join(s.vault,alias+'.pem'));
    const local=path.join(root,'tls/local.json');
    if(fs.existsSync(local)){
      const data=JSON.parse(plain(local,65536));
      const pem=path.join(root,'tls/localhost.pem');
      const cert=new X509Certificate(Buffer.from(data.der,'base64'));
      ensure(cert.toString()===plain(pem).toString() && cert.checkIP('127.0.0.1'),'本机 TLS 证书不匹配');
      require('node:tls').createSecureContext({pfx:Buffer.from(data.pfx,'base64'),passphrase:data.password});
      entries.set('tls/local.json',local);entries.set('tls/localhost.pem',pem);
    }
    return {entries,summary:{projects,versions,files:entries.size}};
  } finally {db.close();}
}
async function* frames(entries) {
  for (const [name,file] of entries) {
    ensure(names.test(name),'不支持的备份文件');
    const size=input(file);
    const head=Buffer.from(JSON.stringify({name,size}));
    const len=Buffer.alloc(4);
    len.writeUInt32BE(head.length);
    yield len;yield head;
    let bytes=0;
    for await(const bytesRead of fs.createReadStream(file)){bytes+=bytesRead.length;yield bytesRead;}
    ensure(bytes===size,'备份期间文件发生变化');
  }
}
async function snapshot(root,dest,pass) {
  validate(pass);
  input(path.join(root,'studio.sqlite'));
  ensure(!fs.existsSync(dest),'目标文件已存在');
  const tmp=fs.mkdtempSync(path.join(dir(path.dirname(dest)),'.studio-copy-'));
  try {
    const file=path.join(tmp,'studio.sqlite');
    const db=new DatabaseSync(path.join(root,'studio.sqlite'),{readOnly:true});
    try { db.exec('PRAGMA busy_timeout=5000');db.prepare('VACUUM INTO ?').run(file); }
    finally {db.close();}
    const {entries,summary}=inspect(root,file);
    const head=Buffer.concat([MAGIC,randomBytes(28)]);
    const cipher=createCipheriv('aes-256-gcm',key(pass,head),head.subarray(-12));
    cipher.setAAD(head);
    const output=path.join(tmp,'archive');
    fs.writeFileSync(output,head,{mode:0o600,flag:'wx'});
    await pipeline(Readable.from(frames(entries)),cipher,fs.createWriteStream(output,{flags:'a'}));
    fs.appendFileSync(output,cipher.getAuthTag(),{flush:true});
    fs.linkSync(output,dest);
    return {...summary,bytes:fs.statSync(dest).size};
  } finally {fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4});}
}
async function unpack(file,folder,pass) {
  const size=input(file);
  ensure(size>LENGTH+16,'备份文件不完整');
  const fd=fs.openSync(file,'r');
  let header,tag;
  try {header=read(fd,LENGTH,0);tag=read(fd,16,size-16);}
  finally {fs.closeSync(fd);}
  ensure(header.subarray(0,MAGIC.length).equals(MAGIC),'备份文件格式无效');
  const dec=createDecipheriv('aes-256-gcm',key(pass,header),header.subarray(-12));
  dec.setAAD(header);dec.setAuthTag(tag);
  const body=path.join(folder,'authenticated-stream');
  await pipeline(fs.createReadStream(file,{start:LENGTH,end:size-17}),dec,
    fs.createWriteStream(body,{flags:'wx',mode:0o600}));
  const total=input(body);
  const stream=fs.openSync(body,'r');
  const seen=new Set();
  try {
    for(let at=0;at<total;) {
      const n=read(stream,4,at).readUInt32BE(); at+=4;
      ensure(n>0 && n<=512,'备份条目异常');
      const {name,size:bytes}=JSON.parse(read(stream,n,at));at+=n;
      ensure(typeof name==='string' && names.test(name) && !seen.has(name) &&
        Number.isSafeInteger(bytes) && bytes>=0 && bytes<=total-at,'备份条目不合法');
      seen.add(name);
      const dest=path.join(folder,name);
      dir(path.dirname(dest));
      const out=fs.openSync(dest,'wx',0o600);
      try {
        let left=bytes;
        while(left) {
          const chunk=read(stream,Math.min(left,1048576),at);
          fs.writeFileSync(out,chunk);left-=chunk.length;at+=chunk.length;
        }
        fs.fsyncSync(out);
      } finally {fs.closeSync(out);}
    }
  } finally {fs.closeSync(stream);}
  fs.rmSync(body);
  ensure(seen.has('studio.sqlite'),'缺少快照');
  const {entries,summary}=inspect(folder,path.join(folder,'studio.sqlite'));
  ensure(seen.size===entries.size && [...seen].every(name=>entries.has(name)),'备份内容与数据库不匹配');
  return summary;
}
async function restore(file,dest,pass) {
  ensure(!dest || !fs.lstatSync(dest,{throwIfNoEntry:false}),'恢复目标已存在');
  const parent=dir(path.dirname(dest||file));
  const tmp=fs.mkdtempSync(path.join(parent,'.studio-restore-'));
  try {
    const result=await unpack(file,tmp,pass);
    if(dest) {
      ensure(!fs.lstatSync(dest,{throwIfNoEntry:false}),'目标已存在');
      fs.renameSync(tmp,dest);
    }
    return result;
  } finally {if(fs.existsSync(tmp))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4});}
}

async function execute({op,root,file,dest,pass}) {
  return op==='backup'?snapshot(root,file,pass):restore(file,dest,pass);
}
function worker(input) {
  return new Promise((resolve,reject)=>{
    const job=new Worker(__filename,{workerData:input});
    job.once('message',msg=>msg.ok?resolve(msg.ok):reject(new Invalid(msg.error)));
    job.once('error',reject);
    job.once('exit',()=>reject(Error('backup worker closed')));
  });
}
function history(root) {
  const folder=root+'.backups';
  if(!fs.existsSync(folder)) return [];
  dir(folder);
  return fs.readdirSync(folder).filter(n=>safe.test(n)).sort().reverse().map(name=>({
    name,created:Number(name.split('-')[1]),bytes:fs.lstatSync(path.join(folder,name)).size
  }));
}
async function manage(ctx,data) {
  const {op,pass}=data;
  validate(pass);
  const s=ctx.store;
  ensure(!ctx.copy,'请等待备份或恢复完成',409);
  const name=op==='backup'?'studio-'+Date.now()+'-'+token(6)+'.qsbak':data.name;
  ensure(typeof name==='string' && safe.test(name),'无效的备份名称');
  const file=path.join(dir(s.root+'.backups'),name);
  const dest=op==='restore'?s.root+'.restored-'+token(6):null;
  const job=ctx.copy=worker({op,root:s.root,file,dest,pass});
  try {
    const result=await job;
    const event={backup:'加密备份',verifyBackup:'备份检查',restore:'恢复到新目录'}[op];
    for(const {id} of s.all('SELECT id FROM projects')) s.log(id,event,name);
    return {...result,name,dest};
  } finally {ctx.copy=null;}
}
async function cli([op,file,dest,...rest]) {
  ensure(['backup','restore','verify'].includes(op) && file && !rest.length &&
    (op==='verify'?!dest:dest),'用法 backup 工作区 新备份文件 | verify 备份文件 | restore 备份文件 新工作区');
  ensure(!process.stdin.isTTY,'请从标准输入传入口令，不接受命令行口令');
  const pass=fs.readFileSync(0,'utf8').replace(/\r?\n$/,'');
  const first=path.resolve(file),second=dest && path.resolve(dest);
  const result=await execute(op==='backup'?{op,root:first,file:second,pass}:{op,file:first,dest:second,pass});
  console.log(JSON.stringify(result));
}
const error=e=>e instanceof Invalid?e.message:'操作失败，请检查口令、文件完整性、目录权限和磁盘空间';
if(!isMainThread && require.main===module) {
  execute(workerData).then(ok=>parentPort.postMessage({ok}),e=>parentPort.postMessage({error:error(e)}));
} else if (require.main===module) {
  process.umask(0o077);
  cli(process.argv.slice(2)).catch(e=>{console.error(error(e));process.exitCode=1;});
}
module.exports={history,manage,restore,snapshot};
