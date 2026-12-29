'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const https = require('node:https');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { generateKeyPairSync } = require('node:crypto');
const wire = require('../../node/wire.cjs');
const openChannel = require('../core/channel.cjs')(wire);
const { packApp, unpack } = require('../electron/image.cjs');
const { createTransfer, cachePath } = require('../electron/transfer.cjs');
const { digest } = require('../electron/blocks.cjs');

function lab(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qs-transfer-'));
  const file = name => path.join(root, name);
  const cache = file('cache'), baseFile = file('base.qsapp'), feed = file('latest.qsu');
  const dir = cachePath(cache), base = baseFile + '.blocks', from = file('blocks');
  fs.mkdirSync(cache);
  for (const [name, data] of Object.entries({ 'index.html': '<body></body>', 'main.cjs': '0', 'hooks.js': '1' })) {
    fs.writeFileSync(file(name), data);
  }
  const id = 'transfer.test';
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const asset = value => Buffer.alloc(192000, value);
  function build(version, data, special = {}) {
    fs.writeFileSync(file('data.bin'), data);
    const body = packApp({ version, root, main: 'main.cjs', files: ['data.bin','index.html','main.cjs'],
      hooks: 'hooks.js', transfer: 'blocks', blockDir: version === 1 ? base : from, ...special });
    if (version === 1) fs.writeFileSync(baseFile, body);
    return wire.encode(id, version, body, keys.privateKey);
  }
  build(1, asset(1));
  const channels = [], progress = [], events = [], errors = [];
  const report = err => errors.push(err);
  const open = async (source = feed, overrides = {}) => {
    const controlled = { status: () => ({ updater: { highestVersion: 1 } }),
      check() { throw Error('Unexpected activation'); }, close() {} };
    const channel = await openChannel({ id, publicKey, cacheDir: cache, source, quietMs: 60000, intervalMs: 0,
      timeoutMs: 4000, onError: report, onRelease: e => events.push(e),
      stageRelease: createTransfer({ baseFile, report, onProgress: item => progress.push(item) }), ...overrides },
    async () => controlled);
    channels.push(channel);
    return channel;
  };
  t.after(async () => {
    for (const c of channels) await c.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const q = name => path.join(cache, name + '.qsu');
  const cached = value => path.join(dir, digest(asset(value)) + '.qsb');
  return { build, q, file, cache, cached, feed, from, asset, open, errors, progress, events, dir, base, keys, id };
}

async function tls(t, lab) {
  const pem = process.env.NODE_EXTRA_CA_CERTS;
  assert.ok(pem, 'Use python -B integration/tests/transfer.py');
  const opts = { cert: fs.readFileSync(pem), key: fs.readFileSync(path.join(path.dirname(pem), 'tls-key.pem')) };
  const info = { mode: 'ok', seen: [], tags: [], live: lab.build(2, lab.asset(2)), receipts: [], manifests: 0 };
  const server = https.createServer(opts, (req, res) => {
    if (req.url.startsWith('/updates/latest.qsu?')) {
      const { 'if-none-match': validator } = req.headers;
      info.tags.push(validator ?? null);
      info.manifests++;
      const tag = '"' + digest(info.live) + '"';
      if (req.headers['if-none-match'] === tag) return res.writeHead(304).end();
      return res.writeHead(200, { ETag: tag }).end(info.live);
    }
    const match = /^\/updates\/blocks\/([a-f0-9]{64})\.qsb$/.exec(req.url);
    if (!match) return res.writeHead(404).end();
    const hash = match[1];
    const b = fs.readFileSync(path.join(lab.from, hash + '.qsb'));
    const range = req.headers.range;
    info.seen.push([hash, range || null, req.headers['if-range'] || null]);
    if (info.mode === 'hang') return;
    if (info.mode === 'switch') {
      info.live = info.next;
      info.mode = 'ok';
    }
    if (info.mode === 'cut') {
      res.writeHead(200, { 'Content-Length': b.length });
      res.write(b.subarray(0, 32769));
      info.receipts.push(32769);
      setTimeout(() => res.destroy(), 100);
      return;
    }
    if (info.mode === 'redirect') return res.writeHead(302, { Location: '/bad' }).end();
    if (info.mode === 'encoded') return res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(b);
    if (info.mode === 'poison') return res.end(Buffer.alloc(b.length, 0));
    if (info.mode === 'extra') return res.end(Buffer.concat([b, Buffer.from('x')]));
    if (info.mode === 'invalid') return res.writeHead(206, { 'Content-Range': 'bytes 2-5/6' }).end(b);
    if (info.mode === 'deny' && range) return res.writeHead(416).end();
    if (!range || info.mode === 'whole') {
      info.receipts.push(b.length);
      return res.end(b);
    }
    const start = Number(range.slice(6, -1));
    info.receipts.push(b.length - start);
    res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + (b.length - 1) + '/' + b.length,
      'Content-Length': b.length - start }).end(b.subarray(start));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  info.url = 'https://127.0.0.1:' + server.address().port + '/updates/latest.qsu?only=manifest';
  return info;
}

test('a real TLS disconnect resumes the exact suffix across reopen and persists a verified offline queue', async t => {
  const l = lab(t), s = await tls(t, l);
  const c = await l.open(s.url);
  s.mode = 'cut';
  await assert.rejects(c.check());
  const part = l.cached(2) + '.part';
  assert.equal(fs.statSync(part).size, 32769);
  assert.equal(c.status().highestVersion, 1);
  assert(!fs.existsSync(l.q('queued')) && !fs.existsSync(l.q('trial')));
  assert(fs.readFileSync(l.q('download')).equals(s.live));
  await c.close();
  const next = await l.open(s.url);
  s.mode = 'invalid';
  await assert.rejects(next.check(), /HTTP 206/);
  assert.equal(fs.statSync(part).size, 32769);
  s.mode = 'ok';
  assert.equal(await next.check(), 2);
  const hash = digest(l.asset(2));
  assert.deepEqual(s.seen.at(-1), [hash, 'bytes=32769-', '"' + hash + '"']);
  assert.deepEqual(s.receipts, [32769, 192000 - 32769]);
  assert.deepEqual(s.tags, [null, ...Array(3).fill('"' + digest(s.live) + '"')]);
  assert.equal(l.progress.at(-1).resumedBytes, 32769);
  assert.equal(l.progress.at(-1).verifiedBytes, l.progress.at(-1).totalBytes);
  assert.equal(await next.check(), null);
  assert(!fs.existsSync(part) && !fs.existsSync(l.q('download')));
  await next.close();
  const offline = await l.open();
  assert.equal(offline.status().queuedVersion, 2);
  assert(l.events.at(-1).offline);
  const image = l.file('ready.qsapp');
  fs.writeFileSync(image, wire.decode(fs.readFileSync(l.q('queued')), l.id, [l.keys.publicKey]).body);
  unpack(image, path.dirname(image), 2, [l.dir, l.base]);
  assert(fs.readFileSync(l.file('app/data.bin')).equals(l.asset(2)));
});

test('resume validators bind to URL and signed bytes, and a 304 still stages unfinished work', async t => {
  const l = lab(t), s = await tls(t, l);
  const meta = path.join(l.cache, 'release.etag');
  const other = s.url + '&mirror=2';
  async function stop(url, expected) {
    const c = await l.open(url);
    s.mode = 'poison';
    await assert.rejects(c.check(), /digest/);
    assert.equal(s.tags.at(-1), expected);
    assert.equal(c.status().highestVersion, 1);
    await c.close();
  }
  await stop(s.url, null);
  const tag = '"' + digest(s.live) + '"';
  assert(!fs.readFileSync(meta, 'utf8').includes('only=manifest'));
  await stop(s.url, tag);
  await stop(other, null);
  fs.writeFileSync(meta, 'bad');
  await stop(other, null);
  const backup = fs.readFileSync(meta);
  s.live = l.build(4, l.asset(4));
  fs.writeFileSync(l.q('download'), s.live);
  await stop(other, null);
  fs.writeFileSync(meta, backup);
  const broken = Buffer.from(s.live);
  broken[3] ^= 1;
  fs.writeFileSync(l.q('download'), broken);
  await stop(other, null);
  assert(l.errors.some(e => /signature/.test(e.message)));
  s.live = l.build(6, l.asset(6));
  s.mode = 'ok';
  const next = await l.open(other);
  assert.equal(await next.check(), 6);
  assert.equal(s.tags.at(-2), '"' + digest(l.build(4, l.asset(4))) + '"');
  assert.equal(s.tags.at(-1), '"' + digest(s.live) + '"');
  await next.close();
  const cached = await l.open(other);
  assert.equal(cached.status().queuedVersion, 6);
  assert.equal(await cached.check(), null);
  assert.equal(s.tags.at(-1), '"' + digest(s.live) + '"');
});

test('unwritable validator metadata never blocks signed transfer', async t => {
  const l = lab(t), s = await tls(t, l);
  fs.mkdirSync(path.join(l.cache, 'release.etag'));
  const c = await l.open(s.url);
  assert.equal(await c.check(), 2);
  assert(l.errors.length >= 1);
  assert(fs.readFileSync(l.q('queued')).equals(s.live));
});

for (const mode of ['whole', 'deny']) test('Range fallback to a complete 200, mode ' + mode, async t => {
  const l = lab(t), s = await tls(t, l);
  fs.mkdirSync(l.dir);
  fs.writeFileSync(l.cached(2) + '.part', 'old invalid prefix');
  s.mode = mode;
  const c = await l.open(s.url);
  assert.equal(await c.check(), 2);
  assert.equal(s.seen[0][1], 'bytes=18-');
  assert.equal(s.seen.length, mode === 'deny' ? 2 : 1);
  assert.equal(l.progress.at(-1).requests, s.seen.length);
  assert.deepEqual(s.receipts, [192000]);
  assert.equal(l.progress.at(-1).resumedBytes, 0);
  assert(fs.readFileSync(l.cached(2)).equals(l.asset(2)));
});

test('wrong signatures never fetch blocks, bad HTTPS responses cannot replace a good queue', async t => {
  const l = lab(t), s = await tls(t, l);
  const c = await l.open(s.url);
  s.live[0] ^= 1;
  await assert.rejects(c.check(), /signature/);
  assert.equal(s.seen.length, 0);
  s.live[0] ^= 1;
  assert.equal(await c.check(), 2);
  const old = s.live;
  s.live = l.build(4, l.asset(4));
  for (const mode of ['extra', 'redirect', 'encoded', 'invalid', 'poison']) {
    s.mode = mode;
    await assert.rejects(c.check());
    assert.equal(c.status().queuedVersion, 2);
    assert(fs.readFileSync(l.q('queued')).equals(old));
    assert(!fs.existsSync(l.cached(4)));
  }
  await c.close();
  const d = await l.open(s.url);
  s.mode = 'ok';
  s.live = l.build(3, l.asset(3));
  assert.equal(await d.check(), null);
  s.live = l.build(4, l.asset(3));
  await assert.rejects(d.check(), /reserved/);
  s.live = l.build(4, l.asset(4));
  assert.equal(await d.check(), 4);
  assert.equal(l.progress.at(-1).phase, 'verified');
});

test('superseded during a request, only the newest authenticated manifest can queue', async t => {
  const l = lab(t), s = await tls(t, l);
  s.next = l.build(5, l.asset(2));
  s.mode = 'switch';
  const c = await l.open(s.url);
  const pending = c.check();
  assert.equal(c.check(), pending);
  assert.equal(await pending, 5);
  assert.deepEqual(s.receipts, [192000]);
  assert.deepEqual(l.events.map(e => [e.type, e.version]), [['superseded',2], ['queued',5]]);
  assert.equal(l.progress.at(-1).downloadedBytes, 0);
  assert(fs.readFileSync(l.q('queued')).equals(s.next));
});

test('timeout, then closing aborts an active block and leaves only a durable intent', async t => {
  const l = lab(t), s = await tls(t, l);
  s.mode = 'hang';
  const c = await l.open(s.url, { timeoutMs: 500 });
  await assert.rejects(c.check(), /timed out/);
  const scan = c.check();
  const rejection = assert.rejects(scan);
  while (s.seen.length < 2) await sleep(10);
  await c.close();
  await rejection;
  assert(fs.existsSync(l.q('download')) && !fs.existsSync(l.q('queued')));
});

test('bad cached bytes and a damaged partial never become executable, retry repairs them', async t => {
  const l = lab(t), s = await tls(t, l);
  fs.mkdirSync(l.dir);
  fs.writeFileSync(l.cached(2), 'broken');
  fs.writeFileSync(l.cached(2) + '.part', 'bad prefix');
  const c = await l.open(s.url);
  await assert.rejects(c.check(), /digest/);
  assert(!fs.existsSync(l.cached(2) + '.part'));
  assert.equal(await c.check(), 2);
  await c.close();
  fs.writeFileSync(l.cached(2), 'corrupt');
  const next = await l.open(s.url);
  assert.equal(next.status().queuedVersion, null);
  assert.match(l.errors.at(-1).message, /Incomplete/);
  assert.equal(await next.check(), 2);
  assert(fs.readFileSync(l.cached(2)).equals(l.asset(2)));
});

test('local delivery repairs from disk, collects only superseded blocks and rejects linked partials', async t => {
  const l = lab(t);
  const c = await l.open();
  const send = n => { fs.writeFileSync(l.feed, l.build(n, l.asset(n))); return c.check(); };
  const spare = l.file('untouched');
  fs.writeFileSync(spare, 'keep');
  fs.mkdirSync(l.dir);
  fs.linkSync(spare, l.cached(2) + '.part');
  await assert.rejects(send(2), /Unsafe/);
  assert.equal(fs.readFileSync(spare, 'utf8'), 'keep');
  fs.unlinkSync(l.cached(2) + '.part');
  assert.equal(await send(2), 2);
  const owned = path.join(l.dir, 'notes');
  fs.writeFileSync(owned, 'keep');
  assert.equal(await send(3), 3);
  assert(fs.existsSync(l.cached(2)));
  assert.equal(await send(4), 4);
  assert(!fs.existsSync(l.cached(2)));
  for (const f of [owned, l.cached(3), l.cached(4)]) assert(fs.existsSync(f));
  assert.equal(l.progress.at(-1).localBytes, 192000);
  assert.equal(l.progress.at(-1).requests, 0);
});

test('the automatic channel retries a dropped TLS stream without a manual check', async t => {
  const l = lab(t), s = await tls(t, l);
  s.mode = 'cut';
  const c = await l.open(s.url, { intervalMs: 30000, onError(error) {
    l.errors.push(error);
    s.mode = 'ok';
  } });
  const end = performance.now() + 8000;
  while (c.status().queuedVersion !== 2 && performance.now() < end) await sleep(15);
  assert.equal(c.status().queuedVersion, 2);
  assert.equal(l.errors.length, 1);
  assert.equal(c.status().failures, 0);
  assert.deepEqual(s.receipts, [32769, 192000 - 32769]);
  assert.deepEqual(s.seen.map(item => item[1]), [null, 'bytes=32769-']);
  assert.deepEqual(l.events.map(e => [e.type, e.version]), [['queued', 2]]);
  await c.close();
});

test('exit after the last write before rename promotes only an intact part on restart', async t => {
  const l = lab(t), s = await tls(t, l);
  const file = l.cached(2);
  fs.mkdirSync(l.dir);
  fs.writeFileSync(file + '.part', l.asset(2));
  fs.writeFileSync(l.q('download'), s.live);
  const c = await l.open(s.url);
  assert.equal(await c.check(), 2);
  assert.equal(s.seen.length, 0);
  assert.ok(fs.readFileSync(file).equals(l.asset(2)));
  assert(!fs.existsSync(file + '.part'));
  await c.close();
  s.live = l.build(3, l.asset(3));
  const bad = l.cached(3);
  fs.writeFileSync(bad + '.part', l.asset(9));
  fs.writeFileSync(l.q('download'), s.live);
  const d = await l.open(s.url);
  assert.equal(await d.check(), 3);
  assert.deepEqual(s.seen, [[digest(l.asset(3)), null, null]]);
  assert.ok(fs.readFileSync(bad).equals(l.asset(3)));
  assert(!fs.existsSync(bad + '.part'));
});

test('a conflicting signed release at the final probe cannot invalidate the prior good queue', async t => {
  const l = lab(t), s = await tls(t, l);
  const c = await l.open(s.url);
  const prior = s.live;
  assert.equal(await c.check(), 2);
  const newer = l.build(4, l.asset(4));
  s.live = newer;
  s.mode = 'switch';
  s.next = l.build(4, l.asset(7));
  await assert.rejects(c.check(), /conflicting/);
  assert.equal(c.status().queuedVersion, 2);
  assert.ok(fs.readFileSync(l.q('queued')).equals(prior));
  assert.ok(fs.readFileSync(l.q('download')).equals(newer));
  assert(!fs.existsSync(l.q('trial')));
  await c.close();
  const d = await l.open(s.url);
  await assert.rejects(d.check(), /reserved/);
  s.live = newer;
  assert.equal(await d.check(), 4);
  assert.equal(s.seen.length, 2);
  assert.equal(l.progress.at(-1).downloadedBytes, 0);
});
