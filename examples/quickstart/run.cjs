'use strict';
// Everything, including the publisher's Ed25519 key, lives in a disposable workspace.
const { spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const qs = require('../../auto/quietshift-auto');

function interpreter() {
  for (const cmd of process.env.QS_PYTHON ? [process.env.QS_PYTHON] : ['python', 'python3']) {
    const r = spawnSync(cmd, ['-I', '-X', 'utf8', '-c',
      'import tkinter, sys; assert sys.version_info >= (3, 11); print(sys._base_executable)'],
      {encoding: 'utf8', windowsHide: true, timeout: 5000});
    if (r.status === 0 && fs.existsSync(r.stdout.trim())) return r.stdout.trim();
  }
  throw Error('需要带 Tk 的 Python 3.11+。可用 QS_PYTHON 指向解释器。');
}

async function main(test) {
  const runtime = interpreter();
  const folder = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'quietshift-example-'));
  const project = path.join(folder, 'app');
  const client = path.join(folder, 'install');
  const feed = path.join(folder, 'updates');
  const key = path.join(folder, 'signing.pem');
  const copy = f => fs.copyFileSync(path.join(__dirname, f), path.join(project, path.basename(f)));
  let app, timer;
  try {
    fs.mkdirSync(project);
    copy('main.py');
    copy('edition.py');
    qs.setup(project, 'https://example.invalid/latest.qsu', {
      kind: 'python', entry: 'main.py', files: ['edition.py'], key, checksUI: true, interval: '1s',
    });
    qs.bundle(project, 'v1.0.0', client, key);
    await qs.release(project, 'v1.0.0', feed, key);

    // Load the installed launcher. Only this demo overrides HTTPS with a local file.
    const { openAuto } = require(path.join(client, 'start.cjs'));
    const note = {text: '周末去看海。', cursor: '1.2'};
    const events = [];
    const closed = Promise.withResolvers();
    const errors = [];
    app = await openAuto(client, {
      runtime, home: path.join(folder, 'user'), source: path.join(feed, 'latest.qsu'),
      observeMs: 1200,
      initial: test ? {state: note, bounds: null} : null,
      onRelease(e) {
        events.push(e.type);
        console.log(qs.releaseTag(e.version), e.type);
      },
      onError(e) { errors.push(e); console.error(e.message); },
      onPhase(s) { if (s.phase === 'closed') closed.resolve(); },
    });
    const before = app.status();
    async function selection(value) {
      const end = Date.now() + 5000;
      for (;;) {
        const {result} = await app.job('checks');
        if (!result.pending && result.choice === value) return;
        assert(Date.now() < end, '检查选项没有生效 '+JSON.stringify(result));
        await sleep(40);
      }
    }
    if (test) {
      assert.deepEqual((await app.job('inspect')).result, {note, title: '便笺 1.0.0'});
      await selection('跟随应用 · 1 秒（演示）');
      await app.job({select:'off'});
      await selection('关闭');
      assert.equal(app.checks.status().enabled,false);
    }
    console.log('v1.0.0 已启动。写几个字，保持窗口在前台。');
    const delay = new Promise(resolve => { timer = setTimeout(resolve, test ? 250 : 7000); });
    await Promise.race([closed.promise, delay]);
    if (app.status().closed) {
      assert(!test, '初始窗口意外退出');
      return;
    }
    copy('v2/edition.py');
    await qs.release(project, 'v1.0.1', feed, key);
    console.log('v1.0.1 已在本机发布。暂停输入，等待字数统计出现。');
    if (!test) return await closed.promise;
    await sleep(1500);
    assert.deepEqual(events,[]);
    assert.equal(app.status().pid,before.pid);
    await app.job({select:'1m'});
    await selection('1 分钟');
    assert.equal(app.checks.status().intervalMs,60000);
    const deadline = Date.now() + 20000;
    while (!events.includes('activated')) {
      if (errors.length) throw errors[0];
      assert(!app.status().closed && Date.now() < deadline, '未在限时内切换，请保持窗口在前台');
      await sleep(100);
    }
    await selection('1 分钟');
    await app.job({select:'off'});
    await selection('关闭');
    const last = app.checks.status().lastCheckedAt;
    await app.job('manual');
    for(let i=0;i<50 && app.checks.status().lastCheckedAt===last;i++) await sleep(50);
    assert(app.checks.status().lastCheckedAt>last);
    assert.equal(app.checks.status().nextCheckAt,null);
    await app.checks.reset();
    assert.equal(app.checks.status().intervalMs,1000);
    const after = await app.job('inspect');
    assert.notEqual(after.pid, before.pid);
    assert.equal(after.version, qs.serial('v1.0.1'));
    assert.deepEqual(after.result, {note, title: '便笺 1.0.1   ·   6 字'});
    assert.deepEqual(errors, []);
    console.log('PASS', before.pid, '->', after.pid, 'saved interval across windows, manual check, draft, cursor and new character count');
  } finally {
    clearTimeout(timer);
    await app?.close();
    fs.rmSync(folder, {recursive: true, force: true, maxRetries: 5});
  }
}

main(process.argv.includes('--self-test')).catch(e => {
  console.error(e);
  process.exitCode = 1;
});
