'use strict';
// No GitHub account, global certificate trust, live release or default desktop is used.
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const https = require('node:https');
const {setTimeout:delay} = require('node:timers/promises');
const {once} = require('node:events');
const {createHash} = require('node:crypto');
const [work,hosts,python,out] = process.argv.slice(2);
const project = path.join(work,'project'), install = path.join(work,'app');
const key = path.join(work,'developer.pem'), origin = path.join(work,'public.git');
const home = path.join(work,'user'), repo = 'notes/blue';
const env = {...process.env, HOME:work, USERPROFILE:work, GIT_CONFIG_NOSYSTEM:'1',
  GIT_CONFIG_GLOBAL:path.join(work,'empty.gitconfig'), GIT_ALLOW_PROTOCOL:'file', GIT_TERMINAL_PROMPT:'0',
  GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'user@example.org',
  GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'user@example.org'};
delete env.QUIETSHIFT_SIGNING_KEY;
const read = p=>fs.readFileSync(p);
function execute(cwd,tool,args,extra={}) {
  return execFileSync(tool,args,{cwd,env:{...env,...extra},windowsHide:true,timeout:30000,
    stdio:['ignore','pipe','pipe'],maxBuffer:17000000});
}
function cmd(...args) {
  return JSON.parse(execute(project,process.execPath,['quietshift-auto',...args,'--key',key]));
}
const git = (...args)=>execute(project,'git',args).toString().trim();
const get = (...args)=>execute(origin,'git',args);
const probe = (pid,...args)=>JSON.parse(execute(work,python,['-B','-X','utf8',path.join(__dirname,'window.py'),String(pid),...args]))[0];
const events=[], calls=[], faults=[];
const start = performance.now(), time=()=>Math.round(performance.now()-start);

function publish(edition) {
  const tag='v'+edition+'.0.0', runner=path.join(work,'runner-'+edition);
  // The two Windows fixtures can have the same size and Git timestamp.
  // In this disposable repository force a fresh hash, then check the actual index.
  if (edition===2) {
    git('rm','--cached','--','notes.exe');
    fs.copyFileSync(path.join(hosts,'v2.exe'),path.join(project,'notes.exe'));
  }
  git('add','.');
  assert.equal(git('rev-parse',':notes.exe'),git('hash-object',path.join(hosts,'v'+edition+'.exe')));
  git('commit','-m',tag);
  git('tag',tag);
  git('push','origin','HEAD:main','refs/tags/'+tag);
  git('clone','--depth=1','--branch',tag,pathToFileURL(origin).href,runner);
  const sha=git('rev-parse',tag);
  const file=path.join(work,'event.json');
  fs.writeFileSync(file,JSON.stringify({action:'published',repository:{full_name:repo,private:false},
    release:{draft:false,prerelease:false,tag_name:tag}}));
  const receipt=JSON.parse(execute(runner,process.execPath,['quietshift-auto','github'],{
    GITHUB_EVENT_NAME:'release',GITHUB_EVENT_PATH:file,GITHUB_REPOSITORY:repo,
    GITHUB_REF:'refs/tags/'+tag,GITHUB_SHA:sha,QUIETSHIFT_SIGNING_KEY:read(key).toString()}));
  assert.equal(receipt.status,'published');
  assert.equal(git('--git-dir='+origin,'rev-parse','main'),sha);
  const ref='refs/heads/quietshift-updates';
  const files = new Map();
  for (const name of get('ls-tree','--name-only','-r',ref).toString().trim().split('\n')) {
    assert.match(name,/^(latest\.qsu|blocks\/[a-f0-9]{64}\.qsb)$/);
    const bytes=get('cat-file','blob',ref+':'+name);
    files.set('/'+repo+'/quietshift-updates/'+name,{bytes,tag:'"'+createHash('sha256').update(bytes).digest('hex')+'"'});
  }
  events.push({at:time(),...receipt});
  return files;
}
async function until(fn,ms=12000) {
  const end=Date.now()+ms;
  while(Date.now()<end) {
    if (await fn()) return;
    await delay(25);
  }
  throw Error('Timeout '+fn);
}

