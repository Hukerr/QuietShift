'use strict';

// A disposable, offline scratchpad. The packaged demo takes its verification
// key and signed release from bundle/. A source checkout signs local builds.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { generateKeyPairSync } = require('node:crypto');
const { openUpdater } = require('../node');
const { encode } = require('../node/wire.cjs');
const { launcher, suffix } = require('./notes.cjs');
const { openDesktop } = require('./sdk');

const id = 'quietshift.notes.tauri.win-x64';
async function sign(dir, image, component = id) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'pem' });
  const source = path.join(dir, 'notes-v2.qsu');
  await fs.writeFile(source, encode(component, 2, await fs.readFile(image), privateKey), { flag: 'wx' });
  await fs.writeFile(path.join(dir, 'release.pem'), key, { flag: 'wx' });
  return { publicKey: key, source, id: component };
}

async function setup(dir, sealed, from, to) {
  const lab = path.resolve(process.env.QS_LAB || path.join(__dirname, 'build'));
  const bundle = path.join(__dirname, 'bundle');
  if (sealed) {
    if (from !== 'tauri' || to !== 'tauri') throw Error('This bundle contains only Tauri');
    return {
      id, baseFile: path.join(bundle, 'notes-v1.exe'),
      source: path.join(bundle, 'notes-v2.qsu'),
      publicKey: await fs.readFile(path.join(bundle, 'release.pem'), 'utf8'),
    };
  }
  return {
    ...await sign(dir, path.join(lab, 'notes-v2' + suffix(to)), 'quietshift.local.' + to),
    baseFile: path.join(lab, 'notes-v1' + suffix(from)),
  };
}

async function run(args) {
  const test = args.includes('--self-test');
  const sealed = args.includes('--bundle');
  const [from = 'tauri', to = from] = args.filter(a => !a.startsWith('--'));
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'QuietShift-Notes-'));
  let app, timer, deadline, stopped = false, started = false, failure;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  function stop(error) {
    if (stopped) return;
    stopped = true;
    failure = error;
    clearTimeout(timer);
    clearTimeout(deadline);
    finish();
  }
  const quit = () => stop(test ? Error('Demo closed before verification') : undefined);
  const report = error => {
    if (stopped) return;
    if (test || app?.status().failed) stop(error);
    else console.error(error.message);
  };
  function panel(stage, detail, job, start = false) {
    if (!app || stopped) return;
    return app.job({ op: 'panel', stage, detail, job, start }).catch(report);
  }
  function phase({ phase, version, pid }) {
    if (stopped) return;
    console.log('  ' + phase.padEnd(12) + ' v' + version + '   PID ' + pid);
    if (phase === 'switching') switchingAt = performance.now();
    if (phase === 'observing') handoverMs = +(performance.now() - switchingAt).toFixed(1);
    if (phase === 'preparing') return panel('正在后台启动 v2', '新窗口准备期间，可以继续写。');
    if (phase === 'waiting') return panel('新版已就绪', '请保持普通窗口在前台，结束输入法选字并停笔片刻。');
    if (phase === 'observing') return panel('v2 已接手草稿', '正在检查新窗口，旧进程仍在待命。', jobText);
    if (phase === 'recovering') return panel('正在恢复', '本次升级未通过检查。');
  }
  let jobText = '', switchingAt, handoverMs;
  async function start() {
    if (started || stopped || !app) return;
    started = true;
    clearTimeout(timer);
    const old = app.status().pid;
    const initial = test ? (await app.job({ op: 'inspect' })).result : null;
    jobText = 'v1 · PID ' + old + ' 正在统计交接前的草稿';
    await panel('已开始体验', '旧进程会把已经接到的任务做完。', jobText);
    if (stopped) return;
    const counting = app.job({ op: 'count', ms: 4300 }).then(reply => {
      jobText = 'v1 · PID ' + reply.pid + ' 已完成统计，起始草稿长度 ' + reply.result.units;
      panel(null, null, jobText);
      return reply;
    });
    counting.catch(report);
    const result = await app.check();
    if (stopped) return;
    if (result !== 'activated') throw Error('本次没有可用的更新');
    const pid = app.status().pid;
    await panel('升级完成 · v2', '试着再写一行，右上角会实时统计非空行和汉字数。', jobText);
    const current = (await app.job({ op: 'inspect' })).result;
    const reply = await counting;
    if (test) {
      assert.equal(app.status().updater.confirmedVersion, 2);
      assert.notEqual(pid, old);
      assert.deepEqual(current.state, initial.state);
      assert.ok(current.editable && current.active && current.focused, 'Keep the notes window in the foreground during self-test');
      assert.equal(initial.stats, '');
      assert.match(current.stats, /^非空行 3 · 汉字 [1-9]\d*$/u);
      assert.ok(Number.isFinite(handoverMs) && handoverMs > 0);
      assert.equal(current.native.pid, pid);
      assert.deepEqual(reply, { pid: old, version: 1,
        result: { units: initial.state.text.length, pid: old, version: 1 } });
      console.log('PASS', JSON.stringify({ from, to, old, pid, jobPid: reply.pid, version: 2, handoverMs, stats: current.stats }));
      stop();
    }
  }
  const trigger = () => start().catch(error => {
    if (stopped) return;
    report(error);
    panel('升级未完成', '请保留当前草稿，查看启动窗口中的错误信息。');
  });
  process.once('SIGINT', quit);
  process.once('SIGTERM', quit);
  try {
    console.log('QuietShift · 随手笺   ' + from + ' → ' + to);
    console.log('这是临时草稿。请关闭随手笺窗口退出，体验期间请保留此窗口。');
    if (test) deadline = setTimeout(() => stop(Error('Demo timeout')), 30000);
    app = await openDesktop({
      ...await setup(dir, sealed, from, to), openUpdater, extension: suffix(to),
      cacheDir: path.join(dir, 'cache'), intervalMs: 0, observeMs: 2000, idlePollMs: 100,
      launch: launcher({ from, to, electron: process.env.QS_ELECTRON }),
      onPhase: phase, onError: report,
      onEvent(name) {
        if (name === 'quit') quit();
        if (name === 'start') trigger();
      },
    });
    await panel('先写几句话，试试选中文字', '8 秒后自动检查更新，也可以现在开始。', null, true);
    if (!stopped && !started) timer = setTimeout(trigger, test ? 300 : 8000);
    await done;
    if (failure) throw failure;
  } finally {
    stop();
    process.removeListener('SIGINT', quit);
    process.removeListener('SIGTERM', quit);
    try { await app?.close(); }
    finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 6 }); }
  }
}

if (require.main === module) run(process.argv.slice(2)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});

module.exports = { sign };
