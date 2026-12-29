'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// One immutable record per attempt. No URL, authorization header or account data
// is written to disk. A receipt lost in transit is safe to submit again.
function outbox({folder, url, registration, onError}) {
  const pending = new Map();
  const scope = createHash('sha256').update(url).digest('hex');
  const dir = folder && path.join(path.resolve(folder),scope);
  const MAX = 1024;
  let stopped=false, flight, timer, retry=0, lost=0, rejected=0, ready=false;
  function report(e) {
    try { Promise.resolve(onError?.(e)).catch(()=>{}); } catch {}
  }
  function move(file) {
    if (file) fs.renameSync(file,file+'.rejected');
    rejected++;
  }
  function start() {
    if (!dir || ready) return;
    fs.mkdirSync(dir,{mode:0o700,recursive:true});
    for (const name of fs.readdirSync(dir).sort()) {
      if (/^\d{13}-[a-f0-9]{32}\.json\.rejected$/.test(name)) { rejected++; continue; }
      if (!/^\d{13}-[a-f0-9]{32}\.json$/.test(name)) continue;
      const file=path.join(dir,name);
      const stat=fs.lstatSync(file);
      if (!stat.isFile() || stat.size>1024) { move(file); continue; }
      const body=fs.readFileSync(file,'utf8');
      try {
        const obj=JSON.parse(body);
        if(obj.attempt!==name.slice(14,-5) || Object.keys(obj).sort().join()!==
          'attempt,completedAt,downloaded,duration,reason,result,resumed,reused,version') throw Error('Invalid local event');
        pending.set(obj.attempt,{file,body});
      } catch(e) { move(file);report(e); }
    }
    ready=true;
  }
  function persist(body) {
    const event=JSON.parse(body);
    const name=Date.now()+'-'+event.attempt+'.json';
    if (pending.size+rejected>=MAX) {
      lost++;report(Error('Studio outbox full'));return;
    }
    const row={body};
    if (dir) {
      const file=path.join(dir,name);
      try {
        if (!ready) start();
        fs.writeFileSync(file+'.tmp',body,{mode:0o600,flag:'wx',flush:true});
        fs.renameSync(file+'.tmp',file);
        row.file=file;
      } catch(e) { report(e); }
    }
    pending.set(event.attempt,row);
    void flush();
  }
  async function deliver() {
    try { start(); } catch(e) { report(e); retry++; }
    for (const [key,row] of pending) {
      const res=await fetch(url+'events',{method:'POST',headers:{'Content-Type':'application/json',
        ...(registration?{Authorization:'Bearer '+registration.secret}:{})},
        redirect:'error',signal:AbortSignal.timeout(3500),body:row.body});
      if (res.status===200) {
        const receipt=await res.json();
        if (typeof receipt?.recorded!=='boolean') throw Error('Invalid Studio receipt');
        if(row.file) fs.rmSync(row.file,{force:true});
      } else {
        await res.body?.cancel();
        const e=Error('Studio event HTTP '+res.status);
        if (![400,403,409,413,422].includes(res.status)) throw e;
        move(row.file);
        report(e);
      }
      pending.delete(key);
      retry=0;
    }
  }
  function status() {return {pending:pending.size,rejected,lost,durable:!!dir && ready,
    volatile:[...pending.values()].filter(r=>!r.file).length};}
  function flush() {
    if (flight) return flight;
    clearTimeout(timer);
    flight=Promise.resolve().then(deliver).catch(e=>{ retry++;report(e); }).finally(()=>{
      flight=null;
      if(!stopped && (pending.size || (dir&&!ready))) {
        const ms= Math.min(60000,500*2**Math.min(7,retry))*(0.8+Math.random()*0.2);
        timer=setTimeout(flush,ms);
        timer.unref();
      }
    }).then(status);
    return flight;
  }
  if(dir) {
    try { start(); } catch(e) { report(e); }
    if (!ready || pending.size) void flush();
  }
  return {persist,flush,status,async close(){
    stopped=true;clearTimeout(timer);return flush();
  }};
}
module.exports = outbox;
