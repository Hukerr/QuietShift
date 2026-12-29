'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { openTasks } = require('quietshift');
const { QuietShift } = require('quietshift-electron');
const { setTimeout: delay } = require('node:timers/promises');

const service = openTasks({ directory: path.resolve('jobs'), worker: require.resolve('./workload-worker.cjs'),
  concurrency: 4 });
const types = ['answer','upload','download','video'];
const updateUrl = path.resolve('live.qsu');
const app = new QuietShift({
  appId: 'quietshift.workload', baseFile: path.resolve('v1.qsapp'), electron: require('electron'),
  initial: fs.existsSync('saved.json') ? JSON.parse(fs.readFileSync('saved.json')) : null,
  cacheDir: path.resolve('cache'), publicKey: path.resolve('public.pem'), updateUrl, autoCheck: false,
  tasks: { service, types, allowSubmit: true }, quietMs: 40, idleTime: 80, observeMs: 350,
  onError(error) { if (!app.status()?.failed) console.error(error.message); },
});
async function call(op) {
  if (op === 'open') await app.start();
  else if (op === 'close') { await app.close(); service.close(); return true; }
  else if (op === 'submit' || op === 'sample') {
    const view = await app.job(op);
    if (op === 'sample') fs.writeFileSync('saved.json', JSON.stringify(app.checkpoint()));
    return view;
  }
  else if (op === 'dead') {
    for (let i = 0; i < 150 && !app.status().closed; i++) await delay(30);
  } else if (Number.isInteger(op)) {
    fs.copyFileSync('v' + op + '.qsu', updateUrl);
    if (await app.check() !== op) throw Error('Release not accepted');
    const until = Date.now() + 15000;
    while (app.status().updater.confirmedVersion !== op || app.status().phase !== 'idle') {
      if (Date.now() > until || app.status().failed) throw Error('Upgrade failed');
      await delay(30);
    }
  } else throw Error('Unexpected test request');
  return app.status();
}
process.on('message', async op => {
  try { process.send({ result: await call(op) }); }
  catch (error) { process.send({ error: error.stack }); }
});
process.on('disconnect', () => app.close().finally(() => service.close()));
