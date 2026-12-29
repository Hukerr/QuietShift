'use strict';

// Copied into a fresh npm installation. Count response bodies independently
// of the SDK at a loopback HTTPS gateway in front of the real CLI server.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { spawn, execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { QuietShift, packApp } = require('quietshift-electron');
const cli = require.resolve('quietshift/bin.cjs');
const fixture = require('./fixture.json');
const { image, runtime } = require('./quietshift/config.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const q = file => path.resolve('quietshift', file);
const proof = { fixture, calls: [], runs: [] };
const now = () => Math.round(performance.now());
const since = now();
const log = (...s) => console.log(now() - since, ...s);
const cut = 32769;
let upstream, url, segment, app, interrupted;
const digest = async file => {
  const h = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) h.update(bytes);
  return h.digest('hex');
};
async function wait(fn, ms = 60000) {
  const end = now() + ms;
  do {
    if (await fn()) return;
    await sleep(40);
  } while (now() < end);
  throw Error('Waiting for ' + fn);
}
async function command(...args) {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args], { timeout: 120000 });
  const result = JSON.parse(stdout);
  delete result.file;
  proof.calls.push({ command: args[0], ...result });
  log(args[0], result.version, result.transfer ?? '');
  return result;
}
function scenario(name, mode = '') {
  segment = { name, responses: [], manifests: [], events: [], windows: [], progress: [] };
  proof.runs.push(segment);
  return { data: segment, mode, blocks: 0 };
}
let task;
async function route(req, res) {
  const run = task;
  const record = run.data;
  const headers = {};
  for (const name of ['range', 'if-range', 'if-none-match']) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  const origin = https.get(new URL(req.url, upstream), { headers });
  const [response] = await once(origin, 'response');
  const chunks = [];
  for await (const piece of response) chunks.push(piece);
  const bytes = Buffer.concat(chunks);
  const status = response.statusCode;
  if (req.url === '/latest.qsu') {
    assert([200, 304].includes(status));
    record.manifests.push({ status, bytes: bytes.length, sha256: bytes.length ? hash(bytes) : null });
    res.writeHead(status, response.headers).end(bytes);
    return;
  }
  const key = /^\/blocks\/([a-f0-9]{64})\.qsb$/.exec(req.url)[1];
  const offset = Number(/^bytes=(\d+)-$/.exec(headers.range)?.[1] || 0);
  assert.equal(status, offset ? 206 : 200);
  if (offset) assert.equal(headers['if-range'], '"' + key + '"');
  else assert.equal(hash(bytes), key);
  const row = { key, status, offset, bytes: bytes.length };
  record.responses.push(row);
  run.blocks++;
  res.writeHead(status, response.headers);
  if (run.mode === 'shutdown' && run.blocks >= 8 && bytes.length > cut * 2) {
    row.bytes = cut;
    res.write(bytes.subarray(0, cut));
    // Do not send EOF. Terminate the client while the stream is still open.
    run.partial = row;
    return;
  }
  if (run.mode === 'hold' && run.blocks === 1) {
    run.receiving = true;
    await wait(() => run.release);
  }
  if (run.mode === 'damage') bytes[0] ^= 1;
  res.end(bytes);
}
function checkNative(pid) {
  const [win] = JSON.parse(execFileSync(process.env.PYTHON, ['-B', 'native.py', String(pid)]));
  assert(win?.focused && win.visible && win.pid === pid);
  return { pid, hwnd: win.hwnd, focused: win.focused, rect: win.rect };
}
function opts(cacheDir, cold, address) {
  return { ...runtime, electron: require('electron'), cacheDir: path.resolve(cacheDir),
    baseFile: cold ? path.resolve('small.qsapp') : q('base.qsapp'), publicKey: q('release.pem'),
    updateUrl: address, autoCheck: false, quietMs: 120, observeMs: 480, idleTime: 300, timeoutMs: 60000 };
}
const job = async data => (await app.job(data)).result;
const state = () => app.status();
async function start(cache, cold) {
  app = new QuietShift({
    ...opts(cache, cold, url),
    onRelease(event) { segment.events.push(event); },
    onProgress(event) { if (event.phase !== 'receiving') segment.progress.push(event); },
    onPhase({ phase, pid, version }) { segment.windows.push({ phase, pid, version, ms: now() - since }); },
    onError(err) { console.error(err); (segment.errors ??= []).push(err.message); },
  });
  await app.start();
  log('Opened', cache, state().pid, state().version);
}
async function assetHash(cache, pid) {
  const sessions = fs.readdirSync(cache).filter(n => n.startsWith('.session-'));
  const owned = sessions.find(n => fs.readFileSync(path.join(cache,n,'.quietshift-session'),'utf8').endsWith(' ' + pid));
  assert(owned);
  const file = path.join(cache, owned, 'app', 'library.bin');
  assert.equal(fs.statSync(file).size, fixture.assetBytes);
  return digest(file);
}
async function interrupt() {
  const bytes = packApp({ ...image, transfer: 'inline', files: image.files.filter(f => f !== 'library.bin'), version: 1 });
  fs.writeFileSync('small.qsapp', bytes);
  task = scenario('terminated', 'shutdown');
  interrupted = spawn(process.execPath, [__filename, '--download', url], { stdio: 'inherit' });
  const exited = once(interrupted, 'exit');
  await wait(() => task.partial || interrupted.exitCode !== null);
  assert(task.partial);
  const file = path.join('cold','.qs-blocks-v1', task.partial.key + '.qsb.part');
  await wait(() => fs.statSync(file, { throwIfNoEntry: false })?.size === cut);
  assert(interrupted.kill('SIGKILL'));
  const [code, signal] = await exited;
  assert(code !== 0 || signal);
  segment.killed = interrupted.pid;
  segment.saved = fs.statSync(file).size;
  assert.equal(segment.saved, cut);
  assert(!fs.existsSync('cold/queued.qsu') && !fs.existsSync('cold/trial.qsu'));
  assert.equal(hash(fs.readFileSync('cold/download.qsu')), fixture.published.sha256);
  log('Killed', segment.killed, 'partial', segment.saved);
  const pid = Number(fs.readFileSync('started.txt', 'ascii'));
  await wait(() => {
    try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
  });
}
async function handover(cache, n, feature, onReceiving) {
  const run = segment;
  const before = run.before = checkNative(state().pid);
  const edit = '# 继续工作\n' + '更新期间，窗口依旧可以编辑。🍃\n'.repeat(120);
  await job({ op: 'write', text: edit, start: 5, end: 15, direction: 'backward', scroll: 196, preview: 105 });
  await job({ op: 'busy', value: true });
  const pending = app.check();
  pending.catch(() => {});
  const begin = now();
  if (onReceiving) {
    await Promise.race([wait(() => task.receiving), pending.then(() => assert.fail('Expected blocked transfer'))]);
    const x = await job({ op: 'type', value: '传输中。' });
    assert(x.enabled && x.focus && x.state.draft === edit + '传输中。');
    assert.equal(state().pid, before.pid);
    run.inputDuringDownload = true;
    await onReceiving();
    task.release = true;
  }
  assert.equal(await pending, n);
  run.stageMs = now() - begin;
  await wait(() => state().phase === 'waiting');
  const data = await job({ op: 'type', value: '交接前。' });
  assert(data.focus && data.enabled);
  const expect = (await job({ op: 'select', start: 5, end: 15, direction: 'backward',
    scroll: 196, preview: 105 })).state;
  assert.equal(expect.draft, edit + (onReceiving ? '传输中。' : '') + '交接前。');
  const selection = ({ start, end, direction, scroll, preview }) => ({ start, end, direction, scroll, preview });
  run.selection = selection(expect);
  run.beforeText = hash(expect.draft);
  assert.equal(state().pid, before.pid);
  await job({ op: 'busy', value: false });
  await wait(() => state().updater.confirmedVersion === n && state().phase === 'idle');
  const row = await job({ op: 'read' });
  assert(row.enabled && row.focus && row.sandbox);
  assert.deepEqual(row.state, expect);
  assert.equal(row.feature, feature);
  assert.equal(row.stats, feature === 'lines' ? expect.draft.split('\n').length + ' 行' : Buffer.byteLength(expect.draft) + ' B');
  assert.equal(row.edition, '第 ' + n + ' 版');
  run.afterText = hash(row.state.draft);
  run.restored = selection(row.state);
  run.feature = row.feature;
  run.stats = row.stats;
  run.after = checkNative(state().pid);
  assert.notEqual(run.after.pid, before.pid);
  assert.deepEqual(run.after.rect, before.rect);
  run.asset = await assetHash(cache, run.after.pid);
  assert.equal(run.asset, n === 2 ? fixture.assetOriginal : fixture.assetEdited);
  run.current = hash(fs.readFileSync(path.join(cache, 'current.qsu')));
  assert.equal(run.current, hash(fs.readFileSync(q('feed/latest.qsu'))));
  assert(!run.errors);
  run.blockBytes = run.responses.reduce((s, item) => s + item.bytes, 0);
  run.wireBytes = run.blockBytes + run.manifests.reduce((s, item) => s + item.bytes, 0);
  log('Confirmed', n, run.after.pid, run.name, run.responses.length, 'blocks', run.wireBytes, 'bytes');
}

