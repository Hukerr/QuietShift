'use strict';

// Disposable test only. Both releases use the current application source.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { QuietShift, packApp } = require('quietshift-electron');
const { image, runtime } = require('./config.json');

async function preview() {
  const root = path.resolve(__dirname, '..');
  const work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'quietshift-preview-'));
  const file = name => path.join(work, name);
  const cli = (...args) => execFileSync(process.execPath, [require.resolve('quietshift/bin.cjs'), ...args]);
  const test = process.argv.includes('--self-test');
  const feed = file('latest.qsu');
  let closed = false, upgraded = false;
  const app = new QuietShift({
    ...runtime, version: 1, autoCheck: true, checkInterval: 350,
    electron: require('electron'), cacheDir: file('cache'), updateUrl: feed,
    publicKey: file('release.pem'), baseFile: file('1.qsapp'),
    onPhase({ version, pid, phase }) {
      console.log('v' + version, 'PID', pid, phase);
      if (phase === 'closed' || phase === 'failed') closed = true;
    },
    onRelease(event) {
      console.log(event);
      if (event.type === 'activated') upgraded = true;
    },
  });
  try {
    for (const version of [1, 2]) {
      fs.writeFileSync(file(version + '.qsapp'), packApp({ ...image, root, version,
        blockDir: file(version === 1 ? '1.qsapp.blocks' : 'blocks') }));
    }
    cli('keygen', file('test.key'), file('release.pem'));
    cli('sign', file('test.key'), runtime.appId, '2', file('2.qsapp'), file('new.qsu'));
    fs.unlinkSync(file('test.key'));
    await app.start();
    const first = app.status().pid;
    await sleep(test ? 50 : 3500);
    if (!closed) fs.renameSync(file('new.qsu'), feed);
    const deadline = Date.now() + 45000;
    while (!closed && (!test || !upgraded) && (!test || Date.now() < deadline)) await sleep(100);
    if (test) {
      if (!upgraded || app.status().pid === first || app.status().updater.confirmedVersion !== 2) {
        throw Error('Preview did not switch. Keep the test window foreground and idle.');
      }
      console.log('PASS preview', first, '->', app.status().pid);
    }
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}
preview().catch(error => { console.error(error); process.exitCode = 1; });
