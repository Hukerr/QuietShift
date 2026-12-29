'use strict';

// Interactive Windows session. Keep the test window in front while it runs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { generateKeyPairSync } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { launcher, suffix } = require('../notes.cjs');
const { openDesktop } = require('../sdk');
const { openUpdater } = require('../../node');
const { encode } = require('../../node/wire.cjs');

const names = { tauri: 'Tauri', electron: 'Electron' };
const lab = path.resolve(process.env.QS_LAB || path.join(__dirname, '../build'));

function probe(pid, close = false) {
  return JSON.parse(execFileSync('python', ['-B', path.join(__dirname, 'probe.py'),
    String(pid), ...(close ? ['close'] : [])], { windowsHide: true, timeout: 5000 }));
}

function foreground(pid) {
  const rows = probe(pid);
  assert.equal(rows.length, 1, 'expected one visible native window');
  assert.ok(rows[0].focused && !rows[0].minimized, 'window must own foreground focus ' + JSON.stringify(rows));
  return rows[0];
}

async function until(fn, description) {
  const start = performance.now();
  while (!fn()) {
    if (performance.now() - start > 12000) throw Error('Timeout waiting for ' + description);
    await delay(25);
  }
}

async function verify(from, to, crash = false) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'QuietShift 窗口 '));
  const log = [], hosts = [], errors = [];
  const id = 'quietshift.notes.' + to;
  const source = path.join(dir, 'feed.qsu');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const image = await fs.readFile(path.join(lab, 'notes-v2' + suffix(to)));
  await fs.writeFile(source, encode(id, 2, image, privateKey));
  const opts = {
    openUpdater, id, publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    source, cacheDir: path.join(dir, 'cache'), intervalMs: 0, observeMs: crash ? 3000 : 1200,
    idlePollMs: 75, baseFile: path.join(lab, 'notes-v1' + suffix(from)), extension: suffix(to),
    launch: launcher({
      from, to, electron: process.env.QS_ELECTRON, test: true,
      childStarted: child => hosts.push(child),
    }),
    onPhase({ phase }) {
      log.push(phase);
      if (phase === 'switching') switchingAt = performance.now();
      if (phase === 'observing') handoverMs = +(performance.now() - switchingAt).toFixed(1);
    },
    onEvent: (name, data, version) => { if (name === 'quit') quit = version; },
    onError: e => { console.error(e); errors.push(e); },
  };
  let app, quit, switchingAt, handoverMs;
  const read = async () => (await app.job({ op: 'inspect' })).result;
  function healthy(view, kind, version) {
    assert.equal(view.platform, names[kind]);
    const lines = view.state.text.split('\n').filter(line => line.trim()).length;
    const han = Array.from(view.state.text).filter(c => /\p{Script=Han}/u.test(c)).length;
    assert.equal(view.stats, version === 2 ? '非空行 ' + lines + ' · 汉字 ' + han : '');
    assert.equal(view.native.version, version);
    assert.equal(view.native.pid, app.status().pid);
    for (const flag of [view.editable, view.active, view.focused, view.native.visible, view.native.focused]) {
      assert.equal(flag, true, JSON.stringify(view.native));
    }
  }
  try {
    app = await openDesktop(opts);
    await delay(300);
    const original = await read();
    healthy(original, from, 1);
    const pid = app.status().pid;
    const firstWindow = foreground(pid);
    const job = app.job({ op: 'count', ms: 4200 });
    job.catch(() => {});
    await app.job({ op: 'ime', start: true });
    const result = app.check().then(value => ({ value }), error => ({ error }));
    await until(() => app.status().phase === 'waiting', 'IME wait');
    assert.equal(hosts.length, 2);
    assert.deepEqual(probe(hosts[1].pid), []);
    assert.equal(foreground(pid).hwnd, firstWindow.hwnd);
    assert.equal(app.status().pid, pid);
    const text = '我还在输入 🪶\n'.repeat(60);
    const start = original.state.end + 12 * '我还在输入 🪶\n'.length;
    await app.job({ op: 'input', text, selection: [start, start + 4, 'backward'], scroll: 225 });
    await app.job({ op: 'ime', start: false });
    const before = await read();
    assert.equal(before.state.text, original.state.text + text);
    assert.ok(before.state.scroll > 100);
    assert.equal(before.state.direction, 'backward');
    assert.equal(before.state.start, start);
    assert.equal(before.state.end, start + 4);
    await until(() => app.status().phase === 'observing' || app.status().phase === 'idle', 'visible trial');
    if (app.status().phase === 'idle') throw (await result).error || Error('Missed trial');
    const nextPid = app.status().pid;
    assert.notEqual(pid, nextPid);
    await delay(90);
    const after = await read();
    healthy(after, to, 2);
    const secondWindow = foreground(nextPid);
    assert.notEqual(firstWindow.hwnd, secondWindow.hwnd);
    assert.deepEqual(probe(pid), []);
    const shift = secondWindow.rect.map((n, i) => n - firstWindow.rect[i]);
    const tolerance = from === to ? 0 : 2;
    assert.ok(shift.every(px => Math.abs(px) <= tolerance), JSON.stringify({ firstWindow, secondWindow }));
    assert.deepEqual(after.state, before.state);
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.equal(after.native.bounds[key], before.native.bounds[key], key);
    }
    assert.equal(hosts[0].exitCode, null);
    const update = (await app.job({ op: 'input', text: '新窗口继续输入' })).result;
    assert.equal(update.text, before.state.text.slice(0, start) + '新窗口继续输入' + before.state.text.slice(start + 4));
    const edited = await read();
    healthy(edited, to, 2);
    assert.notEqual(edited.stats, after.stats);
    assert.ok(Number.isFinite(handoverMs) && handoverMs > 0);
    if (crash) {
      hosts[1].kill();
      assert.ok((await result).error);
      assert.equal(app.status().pid, pid);
      const recovered = await read();
      healthy(recovered, from, 1);
      assert.equal(foreground(pid).hwnd, firstWindow.hwnd);
      assert.deepEqual(recovered.state, update);
      assert.equal(await app.check(), 'unchanged');
    } else {
      const outcome = await result;
      if (outcome.error) throw outcome.error;
      assert.equal(outcome.value, 'activated');
      assert.equal(app.status().updater.confirmedVersion, 2);
      assert.deepEqual((await read()).state, update);
    }
    const done = await job;
    assert.deepEqual(done, { version: 1, pid, result: { pid, version: 1, units: original.state.text.length } });
    await until(() => !app.status().updater.retiring, 'drain');
    if (!crash) assert.equal(hosts[0].exitCode, 0);
    await app.close();
    assert.ok(hosts.every(h => h.exitCode !== null || h.signalCode !== null));
    await fs.rm(source);
    app = await openDesktop({ ...opts, initial: { state: update, bounds: before.native.bounds } });
    await delay(200);
    const restart = await read();
    healthy(restart, crash ? from : to, crash ? 1 : 2);
    assert.deepEqual(restart.state, update);
    probe(app.status().pid, true);
    await until(() => quit === restart.native.version, 'native close event');
    await app.close();
    assert.deepEqual(errors, []);
    assert.deepEqual((await fs.readdir(opts.cacheDir)).filter(n => n.startsWith('.')), []);
    console.log('PASS', JSON.stringify({
      from, to, crash, pid, nextPid, oldJob: done.result.pid, restart: restart.native.version,
      units: update.text.length, selection: [start, start + 4], scroll: before.state.scroll,
      bounds: before.native.bounds, physicalDelta: shift, handoverMs, stats: edited.stats, phases: log,
    }));
  } catch (error) {
    console.error({ from, to, crash, log, status: app?.status() });
    throw error;
  } finally {
    await app?.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main(args) {
  if (args.length) return verify(args[0], args[1] || args[0], args[2] === 'crash');
  for (const pair of [['tauri','tauri'], ['electron','electron'], ['electron','tauri'], ['tauri','electron']]) {
    await verify(...pair);
  }
  await verify('tauri', 'tauri', true);
  await verify('electron', 'electron', true);
}

main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
