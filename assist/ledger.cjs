'use strict';
// Both entry points use the same generated supervisor as qs-assist start.
const { launch } = require('./start.cjs');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const {setTimeout:delay} = require('node:timers/promises');

async function main() {
  const args = new Set(process.argv.slice(2));
  const test = args.has('--self-test');
  const tour = args.has('--tour') || test;
  const base = path.join(process.env.LOCALAPPDATA || os.homedir(), 'QuietShift', 'Ledger-0.9.8');
  if (!test) await fs.mkdir(base,{recursive:true});
  const home = test ? await fs.mkdtemp(path.join(os.tmpdir(),'qs-verify-')) :
    tour ? await fs.mkdtemp(path.join(base,'Tour-')) : path.join(base,'Ledger');
  const folder = path.join(__dirname,'quietshift/versions');
  const local = await fs.mkdtemp(path.join(os.tmpdir(),'qs-ledger-feed-'));
  const source = path.join(local,'latest.qsu');
  let app, done=false, failed=false, held;
  const history = [];
  async function wait(testCondition, limit=30000) {
    const since = Date.now();
    while (!done && !held && !testCondition()) {
      if (test && Date.now()-since > limit) throw Error('演示没有按时完成');
      await delay(80);
    }
  }
  try {
    await fs.cp(path.join(folder,'blocks'),path.join(local,'blocks'),{recursive:true});
    app = await launch({home,source,interval:0,observeMs:1300,
      tray: test ? false : {title:'简账', key:'L', secondary:'memo',notifications:args.has('--notify')},
      onPhase(s) {
        if (s.failed) failed=true;
        if (s.failed || s.closed) done=true;
        if (s.phase==='idle') history.push([s.version,s.pid]);
      },
      onRelease(e) { if (e.type==='quarantined') held = true; }
    });
    if (tour && !done) await app.job({op:'sample'});
    for (const version of (tour ? [2,3,4] : [4])) {
      if (done || held) break;
      if (version<=app.status().updater.highestVersion) continue;
      const when = Date.now() + (test ? 160 : 4000);
      await wait(()=>Date.now()>=when);
      if (done) break;
      await fs.copyFile(path.join(folder,version+'.qsu'),source);
      try {
        await app.check();
        await wait(()=>app.status().version===version && app.status().phase==='idle');
      } catch(error) {
        if (test) throw error;
        console.error(error.message);
        break;
      }
    }
    if (test) {
      const {result} = await app.job({op:'status'});
      if (done || held || history.map(r=>r[0]).join()!=='1,2,3,4' || new Set(history.map(r=>r[1])).size!==4 ||
          result.origin!==2 || result.version!==4 || result.windows!==2 || !result.writer || result.blocked)
        throw Error('未验证升级 '+JSON.stringify({history,result}));
      console.log('PASS',JSON.stringify({history,result}));
    } else {
      while (!done) await delay(180);
      if (failed) throw Error('账本意外退出，请重新打开。');
    }
  } finally {
    await app?.close();
    const clean = p=>fs.rm(p,{recursive:true,force:true,maxRetries:8,retryDelay:120});
    await clean(local);
    if (test) await clean(home);
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
