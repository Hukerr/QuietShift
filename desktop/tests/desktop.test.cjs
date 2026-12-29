'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { spawn } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { openDesktop, inspect } = require('../sdk');
const { openUpdater } = require('../../node');
const { encode } = require('../../node/wire.cjs');

async function until(fn) {
  const start = performance.now();
  while (!fn()) {
    if (performance.now() - start > 6000) throw Error('timeout: ' + fn);
    await delay(10);
  }
}

async function fixture(t, extra = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'qs-桌面 '));
  const cacheDir = path.join(dir, 'cache');
  const baseFile = path.join(dir, 'base.cjs');
  const source = path.join(dir, 'feed.qsu');
  const hosts = [], phases = [], errors = [], events = [];
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const worker = await fs.readFile(path.join(__dirname, 'worker.cjs'), 'utf8');
  const build = (version, fault) => Buffer.from('module.config=' + JSON.stringify({ version, fault }) + ';\n' + worker);
  await fs.writeFile(baseFile, build(1));
  const options = {
    openUpdater, id: 'notes.win', source, publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    cacheDir, baseFile, extension: '.cjs', intervalMs: 0, observeMs: 70, idlePollMs: 20,
    timeoutMs: 3000, jobTimeoutMs: 5000,
    launch({ file, folder, version }) {
      const child = spawn(process.execPath, [file], { cwd: folder, stdio: ['pipe', 'pipe', 'inherit'] });
      hosts.push({ child, version });
      return child;
    },
    onPhase: s => phases.push(s.phase), onEvent: (...event) => events.push(event),
    onError: e => errors.push(e),
    ...extra,
  };
  let app;
  const open = async patch => app = await openDesktop({ ...options, ...patch });
  const publish = async (v, fault, body = build(v, fault)) =>
    fs.writeFile(source, encode(options.id, v, body, privateKey));
  t.after(async () => {
    await app?.close();
    for (const { child } of hosts) {
      assert.ok(child.exitCode !== null || child.signalCode !== null, 'orphan host');
    }
    if (app) assert.deepEqual((await fs.readdir(cacheDir)).filter(f => f.startsWith('.')), []);
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, cacheDir, source, hosts, phases, errors, events, options, publish, build, open };
}

test('real processes keep editing during prewarm and drain jobs on the original PID', async t => {
  const f = await fixture(t);
  const app = await f.open();
  const pid = app.status().pid;
  const old = app.job({ op: 'sleep', ms: 1100 });
  await f.publish(2, 'slow');
  const updating = app.check();
  assert.equal(updating, app.check());
  await until(() => f.hosts.length === 2);
  const typed = await app.job({ op: 'edit', text: '热更新中，保留选区🎯' });
  assert.equal(typed.pid, pid);
  assert.equal(await updating, 'activated');
  const current = await app.job({ op: 'inspect' });
  assert.deepEqual(current.result, { visible: true, editable: true, state: typed.result, bounds: [123,234,900,640] });
  assert.equal(current.version, 2);
  assert.notEqual(current.pid, pid);
  assert.equal(app.status().updater.pauseReason, 'capacity');
  await f.publish(3);
  assert.equal(await app.check(), 'unchanged');
  assert.deepEqual(await old, { version: 1, pid, result: pid });
  await until(() => app.status().updater.retiring === 0);
  assert.equal(f.hosts[0].child.exitCode, 0);
  assert.equal(await app.check(), 'activated');
  await app.close();
  await fs.rm(f.source);
  const restored = await f.open();
  assert.equal(restored.status().version, 3);
  assert.equal(f.hosts.length, 4);
});

test('IME busy and an edit between final snapshot and focus force retry', async t => {
  const f = await fixture(t);
  const app = await f.open();
  await app.job({ op: 'busy', value: true });
  await f.publish(2);
  const p = app.check();
  await until(() => app.status().phase === 'waiting');
  await app.job({ op: 'late' });
  await app.job({ op: 'busy', value: false });
  assert.equal(await p, 'activated');
  assert.equal(f.phases.filter(p => p === 'switching').length, 2);
  assert.equal((await app.job({ op: 'inspect' })).result.state.text, '最后一笔🚀');
});

