'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { generateKeyPairSync } = require('node:crypto');
const { openUpdater } = require('../node');
const { encode } = require('../node/wire.cjs');

async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'quietshift-spec-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const errors = [], disposed = [];
  const options = {
    id: 'checkout.v1', source: join(dir, 'feed'), cacheDir: join(dir, 'cache'),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    fallback: { amount: 0 }, intervalMs: 0, dispose: (_, v) => { disposed.push(v); },
    onError: e => { errors.push(e.message); },
  };
  const bundle = (v, data, id = options.id) => encode(id, v, Buffer.from(data ?? JSON.stringify({ amount: v })), privateKey);
  const put = (v, data, id) => fs.writeFile(options.source, bundle(v, data, id));
  const open = overrides => openUpdater({ ...options, ...overrides });
  return { dir, options, errors, disposed, put, bundle, open };
}

test('old task stays pinned while new work uses the latest complete release', async t => {
  const { put, open, disposed } = await fixture(t);
  const u = await open();
  await put(1);
  assert.equal(await u.check(), 'activated');
  let go;
  const wait = new Promise(resolve => { go = resolve; });
  const old = u.run(async (r, v) => { await wait; return [r.amount, v]; });
  await put(11);
  const first = u.check();
  assert.strictEqual(first, u.check());
  await first;
  assert.deepEqual(await u.run((x, v) => [x.amount, v]), [11, 11]);
  assert.ok(!disposed.includes(1));
  const closing = u.close();
  await assert.rejects(u.run(() => 0), /closed/);
  go();
  assert.deepEqual(await old, [1, 1]);
  await closing;
  await u.close();
  assert.deepEqual(disposed.sort((a,b) => a-b), [0,1,11]);
});

test('staging and offline boot, ignore downgrades, respect built-in version', async t => {
  const { put, open, options } = await fixture(t);
  let u = await open({ mode: 'next-start' });
  await put(2);
  assert.equal(await u.check(), 'staged');
  assert.equal(u.stagedVersion, 2);
  assert.equal(u.version, 0);
  await put(1);
  assert.equal(await u.check(), 'unchanged');
  await u.close();
  await fs.unlink(options.source);
  u = await open();
  assert.equal(u.version, 2);
  await assert.rejects(u.check(), /ENOENT/);
  await put(1);
  assert.equal(await u.check(), 'unchanged');
  await u.close();
  u = await open({ baseVersion: 7 });
  assert.equal(u.version, 7);
  await u.close();
});

test('reject invalid signature, wrong component, malformed payload and modified cached bytes', async t => {
  const { put, bundle, open, options, errors } = await fixture(t);
  const u = await open();
  await put(4);
  await u.check();
  const corrupt = bundle(5);
  corrupt[corrupt.length - 1] ^= 1;
  await fs.writeFile(options.source, corrupt);
  await assert.rejects(u.check(), /signature/);
  await put(5, '{}', 'wrong.v1');
  await assert.rejects(u.check(), /component/);
  await put(5, '{');
  await assert.rejects(u.check(), SyntaxError);
  assert.equal(u.version, 4);
  await u.close();
  await fs.writeFile(join(options.cacheDir, 'current.qsu'), corrupt);
  const again = await open();
  assert.equal(again.version, 0);
  assert.match(errors[0], /signature/);
  await again.close();
});

test('candidate that fails at the next start keeps the previous working version', async t => {
  const { open, put, errors } = await fixture(t);
  let u = await open();
  await put(1); await u.check(); await u.close();
  u = await open({ mode: 'next-start' });
  await put(2, 'not JSON'); await u.check(); await u.close();
  u = await open();
  assert.equal(u.version, 1);
  assert.equal(errors.length, 1);
  await u.close();
});

test('persist failure disposes candidate and leaves active value alone', async t => {
  const { open, put, options, disposed } = await fixture(t);
  const u = await open();
  await fs.mkdir(join(options.cacheDir, 'current.qsu'));
  await put(1);
  await assert.rejects(u.check());
  assert.equal(u.version, 0);
  await u.close();
  assert.deepEqual(disposed.sort(), [0,1]);
});

test('disabled insecure transport, timer recovers from missing source, failed task releases handle', async t => {
  const { open, put, errors } = await fixture(t);
  await assert.rejects(open({ source: 'http://example.org/latest.qsu' }), /HTTPS/);
  const u = await open({ intervalMs: 25 });
  try {
    for (let i = 0; i < 150 && !errors.length; i++) await delay(10);
    assert.ok(errors.length);
    await put(10);
    for (let i = 0; i < 150 && !u.version; i++) await delay(10);
    assert.equal(u.version, 10);
    await assert.rejects(u.run(() => { throw new Error('host error'); }), /host error/);
  } finally { await u.close(); }
});

