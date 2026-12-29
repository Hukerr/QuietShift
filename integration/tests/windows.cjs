'use strict';

// Black-box consumer. Copied to an ordinary Electron application, outside the SDK tree.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { createHash } = require('node:crypto');
const { QuietShift, packApp } = require('quietshift-electron');
const { runtime, image } = require('./quietshift/config.json');
const run = fs.mkdtempSync(path.resolve('test-run-'));
const file = name => path.join(run, name);
const started = performance.now();
const trace = [];
const timestamp = () => Math.round(performance.now() - started);
const log = (event, data) => {
  const item = { ms: timestamp(), event, ...data };
  trace.push(item);
  console.log(JSON.stringify(item));
};
const digest = input => createHash('sha256').update(input).digest('hex');
const cli = (...args) => execFileSync(process.execPath, [require.resolve('quietshift/bin.cjs'), ...args]);
const probe = (pid, ...args) => JSON.parse(execFileSync(process.env.PYTHON || 'python',
  ['-B', 'native.py', String(pid), ...args], { windowsHide: true }));
function foreground(pid) {
  const windows = probe(pid);
  assert.equal(windows.length, 1, 'expected one native window for ' + pid);
  if (!windows[0].focused) log('unexpected-foreground', { windows: probe(0) });
  assert(windows[0].focused, 'native focus missing for ' + pid);
  return windows[0];
}
async function until(fn, timeout = 15000) {
  const deadline = Date.now() + timeout;
  do {
    if (await fn()) return;
    await sleep(30);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for ' + fn);
}
function createImages() {
  const original = fs.readFileSync('quietshift/hooks.js', 'utf8');
  const driver = fs.readFileSync('driver.js', 'utf8');
  const hooks = original.replace('    capture() {', driver + '\n    capture() {');
  assert.notEqual(hooks, original);
  cli('keygen', file('test.key'), file('public.pem'));
  for (let version = 1; version <= 14; version++) {
    let body = hooks;
    if (version >= 11) {
      // Real added behaviour, independently built into the newer app.
      body += `
document.body.dataset.feature = 'utf8';
const bytes = () => {
  const text = document.querySelector('#draft').value;
  document.getElementById('count').textContent = new TextEncoder().encode(text).length + ' B';
};
document.querySelector('#draft').addEventListener('input', bytes);
bytes();
`;
    }
    if (version === 13) {
      body = body.replace('healthCheck() { return field.isConnected', 'healthCheck() { return false && field.isConnected');
    }
    const hookPath = file('v' + version + '.js');
    fs.writeFileSync(hookPath, body);
    const raw = packApp({ ...image, version, hooks: path.relative('.', hookPath).split(path.sep).join('/') });
    const output = file(version + '.qsapp');
    fs.writeFileSync(output, raw);
    if (version > 1) cli('sign', file('test.key'), runtime.appId, String(version), output, file(version + '.qsu'));
  }
  fs.unlinkSync(file('test.key'));
}

const errors = [];
let app;
async function open(options = {}) {
  app = new QuietShift({
    ...runtime, autoCheck: false, electron: require('electron'), baseFile: file('1.qsapp'),
    publicKey: file('public.pem'), updateUrl: file('feed.qsu'), cacheDir: file('cache'),
    idleTime: 420, quietMs: 360, observeMs: 1550, timeoutMs: 8000,
    onPhase({ phase, pid, version, updater }) { log(phase, { pid, version, trial: updater?.trialVersion }); },
    onError(error) { errors.push(error.message); log('error', { message: error.message }); },
    onRelease(event) { log(event.type, event); },
    ...options,
  });
  await app.start();
}
function state() { return app.status(); }
async function publish(n) {
  fs.copyFileSync(file(n + '.qsu'), file('feed.qsu'));
  assert.equal(await app.check(), n);
}
const view = async (args = { op: 'read' }) => (await app.job(args)).result;
const text = '# 今天的散步\n' + Array.from({ length: 160 }, (_, i) =>
  '第 ' + (i + 1) + ' 段。茶与 **雨** 🍵，回来的路上。').join('\n');
const edit = (tail = '') => ({ op: 'write', text: text + tail, start: 324, end: 353,
  direction: 'backward', scroll: 721, preview: 492 });
function verify(view, wanted, version) {
  assert.deepEqual(view.state, wanted);
  assert.equal(view.edition, '第 ' + version + ' 版');
  assert.equal(view.markdown, '今天的散步');
  assert.equal(view.feature, version >= 11 ? 'utf8' : null);
  if (version >= 11) assert.equal(view.stats, Buffer.byteLength(wanted.draft) + ' B');
  assert(view.focus && view.enabled && view.sandbox);
  assert.deepEqual(view.bridge, ['changed', 'registerState']);
}

async function burst() {
  await open();
  const before = state().pid;
  const first = foreground(before);
  await view(edit());
  await view({ op: 'busy', value: true });
  for (let n = 2; n <= 11; n++) await publish(n);
  const poison = fs.readFileSync(file('12.qsu'));
  poison[0] ^= 1;
  fs.writeFileSync(file('feed.qsu'), poison);
  await assert.rejects(app.check(), /signature/);
  assert.equal(state().channel.highestVersion, 11);
  log('signature-rejected', { version: 12, highestVersion: state().channel.highestVersion });
  await until(() => state().phase === 'waiting');
  assert.deepEqual(trace.filter(x => x.event === 'selected').map(x => x.version), [11]);
  assert.deepEqual(trace.filter(x => x.event === 'queued').map(x => x.version), [2,3,4,5,6,7,8,9,10,11]);
  assert.equal(state().version, 1);
  const initial = await view();
  assert.equal(initial.feature, null);
  assert.equal(initial.state.draft, text);
  await sleep(620);
  assert.equal(state().phase, 'waiting');
  const windows = probe(0);
  log('prewarmed', { windows });
  assert.equal(windows.length, 2);
  assert.equal(windows.find(w => w.pid === before).focused, true);
  const candidate = windows.find(w => w.pid !== before);
  assert(candidate && !candidate.visible && !candidate.focused);
  probe(before, 'minimize');
  await view({ op: 'busy', value: false });
  await sleep(760);
  assert.equal(state().phase, 'waiting');
  assert(probe(before)[0].minimized);
  probe(before, 'restore');
  await view({ op: 'ime', start: true });
  await sleep(900);
  assert.equal(state().phase, 'waiting');
  foreground(before);
  log('minimized-and-ime-blocked', { pid: before });
  await view({ op: 'ime', start: false });
  const keys = Array.from('继续录入到最后一刻📝');
  let typed = text;
  const edits = [];
  for (const value of keys) {
    const row = await view({ op: 'type', value });
    typed += value;
    assert.equal(row.state.draft, typed);
    edits.push(digest(row.state.draft));
    if (!row.focus || !row.enabled) {
      log('unexpected-input-state', { focus: row.focus, enabled: row.enabled, windows: probe(before) });
    }
    assert(row.focus && row.enabled);
    await sleep(110);
    assert.equal(state().phase, 'waiting');
    assert.equal(state().pid, before);
  }
  // Do not replace the draft here. Any dropped or reordered keystroke must fail this check.
  const { start, end, direction, scroll, preview } = edit();
  const wanted = (await view({ op: 'select', start, end, direction, scroll, preview })).state;
  assert.equal(wanted.draft, text + keys.join(''));
  assert.equal(wanted.direction, 'backward');
  assert.equal(wanted.start, 324);
  assert.equal(wanted.end, 353);
  assert(wanted.scroll > 600 && wanted.preview > 400);
  log('last-input', { pid: before, keys: keys.length, edits, sha256: digest(wanted.draft), start: wanted.start,
    end: wanted.end, direction: wanted.direction, scroll: wanted.scroll, preview: wanted.preview });
  let completed = false;
  const job = app.job({ op: 'long', ms: 145 }).finally(() => { completed = true; });
  job.catch(() => {});
  await until(async () => (await view()).counting);
  await until(() => state().updater.confirmedVersion === 11);
  const newer = state().pid;
  assert.notEqual(newer, before);
  assert.equal(newer, candidate.pid);
  const after = foreground(newer);
  assert.deepEqual(after.rect, first.rect);
  assert.equal(after.hwnd, candidate.hwnd);
  assert.deepEqual(probe(before), []);
  assert.equal(completed, false);
  const delivered = await view();
  verify(delivered, wanted, 11);
  assert.deepEqual(app.checkpoint().state, wanted);
  const last = trace.find(x => x.event === 'last-input');
  const shift = trace.find(x => x.event === 'switching');
  const engage = trace.find(x => x.event === 'observing');
  assert(shift.ms - last.ms >= 400);
  log('verified-transfer', { from: before, to: newer, rect: after.rect, idleMs: shift.ms - last.ms,
    handoverMs: engage.ms - shift.ms, window: after, sha256: digest(delivered.state.draft),
    start: delivered.state.start, end: delivered.state.end, direction: delivered.state.direction,
    scroll: delivered.state.scroll, preview: delivered.state.preview, stats: delivered.stats });
  const result = await job;
  assert.deepEqual(result, { version: 1, pid: before, result: { total: Array.from(wanted.draft.replaceAll('\n', '')).length,
    rows: wanted.draft.split('\n').length, edition: '第 1 版' } });
  log('old-job-finished', result);
  await until(() => state().updater.retiring === 0);
  assert.throws(() => process.kill(before, 0), { code: 'ESRCH' });
  assert.deepEqual(errors, []);
  return wanted;
}

async function rollback() {
  const old = state().pid;
  const baseline = foreground(old);
  await publish(12);
  await until(() => state().phase === 'observing');
  const victim = state().pid;
  assert.notEqual(victim, old);
  foreground(victim);
  const latest = (await view(edit('确认前写入的最后一句。'))).state;
  await until(() => app.checkpoint()?.state.draft === latest.draft);
  log('kill-trial', { pid: victim, sha256: digest(latest.draft) });
  process.kill(victim, 'SIGKILL');
  await until(() => state().phase === 'idle' && state().pid === old);
  assert.equal(foreground(old).hwnd, baseline.hwnd);
  verify(await view(), latest, 11);
  assert.equal(state().updater.highestVersion, 12);
  assert.equal(state().updater.confirmedVersion, 11);
  await until(() => trace.some(e => e.event === 'quarantined' && e.version === 12));
  assert.equal(await app.check(), null);
  log('rollback-verified', { pid: old, sha256: digest(latest.draft), hwnd: baseline.hwnd });
  const snapshot = app.checkpoint();
  await app.close();
  await open({ initial: snapshot, observeMs: 400 });
  assert.equal(state().version, 11);
  assert.equal(await app.check(), null);
  assert.equal(state().updater.highestVersion, 12);
  verify(await view(), latest, 11);
  await publish(13);
  await until(() => trace.some(e => e.event === 'quarantined' && e.version === 13));
  assert.equal(state().version, 11);
  assert.equal(state().updater.highestVersion, 13);
  verify(await view(), latest, 11);
  assert(errors.some(e => /health/.test(e)));
  foreground(state().pid);
  log('health-rejected', { pid: state().pid, version: state().version });
  const final = app.checkpoint();
  await app.close();
  return final;
}

async function reconnect(initial) {
  const bytes = fs.readFileSync(file('14.qsu'));
  const sent = [];
  const server = https.createServer({ cert: fs.readFileSync('loopback.pem'), key: fs.readFileSync('tls-key.pem') },
    (req, res) => {
      assert.equal(req.url, '/updates/latest.qsu');
      if (sent.length === 0) {
        sent.push('interrupted');
        res.writeHead(200, { 'Content-Length': bytes.length });
        res.write(bytes.subarray(0, 4096));
        setTimeout(() => res.destroy(), 30);
      } else if (req.headers['if-none-match'] === '"v14"') {
        sent.push(304);
        res.writeHead(304).end();
      } else {
        sent.push(200);
        res.writeHead(200, { 'Content-Length': bytes.length, ETag: '"v14"' }).end(bytes);
      }
    });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await open({ initial, autoCheck: true, checkInterval: 900, observeMs: 550, quietMs: 500,
      updateUrl: 'https://127.0.0.1:' + server.address().port + '/updates/latest.qsu' });
    probe(state().pid, 'maximize');
    await until(() => state().channel.failures > 0);
    assert.equal(state().version, 11);
    assert.equal(state().channel.highestVersion, 13);
    const wanted = (await view(edit('网络中断仍可继续。'))).state;
    await until(() => state().updater.confirmedVersion === 14);
    verify(await view(), wanted, 14);
    assert(foreground(state().pid).maximized);
    await until(() => sent.includes(304));
    assert.deepEqual(sent.slice(0, 3), ['interrupted', 200, 304]);
    log('https-recovered', { sent, pid: state().pid, version: state().version, maximized: true, sha256: digest(wanted.draft) });
    const snapshot = app.checkpoint();
    probe(state().pid, 'close');
    await until(() => state().phase === 'closed');
    fs.unlinkSync(file('feed.qsu'));
    await open({ initial: snapshot });
    assert.equal(state().version, 14);
    assert.equal(await app.check(), null);
    verify(await view(), wanted, 14);
    assert(foreground(state().pid).maximized);
    log('offline-restart', { version: state().version, pid: state().pid, maximized: true });
  } finally { server.close(); }
}

