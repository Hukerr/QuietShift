// Copied to an isolated application by installed.py. Only import the packed module.
import { openUpdater } from 'quietshift';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { scenario } from './stream-scenario.mjs';

const base = process.env.FEED;
const options = {
  id: 'example.component.v1', publicKey: await readFile('pub.pem', 'utf8'),
  fallback: 0, intervalMs: 0, cacheDir: 'js-cache', source: base + '/python.qsu',
};
let rejectOnce = true;
const u = await openUpdater({ ...options, prepare(bytes) {
  if (rejectOnce) { rejectOnce = false; throw Error('load failed'); }
  return JSON.parse(bytes.toString());
}});
try {
  await assert.rejects(u.check(), /load failed/);
  assert.equal(await u.check(), 'activated');
  assert.equal(await u.check(), 'unchanged');
  assert.deepEqual(await u.run((amount, v) => [amount, v]), [100, 9]);
} finally { await u.close(); }

for (const route of JSON.parse(process.env.CASES)) {
  const client = await openUpdater({
    ...options, source: base + route, timeoutMs: route === '/slow' ? 300 : 10000,
  });
  try {
    assert.equal(client.version, 9);
    await assert.rejects(client.check());
    assert.equal(client.status().lastResult, 'failed', route);
    assert.equal(client.version, 9);
  } finally { await client.close(); }
}

const chunked = await openUpdater({ ...options, source: base + '/chunked' });
try {
  assert.equal(await chunked.check(), 'activated');
  assert.equal(chunked.version, 11);
} finally { await chunked.close(); }

console.log('PASS installed npm package <- HTTPS <- Python signer');
await scenario(openUpdater, resolve('node_modules/quietshift/bin.cjs'));
