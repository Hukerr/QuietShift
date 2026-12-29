'use strict';

const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

module.exports = {
  async work({ count = 1, ms = 5, width = 0 }, { signal, emit, key }) {
    fs.appendFileSync('calls', key + '\n');
    for (let i = 1; i <= count; i++) {
      emit({ i, chunk: '竹🍃' + 'x'.repeat(width) });
      await delay(ms, undefined, { signal });
    }
    return { count, pid: process.pid };
  },
  async stubborn(_, { emit }) {
    emit(1);
    await delay(220);
    return 'already sent';
  },
  error(_, { emit }) { emit('partial'); throw Error('handler refused'); },
  invalid() { return Infinity; },
  oversize(_, { emit }) { emit('猫'.repeat(12000)); },
  exit(_, { emit }) { emit('saved'); process.exit(74); },
};
