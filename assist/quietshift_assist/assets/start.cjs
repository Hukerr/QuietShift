'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { openNative } = require('quietshift-native');
const { shell, bind } = require('./shell.cjs');

async function launch({ python, packages, home, source, interval = 1200, observeMs = 1600, tray,
                        trace, onPhase, onRelease, onHost, onError = console.error } = {}) {
  const root = __dirname;
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const policy = JSON.parse(read('assist.json'));
  const { runtime } = JSON.parse(read('quietshift/config.json'));
  if (runtime.appId !== policy.id || !/^[a-z0-9][a-z0-9._-]{0,80}$/.test(runtime.appId)) throw Error('Invalid id');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local/share');
  home = path.resolve(home || path.join(local, 'QuietShift', 'Assist', 'app-' + runtime.appId));
  fs.mkdirSync(home, { recursive:true, mode:0o700 });
  python ??= path.join(root, 'python', 'python.exe');
  if (packages && (!path.isAbsolute(packages) || !fs.statSync(packages).isDirectory()))
    throw Error('Invalid local package directory');
  const config = tray ?? policy.tray;
  const publicKey = read('quietshift/release.pem');
  const url = source || (/^https:/.test(runtime.updateUrl) ? runtime.updateUrl : path.resolve(root, runtime.updateUrl));
  const owner = config && process.platform === 'win32' ? bind(cb=>shell(python, cb, config), trace) : null;
  try {
    const app = await openNative({ appId:runtime.appId, version:1, frameworks:['python'], python,
      publicKey, baseFile:path.join(root,'quietshift/base.qsapp'), cacheDir:path.join(home,'cache'),
      updateUrl:url, initial:{state:{folder:home, ...(packages ? {packages} : {})},bounds:null}, checkInterval:interval, idleTime:600,
      quietMs:200, observeMs, onRelease, onHost,
      onError(error) {
        if (error.code === 'ENOENT' && error.path === url && !source) return;
        onError(error);
      }, onPhase(s) { owner?.phase(s); onPhase?.(s); } });
    owner?.attach(app);
    return { ...app, async close(){try {await app.close();} finally {await owner?.close();}} };
  } catch (error) {
    await owner?.close();
    throw error;
  }
}

async function main() {
  const app = await launch({python:process.argv[2],packages:process.argv[3],onPhase:s=>console.log(s.phase,s.version,s.pid)});
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, ()=>app.close().catch(console.error));
  try {
    while (!app.status().closed && !app.status().failed) await delay(200);
    if (app.status().failed) throw Error('Window exited unexpectedly');
  } finally { await app.close(); }
}
if (require.main === module) main().catch(e=>{ console.error(e); process.exitCode=1; });
module.exports = { launch };
