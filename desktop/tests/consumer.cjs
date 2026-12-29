'use strict';

// Installed npm consumer. Only use public exports and the packaged signing CLI.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { openDesktop, inspect, protocol } = require('quietshift-desktop');

async function main() {
  assert.equal(protocol, 'quietshift/desktop/1');
  const sign = (...args) => execFileSync(process.execPath, ['node_modules/quietshift/bin.cjs', ...args]);
  const code = await fs.readFile('worker.cjs', 'utf8');
  const id = 'quietshift.test';
  for (let version = 1; version <= 2; version++) {
    await fs.writeFile('v' + version + '.cjs', 'module.config={version:' + version + '};\n' + code);
  }
  sign('keygen', 'publisher.pem', 'app.pem');
  const release = await inspect('v2.cjs');
  await fs.rename('v2.cjs', release.sha256 + '.blob');
  await fs.writeFile('image.json', JSON.stringify(release));
  sign('sign', 'publisher.pem', id, '2', 'image.json', 'node.qsu');
  await fs.unlink('publisher.pem');
  assert.equal(JSON.parse(sign('verify', 'app.pem', id, 'node.qsu')).version, 2);
  const options = {
    id, source: process.argv[2] || 'node.qsu', publicKey: await fs.readFile('app.pem', 'utf8'),
    baseFile: path.resolve('v1.cjs'), assetDir: '.', extension: '.cjs',
    cacheDir: './state', intervalMs: 0, observeMs: 50,
    launch: ({ file, folder }) => spawn(process.execPath, [file],
      { cwd: folder, stdio: ['pipe', 'pipe', 'inherit'] }),
  };
  let snapshot;
  const app = await openDesktop(options);
  try {
    const withdrawn = new AbortController();
    withdrawn.abort();
    await assert.rejects(app.check({ signal: withdrawn.signal }), { name: 'AbortError' });
    assert.equal(app.status().updater.highestVersion, 1);
    const edit = await app.job({ op: 'edit', text: '已安装的应用' });
    assert.equal(await app.check(), 'activated');
    const read = await app.job({ op: 'inspect' });
    assert.equal(read.version, 2);
    assert.notEqual(edit.pid, read.pid);
    assert.deepEqual(read.result.state, edit.result);
    snapshot = app.checkpoint();
    assert.deepEqual(snapshot.state, edit.result);
    console.log('PASS npm install, signed reference, check, state, PIDs', edit.pid, read.pid);
  } finally { await app.close(); }
  const resumed = await openDesktop({ ...options, initial: snapshot });
  try {
    assert.equal(resumed.status().version, 2);
    assert.equal(await resumed.check(), 'unchanged');
    assert.deepEqual((await resumed.job({ op: 'inspect' })).result.state, snapshot.state);
  } finally { await resumed.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