test('stream leases are lazy and survive multiple activations through iterator cleanup', async t => {
  const { open, put, disposed } = await fixture(t);
  const u = await open();
  const snapshot = u.status();
  const stream = u.stream(async function* (rule, version) {
    try { yield version; yield rule.amount; }
    finally {
      await delay(5);
      assert.ok(!disposed.includes(version));
    }
  });
  assert.equal(u.status().activeTasks, 0);
  await put(2); await u.check();
  assert.equal((await stream.next()).value, 2);
  await put(3); await u.check();
  for await (const amount of u.stream(x => [x.amount, -1])) {
    assert.equal(amount, 3);
    break;
  }
  await put(4); await u.check();
  assert.equal((await stream.next()).value, 2);
  assert.equal(u.status().activeTasks, 1);
  assert.equal(u.status().highestVersion, 4);
  assert.equal(snapshot.version, 0);
  assert.ok(Object.isFrozen(snapshot));
  const closing = u.close();
  await assert.rejects(u.stream(() => []).next(), /closed/);
  await stream.return();
  await closing;
  assert.equal(u.status().closed, true);
  assert.equal(u.status().retiring, 0);
  assert.equal(u.status().activeTasks, 0);
  assert.deepEqual(disposed.sort(), [0, 2, 3, 4]);
});

test('failed factory, cancelled stream and iterator errors release exactly once', async t => {
  const { open, disposed } = await fixture(t);
  const u = await open();
  await assert.rejects(u.stream(() => { throw Error('factory'); }).next(), /factory/);
  await assert.rejects(u.stream(async function* () { throw Error('stream'); }).next(), /stream/);
  for await (const i of u.stream(async function* () { yield 1; yield 2; })) {
    assert.equal(i, 1);
    break;
  }
  assert.equal(u.status().activeTasks, 0);
  await u.close();
  assert.deepEqual(disposed, [0]);
});

test('trials retain old tasks, reject stale decisions and remember rollback across restart', async t => {
  const { open, put, disposed, options } = await fixture(t);
  let u = await open({ requireConfirmation: true });
  await assert.rejects(open(), /in use/);
  await put(1); await u.check();
  assert.equal(u.status().trialVersion, 1);
  assert.equal(u.status().confirmedVersion, 0);
  assert.equal(await u.confirm(2), false);
  assert.deepEqual(await Promise.all([u.confirm(1), u.rollback(1)]), [true, false]);
  const stream = u.stream((rule, v) => [rule.amount, v]);
  assert.equal((await stream.next()).value, 1);
  await put(3); await u.check();
  const rejected = u.stream((r, v) => [r.amount, v]);
  assert.equal((await rejected.next()).value, 3);
  await put(4); assert.equal(await u.check(), 'unchanged');
  assert.equal(await u.rollback(3), true);
  assert.equal(await u.confirm(3), false);
  assert.equal(u.version, 1);
  assert.equal(u.status().highestVersion, 3);
  assert.equal(u.status().trialVersion, null);
  assert.equal((await rejected.next()).value, 3);
  assert.equal((await stream.next()).value, 1);
  assert.deepEqual(disposed, [0]);
  const closing = u.close();
  await assert.rejects(open(), /in use/);
  await Promise.all([stream.return(), rejected.return(), closing]);
  assert.deepEqual(disposed.sort(), [0, 1, 3]);
  assert.ok(!(await fs.readdir(options.cacheDir)).some(n => n.endsWith('.lock')));
  u = await open();
  assert.equal(u.version, 1);
  await put(2); assert.equal(await u.check(), 'unchanged');
  await put(3); assert.equal(await u.check(), 'unchanged');
  await put(4); assert.equal(await u.check(), 'activated');
  await u.close();
});

test('guarded next-start recovers the confirmed release after unconfirmed close', async t => {
  const { open, put, disposed } = await fixture(t);
  let u = await open();
  await put(1); await u.check(); await u.close();
  const opts = { mode: 'next-start', requireConfirmation: true };
  u = await open(opts);
  await put(8); assert.equal(await u.check(), 'staged');
  await u.close();
  disposed.length = 0;
  u = await open(opts);
  assert.equal(u.status().trialVersion, 8);
  assert.equal(u.status().confirmedVersion, 1);
  await u.close();
  assert.deepEqual(disposed.sort(), [0, 1, 8]);
  u = await open(opts);
  assert.equal(u.version, 1);
  assert.equal(u.status().highestVersion, 8);
  assert.equal(await u.check(), 'unchanged');
  await u.close();
});

