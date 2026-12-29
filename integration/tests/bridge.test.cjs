'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { taskBridge } = require('../electron/task-bridge.cjs');

function fixture(options = {}) {
  let effects = 0;
  const service = {
    list(limit, types) {
      assert.deepEqual(types, ['public']);
      return [{ type: 'public' }, { type: 'private' }];
    },
    get: key => ({ type: key }),
    read: () => ({ done: true }),
    submit() { effects++; return true; },
    cancel() { effects++; return true; },
  };
  const bridge = taskBridge({ service, types: ['public'], ...options });
  const messages = [];
  const child = new EventEmitter();
  child.stdin = { writable: true, write: data => messages.push(JSON.parse(data)) };
  bridge.attach(child, 3);
  const send = (op, key = 'public') => {
    bridge.receive({ op, key, request: { type: key }, ticket: 1 }, 3);
    return messages.shift();
  };
  return { send, effects: () => effects, child };
}
test('task bridge is opt-in, read-only by default, no raw database or worker methods', () => {
  assert.equal(taskBridge(undefined), null);
  const { send, effects } = fixture();
  assert.deepEqual(send('list').value, [{ type: 'public' }]);
  assert.deepEqual(send('get').value, { type: 'public' });
  assert.equal(send('get', 'private').value, null);
  assert(send('read', 'private').error);
  for (const op of ['submit','cancel','close','redact','spawn','constructor']) assert(send(op).error);
  assert.equal(effects(), 0);
});
test('authorized task writes are scoped by type and lifetime of the child process', () => {
  const { send, effects, child } = fixture({ allowSubmit: true, allowCancel: true });
  for (const op of ['submit', 'cancel']) {
    assert.equal(send(op).value, true);
    assert(send(op, 'private').error);
  }
  child.emit('close');
  assert.equal(send('submit'), undefined);
  assert.equal(effects(), 2);
});