test('withdraw a hidden host immediately during busy input, keep edits and the signed floor', async t => {
  const f = await fixture(t, { idlePollMs: 30000 });
  const app = await f.open();
  const original = app.status().pid;
  await f.publish(2);
  const control = new AbortController();
  const reason = Error('v3 ready');
  await app.job({ op: 'busy', value: true });
  const pending = app.check({ signal: control.signal });
  assert.equal(app.check(), pending);
  const rejected = assert.rejects(pending, e => e === reason);
  await until(() => app.status().phase === 'waiting');
  const edited = await app.job({ op: 'edit', text: '边等边写' });
  control.abort(reason);
  await until(() => app.status().phase === 'idle' && !app.status().updater.retiring);
  await rejected;
  assert.equal(app.status().pid, original);
  assert.equal(app.status().updater.highestVersion, 2);
  assert.equal(app.status().updater.confirmedVersion, 1);
  assert.equal(f.hosts[1].child.exitCode, 0);
  assert.deepEqual(f.phases, ['idle', 'preparing', 'waiting', 'idle']);
  await app.job({ op: 'busy', value: false });
  assert.equal(await app.check(), 'unchanged');
  await f.publish(3);
  assert.equal(await app.check(), 'activated');
  assert.deepEqual((await app.job({ op: 'inspect' })).result.state, edited.result);
  assert.deepEqual(f.errors, []);
});