test('failed trial prepare is quarantined, failed confirm remains recoverable', async t => {
  const { open, put, options } = await fixture(t);
  const u = await open({ requireConfirmation: true });
  await put(3, '{');
  await assert.rejects(u.check(), SyntaxError);
  assert.equal(u.version, 0);
  assert.equal(await u.check(), 'unchanged');
  await put(4); await u.check();
  const current = join(options.cacheDir, 'current.qsu');
  await fs.mkdir(current);
  await assert.rejects(u.confirm(4));
  assert.equal(u.status().trialVersion, 4);
  await fs.rmdir(current);
  assert.equal(await u.confirm(4), true);
  await u.close();
  const again = await open();
  assert.equal(again.version, 4);
  await again.close();
});

test('cache claim survives concurrent attempts and is released after drain', async t => {
  const { open } = await fixture(t);
  const contenders = await Promise.allSettled(Array.from({ length: 8 }, () => open()));
  const winners = contenders.filter(r => r.status === 'fulfilled');
  assert.ok(winners.length <= 1);
  for (const result of contenders) {
    if (result.status === 'rejected') assert.match(result.reason.message, /in use/);
  }
  for (const winner of winners) await winner.value.close();
  const last = await open();
  await last.close();
});

test('trust overlap restores the old cache and accepts only the new key after rotation', async t => {
  const { open, put, options } = await fixture(t);
  const next = generateKeyPairSync('ed25519');
  const newer = next.publicKey.export({ type: 'spki', format: 'pem' });
  let u = await open();
  await put(1); await u.check(); await u.close();
  const ring = [newer, options.publicKey];
  u = await open({ publicKey: ring });
  ring.length = 0;
  assert.equal(u.version, 1);
  await fs.writeFile(options.source, encode(options.id, 2, Buffer.from('2'), next.privateKey));
  await u.check(); await u.close();
  u = await open({ publicKey: newer });
  assert.equal(u.version, 2);
  await put(3);
  await assert.rejects(u.check(), /signature/);
  assert.equal(u.version, 2);
  await u.close();
});

test('failures share one result, reset after recovery and keep mutable inputs off disk', async t => {
  const { open, put, options } = await fixture(t);
  const u = await open({ requireConfirmation: true, prepare(bytes) {
    const value = JSON.parse(bytes.toString());
    bytes.fill(0);
    return value;
  } });
  assert.equal(u.status().lastCheckedAt, null);
  for (const count of [1, 2]) {
    const group = Array.from({ length: 20 }, () => u.check());
    assert.equal(u.status().checking, true);
    const results = await Promise.allSettled(group);
    assert.ok(results.every(r => r.status === 'rejected' && r.reason === results[0].reason));
    assert.equal(u.status().consecutiveFailures, count);
    assert.equal(u.status().lastResult, 'failed');
    assert.equal(u.status().checking, false);
  }
  await put(7);
  await u.check();
  assert.equal(u.status().consecutiveFailures, 0);
  assert.equal(u.status().lastResult, 'activated');
  assert.ok(Number.isFinite(Date.parse(u.status().lastCheckedAt)));
  await u.confirm(7);
  await u.close();
  assert.deepEqual(await fs.readFile(join(options.cacheDir, 'current.qsu')), await fs.readFile(options.source));
});

test('invalid configurations, invalid JSON and large inputs never reach activation', async t => {
  const { open, put, options } = await fixture(t);
  for (const source of ['', ' ', '//test', 'ftp://example.com/a', 'https://u:p@example.com/',
      'https://@example.com/', 'https:example.com', 'https://a/b#c', 'https://a:0/']) {
    await assert.rejects(open({ source }));
  }
  for (const opts of [{ timeoutMs: 0 }, { timeoutMs: Infinity }, { intervalMs: -1 }, { cacheDir: '' },
    { requireConfirmation: 1 }, { publicKey: [] }, { publicKey: Array(5).fill(options.publicKey) },
    { baseVersion: 2 ** 53 }, { id: 'x\ny' }]) await assert.rejects(open(opts));
  const u = await open();
  for (const payload of ['NaN', '-Infinity', Buffer.from([255])]) {
    await put(8, payload); await assert.rejects(u.check());
  }
  await fs.truncate(options.source, 16 * 1024 * 1024 + 1);
  await assert.rejects(u.check(), /large/);
  assert.equal(u.version, 0);
  await put(8, '\ufeff{"price":42}');
  assert.equal(await u.check(), 'activated');
  assert.equal(await u.run(rule => rule.price), 42);
  await u.close();
});

