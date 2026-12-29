'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { openNative } = require('quietshift-native');
const { openTasks } = require('quietshift');
const { bind, shell } = require('./shell.cjs');

async function main() {
  const flags = new Set(process.argv.slice(2));
  const test = flags.has('--self-test'), tour = flags.has('--tour') || test;
  const dir = __dirname;
  delete process.env.QS_TEST_SSE;
  delete process.env.QS_PILOT_ENGINE;
  const base = path.join(process.env.LOCALAPPDATA || os.homedir(), 'QuietShift', 'Pilot-0.9.5');
  await fs.mkdir(base, { recursive:true });
  const home = test ? await fs.mkdtemp(path.join(os.tmpdir(),'qs-pilot-')) :
    tour ? await fs.mkdtemp(path.join(base, 'Tour-')) : path.join(base, 'Notebook');
  const folder = path.join(home,'library');
  await fs.mkdir(folder, { recursive:true });
  const publicKey=await fs.readFile(path.join(dir,'quietshift/release.pem'),'utf8');
  const fingerprint=require('node:crypto').createHash('sha256').update(publicKey).digest('hex').slice(0,16);
  const cacheDir = path.join(home,'cache-'+fingerprint);
  const python = path.join(dir,'python/python.exe');
  const updates = path.join(dir,'quietshift');
  const local = await fs.mkdtemp(path.join(os.tmpdir(),'qs-feed-'));
  const source = path.join(local,'latest.qsu');
  const jobs = openTasks({directory:path.join(home,'tasks'), worker:path.join(dir,'worker.cjs')});
  let app, failed=false, exit=false, versionFailed;
  const history = [];
  const owner = bind(out=>shell(python,out,{silentTest:test,notifications:flags.has('--notify')}),
    record=>{ if (test) console.log('SHELL',JSON.stringify(record)); });
  function running() { return !exit && !failed && !app.status().closed; }
  async function waitFor(fn, ms=90000) {
    const start=Date.now();
    while (running() && !await fn()) {
      if (Date.now()-start > ms && (test || ms===60000)) {
        if (test) throw Error('Self-test timeout');
        return false;
      }
      if (versionFailed) return false;
      await delay(75);
    }
  }
  try {
    await fs.cp(path.join(updates,'versions/blocks'), path.join(local,'blocks'), {recursive:true});
    app = await openNative({
      appId:'pilot.notebook', version:1, frameworks:['python'], python, cacheDir, updateUrl:source,
      baseFile:path.join(updates,'base.qsapp'), publicKey,
      initial:{state:{folder},bounds:null}, idleTime:test?240:900, quietMs:100, observeMs:1200, checkInterval:0,
      tasks:{service:jobs,types:['chat','file'],allowSubmit:true},
      onError:e=>console.error(e.message),
      onRelease:e=>{ if(e.type==='quarantined') versionFailed=e.version; },
      onPhase:s=>{
        if (s.failed) failed=true;
        if (s.closed) exit=true;
        if (s.phase==='idle') history.push([s.version,s.pid]);
        if (test) console.log(s.phase,s.version,s.pid);
        owner.phase(s);
      },
    });
    owner.attach(app);
    if (tour && running()) {
      await app.job({op:'sample',guide:true});
      await waitFor(()=>jobs.list().length===2 && jobs.list().every(t=>t.seq>1 || t.state==='failed'),60000);
    }
    for (const version of [2,3,4,5]) {
      if (!running()) break;
      if (app.status().updater.highestVersion >= version) continue;
      versionFailed = null;
      // Leave a short pause between trials so both tasks can span the whole tour.
      const target = Date.now()+(test?200:tour?550:5000);
      await waitFor(()=>Date.now()>=target);
      if (!running()) break;
      await fs.copyFile(path.join(updates,'versions',version+'.qsu'),source);
      try {
        await app.check();
        await waitFor(()=>app.status().version===version && app.status().phase==='idle');
      } catch(error) {
        if (running() && test) throw error;
        console.error(error.message);
        break;
      }
      if (!running()) break;
      if (versionFailed && test) throw Error('Unexpected trial failure');
    }
    if (test) {
      await waitFor(()=>jobs.list().every(t=>t.state==='completed'||t.state==='failed'));
      const file = jobs.list().find(t=>t.type==='file');
      const chat = jobs.list().find(t=>t.type==='chat');
      if (!running() || history.map(r=>r[0]).join()!=='1,2,3,4,5' ||
          new Set(history.map(r=>r[1])).size!==5 || !chat || !file ||
          [file,chat].some(t=>t.state!=='completed') || file.workerPid!==chat.workerPid) {
        throw Error('Incomplete demo '+JSON.stringify({history,file,chat}));
      }
      await waitFor(async()=>{
        const {result:r}=await app.job({op:'inspect'});
        return r.tasks.chat?.text===jobs.get(chat.key).result.sha256 && r.tasks.file?.count===67108864;
      });
      const {result}=await app.job({op:'inspect'});
      if (result.origin!==3 || !result.writer || !result.panel) throw Error('Wrong active host');
      console.log('PASS', JSON.stringify({history,worker:file.workerPid,text:result.text,chat:jobs.get(chat.key).result,
        file:jobs.get(file.key).result,origin:result.origin}));
    } else {
      while(running()) await delay(180);
      if(failed) throw Error('编辑器已退出，请重新打开拾页');
    }
  } finally {
    await app?.close();
    await owner.close();
    if (tour) {
      for(const row of jobs.list()) if (['queued','running'].includes(row.state)) jobs.cancel(row.key);
      for(let i=0;i<100 && jobs.list().some(t=>['queued','running','cancelling'].includes(t.state));i++) await delay(70);
    }
    jobs.close();
    const clean = p=>fs.rm(p,{recursive:true,force:true,maxRetries:8,retryDelay:150});
    await clean(local);
    if (test) await clean(home);
    // Keep any notes written during a tour. Remove only our generated transfer payload.
    else if (tour) {
      for (const file of await fs.readdir(path.join(home,'tasks')))
        if (/^file-[a-f0-9]{32}\.bin$/.test(file)) await fs.rm(path.join(home,'tasks',file),{force:true});
    }
  }
}
main().catch(e=>{ console.error(e.message); process.exitCode=1; });
