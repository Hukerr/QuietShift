'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const sdk = require.resolve(process.env.QS_TASK_INSTALLED ? 'quietshift' : '../core/tasks.cjs');
const { openTasks } = require(sdk);
const worker = path.join(__dirname, 'tasks-worker.cjs');

async function until(fn) {
  for (let i = 0; i < 300; i++) {
    const found = fn();
    if (found) return found;
    await delay(20);
  }
  assert.fail('Task timeout');
}

function setup(t, concurrency = 2) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'QS 任务 '));
  const opts = { directory, worker, concurrency };
  const clients = [];
  const calls = () => fs.readFileSync(path.join(directory, 'calls'), 'utf8').trim().split('\n');
  function connect() {
    const c = openTasks(opts);
    clients.push(c);
    return c;
  }
  t.after(async () => {
    for (const c of clients) c.close();
    await delay(150);
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 8 });
  });
  return { connect, calls, opts };
}
async function collect(c, key, after = 0) {
  const events = [];
  for await (const page of c.watch(key, { after, pollMs: 15, signal: AbortSignal.timeout(10000) })) {
    for (const event of page.events) {
      assert.equal(event.seq, ++after);
      events.push(event.data);
    }
    if (page.done) {
      assert.equal(after, page.task.seq);
      return { ...page.task, events };
    }
  }
  assert.fail('Missing outcome');
}
function sender(options, item, hold = false) {
  const script = `const c = require(process.argv[1]).openTasks(JSON.parse(process.argv[2]));
    console.log(JSON.stringify(c.submit(JSON.parse(process.argv[3]))));
    if (process.argv[4] === 'true') setInterval(() => {}, 1000); else c.close();`;
  return spawn(process.execPath, ['-e', script, sdk, JSON.stringify(options), JSON.stringify(item), String(hold)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
}

test('twelve independent clients race before database creation and execute one effect', async t => {
  const { connect, opts, calls } = setup(t);
  const tasks = Array.from({ length: 12 }, (_, i) => {
    const input = i % 2 ? { count: 40, ms: 8 } : { ms: 8, count: 40 };
    return sender(opts, { type: 'work', key: 'order:123', input });
  });
  const replies = await Promise.all(tasks.map(async child => {
    let s = '';
    child.stdout.on('data', bytes => { s += bytes; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    return JSON.parse(s);
  }));
  assert.equal(replies.filter(x => x.created).length, 1);
  const c = connect();
  const row = await collect(c, 'order:123');
  assert.equal(row.state, 'completed');
  assert.equal(row.result.count, 40);
  assert.notEqual(row.workerPid, process.pid);
  assert.deepEqual(calls(), ['order:123']);
  assert.throws(() => c.submit({ type: 'work', key: row.key, input: { count: 5 } }), /conflict/);
  assert.throws(() => c.submit({ type: 'error', key: row.key, input: { count: 40, ms: 8 } }), /conflict/);
  assert.equal(c.get(row.key).workerPid, row.result.pid);
});

test('kill submitting Node process, reconnect from another client with exact suffix and same PID', async t => {
  const { connect, opts, calls } = setup(t);
  const item = { key: 'stream', type: 'work', input: { count: 80, ms: 12 } };
  const first = sender(opts, item, true);
  t.after(() => { if (first.exitCode === null) first.kill(); });
  await once(first.stdout, 'data');
  const a = connect();
  await until(() => a.get(item.key).seq >= 4);
  const prefix = a.read(item.key, 0, 3);
  assert.equal(prefix.next, 3);
  const pid = prefix.task.workerPid;
  assert.notEqual(pid, first.pid);
  a.close();
  const ended = once(first, 'exit');
  first.kill('SIGKILL');
  await ended;
  await delay(160);
  const b = connect();
  assert(b.get(item.key).seq > prefix.task.seq);
  assert.equal(b.submit(item).created, false);
  const row = await collect(b, item.key, prefix.next);
  assert.equal(row.workerPid, pid);
  assert.equal(row.events.length, 77);
  assert.deepEqual(row.events.map(x => x.i), Array.from({ length: 77 }, (_, i) => i + 4));
  assert.deepEqual(calls(), ['stream']);
});

test('dead executor interrupts uncertain effects, queued work runs once on a new executor', async t => {
  const { connect, calls } = setup(t, 1);
  const a = connect();
  const item = { key: 'payment', type: 'work', input: { count: 80, ms: 100 } };
  a.submit(item);
  a.submit({ key: 'after', type: 'work', input: {} });
  await until(() => a.get(item.key).seq > 0);
  const pid = a.get(item.key).workerPid;
  assert.equal(a.get('after').state, 'queued');
  a.close();
  process.kill(pid, 'SIGKILL');
  await delay(150);
  const b = connect();
  const row = await collect(b, item.key);
  assert.equal(row.state, 'interrupted');
  assert.equal(row.events[0].i, 1);
  assert.equal(b.submit(item).created, false);
  const next = await collect(b, 'after');
  assert.equal(next.state, 'completed');
  assert.notEqual(pid, next.workerPid);
  assert.deepEqual(calls(), ['payment', 'after']);
});

test('executor crash, malformed output, unregistered type and handler failure are isolated', async t => {
  const { connect } = setup(t);
  const c = connect();
  for (const type of ['exit', 'invalid', 'oversize', 'toString', 'error']) {
    c.submit({ key: type, type, input: null });
    const row = await collect(c, type);
    assert.equal(row.state, type === 'exit' ? 'interrupted' : 'failed');
    assert(row.error);
    if (type === 'error' || type === 'exit') assert.equal(row.events.length, 1);
  }
});

test('cancel queued or running work, late cooperative cancellation preserves completed effects', async t => {
  const { connect, calls } = setup(t, 1);
  const c = connect();
  const item = { key: 'a', type: 'work', input: { count: 150, ms: 20 } };
  c.submit(item);
  c.submit({ ...item, key: 'b' });
  await until(() => c.get('a').seq > 0);
  assert.throws(() => c.redact('a'), /finished/);
  assert.equal(c.cancel('b').state, 'cancelled');
  assert.equal(c.cancel('a').state, 'cancelling');
  assert.equal((await collect(c, 'a')).state, 'cancelled');
  assert.deepEqual(calls(), ['a']);
  c.submit({ key: 'c', type: 'stubborn', input: null });
  await until(() => c.get('c').seq);
  assert.equal(c.cancel('c').state, 'cancelling');
  assert.equal((await collect(c, 'c')).result, 'already sent');
  assert.equal(c.cancel('c').state, 'completed');
  assert.equal(c.submit(item).created, false);
});

test('bounded pages, independent reader cancellation, replay, redaction and no accidental resubmit', async t => {
  const { connect, calls } = setup(t);
  const c = connect();
  const item = { key: 'large', type: 'work', input: { count: 20, width: 31000 } };
  c.submit(item);
  const abort = new AbortController();
  const reader = c.watch('large', { signal: abort.signal });
  await reader.next();
  abort.abort();
  await assert.rejects(reader.next(), { name: 'AbortError' });
  const row = await collect(c, item.key);
  assert.equal(row.events.length, 20);
  const page = c.read(item.key, 0, 64);
  assert.equal(page.next, 6);
  assert(!page.done);
  assert.equal(c.read(item.key, 20).done, true);
  assert.throws(() => c.read(item.key, 21), /cursor/);
  c.redact(item.key);
  assert.equal(c.get(item.key).result, null);
  assert.equal(c.list()[0].redacted, true);
  assert.throws(() => c.read(item.key), /redacted/);
  assert.equal(connect().submit(item).created, false);
  assert.deepEqual(calls(), ['large']);
});

test('invalid records, unsafe storage and worker drift are rejected', async t => {
  const { connect, opts } = setup(t);
  const c = connect();
  assert.equal(c.get('missing'), null);
  assert.throws(() => c.read('missing'), /Unknown/);
  for (const input of [NaN, { a: undefined }, new Date(), new Map(), '文'.repeat(16000), Infinity, 1n]) {
    assert.throws(() => c.submit({ type: 'test', key: 'same', input }), /JSON/);
  }
  assert.throws(() => c.submit({ key: '../x', type: 'x', input: null }), /Invalid/);
  assert.throws(() => openTasks({ ...opts, worker: __filename }), /configuration/);
  assert.throws(() => openTasks({ ...opts, concurrency: 4 }), /configuration/);
  assert.deepEqual(c.list(), []);
  c.close();
  assert.throws(() => c.list(), /closed/);
  assert.throws(() => c.submit({ key: 'a', type: 'work', input: {} }), /closed/);
  fs.linkSync(path.join(opts.directory, 'tasks.sqlite'), path.join(opts.directory, 'alias'));
  assert.throws(connect, /private/);
});

test('a broken worker bootstrap cannot repeatedly start for the same key', async t => {
  const { opts } = setup(t, 1);
  for (const [n, code, expected] of [[1, 'process.exit(71)', 'interrupted'], [2, "throw Error('bad')", 'failed']]) {
    const directory = path.join(opts.directory, 'case-' + n);
    const mod = directory + '.cjs';
    fs.writeFileSync(mod, "require('node:fs').appendFileSync('began', '1');\n" + code);
    const c = openTasks({ ...opts, worker: mod, directory });
    try {
      const request = { key: 'first', type: 'work', input: {} };
      c.submit(request);
      const began = path.join(directory, 'began');
      await until(() => fs.existsSync(began));
      await delay(100);
      for (let i = 0; i < 6; i++) {
        if (c.get(request.key).state === expected) break;
        await delay(90);
      }
      assert.equal(c.get(request.key).state, expected);
      assert.equal(c.submit(request).created, false);
      assert.equal(fs.readFileSync(began, 'utf8'), '1');
    } finally { c.close(); }
  }
});

test('inputs with hidden or computed fields cannot silently alias a different task', t => {
  const { connect } = setup(t);
  const client = connect();
  const extra = Object.assign([], { item: 'ignored' });
  let called = false;
  const computed = { get key() { called = true; return 'data'; } };
  const hidden = Object.defineProperty({}, 'private', { value: true });
  for (const input of [extra, hidden, computed, Array(1), [Symbol()], { [Symbol()]: 3 }]) {
    assert.throws(() => client.submit({ key: 'collision', type: 'work', input }), /JSON/);
  }
  assert(!called);
  assert.deepEqual(client.list(), []);
});

test('list applies types before the limit and never returns hidden fields', async t => {
  const { connect } = setup(t);
  const c = connect();
  c.submit({ key: 'mine', type: 'work', input: {} });
  c.submit({ key: 'private', type: 'error', input: {} });
  await Promise.all(['mine', 'private'].map(k => collect(c, k)));
  assert.equal(c.list(1)[0].key, 'private');
  const [item] = c.list(1, ['work']);
  assert.equal(item.key, 'mine');
  for (const field of ['result', 'input', 'fingerprint']) assert(!Object.hasOwn(item, field));
  assert.deepEqual(c.list(1, ['other']), []);
  assert.throws(() => c.list(1, []));
  assert.throws(() => c.list(1, ['bad/name']));
});
