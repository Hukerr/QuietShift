'use strict';
// Runs in an isolated Node child with a process-local TLS trust anchor.
// No uploaded program is imported, spawned or evaluated.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { openUpdater, openReleaseChannel } = require('quietshift');
const { connect } = require('./client.cjs');

async function probe(config, local, n, fault) {
  const device = createHash('sha256').update('station-'+n).digest('hex').slice(0,32);
  const dir = path.join(local,device);
  const transfer = config.kind === 'electron' ? require('quietshift-electron/transfer.cjs') :
    require('quietshift-native/transfer.cjs');
  const image = config.kind === 'electron' ? require('quietshift-electron/image.cjs') :
    require('quietshift-native/image.cjs');
  const baseFile = path.join(dir,'missing');
  let reportError, timer, finish;
  const completed = new Promise(resolve => { finish = resolve; });
  const { options, flush } = connect(config,{ device,telemetry:true,
    onRelease:({type}) => { if (['activated','quarantined','superseded'].includes(type)) finish(type); },
    onReportError:() => { reportError=true; } });
  const channel = await openReleaseChannel({ id:config.appId, source:options.updateUrl,
    intervalMs:0,quietMs:0,cacheDir:dir,publicKey:config.publicKey,onRelease:options.onRelease,
    stageRelease:transfer.createTransfer({baseFile,report:()=>{},onProgress:options.onProgress}) },
  async params => {
    const updater = await openUpdater({ ...params, fallback:null,requireConfirmation:true,
      prepare(body,version) {
        const doc = image.parseImage(body,version);
        if ((doc.framework ?? 'electron') !== config.kind) throw Error('Target mismatch');
        return version;
      }
    });
    return {
      close:updater.close, status() { return {updater:updater.status()}; },
      async check() {
        const result = await updater.check();
        if (result !== 'activated') return result;
        const version = updater.version;
        options.onPhase({phase:'observing',version});
        if (fault) {
          await updater.rollback(version);
          throw Error('Deliberate lab health failure');
        }
        if (!await updater.confirm(version)) throw Error('No trial');
        return result;
      }
    };
  });
  try {
    const version = await channel.check();
    if (!version) return 'unchanged';
    timer = setTimeout(() => finish('error'),60000);
    const state = await completed;
    await flush();
    return reportError ? 'error' : state;
  } finally { clearTimeout(timer); await channel.close(); await flush(); }
}
async function run({config,folder,count,fault}) {
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const results = {};
  for (let first=0; first<count; first+=4) {
    await Promise.all(Array.from({ length:Math.min(4,count-first) },async (_,i) => {
      const state = await probe(config,folder,first+i,fault && first+i===0).catch(()=> 'error');
      results[state] = (results[state] || 0)+1;
    }));
  }
  return results;
}
process.once('message',data => run(data).then(v=>process.send(v,()=>process.disconnect()))
  .catch(()=>process.exit(1)));
