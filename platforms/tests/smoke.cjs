'use strict';
// Independent installation per toolkit, using the public CLI's actual start command.
// Each test has a disposable home. No access to a user's SDK cache or signing key.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawn,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {setTimeout:wait} = require('node:timers/promises');
const [python,observer]=process.argv.slice(2);
const cli=require.resolve('quietshift-native/bin.cjs');
const probe=(pid,...params)=>JSON.parse(execFileSync(observer,['-B','probe.py',String(pid),...params]));

async function run(toolkit,entry) {
  const cwd=path.resolve('single-'+toolkit);
  fs.mkdirSync(cwd);
  const home=path.resolve('../local-'+toolkit);
  fs.mkdirSync(home);
  const env={...process.env,HOME:home,LOCALAPPDATA:home,USERPROFILE:home};
  const cmd=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args],{cwd,env}));
  fs.copyFileSync(entry,path.join(cwd,entry));
  cmd('init','example.'+toolkit,toolkit,entry);
  cmd('build','--base');
  if(toolkit==='python') fs.appendFileSync(path.join(cwd,entry),'\n# second release\n');
  cmd('build');cmd('sign');cmd('publish');
  const args = toolkit==='python'?['--python',python]:[];
  const child=spawn(process.execPath,[cli,'start',...args],{cwd,env,stdio:['ignore','pipe','inherit']});
  const windows=[];
  const trace=[];
  const done=once(child,'close');
  createInterface({input:child.stdout}).on('line',line=>{
    const row=JSON.parse(line);
    trace.push(row);
    if(row.phase==='idle') windows.push(row);
  });
  try {
    for(let n=0; n<150 && !windows.length && child.exitCode===null; n++) await wait(50);
    assert.equal(windows.length,1,JSON.stringify(trace));
    const pid = windows[0].pid;
    probe(pid,'minimize');
    for(let n=0; n<120 && trace.at(-1)?.phase!=='waiting' && child.exitCode===null; n++) await wait(50);
    assert.equal(trace.at(-1)?.phase,'waiting',JSON.stringify(trace));
    // Let several new snapshots pass. The old editor must remain minimized.
    await wait(560);
    const [minimized] = probe(pid);
    assert(minimized?.minimized && minimized.pid === pid);
    assert.equal(trace.at(-1)?.phase,'waiting');
    assert(!trace.some(r=>r.phase==='switching'));
    probe(pid,'restore');
    for(let n=0; n<180 && windows.length<2 && child.exitCode===null; n++) await wait(80);
    assert.deepEqual(windows.map(x=>x.version),[1,2],JSON.stringify(trace));
    assert.notEqual(windows[0].pid,windows[1].pid);
    const st=probe(windows[1].pid);
    assert.equal(st.length,1);
    assert(st[0].active && st[0].visible);
    assert.equal(probe(windows[0].pid).length,0);
    probe(windows[1].pid,'close');
    for(let n=0; n<70 && child.exitCode===null; n++) await wait(80);
    assert.equal(child.exitCode,0,'Expected a graceful close');
    await done;
    assert.equal(trace.at(-1).phase,'closed');
    console.log('PASS isolated CLI',toolkit,windows);
    return {toolkit,windows,minimized,frame:st[0],exit:child.exitCode};
  } finally {
    if (child.exitCode===null) child.kill();
  }
}

(async()=>{
  const result=[await run('python','paper.py'),await run('tauri','weave.exe')];
  fs.writeFileSync('singles.json',JSON.stringify(result));
})().catch(e=>{console.error(e);process.exitCode=1;});
