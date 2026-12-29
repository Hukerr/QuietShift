'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

function shell(python, onEvent, { title = 'QuietShift', key, secondary = 'raise',
    silentTest = false, notifications = false } = {}) {
  if (!path.isAbsolute(python) || typeof title !== 'string' || !title.trim() || title.length > 56 ||
      /[\x00-\x1f]/.test(title) || typeof secondary !== 'string' || !/^[a-z][a-z0-9_-]{0,40}$/.test(secondary) ||
      (key != null && (typeof key !== 'string' || !/^[A-Z]$/.test(key)))) throw Error('Invalid shell settings');
  const env = { ...process.env, QS_SHELL: JSON.stringify({ title, key, secondary }) };
  const args = ['-I', '-B', '-u', path.join(__dirname, 'system.py')];
  if (silentTest) args.push('--verify');
  else if (notifications) args.push('--notify');
  const child = spawn(python, args, { env, windowsHide:true, stdio:['pipe','pipe','inherit'] });
  child.stdin.on('error', err => console.warn(err.message));
  const done = once(child, 'exit').catch(e => console.warn(e.message));
  createInterface({ input:child.stdout }).on('line', line => {
    try { onEvent(JSON.parse(line)); } catch (error) { console.warn(error.message); }
  });
  function write(event) {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(event) + '\n');
  }
  return { write, async close() {
    if (child.stdin.writable) child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 3500);
    try { await done; } finally { clearTimeout(timeout); }
  } };
}

// Never send a command to a retiring editor. Only the confirmed foreground
// receives tray requests queued while a new host is switching or under trial.
function bind(start, trace = () => {}) {
  let app, running = false, queued = [], closed = false, last = 0;
  function log(item) {
    try { trace(item); } catch (e) { console.warn(e.message); }
  }
  const owner = start(record => {
    log(record);
    if (record.action && !closed && queued.length < 16) queued.push(record.action);
    pump();
  });
  function pump() {
    if (!app || closed || running || !queued.length || !['waiting','idle'].includes(app.status().phase)) return;
    const action = queued.shift();
    running = true;
    app.job({op:action}).then(result => log({event:'delivered', action, pid:result.pid, version:result.version}),
      error => log({event:'unavailable', reason:error.message})).finally(() => { running=false; pump(); });
  }
  function phase(s) {
    if (!closed && s.phase === 'idle' && s.version && s.version !== last) {
      last = s.version;
      owner.write({op:'version',version:last});
    }
    pump();
  }
  return { phase, attach(value) { app = value; phase(value.status()); }, async close() {
    if (closed) return;
    closed = true;
    queued.length = 0;
    await owner.close();
  }};
}
module.exports = { shell, bind };
