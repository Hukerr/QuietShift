'use strict';

const { join, resolve } = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { openDesktop } = require('../desktop/sdk/index.cjs');
const { openUpdater } = require('../node/index.cjs');
const { claim } = require('../node/owner.cjs');
const { Store } = require('./store.cjs');
const { Service } = require('./service.cjs');
const { openLocal, endpoint } = require('./model.cjs');
const { workspace } = require('./workspace.cjs');
const { releases, component } = require('./releases.cjs');

async function startChat({
  directory, hosts = process.env.QS_CHAT_HOSTS || join(__dirname, 'build'),
  home = process.env.QS_CHAT_AI || join(__dirname, 'ai'),
  provider, lab = false, showcase = false, publishOn = 1, spacingMs = 440, threads = 3, observeMs = 1600,
  probe, trace = () => {}, childStarted = () => {}, watch = true,
} = {}) {
  if (process.platform !== 'win32') throw Error('此版本面向 Windows x64');
  if (showcase) {
    if (directory || provider) throw Error('演示必须使用独立目录和本机模型');
    const parent = join(process.env.LOCALAPPDATA || os.homedir(), 'QuietShift', 'Chat-Demo');
    await fs.mkdir(parent, { recursive: true });
    directory = await fs.mkdtemp(join(parent, 'run-'));
    threads = 1;
  }
  directory = resolve(directory || join(process.env.LOCALAPPDATA || os.homedir(), 'QuietShift', 'Chat'));
  hosts = resolve(hosts);
  await fs.mkdir(directory, { recursive: true });
  const release = await claim(directory);
  const file = join(directory, 'chat.sqlite');
  const channel = join(directory, 'channel');
  const source = join(channel, 'selected.qsu');
  let desktop, pipe, service, store, feed, closing, resolveClosed, timer, quitting;
  let replies = 0;
  const updates = new Map(), log = [];
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  let label = '运行中', detail = '首条回答开始后，后台将依次发布 v2、v3 和 v4。', busy = false;
  const progress = () => ({ label, detail, busy, log: [...log] });
  function event(type, data = {}) {
    trace({ ...data, type, at: data.at ?? Date.now(), supervisor: process.pid });
  }
  function post(data) {
    if (desktop && !closing && !desktop.status().failed) {
      desktop.job(data).catch(() => { /* a newer window rehydrates from SQLite */ });
    }
  }
  function status(next, text, pending) {
    label = next;
    detail = text;
    busy = pending;
    post({ op: 'progress', info: progress() });
  }
  function report(e) {
    if (closing) return;
    event('error', { message: e.message });
    console.error(e.message);
    status('延后更新', '升级未完成，已保留本地会话。' + e.message, false);
  }
  function releaseEvent(type, data) {
    event(type, data);
    const v = 'v' + data.version;
    if (type === 'verified') {
      log.push((data.restored ? '恢复待更新版本 · ' : '签名已验证 · ') + v);
      status('发现 ' + v, '正在合并连续发布的版本。可继续输入。', true);
    } else if (type === 'superseded') {
      log.push('跳过 ' + v + ' · 已收到 v' + data.by);
      status('等待 v' + data.by, '旧候选已撤回，当前窗口仍可操作。', true);
    } else if (type === 'selected') {
      status('准备 ' + v, '正在后台打开最新版本。', true);
    } else if (type === 'committed') {
      log.push('已切换到 ' + v + '，通过健康检查');
      status('已升级', '对话和草稿已恢复。模型连接仍由原进程管理。', false);
    }
    if (log.length > 20) log.shift();
  }
  function phase(info) {
    event('phase', { phase: info.phase, pid: info.pid, version: info.version, trial: info.updater?.trialVersion });
    if (info.phase === 'waiting') status('等待空闲', '停笔片刻并关闭对话框后自动切换。', true);
    if (info.phase === 'switching') status('交接中', '正在恢复会话位置。', true);
    if (info.phase === 'observing') status('检查中', '新窗口正在接受健康检查。', true);
    if (info.phase === 'recovering') status('恢复中', '正在恢复原窗口。', true);
    if (info.phase === 'failed') setImmediate(() => close().catch(report));
  }
  function flushUpdates() {
    timer = null;
    for (const id of updates.keys()) {
      const row = store.one('SELECT * FROM messages WHERE id=?', id);
      if (row) post({ op: 'row', row });
    }
    updates.clear();
  }
  function changed({ id, answer, seq, status, chunk }) {
    if (closing) return;
    event('answer', { id, answer, seq, status, units: chunk?.length || 0, version: desktop?.status().version });
    if (seq === 1 && chunk && ++replies === publishOn) feed?.burst();
    updates.set(answer, true);
    timer ??= setTimeout(flushUpdates, 45);
  }
  async function quit() {
    if (quitting || closing) return;
    quitting = true;
    try {
      const flushed = await desktop.job({ op: 'flush' });
      if (!flushed.result) throw Error('请先保存草稿');
      await close();
    } catch (e) { report(e); }
    finally { quitting = false; }
  }
  function close() {
    closing ??= Promise.resolve().then(async () => {
      clearTimeout(timer);
      const errors = [];
      for (const cleanup of [
        () => feed?.stop(), () => service?.close(), () => desktop?.close(),
        () => feed?.drain(), () => pipe?.close(), () => provider?.close?.(),
        () => store?.close(), release,
      ]) {
        try { await cleanup(); } catch (e) { errors.push(e); }
      }
      resolveClosed();
      if (errors.length) throw new AggregateError(errors, '退出时发生错误');
    });
    return closing;
  }
  try {
    await fs.mkdir(channel, { recursive: true });
    const publicKey = await fs.readFile(join(hosts, 'chat.pem'));
    store = new Store(file);
    const prompt = '请用中文写一个关于机器人的童话故事，分成五段，约300字，最后以「晚安。」结尾。';
    if (showcase) {
      store.transaction(() => {
        store.change(1, 'title', '旅行准备 · 草稿');
        const draft = '请帮我整理一份两天的旅行清单。';
        store.save({ id: 1, draft, start: 0, end: 0, direction: 'none' });
        store.attach(1, [{ name: '行程.md', base64: Buffer.from('周六去海边，周日参观植物园。').toString('base64') }]);
        const id = store.create();
        store.change(id, 'title', '机器人童话 · 自动升级演示');
        store.save({ id, draft: prompt, start: prompt.length, end: prompt.length, direction: 'none' });
      });
    }
    if (!provider) {
      if (process.env.QS_CHAT_URL && !lab && !showcase) {
        provider = endpoint({ url: process.env.QS_CHAT_URL, model: process.env.QS_CHAT_MODEL, key: process.env.QS_CHAT_KEY });
      } else provider = await openLocal(home, threads);
    }
    event('engine', { pid: provider.pid, model: provider.model });
    service = new Service(store, provider, changed, probe);
    pipe = await workspace({
      store, service, progress, lab, activePid: () => desktop?.status().pid,
      started(child, version) {
        event('launch', { version, pid: child.pid });
        child.once('exit', code => event('exit', { version, pid: child.pid, code }));
        childStarted(child, version);
      },
    });
    desktop = await openDesktop({
      openUpdater, id: component, source, publicKey, baseFile: join(hosts, 'chat.exe'),
      cacheDir: join(directory, 'versions'), launch: pipe.launch, intervalMs: 0,
      observeMs, idlePollMs: 90, timeoutMs: 18000, jobTimeoutMs: 12000, onPhase: phase, onError: report,
      onEvent(name) { if (name === 'quit') void quit(); },
    });
    const current = desktop.status();
    if (current.updater.highestVersion > current.version) {
      status('保留原版', '上次试运行未确认，已隔离该版本。可继续使用，等待更高版本。', false);
    } else if (current.version >= 4) status('已是最新', '已加载本机确认通过的版本。', false);
    if (watch) feed = releases({ directory: channel, hosts, desktop, publicKey, spacingMs, emit: releaseEvent, error: report });
    if (showcase) await desktop.job({ op: 'showcase', prompt });
    return { desktop, file, closed, close, progress };
  } catch (e) { await close(); throw e; }
}
module.exports = { startChat };

if (require.main === module) {
  const args = process.argv.slice(2);
  const showcase = args.includes('--demo');
  const spacingMs = showcase && args.includes('--spaced') ? 2600 : 440;
  startChat({ showcase, spacingMs }).then(async app => {
    process.once('SIGINT', () => app.close());
    process.once('SIGTERM', () => app.close());
    await app.closed;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
