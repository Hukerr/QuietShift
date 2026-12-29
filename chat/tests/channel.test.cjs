'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { generateKeyPairSync } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { commit, encode, decode, publicKeys } = require('../../node/wire.cjs');
const { releases, component } = require('../releases.cjs');
const { query } = require('../workspace.cjs');
const { spawn } = require('node:child_process');
const { openDesktop } = require('../../desktop/sdk/index.cjs');
const { openUpdater } = require('../../node/index.cjs');
const { Store } = require('../store.cjs');
const { until } = require('./check.cjs');

async function setup(t, activate) {
  const directory = await fs.mkdtemp(join(os.tmpdir(), 'qs-chat-feed-'));
  const { publicKey: key, privateKey } = generateKeyPairSync('ed25519');
  const publicKey = key.export({ format: 'pem', type: 'spki' });
  const seen = [], events = [], failures = [];
  let version = 1;
  const desktop = {
    status: () => ({ version, updater: { highestVersion: version } }),
    async check() {
      const bytes = await fs.readFile(join(directory, 'selected.qsu'));
      const bundle = decode(bytes, component, publicKeys(publicKey));
      seen.push(bundle.version);
      await activate?.(bundle.version);
      version = bundle.version;
      return 'activated';
    },
  };
  const channel = releases({
    directory, desktop, publicKey, interval: 10, quiet: 200,
    emit: (type, data) => events.push([type, data.version]), error: e => failures.push(e),
  });
  t.after(async () => {
    await channel.stop();
    await channel.drain();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return {
    seen, events, failures, channel,
    async send(version, invalid = false) {
      const bytes = encode(component, version, Buffer.from('app' + version), privateKey);
      if (invalid) bytes[7] ^= 4;
      await commit(join(directory, 'latest.qsu'), bytes);
      if (invalid) return until(() => failures.length, 'signature rejection', 3000);
      await until(() => events.some(([type, v]) => type === 'verified' && v === version), 'verification', 3000);
    },
  };
}
test('the highest verified release wins, even when the channel file is later damaged', async t => {
  const { send, seen, events, failures } = await setup(t);
  await send(2);
  await send(3);
  await send(4);
  await send(5, true);
  await until(() => events.some(([name]) => name === 'committed'), 'commit', 3000);
  assert.deepEqual(seen, [4]);
  assert.match(failures[0].message, /signature/);
  await send(2);
  await delay(240);
  assert.deepEqual(seen, [4]);
});

test('an in-progress handover serializes new bursts and applies the final version', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { send, seen, events, failures } = await setup(t, n => n === 2 && gate);
  try {
    await send(2);
    await until(() => seen.length, 'first update', 3000);
    await send(3);
    await send(4);
    await delay(250);
    assert.deepEqual(seen, [2]);
  } finally { release(); }
  await until(() => events.filter(([name]) => name === 'committed').length === 2, 'second update', 3000);
  assert.deepEqual(seen, [2, 4]);
  assert.deepEqual(failures, []);
});

async function realChannel(t, quiet = 60) {
  const dir = await fs.mkdtemp(join(os.tmpdir(), 'qs-channel-'));
  const directory = join(dir, 'channel');
  await fs.mkdir(directory);
  const baseFile = join(dir, 'base.cjs');
  const { publicKey: key, privateKey } = generateKeyPairSync('ed25519');
  const publicKey = key.export({ format: 'pem', type: 'spki' });
  const worker = await fs.readFile(join(__dirname, '../../desktop/tests/worker.cjs'), 'utf8');
  const image = version => Buffer.from('module.config=' + JSON.stringify({ version }) + ';\n' + worker);
  await fs.writeFile(baseFile, image(1));
  const launches = [], changes = [], failures = [], phases = [];
  const latest = join(directory, 'latest.qsu'), queued = join(directory, 'queued.qsu');
  let desktop, channel;
  async function start() {
    desktop = await openDesktop({
      openUpdater, baseFile, id: component, cacheDir: join(dir, 'cache'), publicKey,
      source: join(directory, 'selected.qsu'), extension: '.cjs',
      intervalMs: 0, idlePollMs: 25, observeMs: 200,
      launch({ file, version }) {
        const child = spawn(process.execPath, [file]);
        assert.ok(launches.filter(x => x.child.exitCode === null && x.child.signalCode === null).length < 2);
        launches.push({ child, version });
        return child;
      },
      onPhase: s => phases.push(s.phase), onError: e => failures.push(e),
    });
    channel = releases({
      directory, desktop, publicKey, interval: 10, quiet,
      emit: (type, data) => changes.push({ ...data, type }), error: e => failures.push(e),
    });
    return desktop;
  }
  async function stop() {
    await channel?.stop();
    await desktop?.close();
    await channel?.drain();
  }
  t.after(async () => {
    await stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return {
    start, stop, launches, changes, phases, failures, latest, queued, directory,
    send(version, corrupt = false) {
      const raw = encode(component, version, image(version), privateKey);
      if (corrupt) raw[0] ^= 1;
      return commit(latest, raw);
    },
    ready(v) {
      return until(() => desktop.status().phase === 'waiting' && desktop.status().updater.trialVersion === v,
        'candidate ' + v, 5000);
    },
    confirmed(v) {
      return until(() => changes.some(e => e.type === 'committed' && e.version === v), 'commit ' + v, 5000);
    },
  };
}

test('verified successors replace two waiting hosts, rejected signatures and replays do not', async t => {
  const f = await realChannel(t);
  const app = await f.start();
  const pid = app.status().pid;
  await app.job({ op: 'busy', value: true });
  for (const n of [2, 3, 4]) {
    await f.send(n);
    await f.ready(n);
    assert.equal(app.status().pid, pid);
    await app.job({ op: 'edit', text: '继续输入 ' + n });
  }
  await f.send(9, true);
  await until(() => f.failures.length, 'corruption');
  assert.match(f.failures[0].message, /signature/);
  await f.send(3);
  await delay(125);
  await f.ready(4);
  assert.deepEqual(f.changes.filter(e => e.type === 'superseded').map(e => [e.version,e.by]), [[2,3],[3,4]]);
  assert.equal(f.phases.includes('switching'), false);
  await app.job({ op: 'busy', value: false });
  await f.confirmed(4);
  assert.equal((await app.job({ op: 'inspect' })).result.state.text, '继续输入 4');
  assert.equal(f.phases.filter(p => p === 'switching').length, 1);
  assert.deepEqual(f.launches.map(x => x.version), [1,2,3,4]);
  assert.equal(f.failures.length, 1);
});

test('withdrawal during observation queues a later release without undoing a visible edit', async t => {
  const f = await realChannel(t);
  const app = await f.start();
  await f.send(2);
  await until(() => app.status().phase === 'observing', 'visible trial');
  await app.job({ op: 'edit', text: '已经接手' });
  await f.send(4);
  await f.confirmed(4);
  assert.deepEqual(f.changes.filter(e => e.type === 'committed').map(e => e.version), [2,4]);
  assert.equal(f.phases.includes('recovering'), false);
  assert.equal((await app.job({ op: 'inspect' })).result.state.text, '已经接手');
  assert.deepEqual(f.failures, []);
});

test('an untried queue survives exit and a missing feed, attempted versions stay quarantined', async t => {
  const f = await realChannel(t, 350);
  const app = await f.start();
  await app.job({ op: 'busy', value: true });
  await f.send(2);
  await f.ready(2);
  await f.send(4);
  await until(() => f.changes.some(e => e.type === 'superseded'), 'withdraw 2');
  await f.stop();
  assert.ok((await fs.readFile(f.queued)).equals(await fs.readFile(f.latest)));
  await fs.unlink(f.latest);
  const resumed = await f.start();
  assert.equal(resumed.status().updater.highestVersion, 2);
  await f.confirmed(4);
  assert.ok(f.changes.some(e => e.type === 'verified' && e.version === 4 && e.restored));
  await f.stop();
  const final = await f.start();
  assert.equal(final.status().version, 4);
  await delay(400);
  assert.deepEqual(f.launches.map(x => x.version), [1,2,1,4,4]);
  assert.deepEqual(f.failures, []);
});

test('a temporarily locked offline queue cannot be overwritten by an older feed on restart', async t => {
  const f = await realChannel(t);
  await f.send(4);
  await fs.rename(f.latest, f.queued);
  await f.send(2);
  const open = fs.open;
  let locked = true;
  t.mock.method(fs, 'open', async (file, ...args) => {
    if (file === f.queued && locked) {
      throw Object.assign(Error('queue in use'), { code: 'EBUSY' });
    }
    return open(file, ...args);
  });
  await f.start();
  await until(() => f.failures.length, 'read lock');
  await delay(130);
  locked = false;
  assert.deepEqual(f.changes, []);
  await f.confirmed(4);
  assert.deepEqual(f.launches.map(x => x.version), [1, 4]);
  assert.ok(f.changes.some(e => e.type === 'verified' && e.restored && e.version === 4));
  assert.equal(f.failures.length, 1);
});

test('bad queue bytes cannot launch, transient disk failures retry the same verified bytes', async t => {
  const f = await realChannel(t);
  await fs.writeFile(f.queued, 'not a bundle');
  await f.start();
  await until(() => f.failures.length, 'bad queue');
  assert.match(f.failures.shift().message, /signature/);
  await fs.unlink(f.queued);
  await fs.mkdir(f.queued);
  await f.send(4);
  await until(() => f.failures.length, 'queue persistence failure');
  assert.equal(f.launches.length, 1);
  await fs.unlink(f.latest);
  await fs.rmdir(f.queued);
  const accepted = join(f.directory, 'selected.qsu');
  await fs.mkdir(accepted);
  await until(() => f.failures.length > 1, 'selection persistence failure');
  assert.equal(f.launches.length, 1);
  await fs.rmdir(accepted);
  await f.confirmed(4);
  assert.deepEqual(f.launches.map(x => x.version), [1,4]);
});

test('inactive hosts can hydrate but cannot mutate, send, cancel or access provider secrets', () => {
  const store = new Store(':memory:');
  try {
    const ctx = {
      store, service: { provider: { url: 'https://example.org/chat', model: 'test', key: 'hidden' } },
      progress: () => ({}), canWrite: () => false,
    };
    const result = query(ctx, { op: 'view' });
    assert.equal(result.thread.id, 1);
    assert.ok(!JSON.stringify(result).includes('hidden'));
    for (const op of ['create','send','save','stop','detach','theme','select']) {
      assert.throws(() => query(ctx, { op, id: 1 }), /接管/);
    }
    ctx.canWrite = () => true;
    query(ctx, { op: 'create' });
    assert.throws(() => query(ctx, { op: 'save', id: 1 }), /切换/);
  } finally { store.close(); }
});
