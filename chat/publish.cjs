'use strict';

const path = require('node:path');
const { readLocal, commit } = require('../node/wire.cjs');
const { setTimeout: delay } = require('node:timers/promises');

// This process has only the pre-signed bytes. It can post to the local
// release channel, but cannot sign a replacement or operate the UI.
async function publish(dir, destination, floor, spacingMs) {
  const controller = new AbortController();
  process.once('disconnect', () => controller.abort());
  for (const version of [2, 3, 4]) {
    if (version <= floor) continue;
    try { await delay(version === 2 ? 440 : spacingMs, undefined, { signal: controller.signal }); }
    catch (e) { if (controller.signal.aborted) return; throw e; }
    if (!process.connected) return;
    await commit(destination, await readLocal(path.join(dir, 'v' + version + '.qsu')));
    if (process.connected) process.send({ version, at: Date.now() });
  }
}
if (require.main === module) {
  const [dir, file, floor, spacing = '440'] = process.argv.slice(2);
  publish(dir, file, Number(floor), Number(spacing))
    .catch(error => { console.error(error.message); process.exitCode = 1; })
    .finally(() => { if (process.connected) process.disconnect(); });
}
