'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, rm, readdir, readFile, writeFile, mkdir } = require('node:fs/promises');
const os = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { startChat } = require(resolve(process.env.QS_CHAT_APP || join(__dirname, '..'), 'main.cjs'));
const { proof } = require('./desktop-data.cjs');
const { records, probe, until, sha } = require('./check.cjs');

const prompt = '请用中文写一个关于机器人的童话故事，分成五段，约300字，最后以「晚安。」结尾。';
const unsent = '下一问请保留这些字 👋\n还有第二行';
const earlier = '上个会话的未发送内容 🎋';
const crash = process.argv.includes('--crash');
const spaced = process.argv.includes('--spaced');
const spacingMs = spaced ? 2600 : 440;
const events = [], children = new Map(), raw = new Map(), snapshots = [];
const trace = e => {
  events.push(e);
  if (e.type !== 'answer' || e.status) console.log(e.at, e.type, e.phase || '', e.version || '',
    e.pid || '', e.status || e.message || '');
};
const observer = answer => {
  const info = { requests: [], blocks: [] };
  assert.ok(!raw.has(answer));
  raw.set(answer, info);
  return { request: options => info.requests.push(options), bytes: bytes => info.blocks.push(Buffer.from(bytes)) };
};
async function scenario(directory) {
  let app;
  const action = async data => (await app.desktop.job(data)).result;
  const inspect = () => action({ op: 'inspect' });
  const click = button => action({ op: 'click', button });
  const input = (value, selection) => action({ op: 'input', value, selection });
  const waitFor = (condition, name, timeout) => until(async () => {
    const ui = await inspect();
    return condition(ui) && ui;
  }, name, timeout);
  function sample(ui) {
    snapshots.push({ at: Date.now(), version: ui.native.version, id: ui.row.id, seq: ui.row.seq, text: ui.row.body });
  }
  const healthy = ui => {
    assert.ok(ui.active && ui.editable && ui.focused && ui.native.focused);
    assert.equal(ui.focus, 'draft');
    const [win] = probe(ui.native.pid);
    assert.ok(win?.focused && !win.minimized, 'expected native foreground window');
    return win;
  };
  const draftChecks = ui => {
    assert.equal(ui.state.draft, unsent);
    assert.deepEqual([ui.state.start, ui.state.end, ui.state.direction], [2, 7, 'backward']);
    assert.equal(ui.state.id, 2);
    assert.deepEqual(ui.files, ['下一问.csv']);
    assert.equal(ui.threads, 2);
  };
  try {
    app = await startChat({ directory, lab: true, trace, probe: observer, publishOn: 2, spacingMs, threads: 1,
      childStarted: (child, v) => children.set(v, child), observeMs: crash ? 4000 : 1600 });
    const initial = await inspect();
    assert.equal(initial.native.version, 1);
    assert.ok(!initial.code && !initial.find && !initial.outline);
    let window1 = healthy(initial);
    if (crash) {
      require('node:child_process').execFileSync('python', ['-B', '-c',
        'import ctypes as c,sys; c.windll.user32.ShowWindow(c.c_void_p(int(sys.argv[1])),3)', String(window1.hwnd)],
        { windowsHide: true });
      const zoomed = await waitFor(ui => ui.native.maximized, 'maximized original window');
      window1 = healthy(zoomed);
    }
    const initialPid = initial.native.pid;
    const providerPid = events.find(e => e.type === 'engine').pid;
    assert.ok(providerPid > 0);
    const html = await action({ op: 'render', value:
      '# 标题\n\n**强调**\n\n| 列 |\n|---|\n| 1 |\n\n<img src=x onerror=alert(1)>\n\n![外部](https://example.com/pixel)' });
    assert.match(html, /<h1>标题/);
    assert.match(html, /<strong>强调/);
    assert.match(html, /<table>/);
    assert.doesNotMatch(html, /<img|<script|<a /i);
    await click('theme');
    await action({ op: 'upload', name: '日程.md', body: '# 日程\n周二参观植物园。' });
    await input('只回答日程中的地点，不要解释。');
    await click('send');
    const first = await waitFor(ui => ui.row?.status === 'complete', 'first actual model answer', 65000);
    assert.match(raw.get(2).requests[0].messages[0].content, /周二参观植物园/);
    assert.ok(first.row.body.length);
    await input(earlier);
    await click('create');
    await input(prompt);
    await click('send');
    await waitFor(ui => ui.row?.seq > 0 && ui.row.status === 'sending', 'first delta');
    await action({ op: 'click', thread: 1 });
    assert.equal((await inspect()).state.draft, earlier);
    await action({ op: 'click', thread: 2 });
    await action({ op: 'upload', name: '下一问.csv', body: 'name,value\n茶,8' });
    await input(unsent, [2, 7, 'backward']);
    const saved = await waitFor(ui => ui.saved, 'staged draft');
    draftChecks(saved);
    assert.equal((await action({ op: 'ime', start: true })).composing, true);
    for (const expected of spaced ? [2, 3, 4] : [4]) {
      await until(async () => {
        const ui = await inspect();
        assert.equal(ui.native.pid, initialPid);
        assert.equal(ui.row.status, 'sending');
        sample(ui);
        const { phase, updater } = app.desktop.status();
        return phase === 'waiting' && updater.trialVersion === expected;
      }, 'IME wait v' + expected, 10000);
      const pid = children.get(expected).pid;
      assert.deepEqual(probe(pid), []);
      const visible = await inspect();
      assert.equal(healthy(visible).hwnd, window1.hwnd);
      assert.ok(visible.composing);
      draftChecks(visible);
      trace({ type: 'hidden', version: expected, pid, foreground: visible.native.pid,
        at: Date.now(), supervisor: process.pid, seq: visible.row.seq });
    }
    const candidatePid = children.get(4).pid;
    const v1 = await inspect();
    assert.equal(v1.native.pid, initialPid);
    assert.equal(v1.row.status, 'sending');
    assert.equal(healthy(v1).hwnd, window1.hwnd);
    sample(v1);
    const before = records(app.file);
    await delay(310);
    const later = await inspect();
    assert.equal(later.native.version, 1);
    assert.ok(later.row.seq > v1.row.seq);
    sample(later);
    await action({ op: 'ime', start: false });
    await until(() => app.desktop.status().phase === 'observing', 'new window');
    const v4 = await inspect();
    sample(v4);
    const native = healthy(v4);
    assert.equal(v4.native.pid, candidatePid);
    assert.equal(v4.native.maximized, crash);
    assert.equal(v4.row.status, 'sending');
    assert.equal(v4.theme, 'dark');
    assert.ok(v4.code && v4.find && v4.outline);
    assert.notEqual(native.hwnd, window1.hwnd);
    assert.deepEqual(native.rect, window1.rect);
    assert.deepEqual(probe(initialPid), []);
    draftChecks(v4);
    const code = await action({ op: 'render', value: '```js\nconst x = 42;\n```' });
    assert.match(code, /复制代码/);
    assert.match(code, /<code/);
    if (crash) {
      await input('回退也要保留这句');
      await waitFor(ui => ui.saved, 'trial edits');
      assert.equal(app.desktop.status().phase, 'observing');
      assert.ok(children.get(4).kill());
      await until(() => app.desktop.status().phase === 'idle' && app.desktop.status().version === 1, 'rollback');
      const restored = await inspect();
      assert.equal(healthy(restored).hwnd, window1.hwnd);
      assert.equal(restored.state.draft, '回退也要保留这句');
      sample(restored);
    } else {
      await click('find');
      const search = await action({ op: 'find', text: '约300字' });
      assert.equal(search.hits, '1 / 1');
      await click('endfind');
      await until(() => app.desktop.status().updater.confirmedVersion === 4, 'confirmation');
      const confirmed = await inspect();
      assert.equal(confirmed.row.status, 'sending');
      sample(confirmed);
      draftChecks(confirmed);
    }
    const retired = crash ? 4 : 1;
    await until(() => events.some(e => e.type === 'exit' && e.version === retired), 'old window exit');
    const final = await waitFor(ui => {
      sample(ui);
      if (ui.row.status !== 'sending') assert.equal(ui.row.status, 'complete');
      return ui.row.status === 'complete';
    }, 'natural model completion', 70000);
    assert.ok(final.html.includes('<p>') && final.html.length >= final.row.body.length);
    process.kill(providerPid, 0);
    const result = proof({ app, events, raw, before, snapshots, crash, spaced, spacingMs, initialPid, candidatePid, providerPid });
    assert.equal(sha(final.row.body), result.modelSha256);
    const after = records(app.file);
    const versions = app.desktop.status().updater;
    assert.equal(versions.confirmedVersion, crash ? 1 : 4);
    assert.equal(versions.highestVersion, 4);
    assert.ok(!versions.trialVersion);
    if (crash) {
      assert.ok(events.some(e => e.type === 'phase' && e.phase === 'recovering'));
      assert.ok(events.some(e => e.type === 'error' && /Host 4/.test(e.message)));
    } else assert.deepEqual(events.filter(e => e.type === 'error'), []);
    const file = app.file;
    probe(final.native.pid, true);
    let stopped = false;
    app.closed.then(() => { stopped = true; });
    await until(() => stopped, 'WM_CLOSE and final draft flush');
    assert.deepEqual(records(file), after);
    const hosts = process.env.QS_CHAT_HOSTS || join(process.env.QS_CHAT_APP || join(__dirname, '..'), 'build');
    const cached = await readFile(join(directory, 'versions', crash ? 'trial.qsu' : 'current.qsu'));
    assert.ok(cached.equals(await readFile(join(hosts, 'v4.qsu'))));
    assert.deepEqual((await readdir(join(directory, 'versions'))).filter(n => n.startsWith('.session-')), []);
    await rm(join(directory, 'channel'), { recursive: true, force: true });
    assert.throws(() => process.kill(providerPid, 0));
    app = await startChat({ directory, lab: true, publishOn: 0, watch: false,
      provider: { model: 'offline test', url: 'http://127.0.0.1:1/v1', local: true, budget: 7000 } });
    const offline = await inspect();
    healthy(offline);
    assert.equal(offline.native.version, crash ? 1 : 4);
    assert.equal(offline.row.body, final.row.body);
    assert.equal(offline.state.draft, after.threads[1].draft);
    assert.equal(app.desktop.status().updater.highestVersion, 4);
    assert.deepEqual(records(file), after);
    const other = await action({ op: 'click', thread: 1 });
    assert.equal(other.state.draft, earlier);
    assert.equal(other.row.body, first.row.body);
    await action({ op: 'click', thread: 2 });
    await app.close();
    assert.deepEqual(records(file), after);
    result.offline = { version: offline.native.version, pid: offline.native.pid, history: sha(JSON.stringify(records(file))) };
    result.windowBounds = [window1.rect, native.rect];
    console.log('PASS', result.mode, 'frames', result.chunks, 'characters', result.characters,
      'switchMs', result.switchMs, 'samples', snapshots.length, 'digest', result.modelSha256);
    if (process.env.QS_CHAT_REPORT) {
      const dir = resolve(process.env.QS_CHAT_REPORT);
      await mkdir(dir, { recursive: true });
      const write = (name, content) => writeFile(join(dir, result.mode + '-' + name), content);
      await write('report.json', JSON.stringify(result, null, 2) + '\n');
      await write('response.sse', Buffer.concat(raw.get(4).blocks));
      await write('records.json', JSON.stringify(after, null, 2) + '\n');
    }
  } finally { await app?.close(); }
}

(async () => {
  const dir = await mkdtemp(join(os.tmpdir(), 'quietshift-chat-ui-'));
  try { await scenario(dir); }
  finally { await rm(dir, { recursive: true, force: true, maxRetries: 6 }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
