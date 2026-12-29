'use strict';

const fs = require('node:fs/promises');
const { join } = require('node:path');
const { fork } = require('node:child_process');
const { publicKeys, decode, readLocal, commit } = require('../node/wire.cjs');

const component = 'quietshift.chat.windows.x64';

function releases({
  directory, hosts, desktop, publicKey, emit, error, interval = 100, quiet = 850, spacingMs = 440,
}) {
  const feed = join(directory, 'latest.qsu');
  // The durable queue may advance while the SDK is still reading selected.qsu.
  // Never replace the bytes belonging to an in-flight check.
  const queue = join(directory, 'queued.qsu');
  const accepted = join(directory, 'selected.qsu');
  const keys = publicKeys(publicKey);
  let signature, selected, attempt, scanning, applying, publisher, published;
  let closed = false, restored = false, restoreAt = 0, restoreFailures = 0;
  let high = desktop.status().updater.highestVersion;

  const backoff = failures => Math.min(30000, 250 * 2 ** Math.min(7, failures));

  function offer(raw, restored) {
    const { version } = decode(raw, component, keys);
    if (closed || version <= Math.max(high, desktop.status().updater.highestVersion)) return;
    high = version;
    selected = { raw, version, ready: performance.now() + quiet, saved: restored, failures: 0 };
    // A verified successor can withdraw a hidden host immediately, even
    // while the successor itself is still inside the coalescing interval.
    attempt?.abort();
    emit('verified', { version, restored });
  }

  async function scan() {
    if (!restored) {
      // A busy queue may contain a higher release than the current feed.
      // Don't overwrite it before it can be read and independently verified.
      if (performance.now() < restoreAt) return;
      let raw;
      try { raw = await readLocal(queue); }
      catch (e) {
        if (e.code && e.code !== 'ENOENT') {
          restoreAt = performance.now() + backoff(restoreFailures++);
          error(e);
          return;
        }
        if (e.code !== 'ENOENT') error(e);
      }
      restored = true;
      if (raw) {
        try { offer(raw, true); }
        catch (e) { error(e); }
      }
    }
    const stat = await fs.stat(feed, { bigint: true });
    const id = [stat.ino, stat.mtimeNs, stat.size].join('-');
    if (signature === id) return;
    const raw = await readLocal(feed);
    signature = id;
    offer(raw, false);
  }

  function retry(next, reason) {
    if (closed) return;
    if ((!selected || selected === next) && desktop.status().updater.highestVersion < next.version) {
      next.ready = performance.now() + backoff(next.failures++);
      selected = next;
    }
    error(reason);
  }

  async function apply(next) {
    selected = null;
    let written = false;
    try {
      await commit(accepted, next.raw);
      written = true;
      if (selected || closed) return;
      attempt = new AbortController();
      emit('selected', { version: next.version });
      const { signal } = attempt;
      try {
        const result = await desktop.check({ signal });
        if (result === 'activated') emit('committed', { version: desktop.status().version });
        else if (desktop.status().updater.highestVersion < next.version && !selected) selected = next;
      } catch (e) {
        if (!signal.aborted || e !== signal.reason) throw e;
        if (!closed) emit('superseded', { version: next.version, by: high });
      } finally { attempt = null; }
    } catch (e) { retry(next, e); }
    finally {
      if (written) await fs.rm(accepted, { force: true }).catch(e => { if (!closed) error(e); });
    }
  }

  async function poll() {
    try { await scan(); } catch (e) { if (e.code !== 'ENOENT') error(e); }
    const next = selected;
    if (!next) return;
    if (!next.saved) {
      if (next.failures && performance.now() < next.ready) return;
      try { await commit(queue, next.raw); next.saved = true; }
      catch (e) { retry(next, e); return; }
    }
    if (closed || applying || performance.now() < next.ready || desktop.status().updater.pauseReason) return;
    applying = apply(next).catch(error).finally(() => { applying = null; });
  }
  function tick() {
    if (closed || scanning) return;
    scanning = poll().catch(error).finally(() => { scanning = null; });
  }
  const timer = setInterval(tick, interval);
  tick();

  function burst() {
    if (closed || publisher || high >= 4) return;
    publisher = fork(join(__dirname, 'publish.cjs'), [hosts, feed, String(high), String(spacingMs)], {
      windowsHide: true, env: { ...process.env, QS_CHAT_KEY: '' },
    });
    publisher.on('message', msg => { if (!closed) emit('published', { ...msg, pid: publisher.pid }); });
    published = new Promise(resolve => {
      publisher.once('error', e => { error(e); resolve(); });
      publisher.once('exit', code => {
        if (!closed && code) error(Error('本地发布进程异常退出'));
        resolve();
      });
    });
  }
  return {
    burst,
    async stop() {
      closed = true;
      clearInterval(timer);
      attempt?.abort();
      if (publisher?.connected) publisher.disconnect();
      await Promise.allSettled([scanning, published]);
    },
    async drain() { await applying; },
  };
}

module.exports = { releases, component };
