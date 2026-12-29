'use strict';

// Independent Python/Tk host, signed by the original QuietShift Python CLI.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { openUpdater } = require('../node');
const { openDesktop } = require('./sdk');

async function run(test) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'QuietShift-Tk-'));
  const python = process.env.QS_PYTHON || 'python';
  const publish = (...args) => execFileSync(python, ['-B', '-X', 'utf8', '-m', 'quietshift', ...args], {
    cwd: dir, env: { ...process.env, PYTHONPATH: path.join(__dirname, '../python') },
    timeout: 15000, windowsHide: true,
  });
  const id = 'quietshift.timer.tk';
  const baseFile = path.join(__dirname, 'tk/host.py');
  let app, quit, error, timeout;
  const closing = new Promise(resolve => { quit = resolve; });
  const stop = () => quit('quit');
  process.once('SIGINT', stop);
  try {
    const image = (await fs.readFile(baseFile, 'utf8')).replace('VERSION = 1', 'VERSION = 2');
    await fs.writeFile(path.join(dir, 'second.py'), image);
    publish('keygen', 'private.pem', 'public.pem');
    publish('sign', 'private.pem', id, '2', 'second.py', 'feed.qsu');
    await fs.unlink(path.join(dir, 'private.pem'));
    let gui = python;
    if (process.platform === 'win32') {
      const exe = execFileSync(python, ['-c', 'import sys; print(sys.executable)'],
        { windowsHide: true, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } }).trim();
      const pythonw = path.join(path.dirname(exe), 'pythonw.exe');
      if (await fs.stat(pythonw).catch(() => null)) gui = pythonw;
    }
    app = await openDesktop({
      openUpdater, id, baseFile, extension: '.py',
      publicKey: await fs.readFile(path.join(dir, 'public.pem'), 'utf8'),
      cacheDir: path.join(dir, 'cache'), source: path.join(dir, 'feed.qsu'),
      intervalMs: 0, observeMs: 800, idlePollMs: 100,
      launch: ({ file, folder }) => spawn(gui, ['-I', '-B', '-u', file],
        { cwd: folder, windowsHide: false, stdio: ['pipe', 'pipe', 'inherit'] }),
      onEvent(name) { if (name === 'quit') stop(); },
      onError(reason) { error = reason; stop(); },
    });
    if (test) timeout = setTimeout(() => { error = Error('Tk timeout'); stop(); }, 15000);
    const inspect = async op => (await app.job(op)).result;
    const native = pid => {
      const rows = JSON.parse(execFileSync(python,
        ['-B', path.join(__dirname, 'tests/probe.py'), String(pid)], { windowsHide: true }));
      assert.equal(rows.length, 1);
      assert.ok(rows[0].focused && !rows[0].minimized, JSON.stringify(rows));
      return rows[0].rect;
    };
    const before = await inspect(test ? 'mark' : 'inspect');
    if (test) await delay(180);
    const size = test && process.platform === 'win32' ? native(before.pid) : null;
    console.log('Tk v1', before.pid);
    if (await Promise.race([delay(test ? 500 : 6000, 'ready', { ref: false }), closing]) === 'ready' &&
        await Promise.race([app.check(), closing]) === 'activated') {
      const after = await inspect('inspect');
      console.log('Tk v2', after.pid);
      if (test) {
        if (size) assert.deepEqual(native(after.pid), size);
        assert.notEqual(before.pid, after.pid);
        assert.equal(before.state.laps, 1);
        assert.deepEqual(after.state, before.state);
        assert.ok(after.enabled && after.ms >= before.ms + 1000);
        const row = await inspect('mark');
        assert.equal(row.state.laps, 2);
        const paused = await inspect('pause');
        assert.equal(paused.state.start, null);
        await delay(120);
        assert.equal((await inspect('inspect')).ms, paused.ms);
        console.log('PASS Python CLI -> Node -> Tk', before.ms, after.ms, 'ms, laps', row.state.laps);
        return;
      }
      await closing;
    }
    if (error) throw error;
    if (test) throw Error('Tk closed before verification');
  } finally {
    clearTimeout(timeout);
    process.removeListener('SIGINT', stop);
    await app?.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

run(process.argv.includes('--self-test')).catch(error => { console.error(error); process.exitCode = 1; });
