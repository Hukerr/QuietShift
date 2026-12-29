// Run with the same cache directory and TLS server as the Python peer.
import { openUpdater } from 'quietshift';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [route, mode] = process.argv.slice(2);
const u = await openUpdater({
  source: process.env.FEED + route, cacheDir: 'resume', id: 'example.component.v1',
  publicKey: await readFile('pub.pem', 'utf8'), intervalMs: 0, fallback: 0,
  requireConfirmation: true, mode: mode === 'stage' ? 'next-start' : 'live',
});
try {
  if (mode === 'stage') {
    assert.equal(await u.check(), 'staged');
    assert.equal(u.stagedVersion, 11);
  } else if (mode === 'repair') {
    assert.equal(u.version, 0);
    assert.equal(await u.check(), 'activated');
    assert.equal(await u.confirm(11), true);
  } else {
    assert.equal(u.version, 11);
    assert.equal(await u.check(), 'unchanged');
  }
} finally { await u.close(); }
