'use strict';

// The controller owns only the loopback servers and the test harness. All task
// submissions, events, cancellation rights and duplicate attempts use public UI APIs.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { execFileSync, fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { openTasks } = require('quietshift');
const { packApp } = require('quietshift-electron');
const { openLocal } = require('./model.cjs');
const fixture = require('./fixture.json');
const types = ['answer', 'download', 'upload', 'video'];
const sha = raw => createHash('sha256').update(raw).digest('hex');
const start = Date.now();
const stamp = () => Date.now() - start;
const report = { fixture, supervisor: [], sessions: [], samples: [], requests: [], publications: [] };
const sse = [];
let session, model, server;
function cli(...args) {
  return execFileSync(process.execPath, ['node_modules/quietshift/bin.cjs', ...args],
    { encoding: 'utf8', windowsHide: true });
}
function build() {
  cli('keygen', 'test.pem', 'public.pem');
  report.publicKey = fs.readFileSync('public.pem', 'utf8');
  const { files, main } = require('./package.json');
  const base = fs.readFileSync('workload-view.js', 'utf8');
  for (let version = 1; version <= 4; version++) {
    const hooks = 'v' + version + '.js';
    fs.writeFileSync(hooks, base.replace('Number(document.currentScript.dataset.version)', String(version)));
    const image = 'v' + version + '.qsapp';
    fs.writeFileSync(image, packApp({ main, files, hooks, version }));
    if (version > 1) {
      const output = 'v' + version + '.qsu';
      cli('sign', 'test.pem', 'quietshift.workload', String(version), image, output);
      const info = JSON.parse(cli('verify', 'public.pem', 'quietshift.workload', output));
      assert.equal(version, info.version);
      report.publications.push({ ...info, signature: fs.readFileSync(output).subarray(0, 64).toString('base64') });
    }
  }
  fs.unlinkSync('test.pem');
}
function probe(pid) {
  return JSON.parse(execFileSync(process.env.PYTHON, ['-B', 'native.py', String(pid)], { windowsHide: true }));
}
async function serve(req, res) {
  const row = { method: req.method, path: req.url, ms: stamp() };
  report.requests.push(row);
  if (req.url === '/answer' && req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part.toString();
    const input = JSON.parse(body);
    assert.equal(input.stream, true);
    assert.equal(input.messages[0].content, fixture.prompt);
    const incoming = await fetch(model.url, { method: 'POST', body, redirect: 'error',
      headers: { Authorization: 'Bearer ' + model.key, 'Content-Type': 'application/json' } });
    assert.equal(incoming.status, 200);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for await (const chunk of incoming.body) {
      sse.push(Buffer.from(chunk));
      if (!res.write(chunk)) await once(res, 'drain');
    }
    row.finished = stamp();
    res.end();
  } else if (req.url === '/upload' && req.method === 'PUT') {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of req) { bytes += chunk.length; hash.update(chunk); }
    row.bytes = bytes;
    row.sha256 = hash.digest('hex');
    row.key = req.headers['idempotency-key'];
    row.finished = stamp();
    res.end(JSON.stringify({ bytes, sha256: row.sha256 }));
  } else if (req.url === '/download' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Length': fixture.size });
    for await (const chunk of fs.createReadStream('sample.bin', { highWaterMark: 256 * 1024 })) {
      if (!res.write(chunk)) await once(res, 'drain');
      await delay(36);
    }
    row.finished = stamp();
    res.end();
  } else throw Error('Bad HTTP request');
}
async function command(op) {
  const waiting = once(session, 'message', { signal: AbortSignal.timeout(25000) });
  session.send(op);
  const [answer] = await waiting;
  if (answer.error) throw Error(answer.error);
  return answer.result;
}
async function launch() {
  session = fork(path.resolve('workload-session.cjs'), [], { windowsHide: true });
  report.supervisor.push(session.pid);
  return command('open');
}
async function shutdown(failed = false) {
  if (!session || session.exitCode !== null || session.signalCode) return;
  const ended = once(session, 'exit');
  if (failed) session.kill('SIGKILL');
  else {
    await command('close');
    session.disconnect();
  }
  await ended;
}
async function sample(expectDone = false) {
  const { pid, version, result } = await command('sample');
  assert(result.active && result.focus && result.version === version);
  assert.equal(result.text, result.jobs.answer.value);
  for (const job of Object.values(result.jobs)) {
    if (job.error) throw Error(job.error);
    if (expectDone) assert.equal(job.state, 'completed');
  }
  const snap = { ms: stamp(), pid, version, jobs: result.jobs };
  report.samples.push(snap);
  return result;
}
async function phase(info, initial = false) {
  const { version, pid } = info;
  const [window] = probe(pid);
  assert(window?.focused && window?.active && window.visible && !window.minimized);
  const attempt = await command('submit');
  assert.deepEqual(attempt.result, types.map(() => initial));
  let view;
  const deadline = Date.now() + 15000;
  do {
    await delay(100);
    view = await sample();
    if (Date.now() > deadline) throw Error('Missing progress in ' + JSON.stringify(view.jobs));
  } while (!types.every(type => view.jobs[type].seq > 0));
  assert.deepEqual(view.selection.slice(1), [2, 8, 'backward']);
  if (version > 1) assert(view.blocked);
  const previous = report.sessions.at(-1);
  if (previous) {
    assert.notEqual(previous.window.hwnd, window.hwnd);
    assert.notEqual(previous.window.pid, pid);
    assert.deepEqual(previous.window.rect, window.rect);
    assert.deepEqual(previous.selection, view.selection);
    assert.deepEqual(probe(previous.window.pid), []);
  }
  const seq = {};
  for (const type of types) {
    const task = view.jobs[type];
    assert.equal(task.state, 'running');
    if (previous) assert(task.seq > previous.seq[type], 'No progress while changing ' + type);
    seq[type] = task.seq;
  }
  const n = report.sessions.length;
  const committed = version === 1 ? null : sha(fs.readFileSync('cache/current.qsu'));
  if (version > 1) assert.equal(committed, report.publications[version - 2].bundleSha256);
  const row = { ms: stamp(), supervisor: session.pid, version, window, selection: view.selection,
    blocked: view.blocked, submitted: view.submitted, seq, committed };
  report.sessions.push(row);
  console.log('ACTIVE', n, row.ms, version, pid, seq);
}
// Independent observers do not open a task client or trigger recovery. They
// take snapshots directly from SQLite after the launcher has already died.
function inspectDetached(pid) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const db = new DatabaseSync('jobs/tasks.sqlite', { readOnly: true });
  try {
    const rows = db.prepare(`SELECT type,seq,workerPid,state,
      (SELECT count(*) FROM events e WHERE e.key=t.key) AS persisted
      FROM tasks t ORDER BY type`).all();
    assert.equal(rows.length, types.length);
    for (const row of rows) {
      assert.equal(row.state, 'running');
      assert.equal(row.seq, row.persisted);
      process.kill(row.workerPid, 0);
    }
    return { ms: stamp(), absent: pid, rows };
  } finally { db.close(); }
}
async function exercise() {
  build();
  model = await openLocal(process.env.QS_AI_HOME, 1);
  report.model = { pid: model.pid, name: model.model };
  server = https.createServer({ cert: fs.readFileSync('loopback.pem'), key: fs.readFileSync('tls-key.pem') },
    (req, res) => serve(req, res).catch(e => { console.error(e); res.destroy(); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  fs.writeFileSync('workload.json', JSON.stringify({ url: 'https://127.0.0.1:' + server.address().port,
    ffmpeg: process.env.QS_FFMPEG, model: model.model, modelPid: model.pid, prompt: fixture.prompt,
    size: fixture.size }));
  await phase(await launch(), true);
  for (const next of [2, 3, 4]) {
    await sample();
    await phase(await command(next));
  }
  const pid = report.sessions.at(-1).window.pid;
  report.crash = { pid, ms: stamp() };
  process.kill(pid, 'SIGKILL');
  const status = await command('dead');
  assert(status.failed && status.closed);
  await shutdown(true);
  report.detached = stamp();
  assert.deepEqual(probe(pid), []);
  const before = inspectDetached(report.supervisor[0]);
  await delay(1250);
  const after = inspectDetached(report.supervisor[0]);
  report.gap = [before, after];
  after.rows.forEach((row, i) => assert(row.seq > before.rows[i].seq));
  assert.deepEqual(probe(pid), []);
  // No UI, supervisor or task client has been alive during this interval.
  const fresh = await launch();
  assert.equal(fresh.version, 4);
  await phase(fresh);
  for (let i = 0; i < 500; i++) {
    const view = await sample();
    if (types.every(type => view.jobs[type].done)) break;
    await delay(135);
  }
  const final = await sample(true);
  await shutdown();
  const tasks = openTasks({ directory: path.resolve('jobs'), worker: require.resolve('./workload-worker.cjs'),
    concurrency: 4 });
  report.jobs = {};
  const workers = new Set();
  for (const type of types) {
    const events = [];
    let task;
    for await (const page of tasks.watch('single:' + type, { signal: AbortSignal.timeout(5000) })) {
      task = page.task;
      events.push(...page.events.map(event => event.data));
    }
    const { seq, workerPid, state } = task;
    workers.add(workerPid);
    assert.equal(seq, events.length);
    assert.equal(state, 'completed');
    for (const sample of report.samples) {
      const snap = sample.jobs[type];
      assert.equal(snap.value, type === 'answer' ? events.slice(0, snap.seq).join('') : events[snap.seq - 1] ?? 0);
      if (snap.seq > 0) assert.equal(snap.pid, workerPid);
    }
    report.jobs[type] = { ...task, events };
  }
  tasks.close();
  assert.equal(workers.size, 1);
  const raw = Buffer.concat(sse);
  report.sse = raw.toString('base64');
  assert(raw.toString().includes('[DONE]'));
  assert.equal(report.jobs.answer.result.status, 'complete');
  assert.equal(report.jobs.answer.events.join(''), final.text);
  assert.equal(report.requests.length, 3);
  assert.equal(report.jobs.video.result.frame, 480);
  report.effects = fs.readFileSync('jobs/effects.jsonl', 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(report.effects.map(x => x.type).sort(), [...types].sort());
  for (const job of [report.jobs.upload, report.jobs.download]) {
    assert.equal(job.result.sha256, fixture.sha256);
    assert.equal(job.result.bytes, fixture.size);
  }
  console.log('PASS', ...workers, 'one request per endpoint, four handlers, five windows,', report.samples.length, 'samples');
  fs.writeFileSync('report.json', JSON.stringify(report));
}
exercise().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await shutdown(true);
  server?.close();
  server?.closeAllConnections();
  await model?.close();
});
