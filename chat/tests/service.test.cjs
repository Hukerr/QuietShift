'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { Store } = require('../store.cjs');
const { Service } = require('../service.cjs');
const { endpoint, complete } = require('../model.cjs');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'qs-chat-test-'));
  const file = join(root, 'messages.sqlite');
  const store = new Store(file);
  t.after(() => { if (store.db.isOpen) store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, file };
}

const draft = (id, value) => ({ id, draft: value, start: 1, end: value.length, direction: 'backward' });
const fileData = (name, text) => ({ name, base64: Buffer.from(text).toString('base64') });
const delta = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\r\n\r\n';
const done = 'data: [DONE]\r\n\r\n';
async function mock(t, handler) {
  const httpd = http.createServer(async (req, res) => {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    await handler(JSON.parse(Buffer.concat(bytes)), res);
  });
  httpd.listen(0, '127.0.0.1');
  await once(httpd, 'listening');
  t.after(() => { httpd.close(); httpd.closeAllConnections(); });
  return endpoint({ model: 'local', url: 'http://127.0.0.1:' + httpd.address().port });
}

test('a demo can seed attachments atomically and undo a nested failed import', t => {
  const { store } = fixture(t);
  store.transaction(() => {
    store.change(1, 'title', '演示工作区');
    store.attach(1, [fileData('日程.md', '日程')]);
    assert.throws(() => store.attach(1, [fileData('valid', '1'), fileData('bad', '\0')]));
    store.create();
  });
  assert.equal(store.view().thread.id, 2);
  assert.equal(store.thread(1).title, '演示工作区');
  assert.equal(store.files(1, null).length, 1);
  assert.throws(() => store.transaction(() => {
    store.attach(2, [fileData('pending', '日程')]);
    throw Error('cancel');
  }));
  assert.equal(store.files(2, null).length, 0);
});

