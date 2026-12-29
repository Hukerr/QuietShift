'use strict';

// Project-local release state. Only verified, signed bytes may enter a feed.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } = require('node:crypto');
const { claim } = require('quietshift/engine/owner.cjs');
const wire = require('quietshift/engine/wire.cjs');
const blocks = require('./blocks.cjs');
const { packApp, parseImage, reissue } = require('./image.cjs');

const sha = raw => createHash('sha256').update(raw).digest('hex');
const assert = (ok, message) => { if (!ok) throw Error(message); };
const number = text => {
  assert(/^[1-9][0-9]*$/.test(text), 'Expected a positive release number');
  wire.validateVersion(Number(text));
  return Number(text);
};
function contains(parent, file) {
  const rel = path.relative(parent, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
async function inspect(file) {
  try {
    const stat = await fs.lstat(file);
    assert(!stat.isSymbolicLink(), 'Refusing linked release path: ' + file);
    return stat;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
async function directory(dir, create = false) {
  const existing = await inspect(dir);
  if (existing) {
    assert(existing.isDirectory() && path.relative(dir, await fs.realpath(dir)) === '',
      'Use a real directory without links: ' + dir);
    return true;
  }
  if (!create) return false;
  assert(path.dirname(dir) !== dir, 'Directory root does not exist');
  await directory(path.dirname(dir), true);
  try { await fs.mkdir(dir, { mode: 0o700 }); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  assert(await directory(dir), 'Cannot create directory');
  return true;
}
async function optional(file, limit) {
  const stat = await inspect(file);
  if (!stat) return null;
  assert(stat.isFile() && stat.nlink === 1, 'Expected an unlinked regular file: ' + file);
  return wire.readLocal(file, limit);
}
async function required(file, message, limit) {
  const raw = await optional(file, limit);
  assert(raw, message);
  return raw;
}
async function locked(folder, action) {
  const unlock = await claim(folder);
  try { return await action(); } finally { await unlock(); }
}
async function immutable(file, raw) {
  const previous = await optional(file);
  if (previous) {
    assert(previous.equals(raw), 'Existing release differs: ' + path.basename(file));
    return false;
  }
  // Caller owns the directory lock. Crash before rename leaves no partial record.
  await wire.commit(file, raw);
  return true;
}
function feedPath(c, destination) {
  assert(typeof destination === 'string' && destination.trim() && wire.sourceKind(destination) === 'file',
    'Expected a local release directory');
  const dir = path.resolve(c.root, destination);
  assert(dir !== path.parse(dir).root && !contains(dir, c.root) &&
    (!contains(c.root, dir) || dir === c.defaultFeed),
    'Use quietshift/feed or a dedicated directory outside the project');
  return dir;
}
async function project(root) {
  root = await fs.realpath(root);
  const local = path.join(root, 'quietshift');
  assert(await directory(local), 'Run quietshift init first');
  const config = JSON.parse(await required(path.join(local, 'config.json'), 'Missing config.json', 256 * 1024));
  const { runtime, image, release } = config;
  const id = runtime.appId, base = runtime.version;
  wire.validateId(id);
  wire.validateVersion(base);
  const state = path.join(local, '.release');
  const c = { root, id, base, image, local, state,
    baseFile: path.join(local, 'base.qsapp'), pub: path.join(local, 'release.pem'),
    signed: path.join(state, 'signed'), draft: path.join(state, 'build.json'),
    imageFile: path.join(state, 'build.qsapp'), defaultFeed: path.join(local, 'feed') };
  c.feed = feedPath(c, release?.directory ?? c.defaultFeed);
  c.seed = c.baseFile + '.blocks';
  c.store = path.join(state, 'blocks');
  c.url = runtime.updateUrl;
  if (wire.sourceKind(c.url) === 'file') {
    assert(path.relative(path.resolve(root, c.url), path.join(c.feed, 'latest.qsu')) === '',
      'Set runtime.updateUrl to the latest.qsu in release.directory or an HTTPS URL');
  }
  return c;
}
function verified(c, raw, expected) {
  assert(c.keys, 'Missing release.pem for existing signed packages');
  const bundle = wire.decode(raw, c.id, c.keys);
  if (expected !== undefined) assert(bundle.version === expected, 'Wrong archived release number');
  const bytes = bundle.body;
  parseImage(bytes, bundle.version);
  return { version: bundle.version, raw, bytes, sha256: sha(raw) };
}
const archived = (dir, version) => path.join(dir, version + '.qsu');
async function serials(dir) {
  if (!await directory(dir)) return [];
  const result = [];
  for (const file of await fs.readdir(dir)) {
    if (/^\.[0-9a-f-]{36}\.tmp$/.test(file)) continue;
    assert(/^[1-9][0-9]*\.qsu$/.test(file), 'Unexpected archive entry: ' + file);
    result.push(number(file.slice(0, -4)));
  }
  return result.sort((a, b) => a - b);
}
async function readArchive(c, dir, n) {
  const raw = await required(archived(dir, n), 'Missing signed release ' + n);
  return verified(c, raw, n);
}
async function feedState(c, dir) {
  const versions = path.join(dir, 'versions');
  const exists = await directory(dir);
  const list = exists ? await serials(versions) : [];
  const raw = exists && await optional(path.join(dir, 'latest.qsu'));
  const live = raw ? verified(c, raw) : null;
  if (live && list.includes(live.version)) {
    const record = await readArchive(c, versions, live.version);
    assert(live.raw.equals(record.raw), 'Live release conflicts with its archive');
  }
  const last = list.at(-1);
  if (last && last !== live?.version) await readArchive(c, versions, last);
  return { dir, versions, list, live, high: Math.max(last ?? 0, live?.version ?? 0) };
}
async function load(c) {
  const pub = await optional(c.pub, 8192);
  if (pub) c.keys = wire.publicKeys(pub);
  const signed = await serials(c.signed);
  const last = signed.at(-1);
  if (last) await readArchive(c, c.signed, last);
  const feed = await feedState(c, c.feed);
  const high = Math.max(c.base, last ?? 0, feed.high);
  return { signed, feed, high };
}

async function signer(c, current) {
  const configured = process.env.QUIETSHIFT_SIGNING_KEY;
  const file = configured === undefined
    ? path.join(os.homedir(), '.quietshift', 'signing', sha(JSON.stringify([c.root, c.id])) + '.pem')
    : path.resolve(c.root, configured);
  assert(!contains(c.root, file) && !contains(c.feed, file), 'Keep the signing key outside the project and feed');
  let secret;
  if (await directory(path.dirname(file))) secret = await optional(file, 8192);
  if (!secret) {
    assert(configured === undefined && !c.keys && !current.signed.length && !current.feed.high,
      'Missing signing key. Restore it or set QUIETSHIFT_SIGNING_KEY to the external private key file.');
    await directory(path.dirname(file), true);
    secret = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    await fs.writeFile(file, secret, { flag: 'wx', mode: 0o600 });
    console.error('Created a local development key. Back it up privately:', file);
  }
  const key = createPrivateKey(secret);
  assert(key.asymmetricKeyType === 'ed25519', 'Expected an Ed25519 signing key');
  const publicKey = createPublicKey(key);
  if (c.keys) assert(c.keys[0].equals(publicKey), 'Signing key does not match release.pem');
  else {
    assert(!current.signed.length && !current.feed.high, 'Restore the original release.pem');
    const pub = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }));
    await immutable(c.pub, pub);
    c.keys = wire.publicKeys(pub);
  }
  return key;
}

function pack(c, version) {
  const base = version === c.base;
  return packApp({ transfer: 'auto', ...c.image, root: c.root, version,
    blockDir: base ? c.seed : c.store, seedDir: base ? undefined : c.seed });
}
function resources(c, bytes, version, output) {
  return blocks.copy(parseImage(bytes, version), [c.seed, c.store], output);
}
async function baseline(c, current, create) {
  let bytes = await optional(c.baseFile);
  if (!bytes) {
    assert(create && !current.signed.length && !current.feed.high, 'Restore the original base.qsapp');
    bytes = pack(c, c.base);
    await immutable(c.baseFile, bytes);
  }
  parseImage(bytes, c.base);
  if (current.signed.includes(c.base)) {
    assert((await readArchive(c, c.signed, c.base)).bytes.equals(bytes), 'Changed base.qsapp');
  }
  return bytes;
}
async function draft(c, current) {
  const info = JSON.parse(await required(c.draft, 'Run quietshift build first', 4096));
  const bytes = await required(c.imageFile, 'Missing build.qsapp');
  const base = await baseline(c, current, false);
  assert(info.appId === c.id && info.baseSha256 === sha(base) &&
    info.sha256 === sha(bytes) && info.version > c.base, 'Changed build or application identity. Rebuild first.');
  wire.validateVersion(info.version);
  parseImage(bytes, info.version);
  return { bytes, info, base };
}
async function releaseAt(c, { signed, feed }, version) {
  const local = signed.includes(version) && await readArchive(c, c.signed, version);
  const deployed = feed.list.includes(version) && await readArchive(c, feed.versions, version);
  const live = feed.live?.version === version && feed.live;
  const record = live || deployed || local;
  assert(record, 'Missing signed release ' + version);
  for (const copy of [local, deployed, live]) {
    if (copy) assert(copy.raw.equals(record.raw), 'Conflicting release ' + version);
  }
  return { record, local: !!local, archived: !!deployed, live: !!live };
}
async function restore(c, current, version, from) {
  wire.validateVersion(from);
  assert(from < version, 'Choose an earlier signed release');
  const { record } = await releaseAt(c, current, from);
  // Import any missing historical blocks from the configured archive.
  const image = parseImage(record.bytes, from);
  if (image.format === blocks.FORMAT) {
    blocks.copy(image, [c.seed, c.store, path.join(c.feed, 'blocks')], c.store);
  }
  return reissue(record.bytes, from, version);
}
async function build(c, current, requested, from) {
  const base = await baseline(c, current, true);
  if (requested === '--base') {
    assert(pack(c, c.base).equals(base), 'A different base already exists');
    return { appId: c.id, version: c.base, sha256: sha(base), file: 'quietshift/base.qsapp' };
  }
  const version = requested === undefined ? current.high + 1 : number(requested);
  wire.validateVersion(version);
  assert(version > current.high, 'Release number must exceed ' + current.high);
  const bytes = from === undefined ? pack(c, version) : await restore(c, current, version, from);
  const info = { appId: c.id, version, sha256: sha(bytes), baseSha256: sha(base), restoredFrom: from ?? null };
  await wire.commit(c.imageFile, bytes);
  await wire.commit(c.draft, Buffer.from(JSON.stringify(info) + '\n'));
  return { ...info, file: 'quietshift/.release/build.qsapp' };
}
async function sign(c, current) {
  const { info, bytes, base } = await draft(c, current);
  const { version, restoredFrom } = info;
  assert(version >= current.high, 'A newer release exists. Rebuild first.');
  const expected = restoredFrom === null ? pack(c, version) : await restore(c, current, version, restoredFrom);
  assert(expected.equals(bytes), 'Sources changed after build. Rebuild before signing.');
  resources(c, bytes, version);
  blocks.copy(parseImage(base, c.base), [c.seed]);
  const key = await signer(c, current);
  const raw = wire.encode(c.id, version, bytes, key);
  const result = verified(c, raw, version);
  if (current.feed.live?.version === version) {
    assert(current.feed.live.raw.equals(raw), 'Release number already deployed with other bytes');
  }
  if (current.feed.list.includes(version)) {
    assert((await readArchive(c, current.feed.versions, version)).raw.equals(raw), 'Conflicting archived release');
  }
  await directory(c.signed, true);
  await immutable(archived(c.signed, c.base), wire.encode(c.id, c.base, base, key));
  const changed = await immutable(archived(c.signed, version), raw);
  return { appId: c.id, version, sha256: result.sha256, bytes: raw.length, changed,
    file: 'quietshift/.release/signed/' + version + '.qsu' };
}

async function run(root, command, args) {
  const c = await project(root);
  if (command === 'serve') return serve(c, args);
  await directory(c.state, true);
  const result = await locked(c.state, async () => {
    const current = await load(c);
    if (command === 'build' && args.length <= 1) return build(c, current, args[0]);
    if (command === 'sign' && !args.length) return sign(c, current);
    if (command === 'history' && (!args.length || args.length === 1 && args[0] === '--verify')) {
      return history(c, current, args.length === 1);
    }
    if (command === 'publish' && (!args.length || (args.length === 2 && args[0] === '--dir'))) {
      return publish(c, current, args.length ? feedPath(c, args[1]) : c.feed);
    }
    if (command === 'rollback' && args.length === 1) return build(c, current, undefined, number(args[0]));
    throw Error('Invalid command arguments. See quietshift --help');
  });
  console.log(JSON.stringify(result));
}

// Windows may briefly deny replacing a file being read by another process.
// Hold the feed lock and keep the old name intact. Never fall back to unlink.
async function replaceLive(file, raw) {
  for (let attempt = 0; ; attempt++) {
    try { return await wire.commit(file, raw); }
    catch (error) {
      if (process.platform !== 'win32' || error.syscall !== 'rename' ||
          !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 7) throw error;
      await require('node:timers/promises').setTimeout(10 * 2 ** attempt);
    }
  }
}

async function publish(c, current, dir) {
  const { bytes, info } = await draft(c, current);
  assert(info.version >= current.high, 'A newer release exists. Rebuild first.');
  const { version, raw, sha256, bytes: payload } = await readArchive(c, c.signed, info.version);
  assert(bytes.equals(payload), 'Different signed image. Rebuild and sign first.');
  await directory(dir, true);
  return locked(dir, async () => {
    // An explicit deployment target can be shared by different workspaces.
    // Re-read it under its own lock, regardless of the earlier project scan.
    for (const filename of await fs.readdir(dir)) {
      assert(/^(?:latest\.qsu|versions|blocks|\.quietshift-[1-9][0-9]*-[a-f0-9-]{36}\.lock|\.[0-9a-f-]{36}\.tmp)$/.test(filename),
        'Use a dedicated, empty feed directory. Unexpected entry: ' + filename);
    }
    const feed = await feedState(c, dir);
    assert(version >= feed.high, 'Refusing to downgrade the feed from ' + feed.high);
    if (version === feed.live?.version) {
      assert(raw.equals(feed.live.raw), 'Conflicting live release at the same number');
    }
    // Objects are immutable. Never publish a pointer to an incomplete set.
    const transfer = resources(c, bytes, version, path.join(dir, 'blocks'));
    await directory(feed.versions, true);
    // Preserve an existing v0.3 feed even if it has never had a versions directory.
    if (feed.live && !feed.list.includes(feed.live.version)) {
      await immutable(archived(feed.versions, feed.live.version), feed.live.raw);
    }
    // Crash before the last rename: latest.qsu remains intact. A retry checks
    // the immutable archive byte for byte and resumes at the commit point.
    await immutable(archived(feed.versions, version), raw);
    const file = path.join(dir, 'latest.qsu');
    const changed = feed.live?.version !== version;
    if (changed) await replaceLive(file, raw);
    assert(raw.equals(await wire.readLocal(file)), 'Release readback failed');
    return { appId: c.id, version, previous: feed.live?.version ?? null, changed,
      sha256, bytes: raw.length, file, transfer };
  });
}

async function history(c, { signed, feed, high }, verify) {
  const versions = new Set([...signed, ...feed.list]);
  if (feed.live) versions.add(feed.live.version);
  const releases = [];
  for (const version of [...versions].sort((a, b) => a - b)) {
    const { record, ...flags } = await releaseAt(c, { signed, feed }, version);
    if (verify) {
      const image = parseImage(record.bytes, version);
      if (flags.local) blocks.copy(image, version === c.base ? [c.seed] : [c.seed, c.store]);
      if (flags.live || flags.archived) blocks.copy(image, [path.join(feed.dir, 'blocks')]);
    }
    releases.push({ version, sha256: record.sha256, bytes: record.raw.length, ...flags });
  }
  const pending = await inspect(c.draft) ? (await draft(c, { signed, feed })).info : null;
  return { appId: c.id, base: c.base, live: feed.live?.version ?? null, highest: high,
    next: high < Number.MAX_SAFE_INTEGER ? high + 1 : null, build: pending, releases };
}

async function serveBlock(c, req, res, hash) {
  const folder = path.join(c.feed, 'blocks');
  if (!await directory(folder)) return res.writeHead(404).end();
  const raw = await optional(path.join(folder, hash + '.qsb'), blocks.MAX);
  if (!raw) return res.writeHead(404).end();
  if (!raw.length || blocks.digest(raw) !== hash) throw Error('Damaged block');
  const tag = '"' + hash + '"';
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable, no-transform');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('ETag', tag);
  let start = 0, end = raw.length - 1, status = 200;
  const range = req.headers.range;
  const validator = req.headers['if-range'];
  if (range && (!validator || validator === tag)) {
    const m = /^bytes=([0-9]+)-([0-9]*)$/.exec(range);
    if (!m || Number(m[1]) > end || (m[2] && Number(m[2]) < Number(m[1]))) {
      return res.writeHead(416, { 'Content-Range': 'bytes */' + raw.length }).end();
    }
    start = Number(m[1]);
    if (m[2]) end = Math.min(end, Number(m[2]));
    status = 206;
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + raw.length);
  }
  res.writeHead(status, { 'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1 });
  res.end(req.method === 'HEAD' ? undefined : raw.subarray(start, end + 1));
}

async function serve(c, args) {
  const https = require('node:https');
  const { once } = require('node:events');
  assert((args.length === 4 || args.length === 6 && args[4] === '--port') &&
    args[0] === '--cert' && args[2] === '--key',
    'Usage: quietshift serve --cert SERVER.pem --key SERVER.key [--port PORT]');
  const port = args.length === 4 ? 8443 : Number(args[5]);
  assert(Number.isInteger(port) && port >= 0 && port <= 65535 && (args.length === 4 || String(port) === args[5]),
    'Invalid port');
  const key = path.resolve(c.root, args[3]);
  assert(!contains(c.feed, key) && !contains(c.root, key) && await directory(path.dirname(key)),
    'Keep the TLS key outside the project and feed');
  c.keys = wire.publicKeys(await required(c.pub, 'Run quietshift sign first', 8192));
  const server = https.createServer({
    cert: await required(path.resolve(c.root, args[1]), 'Missing TLS certificate', 1024 * 1024),
    key: await required(key, 'Missing TLS key', 65536),
    minVersion: 'TLSv1.2',
  }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const block = /^\/blocks\/([0-9a-f]{64})\.qsb$/.exec(req.url);
    if (!block && req.url !== '/latest.qsu') return res.writeHead(404).end();
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    try {
      // The HTTP path never becomes a file name. Read one immutable file
      // snapshot so the ETag, content length and body always agree.
      assert(await directory(c.feed), 'Missing feed');
      if (block) return await serveBlock(c, req, res, block[1]);
      const raw = await required(path.join(c.feed, 'latest.qsu'), 'No published release');
      const { version } = wire.decode(raw, c.id, c.keys);
      const tag = '"' + sha(raw) + '"';
      res.setHeader('ETag', tag);
      const match = (req.headers['if-none-match'] ?? '').split(',').some(item =>
        item.trim() === '*' || item.trim().replace(/^W\//, '') === tag);
      const status = match ? 304 : 200;
      if (match) res.writeHead(304).end();
      else res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': raw.length })
        .end(req.method === 'HEAD' ? undefined : raw);
      console.log(JSON.stringify({ method: req.method, status, version }));
    } catch {
      if (!res.headersSent) res.writeHead(503, { 'Retry-After': '1' });
      res.end();
    }
  });
  server.maxConnections = 16;
  server.requestTimeout = 15000;
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log(JSON.stringify({ url: 'https://127.0.0.1:' + server.address().port + '/latest.qsu' }));
}

module.exports = { run };
