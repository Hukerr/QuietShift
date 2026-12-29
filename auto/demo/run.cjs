'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {openAuto} = require('./editor/start.cjs');
const {wire} = require('./editor/common.cjs');

async function run({observe=()=>{},publishAfter=7000}={}) {
  // Every run has its own temporary channel, cache and editor profile.
  // Only the publisher is timed. The client learns of the update from its poll.
  const work = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'qs-note-'));
  const editor = path.join(__dirname,'editor');
  const source = path.join(work,'latest.qsu');
  const feed = path.join(__dirname,'release');
  let app, timer, publishing, closed, failed = false;
  const finished = new Promise(resolve => { closed = resolve; });
  const message = stage => app?.job({stage}).catch(()=>{});
  function error(err) {
    console.error(err.message);
    observe({error:err.message});
    if (app && !app.status().closed && !failed) {
      failed = true;
      message('failure');
    }
  }
  async function publish() {
    await fs.cp(path.join(feed,'blocks'),path.join(work,'blocks'),{recursive:true});
    const raw = await fs.readFile(path.join(feed,'latest.qsu'));
    await wire.commit(source,raw);
    observe({published:true});
    if (!app.status().channel.queuedVersion) message('released');
  }
  try {
    await fs.copyFile(path.join(editor,'base.qsu'),source);
    app = await openAuto(editor,{
      source,home:path.join(work,'user'),checkInterval:350,quietMs:900,idleTime:1100,observeMs:1400,
      onDiagnostic:({record})=>observe({diagnostic:record}),
      onError:error,
      onHost:host=>observe({host}),
      onProgress:stats=>{ if (stats.phase==='verified') observe({stats}); },
      onPhase(state) {
        observe({phase:state.phase,pid:state.pid,version:state.version});
        if (state.phase==='waiting') message('waiting');
        if (state.phase==='failed') failed=true;
        if (state.phase==='closed') closed();
      },
      onRelease(event) {
        observe({release:event.type});
        if (event.type==='queued') message('verified');
        if (event.type==='activated') message('done');
        if (event.type==='quarantined') {
          failed=true;
          message('reverted');
        }
      }
    });
    timer = setTimeout(()=>{ publishing=publish().catch(error); },publishAfter);
    return {app,finished:finished.then(async()=>{
      clearTimeout(timer);
      await publishing;
      await app.close();
      await fs.rm(work,{force:true,recursive:true,maxRetries:8});
    })};
  } catch (e) {
    clearTimeout(timer);
    await app?.close().catch(()=>{});
    await fs.rm(work,{force:true,recursive:true,maxRetries:8});
    throw e;
  }
}
if (require.main===module) run().then(session=>session.finished).catch(error=>{
  console.error(error.message);
  process.exitCode=1;
});
module.exports={run};