test('aborting before check or during prewarm cannot show a withdrawn candidate', async t => {
  const f = await fixture(t);
  const app = await f.open();
  await f.publish(2, 'slow');
  await assert.rejects(app.check({ signal: 'invalid' }), /AbortSignal/);
  await assert.rejects(app.check({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(f.hosts.length, 1);
  assert.equal(app.status().updater.highestVersion, 1);
  const control = new AbortController();
  const reject = assert.rejects(app.check({ signal: control.signal }), { name: 'AbortError' });
  await until(() => f.hosts.length === 2);
  control.abort();
  await reject;
  assert.equal(app.status().version, 1);
  assert.equal(app.status().updater.highestVersion, 2);
  assert.ok(!f.phases.includes('switching'));
  await app.close();
  const resumed = await f.open();
  assert.equal(await resumed.check(), 'unchanged');
  assert.equal(resumed.status().updater.highestVersion, 2);
  assert.deepEqual(f.hosts.map(x => x.version), [1, 2, 1]);
});

test('only the first caller can withdraw, and the visible handover is indivisible', async t => {
  const f = await fixture(t);
  const first = new AbortController(), joined = new AbortController();
  const app = await f.open({ onPhase: s => {
    f.phases.push(s.phase);
    if (s.phase === 'switching') first.abort();
  } });
  await f.publish(2);
  await app.job({ op: 'busy', value: true });
  const p = app.check({ signal: first.signal });
  await until(() => app.status().phase === 'waiting');
  assert.equal(p, app.check({ signal: joined.signal }));
  joined.abort();
  await app.job({ op: 'busy', value: false });
  assert.equal(await p, 'activated');
  assert.equal(first.signal.aborted, true);
  assert.equal(app.status().updater.confirmedVersion, 2);
  assert.equal(f.phases.filter(p => p === 'observing').length, 1);
  assert.ok(!f.phases.includes('recovering'));
});

test('a late withdrawal never masks a failing health check', async t => {
  const f = await fixture(t, { observeMs: 250 });
  const app = await f.open();
  const controller = new AbortController();
  await f.publish(2, 'unhealthy');
  const result = assert.rejects(app.check({ signal: controller.signal }), /rejected health/);
  await until(() => app.status().phase === 'observing');
  controller.abort();
  await result;
  assert.equal(app.status().updater.confirmedVersion, 1);
  assert.ok(f.phases.includes('recovering'));
  assert.equal((await app.job({ op: 'inspect' })).result.editable, true);
});

test('trial process crash recovers last edit, quarantines release through restart', async t => {
  const f = await fixture(t, { observeMs: 650 });
  const app = await f.open();
  const pid = app.status().pid;
  await f.publish(2);
  const checked = assert.rejects(app.check(), /exited|closed|EPIPE|ECONNRESET/);
  await until(() => app.status().phase === 'observing');
  const typed = await app.job({ op: 'edit', text: '新版输入的草稿' });
  await assert.rejects(app.job({ op: 'crash' }));
  await checked;
  assert.equal(app.status().pid, pid);
  assert.equal(app.status().failed, false);
  assert.deepEqual((await app.job({ op: 'inspect' })).result.state, typed.result);
  assert.equal(await app.check(), 'unchanged');
  await app.close();
  const restarted = await f.open({ observeMs: 5 });
  assert.equal(restarted.status().version, 1);
  assert.equal(await restarted.check(), 'unchanged');
  await f.publish(3);
  assert.equal(await restarted.check(), 'activated');
});

test('refuse damaged signatures, wrong version, bad channels and unhealthy hosts', async t => {
  const f = await fixture(t, { timeoutMs: 800 });
  const app = await f.open();
  await f.publish(2);
  const raw = await fs.readFile(f.source);
  raw[raw.length - 1] ^= 1;
  await fs.writeFile(f.source, raw);
  await assert.rejects(app.check(), /signature/);
  assert.equal(f.hosts.length, 1);
  await f.publish(2, null, f.build(9));
  await assert.rejects(app.check(), /protocol/);
  let v = 2;
  for (const fault of ['exit', 'bad', 'encoding', 'oversize', 'hang', 'reject', 'no-show', 'unhealthy']) {
    await f.publish(++v, fault);
    await assert.rejects(app.check());
    await until(() => app.status().updater.retiring === 0);
    assert.equal(app.status().updater.highestVersion, v);
    assert.equal(app.status().version, 1);
    assert.equal(app.status().failed, false);
    const state = (await app.job({ op: 'inspect' })).result;
    assert.ok(state.editable && state.visible);
    assert.equal(await app.check(), 'unchanged');
  }
  await f.publish(++v);
  assert.equal(await app.check(), 'activated');
});

test('isolate observer errors, reject oversized messages, bound jobs and release cache after close', async t => {
  const f = await fixture(t, {
    jobTimeoutMs: 150, onEvent: () => { throw Error('observer'); },
  });
  const app = await f.open();
  await assert.rejects(openDesktop(f.options), /already in use/);
  await assert.rejects(app.job({ op: 'error' }), /job failure/);
  await assert.rejects(app.job('z'.repeat(1024 * 1024)), /too large/);
  await assert.rejects(app.job({ op: 'sleep', ms: 250 }), /timeout/);
  await delay(200);
  await app.job({ op: 'edit', text: 'observer' });
  assert.equal(f.errors[0].message, 'observer');
  assert.equal(app.checkpoint().state.text, 'observer');
  await app.job({ op: 'busy', value: true });
  await f.publish(2);
  const work = assert.rejects(app.check());
  await until(() => app.status().phase === 'waiting');
  const close = app.close();
  assert.equal(close, app.close());
  await Promise.all([close, work]);
  await assert.rejects(app.job(null), /closed/);
  await assert.rejects(app.check(), /closed/);
  assert.equal((await f.open()).status().version, 1);
});

test('verify a >16 MiB asset before launch and refuse substitution even with the right size', async t => {
  const f = await fixture(t);
  const app = await f.open({ assetDir: f.dir });
  for (const v of [2, 3]) {
    const file = path.join(f.dir, 'asset.cjs');
    await fs.writeFile(file, Buffer.concat([f.build(v), Buffer.alloc(17 * 1024 * 1024, 32)]));
    const spec = await inspect(file);
    const blob = path.join(f.dir, spec.sha256 + '.blob');
    await fs.rename(file, blob);
    await f.publish(v, null, Buffer.from(JSON.stringify(spec)));
    if (v === 2) {
      const handle = await fs.open(blob, 'r+');
      await handle.write(Buffer.from('x'));
      await handle.close();
      await assert.rejects(app.check(), /digest/);
      assert.equal(f.hosts.length, 1);
    } else assert.equal(await app.check(), 'activated');
  }
  await app.close();
  assert.equal((await f.open({ assetDir: f.dir })).status().version, 3);
});

test('automatic adoption, stable death is reported without a crash loop', async t => {
  const f = await fixture(t);
  await f.publish(2);
  const app = await f.open({ intervalMs: 100 });
  await until(() => app.status().updater.confirmedVersion === 2);
  await assert.rejects(app.job({ op: 'crash' }));
  await until(() => app.status().failed);
  await assert.rejects(app.check());
  await delay(240);
  assert.equal(f.hosts.length, 2);
});

test('first paint failure restores the bundled host without replaying a lower release', async t => {
  const f = await fixture(t);
  const app = await f.open();
  await f.publish(3);
  assert.equal(await app.check(), 'activated');
  await app.close();
  const resumed = await f.open({
    launch({ file, folder, version }) {
      if (version !== 3) return f.options.launch({ file, folder, version });
      const child = spawn(process.execPath, [file], {
        env: { ...process.env, QS_TEST_SHOW_FAIL: '1' },
        cwd: folder, stdio: ['pipe', 'pipe', 'inherit'],
      });
      f.hosts.push({ child, version });
      return child;
    },
  });
  assert.ok(f.errors.some(e => /rejected show/.test(e.message)));
  assert.equal(resumed.status().version, 1);
  assert.equal(resumed.status().updater.highestVersion, 3);
  await assert.rejects(resumed.check(), /newer host/);
  await f.publish(2);
  assert.equal(await resumed.check(), 'unchanged');
  await f.publish(4);
  assert.equal(await resumed.check(), 'activated');
  assert.equal(resumed.status().version, 4);
});

test('failed commit restores edited state and drains trial jobs before allowing the next version', async t => {
  const f = await fixture(t, { observeMs: 450 });
  const app = await f.open();
  const old = app.status().pid;
  await f.publish(2);
  const commit = path.join(f.cacheDir, 'current.qsu');
  await fs.mkdir(commit);
  const failed = assert.rejects(app.check(), err => ['EISDIR', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err.code));
  await until(() => app.status().phase === 'observing');
  const trial = await app.job({ op: 'edit', text: '提交失败前最后的编辑' });
  const job = app.job({ op: 'sleep', ms: 900 });
  await failed;
  assert.equal(app.status().pid, old);
  assert.equal(app.status().updater.confirmedVersion, 1);
  assert.equal(app.status().updater.highestVersion, 2);
  assert.equal(app.status().phase, 'idle');
  assert.equal(app.status().updater.pauseReason, 'capacity');
  const restored = await app.job({ op: 'inspect' });
  assert.ok(restored.result.visible && restored.result.editable);
  assert.deepEqual(restored.result.state, trial.result);
  await fs.rmdir(commit);
  assert.deepEqual(await job, { version: 2, pid: trial.pid, result: trial.pid });
  await until(() => app.status().updater.retiring === 0);
  assert.equal(await app.check(), 'unchanged');
  await f.publish(3);
  assert.equal(await app.check(), 'activated');
  assert.deepEqual((await app.job({ op: 'inspect' })).result.state, trial.result);
});

test('supervisor death during observation leaves the last confirmation and no orphan children', async t => {
  const f = await fixture(t);
  const app = await f.open();
  await f.publish(2);
  await app.check();
  await app.close();
  await f.publish(3);
  const report = path.join(f.dir, 'pids.json');
  const foreign = path.join(f.cacheDir, '.session-abcXYZ');
  await fs.mkdir(foreign);
  const { id, source, publicKey, cacheDir, baseFile, extension } = f.options;
  const supervisor = spawn(process.execPath, [path.join(__dirname, 'exit.cjs'),
    JSON.stringify({ id, source, publicKey, cacheDir, baseFile, extension }), report],
  { stdio: ['ignore', 'ignore', 'inherit'] });
  const code = await new Promise((resolve, reject) => {
    supervisor.once('error', reject);
    supervisor.once('exit', resolve);
  });
  assert.equal(code, 76);
  const pids = JSON.parse(await fs.readFile(report, 'utf8'));
  assert.equal(pids.length, 2);
  await until(() => pids.every(pid => {
    try { process.kill(pid, 0); return false; }
    catch (error) { return error.code === 'ESRCH'; }
  }));
  assert.equal((await fs.readdir(cacheDir)).filter(f => f.startsWith('.session-')).length, 3);
  const recovered = await f.open();
  assert.equal(recovered.status().version, 2);
  assert.equal(await recovered.check(), 'unchanged');
  assert.ok((await fs.stat(foreign)).isDirectory());
  await fs.rmdir(foreign);
  assert.equal((await fs.readdir(cacheDir)).filter(f => f.startsWith('.session-')).length, 1);
  await f.publish(4);
  assert.equal(await recovered.check(), 'activated');
});
