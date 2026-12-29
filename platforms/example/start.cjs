'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { openTasks } = require('quietshift');
const { setTimeout: wait } = require('node:timers/promises');

async function main() {
  const root = __dirname;
  const test = process.argv[2] === '--self-test';
  const python = (!test && process.argv[2]) || path.join(root, 'python/python.exe');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'quietshift-weave-'));
  const jobs = openTasks({directory:path.join(folder,'events'),worker:path.join(root,'weave.cjs')});
  let app, quit = false, failure = false;
  const fail = err => { failure = true; console.error(err); };
  try {
    const config = JSON.parse(await fs.readFile(path.join(root,'quietshift/config.json')));
    const feed = path.join(root, 'quietshift/feed');
    // Replay three already signed releases from a read-only package. Each run has
    // a private pointer, so concurrent demos can never change each other's feed.
    const local = path.join(folder, 'replay');
    await fs.mkdir(local);
    await fs.cp(path.join(feed,'blocks'),path.join(local,'blocks'),{recursive:true});
    const source = path.join(local, 'latest.qsu');
    const {openNative} = require('quietshift-native');
    app = await openNative({
      ...config.runtime, baseFile:path.join(root,'quietshift/base.qsapp'), updateUrl:source,
      publicKey:await fs.readFile(path.join(root,'quietshift/release.pem'),'utf8'),
      python,cacheDir:path.join(folder,'cache'),checkInterval:0,quietMs:100,idleTime:900,observeMs:900,
      tasks:{service:jobs,types:['panorama'],allowSubmit:true},
      onError:fail,
      onPhase(status) {
        if (status.failed) failure = true;
        if (status.closed || status.failed) quit = true;
        console.log(status.phase, status.version, status.pid);
      },
    });
    const draft='晴  🍃 跨越三个版本的测试文字。';
    let workerPid, seen=0;
    if (test) {
      await app.job({op:'edit',state:{schema:1,text:draft,start:2,end:5,backward:true}});
      for(let i=0;i<50 && !workerPid;i++){
        await wait(60);
        workerPid=jobs.get('sunset')?.workerPid;
      }
      if(!workerPid) throw Error('Missing panorama worker');
    }
    for(const v of [2,3,4]) {
      for(let i=0; !quit && i<40; i++) await wait(100);
      if (quit || app.status().closed) break;
      await fs.copyFile(path.join(feed,'versions',v+'.qsu'),source);
      if (await app.check() !== v && !quit && !app.status().closed) throw Error('Cannot queue release ' + v);
      while (!quit && !failure && !(app.status().version === v && app.status().phase === 'idle')) await wait(100);
      if (failure) throw Error('Demo handover failed');
      if (!quit && test) {
        const {result} = await app.job({op:'inspect'});
        if (!result.focused || !result.active || result.worker!==workerPid ||
            result.state.text!==draft || result.next<=seen || result.created!==false ||
            result.framework !== (v===3?'python':'tauri')) throw Error('Unexpected handover');
        seen=result.next;
        console.log('CHECK',v,result.framework,workerPid,seen);
      }
    }
    if(test) {
      let scene;
      for(let i=0;i<180;i++) {
        scene=(await app.job({op:'inspect'})).result;
        if(scene.phase==='completed' && scene.next===320) break;
        await wait(100);
      }
      const task=jobs.get('sunset');
      if(seen===0 || task.workerPid!==workerPid || !scene.weave ||
          require('node:crypto').createHash('sha256').update(scene.weave).digest('hex')!==task.result.sha256)
        throw Error('Incomplete panorama');
      console.log('PASS',workerPid,task.result.sha256);
    } else while(!quit && !app.status().closed) await wait(120);
  } finally {
    await app?.close();
    // This is a disposable demo. End only the task in this private run when the user exits.
    let task = jobs.get('sunset');
    if (task && !['completed','failed','cancelled','interrupted'].includes(task.state)) {
      jobs.cancel('sunset');
      for(let i=0; i<100 && ['queued','running','cancelling'].includes(jobs.get('sunset').state); i++) await wait(40);
    }
    jobs.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:10,retryDelay:120});
    if (failure) process.exitCode = 1;
  }
}
main().catch(err=>{console.error(err);process.exitCode=1});