test('40 consecutive trials with 1280 overlapping tasks release every instance once', { timeout: 30000 }, async t => {
  const { open, put, disposed, errors } = await fixture(t);
  const workers = 32;
  const u = await open({
    requireConfirmation: true,
    async dispose(rule, version) {
      await delay(1);
      rule.disposed = true;
      disposed.push(version);
      if (version % 13 === 0) throw Error('simulated cleanup failure');
    },
  });
  let stable = 0;
  try {
    for (let version = 1; version <= 40; version++) {
      const expected = stable;
      let resume;
      const gate = new Promise(resolve => { resume = resolve; });
      const tasks = Array.from({ length: workers }, () => u.run(async (rule, pinned) => {
        await gate;
        assert.equal(pinned, expected);
        assert.equal(rule.amount, expected);
        assert.ok(!rule.disposed);
      }));
      try {
        await put(version);
        const polls = Array.from({ length: 10 }, () => u.check());
        assert.deepEqual(await Promise.all(polls), Array(10).fill('activated'));
        assert.equal(u.status().activeTasks, workers);
        assert.equal(await u.run(r => r.amount), version);
        if (version % 4 === 0) {
          assert.equal(await u.rollback(version), true);
        } else {
          assert.equal(await u.confirm(version), true);
          stable = version;
        }
        assert.equal(u.version, stable);
      } finally {
        resume();
        await Promise.all(tasks);
      }
    }
  } finally { await u.close(); }
  assert.equal(u.status().activeTasks, 0);
  assert.equal(u.status().retiring, 0);
  assert.deepEqual(disposed.sort((a,b) => a-b), Array.from({ length: 41 }, (_, i) => i));
  assert.deepEqual(errors, Array(4).fill('simulated cleanup failure'));
});

test('capacity holds the current version while a retired stream or cleanup is in use', async t => {
  const { open, put, disposed, options } = await fixture(t);
  for (const maxInstances of [1, -1, false, 2.5, 2 ** 53]) await assert.rejects(open({ maxInstances }));
  let resume;
  const cleanup = new Promise(resolve => { resume = resolve; });
  const prepared = [];
  const u = await open({
    maxInstances: 2,
    prepare(bytes, v) { prepared.push(v); return JSON.parse(bytes); },
    async dispose(_, v) { if (v === 0) await cleanup; disposed.push(v); },
  });
  const old = u.stream((value, version) => [version, value.amount]);
  try {
    assert.equal((await old.next()).value, 0);
    await put(1);
    assert.equal(await u.check(), 'activated');
    assert.equal(u.status().pauseReason, 'capacity');
    await fs.unlink(options.source);
    assert.equal(await u.check(), 'unchanged');  // no fetch when full
    await put(2);
    assert.equal(await u.check(), 'unchanged');
    assert.equal(await u.run(v => v.amount), 1);
    assert.equal((await old.next()).value, 0);
    await old.return();
    assert.equal(u.status().activeTasks, 0);
    assert.equal(u.status().pauseReason, 'capacity');  // still cleaning up
    assert.equal(await u.check(), 'unchanged');
    resume();
    await delay(0);
    assert.equal(u.status().pauseReason, null);
    await put(5);
    assert.equal(await u.check(), 'activated');
    assert.deepEqual(prepared, [1, 5]);
  } finally { resume(); await old.return(); await u.close(); }
  assert.deepEqual(disposed, [0, 1, 5]);
});

test('guarded restart counts async fallback cleanup and a suspended poll wakes after the trial', async t => {
  const { open, put, errors } = await fixture(t);
  let u = await open();
  await put(1); await u.check(); await u.close();
  u = await open({ mode: 'next-start' });
  await put(2); await u.check(); await u.close();
  await put(6);
  const resident = new Set([0]);
  let peak = 1;
  u = await open({
    intervalMs: 60000, maxInstances: 2, requireConfirmation: true,
    prepare(bytes, v) { resident.add(v); peak = Math.max(peak, resident.size); return JSON.parse(bytes); },
    async dispose(_, v) { await delay(10); resident.delete(v); },
  });
  try {
    assert.equal(u.status().pauseReason, 'trial');
    await delay(30);
    assert.equal(u.status().lastCheckedAt, null);
    assert.equal(await u.confirm(2), true);
    assert.equal(u.status().pauseReason, 'capacity');
    for (let i = 0; i < 300 && u.version !== 6; i++) await delay(10);
    assert.equal(u.status().trialVersion, 6);
    assert.equal(peak, 2);
    assert.deepEqual([...resident], [2, 6]);
    assert.deepEqual(errors, []);
  } finally { await u.close(); }
  assert.equal(resident.size, 0);
});

