'use strict';

// Exercise the extracted policy with real quietshift/desktop/1 child processes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { generateKeyPairSync } = require('node:crypto');
const https = require('node:https');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { once } = require('node:events');
const wire = require('../../node/wire.cjs');
const { openUpdater } = require('../../node/index.cjs');
const { openDesktop } = require('../../desktop/sdk');
const channelAPI = require('../core/channel.cjs');

async function until(fn) {
  for (let i = 0; i < 500; i++) {
    if (fn()) return;
    await sleep(20);
  }
  assert.fail('Timed out waiting for ' + fn);
}

async function lab(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'qs-channel-'));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const settings = { id: 'test.channel', publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    source: join(dir, 'feed.qsu'), intervalMs: 0, quietMs: 0, cacheDir: join(dir, 'cache') };
  const worker = await fs.readFile(join(__dirname, '../../desktop/tests/worker.cjs'), 'utf8');
  const image = (version, fault) => Buffer.from('module.config=' + JSON.stringify({ version, fault }) + ';\n' + worker);
  const bundle = (n, fault) => wire.encode(settings.id, n, image(n, fault), privateKey);
  const baseFile = join(dir, 'base.cjs');
  await fs.writeFile(baseFile, image(1));
  const events = [], errors = [], started = [];
  const hooks = { onRelease: e => events.push(e), onError: e => errors.push(e) };
  const channels = [];
  t.after(async () => {
    for (const c of channels) await c.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  async function open(options, api = wire) {
    const c = await channelAPI(api)({ ...settings, ...hooks, ...options }, target =>
      openDesktop({ ...target, openUpdater, baseFile, extension: '.cjs', idlePollMs: 20, observeMs: 100,
        launch: ({ file, version }) => {
          started.push(version);
          return spawn(process.execPath, [file], { stdio: ['pipe', 'pipe', 'inherit'] });
        } }));
    channels.push(c);
    return c;
  }
  const push = async (c, n, fault) => {
    await wire.commit(settings.source, bundle(n, fault));
    return c.check();
  };
  return { dir, open, settings, events, errors, started, push, bundle };
}

test('ten valid releases collapse to one, forged higher and replay are inert', async t => {
  const { open, settings, events, started, push, bundle } = await lab(t);
  const c = await open({ quietMs: 300 });
  for (let i = 2; i <= 11; i++) assert.equal(await push(c, i), i);
  const forged = bundle(19);
  forged[0] ^= 1;
  await wire.commit(settings.source, forged);
  await assert.rejects(c.check(), /signature/);
  assert.equal(await push(c, 5), null);
  await until(() => events.some(e => e.type === 'activated' && e.version === 11));
  assert.deepEqual(started, [1, 11]);
  assert.equal(events.filter(e => e.type === 'queued').length, 10);
  assert.equal(c.status().highestVersion, 11);
  assert.equal(c.target.status().updater.confirmedVersion, 11);
});

test('supersede a busy hidden host and resume persisted winner without a feed', async t => {
  const { open, settings, events, started, push } = await lab(t);
  const c = await open();
  await c.target.job({ op: 'busy', value: true });
  await push(c, 2);
  await until(() => c.target.status().phase === 'waiting');
  await push(c, 3);
  await until(() => events.some(e => e.type === 'superseded' && e.by === 3));
  await until(() => c.target.status().phase === 'waiting');
  assert.equal(c.target.status().version, 1);
  await push(c, 4);
  await c.close();
  await fs.rm(settings.source);
  const next = await open();
  await until(() => next.target.status().updater.confirmedVersion === 4);
  assert(events.some(e => e.offline && e.version === 4));
  assert.deepEqual(started.slice(-2), [1, 4]);
  assert.equal(await next.check(), null);
});

test('bad host quarantined across restarts and a working higher release repairs it', async t => {
  const { open, events, errors, started, push } = await lab(t);
  const c = await open();
  await push(c, 2, 'unhealthy');
  await until(() => events.some(e => e.type === 'quarantined' && e.version === 2));
  assert.match(errors[0].message, /health/);
  assert.equal(c.target.status().version, 1);
  await c.close();
  const next = await open();
  assert.equal(await push(next, 2), null);
  await push(next, 3);
  await until(() => next.target.status().updater.confirmedVersion === 3);
  assert.deepEqual(started, [1, 2, 1, 3]);
});

test('a locked queue, a failed write and competing scans cannot erase the offline winner', async t => {
  const { open, settings, events, errors, push } = await lab(t);
  const c = await open({ quietMs: 10000 });
  await push(c, 8);
  await c.close();
  let locked = true, refuse = true;
  const api = { ...wire,
    async readLocal(file) {
      if (locked) throw Object.assign(Error('locked'), { code: 'EBUSY' });
      return wire.readLocal(file);
    },
    async commit(file, data) {
      if (refuse && file.endsWith('queued.qsu')) throw Error('full');
      return wire.commit(file, data);
    },
  };
  const next = await open({ quietMs: 100 }, api);
  await assert.rejects(push(next, 6), /locked/);
  assert.equal(errors[0].code, 'EBUSY');
  locked = false;
  assert.equal(await next.check(), null);
  await assert.rejects(push(next, 9), /full/);
  assert.equal(next.status().queuedVersion, 8);
  await until(() => next.target.status().updater.confirmedVersion === 8);
  refuse = false;
  const scan = next.check();
  assert.equal(scan, next.check());
  assert.equal(await scan, 9);
  await until(() => events.some(e => e.type === 'activated' && e.version === 9));
  await next.close();
  await assert.rejects(next.check(), /closed/);
  assert(!settings.source.includes('queued.qsu'));
});

test('a pre-trial staging failure retries locally without requiring a new download', async t => {
  const { open, settings, errors, push, started } = await lab(t);
  let once = true;
  const c = await open({}, { ...wire, async commit(file, data) {
    if (file.endsWith('selected.qsu') && once) { once = false; throw Error('locked'); }
    return wire.commit(file, data);
  } });
  await push(c, 5);
  await until(() => errors.length > 0);
  await fs.rm(settings.source);
  await until(() => c.target.status().updater.confirmedVersion === 5);
  assert.deepEqual(started, [1, 5]);
});

test('one authenticated HTTPS retry after a mid-body disconnect, then 304', async t => {
  const { dir, bundle, open, errors, started } = await lab(t);
  // The subprocess reads the trust root at startup. No global TLS exception.
  const code = 'import sys; from pathlib import Path; from customer import certificate; certificate(Path(sys.argv[1]))';
  execFileSync(process.env.PYTHON || 'python', ['-B', '-c', code, dir],
    { cwd: __dirname });
  const cert = await fs.readFile(join(dir, 'loopback.pem'));
  const key = await fs.readFile(join(dir, 'tls-key.pem'));
  const bytes = bundle(7);
  const seen = [];
  const server = https.createServer({ cert, key }, (req, res) => {
    assert.equal(req.url, '/app.qsu');
    seen.push(req.headers['if-none-match']);
    if (seen.length === 3) { res.writeHead(304).end(); return; }
    res.writeHead(200, { 'Content-Length': bytes.length, ETag: '"seven"' });
    if (seen.length > 1) res.end(bytes);
    else {
      res.write(bytes.subarray(0, 170));
      setTimeout(() => res.destroy(), 25);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const source = 'https://127.0.0.1:' + server.address().port + '/app.qsu';
  const { fork } = require('node:child_process');
  const child = fork(join(__dirname, 'fetch.cjs'), [source], {
    env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '1', NODE_EXTRA_CA_CERTS: join(dir, 'loopback.pem') },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  t.after(() => { if (child.connected) child.disconnect(); });
  let counter = 0;
  child.on('message', () => counter++);
  const c = await open({ source, intervalMs: 1200 }, { ...wire,
    readSource: (url, tag, timeout) => new Promise((resolve, reject) => {
      child.once('message', reply => {
        if (reply.error) reject(Error(reply.error));
        else resolve(reply.raw ? { raw: Buffer.from(reply.raw, 'base64'), etag: reply.etag } : null);
      });
      child.send({ tag, timeout });
    }),
  });
  await until(() => errors.length === 1);
  assert.equal(c.target.status().version, 1);
  assert.equal(c.status().highestVersion, 1);
  await until(() => c.target.status().updater.confirmedVersion === 7);
  assert.equal(await c.check(), null);
  assert.equal(counter, 3);
  assert.deepEqual(seen, [undefined, undefined, '"seven"']);
  assert.deepEqual(started, [1, 7]);
  assert.equal(c.status().failures, 0);
});

test('a release arriving during observation waits for confirmation, then applies', async t => {
  const { open, events, started, push, errors } = await lab(t);
  const c = await open();
  await push(c, 2);
  await until(() => c.target.status().phase === 'observing');
  assert.equal(await push(c, 3), 3);
  await until(() => c.target.status().updater.confirmedVersion === 3);
  assert.deepEqual(events.filter(e => e.type === 'activated').map(e => e.version), [2, 3]);
  assert.deepEqual(started, [1, 2, 3]);
  assert.deepEqual(errors, []);
});

test('reject a feed that would overwrite internal queue files before opening the target', async t => {
  const { open, settings, started } = await lab(t);
  for (const name of ['queued.qsu','selected.qsu','current.qsu','trial.qsu','next.qsu']) {
    await assert.rejects(open({ source: join(settings.cacheDir, name) }), /separate feed/);
  }
  assert.deepEqual(started, []);
});
