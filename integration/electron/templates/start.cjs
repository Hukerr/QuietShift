'use strict';

const { QuietShift } = require('quietshift-electron');
const path = require('node:path');
const config = require('./config.json');

const updater = new QuietShift({
  ...config.runtime,
  updateUrl: /^https?:\/\//i.test(config.runtime.updateUrl)
    ? config.runtime.updateUrl : path.resolve(__dirname, '..', config.runtime.updateUrl),
  electron: require('electron'),
  baseFile: path.join(__dirname, 'base.qsapp'),
  publicKey: path.join(__dirname, 'release.pem'),
  cacheDir: path.join(require('node:os').homedir(), '.quietshift', config.runtime.appId),
  onRelease: console.log,
  onProgress: p => { if (p.phase === 'verified') console.log('Verified', p); },
  onPhase: ({ phase, pid, version }) => console.log(phase, 'v' + version, 'PID', pid),
});
process.once('SIGINT', () => void updater.close().catch(console.error));
updater.start().catch(error => { console.error(error); process.exitCode = 1; });
