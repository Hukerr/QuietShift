'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

function shell(python, onEvent, { silentTest = false, notifications = false } = {}) {
  const args = ['-I', '-B', '-u', path.join(__dirname, 'system.py')];
  if (silentTest) args.push('--verify');
  else if (notifications) args.push('--notify');
  const child = spawn(python, args, { windowsHide:true, stdio:['pipe','pipe','inherit'] });
  child.stdin.on('error', err => console.warn(err.message));
  const done = once(child, 'exit').catch(e => console.warn(e.message));
  createInterface({ input:child.stdout }).on('line', line => onEvent(JSON.parse(line)));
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
  const owner = start(record => {
    trace(record);
    if (record.action && !closed && queued.length < 16) queued.push(record.action);
    pump();
  });
  function pump() {
    if (!app || closed || running || !queued.length || !['waiting','idle'].includes(app.status().phase)) return;
    const action = queued.shift();
    running = true;
    app.job({op:action}).then(result => trace({event:'delivered', action, pid:result.pid, version:result.version}),
      error => trace({event:'unavailable', reason:error.message})).finally(() => { running=false; pump(); });
  }
  function phase(s) {
    if (s.phase === 'idle' && s.version && s.version !== last) {
      last = s.version;
      owner.write({op:'version',version:last});
    }
    pump();
  }
  return { phase, attach(value) { app = value; phase(value.status()); }, async close() {
    closed = true;
    await owner.close();
  }};
}
module.exports = { shell, bind };
