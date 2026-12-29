'use strict';
// Self-contained capacity test. No URL input. Only the fresh local Studio instance
// created here is ever addressed. A separate client process owns all TLS sockets.
const fs=require('node:fs');
const os=require('node:os');
const https=require('node:https');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {sha}=require('../common.cjs');
const wire=require('quietshift/engine/wire.cjs');
const {workspace}=require('./requests.cjs');
const now=()=>performance.now();
const round=n=>Math.round(n*10)/10;
const app='studio.capacity';
const uid=i=>sha('device/'+i).slice(0,32);
function assignment(i){
  const key=sha('quietshift/rollout/1\n'+app+'\nr'+uid(i));
  return parseInt(key.slice(0,12),16)%10000<2500?2:1;
}
function metrics(values) {
  const sorted=values.slice().sort((a,b)=>a-b);
  const pct=p=>sorted[Math.ceil(p*sorted.length)-1];
  return {p50:pct(.5),p95:pct(.95),p99:pct(.99),last:pct(1)};
}

async function wave(agent,options,roundIndex) {
  const {count,origin,ca,prefix,tags}=options;
  const devices=Array.from({length:count},(_,i)=>({i,v:assignment(i),path:prefix+uid(i)+'/latest.qsu'}));
  const ports=new Set(), sockets=[], requests=[], responses=[];
  const done=new Array(count);
  const start=now();
  let begun, errors=0, receivedBytes=0;
  // Throttle only TLS setup. Nothing is written to HTTP until every socket
  // has completed certificate validation and all requests can be released at once.
  async function ready({i,v,path}) {
    let signal,failure;
    const established=new Promise((ok,no)=>{signal=ok; failure=no;});
    const request=https.request(origin,{agent,ca,path,method:'GET',
      headers:roundIndex?{'if-none-match':'"'+tags[v]+'"'}:{}});
    requests[i]=request;
    request.on('socket',socket=>{
      const mark=()=>{
        if(!socket.authorized || !socket.localPort) {failure(Error('Unverified socket'));return;}
        ports.add(socket.localPort);
        sockets.push(socket);
        signal();
      };
      if(socket.connecting || !socket.authorized)socket.once('secureConnect',mark);
      else mark();
    });
    const received=new Promise((resolve,reject)=>{
      request.once('error',e=>{failure(e);reject(e);});
      request.once('response',res=>{
        const parts=[];
        res.on('data',p=>parts.push(p));
        res.once('error',reject);
        res.once('end',()=>{
          try {
            const body=Buffer.concat(parts);
            assert.equal(res.statusCode,roundIndex?304:200);
            assert.equal(res.headers.etag,'"'+tags[v]+'"');
            if(!roundIndex)assert.equal(sha(body),tags[v]);else assert.equal(body.length,0);
            receivedBytes+=body.length;
            done[i]=round(now()-begun);
            resolve();
          } catch(e) {reject(e);}
        });
      });
    });
    responses.push(received.catch(e=>{if(!errors++)console.error(e.code||e.message);}));
    return established;
  }
  for(let i=0;i<count;i+=48) await Promise.all(devices.slice(i,i+48).map(ready));
  assert.equal(ports.size,count);
  assert(sockets.every(s=>s.writable&&!s.destroyed));
  begun=now();
  for(const r of requests)r.end();
  const dispatch=round(now()-begun);
  await Promise.all(responses);
  assert.equal(errors,0);
  assert.equal(done.filter(Number.isFinite).length,count);
  const result={status:roundIndex?304:200,connected:ports.size,setup:round(begun-start),dispatch,
    ...metrics(done),errors,receivedBytes,completed:done.length};
  console.log('PASS',JSON.stringify(result));
  return result;
}
async function driver(options) {
  assert.equal(new URL(options.origin).hostname,'127.0.0.1');
  assert.match(options.origin,/^https:\/\/127\.0\.0\.1:\d+$/);
  assert([1000,10000].includes(options.count));
  const agent=new https.Agent({keepAlive:true,maxSockets:options.count,maxFreeSockets:options.count});
  try {
    const rows=[];
    for(const n of [0,1])rows.push(await wave(agent,options,n));
    process.send({rows,peakKiB:process.resourceUsage().maxRSS});
  } finally {agent.destroy();}
}
async function run(count) {
  const s=await workspace({feedConnections:count+32});
  try {
    const api=d=>s.api({id:app,...d});
    await api({op:'create',kind:'electron',example:true,name:'回环验证'});
    const canonical={};
    for(const version of [1,2]) {
      await api({op:'sample',version,title:'本机验证 '+version,percent:version===1?100:25});
      canonical[version]=await api({op:'download',version});
    }
    const cfg=await api({op:'config'});
    const tags={}, manifests={};
    for(const v of [1,2]) {
      const raw=canonical[v];
      const verified=wire.decode(raw,app,wire.publicKeys(cfg.publicKey));
      assert.equal(verified.version,v);
      tags[v]=sha(raw);
      manifests[v]=raw.toString('base64');
    }
    const origin=new URL(cfg.endpoint);
    const client=fork(__filename,['client'],{windowsHide:true,timeout:180000});
    let proof;
    client.once('message',value=>{proof=value;});
    client.send({count,origin:origin.origin,ca:fs.readFileSync(s.ca,'ascii'),prefix:origin.pathname,tags});
    const [code]=await once(client,'close');
    assert.equal(code,0);
    assert.equal(proof?.rows.length,2);
    const state=await api({op:'state'});
    assert.equal(state.stats.devices,count);
    assert.equal(state.stats.attempts,0);
    const map=new Map(s.store.all('SELECT device,version FROM offers WHERE project=?',app)
      .map(row=>[row.device.slice(1),row.version]));
    assert.equal(map.size,count);
    assert.equal(s.store.one('SELECT count(*) AS n FROM offers').n,count);
    const sorted=Array.from({length:count},(_,i)=>{
      const v=map.get(uid(i));
      assert.equal(v,assignment(i));
      return v;
    });
    const canary=sorted.filter(v=>v===2).length;
    console.log('PASS',count,'devices, v1',count-canary,'v2',canary);
    return {count,canary,stable:count-canary,cohorts:sha(Buffer.from(sorted)),pem:cfg.publicKey[0],
      manifests,servicePeakKiB:process.resourceUsage().maxRSS,clientPeakKiB:proof.peakKiB,rows:proof.rows};
  } finally { await s.finish(); }
}
async function main() {
  if(process.argv[2]==='client'){
    const [input]=await once(process,'message');
    await driver(input);
    process.disconnect();
    return;
  }
  const report={node:process.version,platform:process.platform,arch:process.arch,runs:[]};
  for(const n of process.argv.includes('--quick')?[1000]:[1000,10000])report.runs.push(await run(n));
  if(process.argv[2]&&!process.argv[2].startsWith('-'))fs.writeFileSync(process.argv[2],JSON.stringify(report,null,2)+'\n',{flag:'wx'});
}
main().catch(e=>{console.error(e.message);process.exitCode=1;if(process.connected)process.disconnect();});
