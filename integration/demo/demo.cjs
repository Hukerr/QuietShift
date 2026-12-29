'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { openTasks } = require('quietshift');
const { QuietShift } = require('quietshift-electron');
const test = process.argv.includes('--self-test');
const file = name => path.join(__dirname, name);

function connect(work) {
  const directory = test ? path.join(work, 'jobs') :
    path.join(process.env.LOCALAPPDATA, 'QuietShift/Leaf-0.6.0/jobs');
  const service = openTasks({ worker: file('landscape.cjs'), directory, concurrency: 1 });
  const [latest, ...older] = service.list();
  const busy = t => ['running','queued','cancelling'].includes(t.state);
  // Keep recent results for a concurrently open demo, and retain deduplication keys.
  for (const t of older.slice(2)) if (!busy(t) && !t.redacted) service.redact(t.key);
  const index = latest ? Number(latest.key.split(':')[1]) + Number(!busy(latest)) : 1;
  const key = 'lake:' + index;
  const { created } = service.submit({ key, type: 'landscape', input: { test } });
  return { service, key, created };
}

async function inspect(app, condition, timeout = 5000) {
  const end = Date.now() + timeout;
  let snapshot;
  while (Date.now() < end) {
    snapshot = (await app.job('painting')).result;
    if (snapshot.problem) throw Error(snapshot.problem);
    if (condition(snapshot)) return snapshot;
    await sleep(80);
  }
  throw Error('Progress timed out ' + JSON.stringify(snapshot));
}

async function play(work, tasks, initial, recovering) {
  const updateUrl = path.join(work, 'latest.qsu');
  let finished = false, failure, committed;
  const app = new QuietShift({
    appId: 'quietshift.leaf.demo.win-x64', initial,
    tasks: { service: tasks.service, types: ['landscape'] },
    electron: file('electron/electron.exe'), cacheDir: path.join(work, 'cache'), baseFile: file('leaf.qsapp'),
    publicKey: file('release.pem'), updateUrl, autoCheck: false,
    idleTime: test ? 100 : 2000, quietMs: test ? 100 : 750, observeMs: test ? 450 : 3000,
    onPhase({ phase }) { if (phase === 'closed' || phase === 'failed') finished = true; },
    onRelease({ type, version }) {
      if (type === 'activated') committed = version;
      if (type === 'quarantined') failure = Error('Candidate did not pass the observation period');
    },
    onError(error) { console.error(error.message); },
  });
  try {
    await app.start();
    committed = app.status().version;
    const before = app.checkpoint()?.state;
    if (test) {
      assert(before.draft.includes('雨后，去河边'));
      const first = await inspect(app, v => v.rows > 0);
      assert.equal(first.key, tasks.key);
      assert.equal(first.pid, tasks.service.get(tasks.key).workerPid);
      if (recovering) {
        assert.deepEqual(before, tasks.before);
        assert.equal(committed, 4);
        assert.notEqual(tasks.killed, app.status().pid);
        const done = await inspect(app, v => v.ready, 25000);
        assert.deepEqual([done.width, done.height], [1920, 1080]);
        assert.equal(done.pid, tasks.pid);
        assert.deepEqual(done.result, tasks.service.get(tasks.key).result);
        assert.equal(tasks.service.list().length, 1);
        console.log('PASS reattached PNG', done.pid, tasks.rows, '->', done.rows, done.result.sha256);
        return null;
      }
      tasks.pid = first.pid;
      tasks.rows = first.rows;
      tasks.before = before;
    }
    for (let n = Math.max(committed, app.status().updater.highestVersion) + 1; n <= 4; n++) {
      const previous = app.status().pid;
      const offerAt = Date.now() + (test ? 150 : n === 2 ? 6000 : 4500);
      while (!finished && Date.now() < offerAt) await sleep(80);
      if (finished) break;
      const temp = path.join(work, 'ready.qsu');
      fs.copyFileSync(file('versions/' + n + '.qsu'), temp);
      fs.renameSync(temp, updateUrl);
      assert.equal(await app.check(), n);
      const stats = app.status().transfer;
      assert.equal(stats.phase, 'verified');
      await app.job({ ...stats, op: 'transfer', ready: true });
      const deadline = Date.now() + 30000;
      while (!finished && committed !== n && !failure && (!test || Date.now() < deadline)) await sleep(100);
      if (finished || failure) break;
      const row = await app.job({ ...stats, op: 'transfer', ready: false });
      if (test) {
        assert.equal(row.version, n);
        assert.equal(row.result.reused, stats.reusedBytes);
        assert.equal(row.result.total, stats.totalBytes);
        assert(stats.reusedBytes > 0 && stats.requests === 0 && stats.downloadedBytes === 0);
        assert.equal(stats.localBytes + stats.reusedBytes, stats.totalBytes);
        assert.equal(stats.localBytes === 0, n === 4);
        if (n === 4) assert(row.result.text.includes('100% · 新读入 0 B'));
        console.log(row.result.text, stats.reusedBytes, '/', stats.totalBytes);
        assert.equal(app.status().updater.confirmedVersion, n);
        const { pid, version, result } = await app.job('edition');
        assert.equal(version, n);
        assert.notEqual(pid, previous);
        const bytes = Buffer.byteLength(before.draft) + ' 字节';
        const expected = n === 3 ? before.draft.split('\n').length + ' 行' :
          (n === 4 ? '恢复字节统计 · ' : '') + bytes;
        assert.equal(result, '第 ' + n + ' 版 · ' + expected);
        assert.deepEqual(app.checkpoint().state, before);
        const view = await inspect(app, v => v.rows > tasks.rows);
        assert.equal(view.pid, tasks.pid);
        assert.equal(view.ready, false);
        tasks.rows = view.rows;
        console.log('PASS Leaf', previous, '->', pid, result, 'rows', view.rows, 'worker', view.pid);
      }
    }
    if (test) {
      if (failure) throw failure;
      assert.equal(committed, 4);
      tasks.killed = app.status().pid;
      process.kill(tasks.killed, 'SIGKILL');
      for (let n = 0; n < 100 && !finished; n++) await sleep(50);
      assert(app.status().failed);
    }
  } catch (error) {
    if (!app.status()?.failed && (test || !app.status()?.closed)) {
      if (test || !app.status()) throw error;
      // Keep the current window usable on a failed release.
      console.error(error);
    }
  } finally {
    while (!test && app.status() && !finished && !app.status().closed) await sleep(120);
    await app.close();
  }
  if (app.status()?.failed) {
    if (recovering) throw Error('Editor failed twice');
    return app.checkpoint() ?? { state: null, bounds: null };
  }
  return null;
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'quietshift-leaf-'));
  let tasks;
  try {
    fs.cpSync(file('versions/blocks'), path.join(work, 'blocks'), { recursive: true });
    tasks = connect(work);
    const checkpoint = await play(work, tasks, null, false);
    if (checkpoint) await play(work, tasks, checkpoint.state ? checkpoint : null, true);
  } finally {
    if (test && tasks) {
      const deadline = Date.now() + 16000;
      while (['queued','running','cancelling'].includes(tasks.service.get(tasks.key).state)
             && Date.now() < deadline) await sleep(100);
      await sleep(180);
    }
    tasks?.service.close();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