test('draft, selection, files and new messages commit as one unit and survive restart', t => {
  const { store: db, file } = fixture(t);
  const first = draft(1, '你好😀');
  db.save(first);
  const [a] = db.attach(1, [fileData('项目.md', '# 测试\nabc')]);
  assert.throws(() => db.attach(1, [fileData('ok', 'yes'), fileData('bad', '\0')]));
  assert.throws(() => db.attach(1, [fileData('../bad', 'x')]));
  assert.throws(() => db.attach(1, [fileData('long', 'x'.repeat(65537))]));
  assert.throws(() => db.begin(1, '变动', 'q', 1000));
  assert.throws(() => db.begin(1, first.draft, 'q', 8));
  assert.equal(db.view().items.length, 0);
  assert.equal(db.view().files.length, 1);
  const { messages, answer } = db.begin(1, first.draft, 'q', 1000);
  assert.match(messages[0].content, /项目.md.*\n# 测试\nabc/);
  assert.throws(() => db.detach(1, a.id));
  db.append(answer, '部分📁', 1);
  assert.throws(() => db.append(answer, '重复', 1));
  assert.throws(() => db.append(answer, '跳号', 3));
  assert.throws(() => db.change(1, 'archived'));
  const second = db.create();
  db.save(draft(second, '另一个草稿'));
  assert.throws(() => db.file(second, a.id));
  db.close();
  const back = new Store(file);
  try {
    assert.equal(back.view().thread.draft, '另一个草稿');
    assert.equal(back.view().thread.direction, 'backward');
    assert.equal(back.view().thread.start, 1);
    assert.equal(back.list('项目')[0].id, 1);
    const { thread, items, files } = back.view({ id: 1 });
    assert.equal(files.length, 0);
    assert.equal(thread.draft, '');
    assert.equal(items[1].body, '部分📁');
    assert.equal(items[1].status, 'interrupted');
    assert.equal(items[0].files[0].sha256, a.sha256);
    assert.equal(back.file(1, a.id).text, '# 测试\nabc');
    assert.equal(back.one('PRAGMA integrity_check').integrity_check, 'ok');
  } finally { back.close(); }
});

test('context includes whole pairs only, archive, search and history paging preserve all rows', t => {
  const { store: db } = fixture(t);
  for (let i = 0; i < 25; i++) {
    db.save(draft(1, '问题' + i));
    const { messages, answer } = db.begin(1, '问题' + i, 'test', 10000);
    assert.equal(messages.length, Math.min(i, 16) * 2 + 1);
    if (i) assert.equal(messages.at(-2).content, '答' + (i - 1));
    db.append(answer, '答' + i, 1);
    db.end(answer, 'complete');
  }
  const items = [];
  let before;
  for (;;) {
    const page = db.page(1, before);
    items.unshift(...page.items);
    if (!page.more) break;
    before = page.items[0].id;
  }
  assert.deepEqual(items.map(m => m.id), Array.from({ length: 50 }, (_, i) => i + 1));
  db.change(1, 'title', '笔记');
  db.change(1, 'pinned');
  db.change(1, 'archived');
  assert.equal(db.list().length, 0);
  assert.equal(db.list('答10', true)[0].title, '笔记');
  assert.throws(() => db.save(draft(1, '不允许修改')));
  db.change(1, 'archived');
  assert.equal(db.list()[0].count, 50);
});

test('one SSE request, split UTF-8 and CRLF, multiline data, markdown persisted in order', async t => {
  const { store } = fixture(t);
  let requests = 0;
  const provider = await mock(t, async (body, res) => {
    requests++;
    assert.equal(body.stream, true);
    assert.match(body.messages[0].content, /附件正文/);
    const stream = ': ping\r\n\r\n' + delta('**中😀') +
      'data: {"choices":\ndata: [{"delta":{"content":"文**"}}]}\n\n' + done;
    for (const byte of Buffer.from(stream)) { res.write(Buffer.of(byte)); await delay(1); }
    res.end();
  });
  const events = [];
  const svc = new Service(store, provider, p => events.push(p));
  store.attach(1, [fileData('文档.txt', '附件正文')]);
  svc.send(1, '');
  assert.throws(() => svc.send(1, ''));
  await svc.tasks.get(1).done;
  assert.equal(requests, 1);
  assert.equal(store.view().items[1].body, '**中😀文**');
  assert.deepEqual(events.map(e => e.seq), [1, 2, 2]);
  assert.equal(events.at(-1).status, 'complete');
});

test('two sessions stream concurrently and cancellation is scoped to one answer', async t => {
  const { store } = fixture(t);
  const provider = await mock(t, async ({ messages }, res) => {
    res.write(delta('一'));
    if (messages[0].content === 'A') return;
    res.end(delta('二') + done);
  });
  const svc = new Service(store, provider, event => {
    if (event.id === 1 && event.chunk) svc.stop(1);
  });
  store.save(draft(1, 'A'));
  const b = store.create();
  store.save(draft(b, 'B'));
  svc.send(1, 'A');
  svc.send(b, 'B');
  await Promise.all([...svc.tasks.values()].map(t => t.done));
  assert.equal(store.page(1).items[1].status, 'stopped');
  assert.equal(store.page(1).items[1].body, '一');
  assert.equal(store.page(b).items[1].body, '一二');
  assert.equal(store.page(b).items[1].status, 'complete');
});

test('truncation, malformed SSE, HTTP failures, redirects and timeout do not fabricate a success', async t => {
  const cases = [
    res => res.end(delta('部分')),
    res => res.end('data: {broken}\n\n' + done),
    res => res.end(done),
    res => res.writeHead(401).end('private error'),
    res => res.writeHead(302, { Location: '/next' }).end(),
    res => res.write(delta('等待')),
  ];
  let count = 0;
  const p = await mock(t, (_, res) => { cases[count++](res); });
  p.timeout = 300;
  for (let i = 0; i < cases.length; i++) {
    await assert.rejects(complete(p, [], new AbortController().signal, () => {}), e => !e.message.includes('private'));
  }
  assert.equal(count, cases.length);
  for (const url of ['http://example.com','https://name:pass@localhost','file:///tmp']) {
    assert.throws(() => endpoint({ url, model: 'q' }));
  }
});
