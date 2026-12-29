'use strict';
// Copied alongside test_recovery.py for isolated installation tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openUpdater } = fs.existsSync(path.join(__dirname, '../node/index.cjs'))
  ? require('../node') : require('quietshift');

async function main(mode) {
  const opts = {
    id: 'recovery.rules.v1', source: 'feed.qsu', cacheDir: 'shared',
    publicKey: fs.readFileSync('public.pem', 'utf8'),
    fallback: 0, intervalMs: 0, requireConfirmation: true,
    prepare(bytes, v) {
      if (mode === 'crash' && v === 2) process.exit(57);
      return JSON.parse(bytes.toString('utf8'));
    },
  };
  if (mode === 'locked') {
    await assert.rejects(openUpdater(opts), /in use/);
    return;
  }
  const u = await openUpdater(opts);
  try {
    assert.equal(u.version, 1);
    if (mode === 'crash') {
      await u.check();
      assert.fail('candidate did not enter prepare');
    }
    if (mode === 'hold') {
      console.log('ready');
      for await (const _ of process.stdin) break;
      return;
    }
    assert.equal(u.status().highestVersion, 3);
    if (mode === 'recover') {
      assert.equal(await u.check(), 'unchanged');
    } else {
      assert.equal(mode, 'confirm');
      assert.equal(await u.check(), 'activated');
      assert.equal(await u.confirm(4), true);
    }
  } finally {
    await u.close();
  }
}

main(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
