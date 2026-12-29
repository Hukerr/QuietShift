'use strict';

const { createHash } = require('node:crypto');
const { createReadStream, statSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

// The client selects a known job, never an arbitrary command or file path.
// Pass an external provider the same key if it supports idempotency.
exports.digest = async function digest(input, { key, emit, signal }) {
  if (input?.source !== 'example') throw Error('Unknown source');
  const hash = createHash('sha256');
  const total = statSync(__filename).size;
  let bytes = 0;
  for await (const block of createReadStream(__filename, { highWaterMark: 64, signal })) {
    hash.update(block);
    bytes += block.length;
    emit({ bytes, total });
    await delay(180, undefined, { signal });
  }
  return { key, bytes, sha256: hash.digest('hex') };
};
