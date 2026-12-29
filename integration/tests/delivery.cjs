'use strict';

// Exercise a real installed CLI and its HTTPS service. Never call updater.check().
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');
const { QuietShift } = require('quietshift-electron');
const cli = require.resolve('quietshift/bin.cjs');

module.exports = async function delivery({ run, log, probe, foreground, until, digest }) {
  const cwd = path.join(run, '发布 折页');
  const home = path.join(run, 'release-home');
  const env = { ...process.env, USERPROFILE: home, HOME: home };
  const file = name => path.join(cwd, name);
  const q = name => file('quietshift/' + name);
  const text = name => fs.readFileSync(file(name), 'utf8');
  const execute = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args],
      { cwd, env, windowsHide: true, timeout: 15000 });
    if (args[0] !== 'init') return JSON.parse(stdout);
  };
  for (const name of ['package.json', ...require('./package.json').files]) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.copyFileSync(name, file(name));
  }
  await execute('init');
  const config = JSON.parse(text('quietshift/config.json'));
  const original = text('editor.js');
  const setFeature = (target, mode) => {
    fs.writeFileSync(target, original + '\n' + fs.readFileSync(mode + '.js', 'utf8'));
  };
  const signature = (pub, raw) => ({
    pem: fs.readFileSync(pub, 'ascii'), signature: raw.subarray(0, 64).toString('base64'),
  });
  // The normal generated launcher, with no test hooks, takes a local deployment.
  await execute('build', '--base');
  setFeature(file('editor.js'), 'bytes');
  const local = await execute('build');
  const sealed = await execute('sign');
  const deployed = await execute('publish');
  assert.equal(local.version, 2);
  assert.equal(sealed.sha256, deployed.sha256);
  const launcher = spawn(process.execPath, [q('start.cjs')], {
    cwd: run, env, stdio: ['ignore','pipe','inherit'], windowsHide: true,
  });
  const exited = once(launcher, 'exit');
  let output = '';
  launcher.stdout.setEncoding('utf8').on('data', s => { output += s; });
  try {
    await until(() => output.includes('activated') || launcher.exitCode !== null, 25000);
    const pid = Number(output.match(/idle v2 PID (\d+)/)?.[1]);
    const from = Number(output.match(/idle v1 PID (\d+)/)?.[1]);
    assert(pid && from && pid !== from);
    assert.match(output, /activated/);
    foreground(pid);
    const cached = path.join(home, '.quietshift', config.runtime.appId, 'current.qsu');
    assert.equal(digest(fs.readFileSync(cached)), deployed.sha256);
    log('cli-local', { from, pid, version: 2, build: local.sha256, sha256: sealed.sha256,
      cached: digest(fs.readFileSync(cached)), ...signature(q('release.pem'), fs.readFileSync(cached)) });
    probe(pid, 'close');
    await until(() => launcher.exitCode !== null);
    assert.equal((await exited)[0], 0);
  } finally {
    if (launcher.exitCode === null) launcher.kill();
    await exited;
  }

  // A second clean client remains open through three live HTTPS publications.
  // Give this test its own key and publisher. Keep the input driver out of the normal local build.
  const folder = path.join(run, 'HTTPS 折页');
  for (const name of ['package.json', ...require('./package.json').files]) {
    const dest = path.join(folder, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(name, dest);
  }
  const task = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args],
      { cwd: folder, env, windowsHide: true, timeout: 15000 });
    if (args[0] !== 'init') return JSON.parse(stdout);
  };
  await task('init');
  const project = name => path.join(folder, name);
  const meta = name => project('quietshift/' + name);
  const hooks = fs.readFileSync(meta('hooks.js'), 'utf8');
  const driver = fs.readFileSync('driver.js','utf8');
  fs.writeFileSync(meta('hooks.js'), hooks.replace('    capture() {', driver + '\n    capture() {'));
  await task('build', '--base');
  setFeature(project('editor.js'), 'bytes');
  const build2 = await task('build');
  const signed2 = await task('sign');
  const published2 = await task('publish');
  const safe = ({ appId, version, previous, bytes, changed, sha256 }) =>
    ({ appId, version, previous, bytes, changed, sha256 });
  const publishLog = (built, signed, published) => {
    assert(built.version === published.version && signed.sha256 === published.sha256);
    const archived = fs.readFileSync(meta('feed/versions/' + published.version + '.qsu'));
    assert.equal(digest(archived), signed.sha256);
    assert.deepEqual(archived, fs.readFileSync(meta('feed/latest.qsu')));
    log('cli-publish', { ...safe(published), restoredFrom: built.restoredFrom, build: built.sha256,
      signed: signed.sha256, ...signature(meta('release.pem'), archived) });
  };
  publishLog(build2, signed2, published2);
  const server = spawn(process.execPath, [cli, 'serve', '--cert', path.resolve('loopback.pem'),
    '--key', path.resolve('tls-key.pem'), '--port', '0'], { cwd: folder, env, stdio: ['ignore','pipe','inherit'] });
  const gone = once(server, 'exit');
  const statuses = [];
  let url, app;
  createInterface({ input: server.stdout }).on('line', line => {
    const item = JSON.parse(line);
    if (item.url) url = item.url;
    else statuses.push(item);
  });
  const view = async (args = { op: 'read' }) => (await app.job(args)).result;
  const state = () => app.status();
  const failures = [];
  const cacheDir = path.join(run, 'https-cache');
  const runtime = JSON.parse(fs.readFileSync(meta('config.json'))).runtime;
  try {
    await until(() => url || server.exitCode !== null);
    assert.match(url, /^https:\/\/127\.0\.0\.1:\d+\/latest\.qsu$/);
    app = new QuietShift({
      ...runtime, autoCheck: true, updateUrl: url, checkInterval: 240, quietMs: 400, observeMs: 520, idleTime: 620,
      cacheDir, publicKey: meta('release.pem'), baseFile: meta('base.qsapp'), electron: require('electron'),
      onPhase({ phase, pid, version }) {
        if (['switching','observing'].includes(phase)) log('cli-' + phase, { version, pid });
      },
      onRelease(event) { log('cli-' + event.type, { version: event.version }); },
      onError(error) { failures.push(error.message); },
    });
    await app.start();
    const first = foreground(state().pid);
    let draft = '# 在线发版\n' + '工作没有停止，折页正在更新。🍵\n'.repeat(110);
    await view({ op: 'write', text: draft, start: 9, end: 18, direction: 'backward', scroll: 210, preview: 130 });
    const active = process.pid;
    for (const n of [2,3,4]) {
      const before = state().pid;
      assert.equal(state().version, n - 1);
      await view({ op: 'busy', value: true });
      if (n > 2) {
        if (n === 3) {
          setFeature(project('editor.js'), 'lines');
        }
        const built = n === 3 ? await task('build') : await task('rollback', '2');
        const signed = await task('sign');
        const published = await task('publish');
        publishLog(built, signed, published);
      }
      await until(() => state().phase === 'waiting');
      assert.equal(state().pid, before);
      const windows = probe(0);
      const candidate = windows.find(w => !w.visible && w.pid !== before);
      assert(candidate && windows.length === 2 && windows.some(w => w.pid === before && w.focused));
      const addition = '编辑时收到第' + n + '版。';
      for (const value of addition) {
        const row = await view({ op: 'type', value });
        draft += value;
        assert.equal(row.state.draft, draft);
        assert(row.focus && row.enabled);
      }
      const wanted = (await view({ op: 'select', start: 9, end: 18, direction: 'backward',
        scroll: 210, preview: 130 })).state;
      assert.equal(wanted.draft, draft);
      assert.equal(state().pid, before);
      log('cli-edit', { version: n, pid: before, hidden: candidate.pid, hwnd: candidate.hwnd,
        sha256: digest(wanted.draft), start: wanted.start, end: wanted.end, direction: wanted.direction,
        scroll: wanted.scroll, preview: wanted.preview });
      await view({ op: 'busy', value: false });
      await until(() => state().updater.confirmedVersion === n && state().phase === 'idle');
      await until(() => statuses.some(s => s.status === 304 && s.version === n));
      assert.equal(state().pid, candidate.pid);
      const row = await view();
      assert.deepEqual(row.state, wanted);
      assert(row.sandbox && row.focus && row.enabled);
      assert.equal(row.edition, '第 ' + n + ' 版');
      assert.equal(row.feature, n === 3 ? 'lines' : 'bytes');
      assert.equal(row.stats, n === 3 ? draft.split('\n').length + ' 行' : Buffer.byteLength(draft) + ' B');
      const native = foreground(state().pid);
      assert.equal(native.hwnd, candidate.hwnd);
      assert.deepEqual(native.rect, first.rect);
      const cached = fs.readFileSync(path.join(cacheDir, 'current.qsu'));
      assert.deepEqual(cached, fs.readFileSync(meta('feed/latest.qsu')));
      log('cli-confirmed', { version: n, supervisor: active, pid: state().pid, hwnd: native.hwnd,
        focused: native.focused, rect: native.rect, sha256: digest(row.state.draft), feature: row.feature,
        stats: row.stats, start: row.state.start, end: row.state.end, direction: row.state.direction,
        scroll: row.state.scroll, preview: row.state.preview, cached: digest(cached) });
    }
    const history = await task('history');
    assert.equal(history.live, 4);
    assert.equal(history.next, 5);
    assert.deepEqual(failures, []);
    log('cli-history', { statuses, releases: history.releases, live: history.live, next: history.next });
  } finally {
    try { await app?.close(); } finally { server.kill(); await gone; }
  }
};