async function exercise() {
  await interrupt();
  const prior = segment;
  task = scenario('cold-resume');
  await start('cold', true);
  assert.equal(state().version, 1);
  await handover('cold', 2, 'bytes');
  const receipts = [...prior.responses, ...segment.responses];
  const head = segment.responses[0];
  assert(segment.manifests.length && segment.manifests.every(x => x.status === 304 && !x.bytes));
  assert.equal(prior.manifests.reduce((s, m) => s + m.bytes, 0), fixture.published.bytes);
  assert.equal(head.offset, cut);
  assert.equal(head.status, 206);
  assert.equal(head.key, prior.responses.at(-1).key);
  assert.equal(new Set(receipts.map(x => x.key)).size, receipts.length - 1);
  assert.equal(receipts.reduce((s,r) => s + r.bytes, 0), fixture.published.transfer.resourceBytes);
  assert.equal(state().transfer.resumedBytes, cut);
  assert.equal(state().transfer.downloadedBytes, segment.blockBytes);
  await app.close();

  task = scenario('warm-delta', 'hold');
  await start('warm', false);
  assert.equal(state().version, 1);
  assert.equal((await job({ op: 'read' })).feature, 'lines');
  segment.base = await assetHash('warm', state().pid);
  assert.equal(segment.base, fixture.assetOriginal);
  await handover('warm', 2, 'bytes', async () => {});
  assert.equal(segment.blockBytes, fixture.codeBytes);
  assert.equal(segment.wireBytes, fixture.published.bytes + fixture.codeBytes);
  assert.equal(state().transfer.reusedBytes, fixture.published.transfer.resourceBytes - fixture.codeBytes);
  assert.equal(state().transfer.downloadedBytes, fixture.codeBytes);

  assert.equal((await command('publish')).version, 3);
  task = scenario('damaged', 'damage');
  await assert.rejects(app.check(), /digest mismatch/);
  assert.equal(state().version, 2);
  assert.equal(state().transfer.phase, 'interrupted');
  assert.equal(hash(fs.readFileSync('warm/current.qsu')), fixture.published.sha256);
  assert(!fs.existsSync('warm/trial.qsu'));
  assert.equal((await job({ op: 'read' })).feature, 'bytes');
  segment.current = fixture.published.sha256;
  segment.activePid = state().pid;
  log('Rejected corrupted v3. Preparing v4');
  assert.equal((await command('build')).version, 4);
  assert.equal((await command('sign')).version, 4);
  task = scenario('superseded', 'hold');
  await handover('warm', 4, 'lines', async () => {
    assert.equal(state().transfer.version, 3);
    assert.equal((await command('publish')).version, 4);
  });
  assert(segment.events.some(e => e.type === 'superseded' && e.version === 3 && e.by === 4));
  assert.deepEqual(segment.events.filter(e => e.type === 'selected').map(e => e.version), [4]);
  assert.equal(new Set(segment.responses.map(r => r.key)).size, segment.responses.length);
  assert(segment.blockBytes < 4 * 1024 ** 2);
  await app.close();
}
async function main() {
  const server = spawn(process.execPath, [cli,'serve','--cert',path.resolve('../loopback.pem'),
    '--key',path.resolve('../tls-key.pem'),'--port','0'], { stdio: ['ignore','pipe','inherit'] });
  const exited = once(server, 'exit');
  const front = https.createServer({ key: fs.readFileSync('../tls-key.pem'), cert: fs.readFileSync('../loopback.pem') },
    (req, res) => route(req, res).catch(err => { console.error(err); res.destroy(); }));
  try {
    server.stdout.setEncoding('utf8');
    require('node:readline').createInterface({input: server.stdout}).on('line', line => {
      const item = JSON.parse(line);
      if (item.url) upstream = item.url;
    });
    await wait(() => upstream || server.exitCode !== null);
    assert(upstream);
    front.listen(0, '127.0.0.1');
    await once(front, 'listening');
    url = 'https://127.0.0.1:' + front.address().port + '/latest.qsu';
    await exercise();
  } finally {
    front.close();
    front.closeAllConnections();
    server.kill();
    if (interrupted && !interrupted.killed) interrupted.kill();
    await app?.close();
    await exited;
  }
  task = scenario('offline');
  await start('warm', false);
  try {
    assert.equal(state().version, 4);
    assert.equal((await job({ op: 'read' })).feature, 'lines');
    segment.after = checkNative(state().pid);
    segment.asset = await assetHash('warm', state().pid);
    assert.equal(segment.asset, fixture.assetEdited);
  } finally { await app.close(); }
  proof.pem = fs.readFileSync(q('release.pem'), 'ascii');
  proof.bundles = [1,2,3,4].map(n => fs.readFileSync(q(
    (n === 1 ? '.release/signed/' : 'feed/versions/') + n + '.qsu')).toString('base64'));
  fs.writeFileSync('large.json', JSON.stringify(proof) + '\n');
  log('PASS 500 MiB, abrupt exit, Range, 200 KiB delta, integrity, supersession and offline boot');
}
async function victim() {
  const client = new QuietShift(opts('cold', true, process.argv[3]));
  await client.start();
  fs.writeFileSync('started.txt', String(client.status().pid));
  try { await client.check(); throw Error('Expected termination mid-stream'); }
  finally { await client.close(); }
}
(process.argv[2] === '--download' ? victim() : main()).catch(err => { console.error(err); process.exitCode = 1; });
