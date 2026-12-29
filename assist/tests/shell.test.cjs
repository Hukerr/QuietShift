'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bind, shell } = require('../quietshift_assist/assets/shell.cjs');
const { setImmediate: tick } = require('node:timers/promises');

test('commands await a confirmed owner, survive rollback and cannot outlive close', async () => {
  const events = [], tray = [], targets = [];
  let inject, state = { version: 1, pid: 101, phase: 'idle' };
  const owner = bind(cb => {
    inject = cb;
    return { write: row => tray.push(row.version), close: async () => tray.push('closed') };
  }, row => events.push(row.event));
  function step(phase, version) {
    state = { phase, version, pid: 100 + version };
    owner.phase(state);
  }
  owner.attach({ status: () => state, job: async ({op}) => { targets.push([op, state.pid]); return state; } });
  step('switching', 1);
  inject({event:'hotkey',action:'detail'});
  step('observing',2);
  inject({event:'tray',action:'raise'});
  step('recovering',2);
  await tick();
  assert.deepEqual(targets, []);
  step('idle',1);
  await tick();
  step('observing',3);
  inject({event:'tray',action:'raise'});
  step('idle',3);
  await tick();
  await owner.close();
  inject({event:'tray',action:'raise'});
  await owner.close();
  assert.deepEqual(targets, [['detail', 101], ['raise', 101], ['raise', 103]]);
  assert.equal(events.filter(v => v === 'delivered').length, 3);
  assert.deepEqual(tray,[1,3,'closed']);
});

test('invalid shortcuts and overlong notification text fail before spawn', () => {
  for (const config of [{title:'🥐'.repeat(42)}, {key:'Ctrl+B'}, {key:3}, {secondary:'go open'}]) {
    assert.throws(()=>shell(process.execPath, ()=>{}, config),/Invalid shell/);
  }
});