async function main() {
  fs.mkdirSync(project);
  fs.cpSync(path.resolve(__dirname,'../quietshift-auto'),path.join(project,'quietshift-auto'),{recursive:true});
  fs.copyFileSync(path.join(hosts,'v1.exe'),path.join(project,'notes.exe'));
  git('init','--bare',origin);
  git('init','--initial-branch=main');
  git('remote','add','origin',origin);
  const c=cmd('init',repo,'--kind','tauri','--entry','notes.exe');
  cmd('bundle','v1.0.0',install);
  let feed=publish(1),bad=false,unavailable=false;
  const tls=https.createServer({key:read(path.join(work,'tls-key.pem')),cert:read(path.join(work,'loopback.pem'))},(q,r)=>{
    const row=feed.get(q.url);
    if(!row) {r.writeHead(404);r.end();return;}
    if(unavailable) {
      calls.push({at:time(),kind:'outage',status:503,size:0});
      r.writeHead(503);r.end();return;
    }
    const corrupt=bad && q.url.endsWith('latest.qsu');
    const raw=Buffer.from(row.bytes);
    if (corrupt) raw[0]^=1;
    const status=q.headers['if-none-match']===row.tag ? 304:200;
    calls.push({at:time(),kind:corrupt?'corrupted':q.url.endsWith('latest.qsu')?'manifest':'resource',
      status,size:status===200?raw.length:0});
    r.setHeader('ETag',row.tag);
    if(status===200) r.setHeader('Content-Length',raw.length);
    r.writeHead(status);r.end(status===200?raw:undefined);
  });
  tls.listen(0,'127.0.0.1');
  await once(tls,'listening');
  const addr=new URL(c.url);
  assert.equal(addr.host,'raw.githubusercontent.com');
  const source='https://127.0.0.1:'+tls.address().port+addr.pathname;
  const {openAuto} = require(path.join(install,'start.cjs'));
  const startApp=()=>openAuto(install,{home,source,checkInterval:300,observeMs:1000,prompt:false,
    onDiagnostic:info=>faults.push(info),
    onRelease:e=>events.push({at:time(),event:e.type}),
    onError:e=>events.push({at:time(),error:e.message}),
    onHost:e=>events.push({at:time(),pid:e.pid,serial:e.version}),
    onProgress:e=>{if(e.phase==='verified')events.push({at:time(),stats:e});}});
  let app;
  try {
    app=await startApp();
    const first=app.status().pid;
    const before=probe(first,'type','风很轻。');
    await until(()=>calls.some(q=>q.status===304));
    const old=await app.job({});
    assert(old.result.state.text.endsWith('风很轻。'));
    bad=true;
    feed=publish(2);
    await until(()=>events.some(e=>e.error==='Invalid bundle signature'));
    assert.equal(app.status().pid,first);
    assert.equal(faults[0].record.reason,'SIGNATURE');
    assert.equal(faults[0].record.where,'verify');
    assert.equal(faults[0].record.to,null);
    assert(!String(read(faults[0].file)).includes('风很轻'));
    assert(!String(read(faults[0].file)).includes('127.0.0.1'));
    assert(!calls.some(q=>q.kind==='resource'));
    assert.equal(events.filter(e=>e.pid).length,1);
    probe(first,'type','今晚出发。');
    await until(()=>app.checkpoint().state.text.endsWith('今晚出发。'));
    const typed=app.checkpoint().state;
    bad=false;
    // No app.check(), update command or launch. Only the regular client poll observes the new feed.
    await until(()=>events.some(e=>e.event==='activated'));
    const next=await app.job({});
    const after=probe(next.pid);
    assert(after.active && after.visible && next.result.focus && before.active);
    assert.deepEqual(before.rect,after.rect);
    assert.notEqual(next.pid,first);
    assert.equal(next.result.version,'2.0');
    assert.deepEqual(next.result.state,typed);
    const transfer=events.find(e=>e.stats).stats;
    assert.equal(transfer.verifiedBytes,transfer.totalBytes);
    assert.equal(transfer.downloadedBytes+transfer.reusedBytes,transfer.totalBytes);
    assert.equal(calls.filter(q=>q.kind==='resource').reduce((s,q)=>s+q.size,0),transfer.downloadedBytes);
    assert(transfer.downloadedBytes>0 && transfer.reusedBytes>0);

    // Force a failed automatic HTTPS request, then change to a long interval.
    // The explicit host link signal must wake the app well before that deadline.
    await until(()=>!app.checks.status().checking);
    unavailable=true;
    await until(()=>app.checks.status().failures===1);
    const retry=await app.checks.set('30m');
    assert.equal(retry.failures,1);
    assert(retry.nextCheckAt-retry.lastCheckedAt>=3600000);
    assert(retry.nextCheckAt-retry.lastCheckedAt<=3660000);
    const paused=app.checks.setOnline(false);
    assert.equal(paused.nextCheckAt,null);
    const silence=calls.length;
    unavailable=false;
    await delay(850);
    assert.equal(calls.length,silence);
    const resumed=time();
    app.checks.setOnline(true);
    app.checks.setOnline(true);
    await until(()=>app.checks.status().failures===0,6000);
    await delay(400);
    const healthy=app.checks.status();
    assert.equal(calls.length,silence+1);
    assert.equal(calls.at(-1).status,304);
    assert.equal(healthy.intervalMs,1800000);
    assert(healthy.nextCheckAt-healthy.lastCheckedAt>=1800000);
    assert(healthy.nextCheckAt-healthy.lastCheckedAt<=1860000);
    assert.equal(app.status().pid,next.pid);
    const timing={retry,paused,resumed,healthy};
    await app.close();
    await new Promise(resolve=>tls.close(resolve));
    events.push({at:time(),event:'offline'});
    app=await startApp();
    const cold=await app.job({});
    assert.equal(cold.result.version,'2.0');
    assert(probe(cold.pid).active);
    await until(()=>app.status().channel.failures>0);
    assert.equal(faults.at(-1).record.reason,'NETWORK');
    assert.equal(faults.at(-1).record.from,'v2.0.0');
    assert(!String(read(faults.at(-1).file)).includes('今晚出发'));
    await app.close();
    const report={events,calls,timing,before,after,typed,restored:next.result.state,cold:{pid:cold.pid,version:cold.result.version}};
    fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
    console.log('PASS local release events via two shallow clones, Git feed, HTTPS, bad signature, automatic update, offline restart',JSON.stringify(report));
  } finally {if (tls.listening) tls.close();await app?.close();}
}
main().catch(e=>{console.error(e,events,calls);process.exitCode=1;});