test('background checks skip intermediate releases until a long task drains', async t => {
  const { open, put, errors } = await fixture(t);
  await put(1);
  const u = await open({ intervalMs: 15, maxInstances: 2 });
  const old = u.stream((_, version) => [version]);
  try {
    assert.equal((await old.next()).value, 0);
    for (let i = 0; i < 300 && u.version !== 1; i++) await delay(10);
    assert.equal(u.status().pauseReason, 'capacity');
    const stamp = u.status().lastCheckedAt;
    await put(3); await delay(65); await put(5); await delay(65);
    assert.equal(u.status().lastCheckedAt, stamp);
    assert.equal(u.version, 1);
    await old.return();
    for (let i = 0; i < 300 && u.version !== 5; i++) await delay(10);
    assert.equal(u.version, 5);
    assert.deepEqual(errors, []);
  } finally { await old.return(); await u.close(); }
});

test('a check queued just before close cannot supersede an unresolved trial', async t => {
  const { open, put, disposed } = await fixture(t);
  const u = await open({ requireConfirmation: true, maxInstances: 2 });
  await put(1); await u.check();
  await put(2);
  const check = u.check(), closing = u.close();
  assert.equal(await check, 'unchanged');
  await closing;
  assert.deepEqual(disposed.sort(), [0, 1]);
  assert.equal(u.status().pauseReason, null);
  const restored = await open();
  assert.equal(restored.version, 0);
  assert.equal(restored.status().highestVersion, 1);
  await restored.close();
});

test('retry a transient startup failure without accepting a different body with the same serial', async t => {
  const { open, put, errors } = await fixture(t);
  let u = await open();
  await put(7); await u.check(); await u.close();
  for (const mode of ['next-start', 'live']) {
    const prepared = [];
    u = await open({ mode, requireConfirmation: true, prepare(bytes, version) {
      prepared.push(version);
      if (prepared.length === 1) throw Error('transient');
      return JSON.parse(bytes);
    } });
    try {
      assert.equal(u.version, 0);
      await put(7, '{"amount":99}');
      assert.equal(await u.check(), 'unchanged');
      await put(6);
      assert.equal(await u.check(), 'unchanged');
      assert.deepEqual(prepared, [7]);
      await put(7);
      assert.equal(await u.check(), mode === 'live' ? 'activated' : 'unchanged');
      assert.equal(u.version, mode === 'live' ? 7 : 0);
      assert.equal(u.status().trialVersion, null);
      assert.equal(await u.check(), 'unchanged');
    } finally { await u.close(); }
  }
  assert.deepEqual(errors, ['transient', 'transient']);
});

test('a synchronous generator yielding a rejected Promise is closed before releasing its instance', async t => {
  const { open } = await fixture(t);
  const u = await open();
  const order = [];
  try {
    const rows = u.stream(function* () {
      try { yield Promise.reject(Error('item failed')); }
      finally { order.push(u.status().activeTasks); }
    });
    await assert.rejects(rows.next(), /item failed/);
    assert.deepEqual(order, [1]);
    assert.equal(u.status().activeTasks, 0);
  } finally { await u.close(); }
});

test('prepare can transfer its exact array buffer to a worker without detaching signed bytes', async t => {
  const { open, put, options } = await fixture(t);
  await put(3);
  const u = await open({ requireConfirmation: true, prepare(bytes) {
    assert.equal(bytes.byteOffset, 0);
    assert.equal(bytes.buffer.byteLength, bytes.length);
    const copy = structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
    assert.equal(bytes.buffer.byteLength, 0);
    return JSON.parse(Buffer.from(copy));
  } });
  try {
    assert.equal(await u.check(), 'activated');
    assert.equal(await u.confirm(3), true);
    assert.equal(await u.run(x => x.amount), 3);
    assert.deepEqual(await fs.readFile(join(options.cacheDir, 'current.qsu')), await fs.readFile(options.source));
  } finally { await u.close(); }
});
