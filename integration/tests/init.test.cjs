'use strict';

// Delivered test. Runs inside the independent project. Invoke only public entrypoints.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = process.cwd();
const cli = require.resolve('quietshift/bin.cjs');
function run(cwd, args, success, reason) {
  const out = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 15000 });
  assert.equal(out.status, success ? 0 : 1, out.stdout + out.stderr);
  if (reason) assert.match(out.stderr, reason);
  return out.stdout;
}

test('safe repeat, no project scripts and exact initial configuration', () => {
  const config = JSON.parse(fs.readFileSync('quietshift/config.json', 'utf8'));
  assert.deepEqual(config.image.files, require('./package.json').files);
  assert.equal(config.image.main, 'main.cjs');
  assert.equal(config.image.transfer, 'auto');
  assert.equal(config.runtime.version, 1);
  assert.equal(config.runtime.idleTime, 2000);
  assert.equal(config.runtime.autoRollback, true);
  const path = 'quietshift/hooks.js';
  const source = fs.readFileSync(path, 'utf8');
  fs.writeFileSync(path, source + '// local customization\n');
  try {
    run(root, ['init'], false, /already exists/);
    assert.equal(fs.readFileSync(path, 'utf8'), source + '// local customization\n');
  } finally { fs.writeFileSync(path, source); }
});

test('detect framework mismatch, unsupported ESM, bad files, secrets and ambiguous pages', () => {
  const dir = fs.mkdtempSync(path.join(root, 'fixture-'));
  try {
    const pkg = { ...require('./package.json'), files: ['main.cjs','index.html'] };
    fs.writeFileSync(path.join(dir, 'main.cjs'), 'throw Error("project code executed")');
    fs.writeFileSync(path.join(dir, 'index.html'), '<body></body>');
    fs.writeFileSync(path.join(dir, 'secret.pem'), 'test');
    for (const [overrides, reason] of [
      [{ devDependencies: {} }, /not detected/],
      [{ files: undefined }, /exact application files/],
      [{ type: 'module', main: 'main.js' }, /CommonJS/],
      [{ files: ['index.html','secret.pem'] }, /secrets/],
      [{ files: ['index.html','../index.html'] }, /CommonJS/],
      [{ files: ['index.html','missing.js'] }, /missing.js/],
    ]) {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, ...overrides }));
      run(dir, ['init'], false, reason);
      assert(!fs.existsSync(path.join(dir, 'quietshift')));
    }
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
    const missing = path.join(dir, 'node_modules/electron');
    fs.mkdirSync(missing, { recursive: true });
    fs.writeFileSync(path.join(missing, 'package.json'), '{"exports":{}}');
    run(dir, ['init'], false, /Missing project dependency: electron/);
    assert(!fs.existsSync(path.join(dir, 'quietshift')));
    fs.rmSync(missing, { recursive: true });
    run(dir, ['init'], true);
    assert(fs.existsSync(path.join(dir, 'quietshift/preview.cjs')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI image, keygen, sign and verify work together, never overwrite the image', () => {
  const dir = fs.mkdtempSync(path.join(root, 'cli-'));
  try {
    const image = path.join(dir, 'v2.qsapp');
    const secret = path.join(dir, 'secret.key'), pub = path.join(dir, 'public.pem'), out = path.join(dir, 'app.qsu');
    run(root, ['pack','02',image], false, /Usage/);
    run(root, ['pack','2',image], true);
    run(root, ['pack','3',image], false, /EEXIST/);
    assert.equal(JSON.parse(fs.readFileSync(image)).version, 2);
    run(root, ['keygen', secret, pub], true);
    run(root, ['sign', secret, 'sample', '2', image, out], true);
    const proof = JSON.parse(run(root, ['verify', pub, 'sample', out], true));
    assert.equal(proof.version, 2);
    assert.equal(proof.payloadBytes, fs.statSync(image).size);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