async function generatedLauncher() {
  // Run the unmodified generated launcher from a different cwd. Use an isolated
  // temporary home so the user cache is never touched by this test.
  const base = path.resolve('quietshift/base.qsapp');
  const key = file('launcher.key'), pub = path.resolve('quietshift/release.pem');
  const update = file('launcher.qsapp'), source = path.resolve(runtime.updateUrl);
  fs.mkdirSync(path.dirname(source), { recursive: true });
  cli('keygen', key, pub);
  cli('pack', '1', base);
  cli('pack', '2', update);
  cli('sign', key, runtime.appId, '2', update, source);
  fs.unlinkSync(key);
  const child = spawn(process.execPath, [path.resolve('quietshift/start.cjs')], {
    cwd: run, env: { ...process.env, USERPROFILE: run, HOME: run }, stdio: ['ignore','pipe','inherit'],
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', data => { output += data; });
  const exit = once(child, 'exit');
  try {
    await until(() => output.includes('activated') || child.exitCode !== null, 25000);
    assert.match(output, /activated/);
    const pid = Number(output.match(/idle v2 PID (\d+)/)?.[1]);
    assert(pid && pid !== Number(output.match(/idle v1 PID (\d+)/)?.[1]));
    foreground(pid);
    assert(fs.existsSync(path.join(run, '.quietshift', runtime.appId, 'current.qsu')));
    probe(pid, 'close');
    await until(() => child.exitCode !== null);
    assert.equal((await exit)[0], 0);
    log('generated-launcher', { version: 2, pid });
  } finally {
    if (child.exitCode === null) child.kill();
    await exit;
    for (const name of [base, pub, source]) fs.unlinkSync(name);
  }
}

async function main() {
  try {
    createImages();
    await burst();
    const initial = await rollback();
    await reconnect(initial);
    await app.close();
    assert(!fs.readdirSync(file('cache')).some(name => name.startsWith('.session-')));
    await generatedLauncher();
    await require('./delivery.cjs')({ run, log, probe, foreground, until, digest });
    fs.writeFileSync('result.json', JSON.stringify(trace, null, 2) + '\n');
    console.log('PASS complete independent GUI acceptance');
  } finally {
    await app?.close();
    fs.rmSync(run, { recursive: true, force: true, maxRetries: 6 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
