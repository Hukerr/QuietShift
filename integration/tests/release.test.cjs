'use strict';

// This test is copied into a consumer with BOTH packages installed from tarballs.
// All release operations use CLI processes. No SDK internals are imported.
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { createHash, verify, generateKeyPairSync } = require('node:crypto');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const cli = require.resolve('quietshift/bin.cjs');
const sha = raw => createHash('sha256').update(raw).digest('hex');

function fixture(t, label = 'project') {
  const root = fs.mkdtempSync(path.join(__dirname, '版本 空格-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 6 }));
  const app = path.join(root, label);
  fs.mkdirSync(app);
  const file = f => path.join(app, f);
  const q = name => file('quietshift/' + name);
  const read = name => fs.readFileSync(q(name));
  const exists = name => fs.existsSync(q(name));
  const home = path.join(root, 'home');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['NODE_OPTIONS','NODE_PATH','QUIETSHIFT_SIGNING_KEY']) delete env[k];
  const exec = (args, extra = []) => spawnSync(process.execPath, [...extra, cli, ...args], {
    cwd: app, env, encoding: 'utf8', timeout: 15000,
  });
  const run = (...args) => {
    const out = exec(args);
    assert.equal(out.status, 0, out.stdout + out.stderr);
    return args[0] === 'init' || args[0] === 'keygen' ? out.stdout : JSON.parse(out.stdout);
  };
  const fail = (args, regex) => {
    const out = exec(args);
    assert.equal(out.status, 1, JSON.stringify(out));
    assert.match(out.stderr, regex);
  };
  const change = data => fs.writeFileSync(file('editor.js'), data);
  fs.writeFileSync(file('package.json'), JSON.stringify({
    name: 'demo', main: 'main.cjs', devDependencies: { electron: '44.8.0' },
    scripts: { build: 'exit 99', prepublish: 'exit 98' }, files: ['main.cjs', 'index.html', 'editor.js'],
  }));
  fs.writeFileSync(file('main.cjs'), 'throw new Error("not a build script")');
  fs.writeFileSync(file('index.html'), '<body>旧版🍵</body>');
  change('BASE');
  run('init');
  const config = JSON.parse(read('config.json'));
  function decode(raw, version) {
    const header = Buffer.from('quietshift/1\n' + config.runtime.appId + '\n' + version + '\n');
    assert(verify(null, raw.subarray(64), read('release.pem'), raw.subarray(0, 64)));
    assert.deepEqual(raw.subarray(64, 64 + header.length), header);
    const image = JSON.parse(raw.subarray(64 + header.length));
    assert.equal(image.version, version);
    const contents = Object.fromEntries(image.entries.map(([f, b]) => [f, Buffer.from(b, 'base64').toString()]));
    assert.equal(contents['index.html'], '<body>旧版🍵<script src="./quietshift-hooks.js" data-version="' +
      version + '"></script>\n</body>');
    return contents;
  }
  const send = () => {
    run('build');
    const signed = run('sign');
    const published = run('publish');
    assert.equal(signed.sha256, published.sha256);
    assert.equal(sha(read('feed/latest.qsu')), published.sha256);
    return published;
  };
  return { root, app, file, read, env, exists, q, exec, run, fail, config, decode, change, send };
}

test('four commands, deterministic sign, public-only deployment, version history and forward rollback', t => {
  const { run, read, q, config, root, decode, change, fail, exists } = fixture(t);
  assert.equal(config.runtime.updateUrl, './quietshift/feed/latest.qsu');
  assert.equal(run('history').next, 2);
  const base = run('build', '--base');
  assert.equal(run('build', '--base').sha256, base.sha256);
  change('APP TWO');
  fail(['build', '--base'], /different base/);
  const draft = run('build');
  assert.equal(draft.version, 2);
  assert.equal(run('build').sha256, draft.sha256);
  fail(['publish'], /Missing signed release/);
  assert(!exists('feed'));
  const signed = run('sign');
  assert(signed.changed);
  assert(!run('sign').changed);
  assert.equal(run('history').live, null);
  const original = run('publish');
  assert.equal(original.sha256, signed.sha256);
  const latest = read('feed/latest.qsu');
  assert.equal(decode(latest, 2)['editor.js'], 'APP TWO');
  assert(!run('publish').changed);
  assert.equal(run('verify', q('release.pem'), config.runtime.appId, q('feed/latest.qsu')).version, 2);
  const mirror = path.join(root, '部署 副本');
  assert(run('publish', '--dir', mirror).changed);
  assert.deepEqual(fs.readdirSync(mirror).sort(), ['latest.qsu','versions']);
  assert.deepEqual(fs.readdirSync(path.join(mirror, 'versions')), ['2.qsu']);
  assert.deepEqual(fs.readFileSync(path.join(mirror, 'latest.qsu')), latest);
  assert.deepEqual(fs.readdirSync(q('feed')).sort(), ['latest.qsu', 'versions']);
  assert(!fs.readdirSync(q(''), { recursive: true }).some(s => s.endsWith('.key')));
  const signDir = path.join(root, 'home/.quietshift/signing');
  const secret = fs.readFileSync(path.join(signDir, fs.readdirSync(signDir)[0]));
  assert(secret.includes('PRIVATE KEY'));
  assert(!latest.includes('PRIVATE KEY') && !Object.values(decode(latest, 2)).some(s => s.includes('PRIVATE KEY')));
  change('APP THREE');
  assert.equal(run('build', '8').version, 8);
  run('sign');
  assert.equal(run('publish').previous, 2);
  fail(['build','8'], /exceed/);
  fail(['rollback','7'], /Missing signed release/);
  change('UNRELATED UNRELEASED CHANGES');
  assert.equal(run('rollback', '2').version, 9);
  assert.equal(decode(read('feed/latest.qsu'), 8)['editor.js'], 'APP THREE');
  run('sign');
  run('publish');
  assert.equal(decode(read('feed/latest.qsu'), 9)['editor.js'], 'APP TWO');
  run('rollback','1');
  run('sign');
  run('publish');
  assert.equal(decode(read('feed/latest.qsu'), 10)['editor.js'], 'BASE');
  const history = run('history');
  assert.deepEqual(history.releases.map(r => r.version), [1,2,8,9,10]);
  assert.equal(history.releases.filter(r => r.live).length, 1);
  assert.equal(history.live, 10);
  assert.equal(history.next, 11);
  assert.equal(history.build.restoredFrom, 1);
  assert.deepEqual(read('feed/versions/2.qsu'), latest);
});

test('empty argument defaults create a base and never replace a missing or mismatched private key', t => {
  const { send, q, read, env, root, app, run, fail, change } = fixture(t);
  const a = send();
  assert.equal(a.version, 2);
  change('v3');
  run('build');
  const credentials = path.join(root, 'home/.quietshift/signing');
  const privateFile = path.join(credentials, fs.readdirSync(credentials)[0]);
  const external = path.join(root, 'supplied.pem');
  fs.renameSync(privateFile, external);
  fail(['sign'], /Missing signing key/);
  env.QUIETSHIFT_SIGNING_KEY = path.join(root, 'not-there');
  fail(['sign'], /Missing signing key/);
  env.QUIETSHIFT_SIGNING_KEY = path.join(app, 'dev.key');
  fail(['sign'], /outside/);
  env.QUIETSHIFT_SIGNING_KEY = path.join(root, 'wrong.pem');
  run('keygen', env.QUIETSHIFT_SIGNING_KEY, path.join(root, 'wrong.pub'));
  const pub = read('release.pem');
  fail(['sign'], /does not match/);
  assert.deepEqual(read('release.pem'), pub);
  fs.renameSync(q('release.pem'), q('public.bak'));
  fail(['sign'], /Missing release.pem/);
  fs.renameSync(q('public.bak'), q('release.pem'));
  env.QUIETSHIFT_SIGNING_KEY = external;
  assert.equal(run('sign').version, 3);
  assert.equal(run('publish').version, 3);
  assert(!fs.existsSync(privateFile));
});

test('tampered drafts, changed inputs, corrupt history, serial overflow and mismatched IDs fail closed', t => {
  const { run, send, read, change, q, fail, config } = fixture(t);
  const v2 = send();
  for (const n of ['0', '1', '2', '01', '2.1', '-1', '9007199254740992']) fail(['build', n], /number|exceed/);
  run('build');
  change('DIFFERENT');
  fail(['sign'], /Sources changed/);
  run('build');
  fs.appendFileSync(q('.release/build.qsapp'), ' ');
  fail(['sign'], /Changed build/);
  run('build');
  run('sign');
  fs.appendFileSync(q('.release/signed/3.qsu'), ' ');
  fail(['publish'], /signature/);
  fail(['history'], /signature/);
  assert.equal(sha(read('feed/latest.qsu')), v2.sha256);
  fs.writeFileSync(q('config.json'), JSON.stringify({ ...config, runtime: { ...config.runtime, appId: 'wrong' } }));
  fs.unlinkSync(q('.release/signed/3.qsu'));
  fail(['publish'], /Wrong component/);
  fs.writeFileSync(q('config.json'), JSON.stringify(config));
  const base = read('base.qsapp');
  fs.appendFileSync(q('base.qsapp'), ' ');
  fail(['build'], /Changed base/);
  fs.writeFileSync(q('base.qsapp'), base);
  run('build', '9007199254740991');
  run('sign');
  run('publish');
  assert.equal(run('history').next, null);
  fail(['build'], /release number/);
  fs.writeFileSync(q('feed/versions/2.qsu'), 'broken');
  fail(['history'], /signature/);
});

test('external signing key can be offline during publish, and target must be dedicated and unlinked', t => {
  const { run, root, q, env, fail, app } = fixture(t);
  const key = path.join(root, 'project.key');
  run('keygen', key, q('release.pem'));
  env.QUIETSHIFT_SIGNING_KEY = key;
  run('build');
  run('sign');
  fs.unlinkSync(key);
  assert(run('publish').changed);
  const outside = path.join(root, 'target');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'index.html'), 'leave alone');
  fail(['publish','--dir',outside], /dedicated/);
  fail(['publish','--dir',app], /dedicated/);
  fail(['publish','--dir',root], /dedicated/);
  fail(['publish','--dir',q('.release')], /dedicated/);
  fail(['publish','--dir','https://example.org/'], /local/);
  const linked = path.join(root, 'link');
  fs.symlinkSync(outside, linked, 'junction');
  fail(['publish','--dir',linked], /linked/);
  fs.linkSync(q('feed/latest.qsu'), path.join(root, 'hardlink'));
  fail(['publish'], /unlinked/);
  assert.deepEqual(fs.readdirSync(outside), ['index.html']);
});

test('preexisting older launcher config has an explicit migration path with the same public key', t => {
  const { run, q, env, root, config, fail, read, decode } = fixture(t);
  delete config.release;
  config.runtime.updateUrl = './quietshift/latest.qsu';
  fs.writeFileSync(q('config.json'), JSON.stringify(config));
  fail(['build'], /runtime.updateUrl/);
  const key = path.join(root, 'secret.pem');
  run('keygen', key, q('release.pem'));
  env.QUIETSHIFT_SIGNING_KEY = key;
  config.runtime.updateUrl = './quietshift/feed/latest.qsu';
  fs.writeFileSync(q('config.json'), JSON.stringify(config));
  run('build','989');
  run('sign');
  run('publish');
  assert.equal(decode(read('feed/latest.qsu'), 989)['editor.js'], 'BASE');
  assert.equal(run('history').next, 990);
});

test('abrupt exit between archive and latest keeps the old feed usable and repeated publish repairs it', t => {
  const { run, root, read, q, send, exec, change, decode, fail } = fixture(t);
  send();
  const previous = read('feed/latest.qsu');
  change('READY');
  run('build');
  run('sign');
  const stop = path.join(root, 'exit.cjs');
  fs.writeFileSync(stop, [
    "const fs = require('node:fs/promises');",
    "const rename = fs.rename;",
    "fs.rename = (from, to) => require('node:path').basename(to) === 'latest.qsu'",
    "  ? process.exit(74) : rename(from, to);",
  ].join('\n'));
  const result = exec(['publish'], ['--require', stop]);
  assert.equal(result.status, 74, result.stderr);
  assert.deepEqual(read('feed/latest.qsu'), previous);
  assert.equal(decode(read('feed/versions/3.qsu'), 3)['editor.js'], 'READY');
  const state = run('history');
  assert.equal(state.live, 2);
  assert.equal(state.next, 4);
  assert(!state.releases.at(-1).live);
  assert.equal(run('publish').version, 3);
  assert.deepEqual(read('feed/latest.qsu'), read('feed/versions/3.qsu'));
  fs.unlinkSync(q('feed/latest.qsu'));
  assert(run('publish').changed);
  fs.writeFileSync(q('feed/versions/3.qsu'), previous);
  fail(['publish'], /Wrong archived release/);
  assert.equal(decode(read('feed/latest.qsu'), 3)['editor.js'], 'READY');
});

test('concurrent publishers, active lock and readers see only full verified snapshots', async t => {
  const { run, q, app, env, send, read, fail, change } = fixture(t);
  const initial = send();
  const lock = q('feed/.quietshift-' + process.pid + '-00000000-0000-0000-0000-000000000000.lock');
  fs.writeFileSync(lock, '');
  change('larger' + 'x'.repeat(300000));
  run('build');
  const next = run('sign');
  fail(['publish'], /already in use/);
  assert.equal(sha(read('feed/latest.qsu')), initial.sha256);
  fs.unlinkSync(lock);
  async function publish() {
    const child = spawn(process.execPath, [cli, 'publish'], { cwd: app, env, stdio: ['ignore','pipe','pipe'] });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; });
    child.stderr.on('data', b => { err += b; });
    const [code] = await once(child, 'close');
    return { out, err, code };
  }
  const observed = new Set([sha(read('feed/latest.qsu'))]);
  let done = false;
  const attempts = Promise.all(Array.from({ length: 5 }, publish)).finally(() => { done = true; });
  while (!done) {
    observed.add(sha(read('feed/latest.qsu')));
    await wait(2);
  }
  let advanced = 0;
  for (const result of await attempts) {
    if (!result.code) advanced += Number(JSON.parse(result.out).changed);
    else assert.match(result.err, /already in use/);
  }
  // Simultaneous lock claims may all back off. A retry must be safe.
  advanced += Number(run('publish').changed);
  assert.equal(advanced, 1);
  observed.add(sha(read('feed/latest.qsu')));
  assert.deepEqual(observed, new Set([initial.sha256, next.sha256]));
  assert.equal(run('history').live, 3);
});

test('two workspaces cannot replace the same deployed serial, replay an older one or switch identity', t => {
  const a = fixture(t, 'a');
  const b = fixture(t, 'b');
  const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  for (const p of [a,b]) {
    p.env.QUIETSHIFT_SIGNING_KEY = path.join(p.root, 'external.pem');
    fs.writeFileSync(p.env.QUIETSHIFT_SIGNING_KEY, key);
    p.change(p.app === a.app ? 'blue' : 'yellow');
    p.run('build');
    p.run('sign');
  }
  const target = path.join(a.root, 'external-feed');
  const dest = ['publish', '--dir', target];
  a.run(...dest);
  b.fail(dest, /Conflicting live/);
  b.run('build', '5');
  b.run('sign');
  const published = b.run(...dest);
  a.fail(dest, /downgrade/);
  const third = fixture(t);
  third.send();
  third.fail(dest, /signature/);
  assert.equal(sha(fs.readFileSync(published.file)), published.sha256);
  assert.deepEqual(fs.readdirSync(path.join(target, 'versions')).sort(), ['2.qsu','5.qsu']);
});

test('HTTPS server serves only validated latest, supports conditional GET and never reuses a stale ETag', async t => {
  let server, closed;
  // Stop the child before the cleanup hook tries to remove its working directory on Windows.
  t.after(async () => { if (server) { server.kill(); await closed; } });
  const { run, q, app, env, send, read, root, change } = fixture(t);
  const childProcess = require('node:child_process');
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const cert = childProcess.spawnSync(python, ['-B','-X','utf8','-c',
    'from pathlib import Path; from customer import certificate; import sys; certificate(Path(sys.argv[1]))', root],
    { cwd: __dirname, encoding: 'utf8', timeout: 10000 });
  assert.equal(cert.status, 0, cert.stderr);
  const pub = path.join(root, 'loopback.pem');
  const args = ['serve','--cert',pub,'--key',path.join(root, 'tls-key.pem'),'--port','0'];
  const first = send();
  server = spawn(process.execPath, [cli, ...args], { cwd: app, env, stdio: ['ignore','pipe','inherit'] });
  closed = once(server, 'exit');
  const output = require('node:readline').createInterface({ input: server.stdout });
  const line = await Promise.race([once(output, 'line'), closed.then(() => { throw Error('No server URL'); })]);
  const url = new URL(JSON.parse(line[0]).url);
  assert.equal(url.hostname, '127.0.0.1');
  const request = (method = 'GET', route = '/latest.qsu', tag) => new Promise((resolve, reject) => {
    const req = require('node:https').request({
      host: url.hostname, port: url.port, path: route, method, agent: false, timeout: 5000,
      ca: fs.readFileSync(pub), headers: typeof tag === 'object' ? tag : tag ? { 'If-None-Match': tag } : {},
    }, res => {
      const data = [];
      res.on('data', b => data.push(b));
      res.on('end', () => resolve({ status: res.statusCode, tag: res.headers.etag, body: Buffer.concat(data) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Error('Timeout'))).on('error', reject).end();
  });
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.tag, '"' + first.sha256 + '"');
  assert.deepEqual(response.body, read('feed/latest.qsu'));
  assert.equal((await request('HEAD')).body.length, 0);
  assert.equal((await request('GET', url.pathname, 'W/' + response.tag)).status, 304);
  assert.equal((await request('POST')).status, 405);
  for (const route of ['/','/config.json','/versions/2.qsu','/../release.pem','/%2e%2e/tls-key.pem','/latest.qsu?x']) {
    assert.equal((await request('GET', route)).status, 404);
  }
  change('new contents');
  const next = send();
  const updated = await request('GET', url.pathname, response.tag);
  assert.equal(updated.status, 200);
  assert.equal(sha(updated.body), next.sha256);
  const config = JSON.parse(read('config.json'));
  config.image.transfer = 'blocks';
  fs.writeFileSync(q('config.json'), JSON.stringify(config));
  const bytes = Buffer.alloc(192 * 1024, 37);
  change(bytes);
  send();
  const block = '/blocks/' + sha(bytes) + '.qsb';
  const whole = await request('GET', block);
  assert.equal(whole.tag, '"' + sha(bytes) + '"');
  assert(whole.body.equals(bytes));
  const range = { Range: 'bytes=377-', 'If-Range': whole.tag };
  const partial = await request('GET', block, range);
  assert.equal(partial.status, 206);
  assert(partial.body.equals(bytes.subarray(377)));
  assert.equal((await request('GET', block, { ...range, 'If-Range': '"wrong"' })).status, 200);
  assert.equal((await request('GET', block, { Range: 'bytes=555555-' })).status, 416);
  assert.equal((await request('GET', '/blocks/../latest.qsu')).status, 404);
  fs.writeFileSync(q('feed' + block), Buffer.alloc(bytes.length));
  assert.equal((await request('GET', block)).status, 503);
  fs.appendFileSync(q('feed/latest.qsu'), 'tamper');
  const broken = await request('GET', url.pathname, updated.tag);
  assert.equal(broken.status, 503);
  assert.equal(broken.body.length, 0);
  assert.equal(run('verify', q('release.pem'), first.appId, q('feed/versions/2.qsu')).version, 2);
});

test('persistent rename denial leaves old bytes until an explicit safe retry', t => {
  const { run, q, send, read, root, change, exec } = fixture(t);
  send();
  const old = read('feed/latest.qsu');
  change('new');
  run('build');
  run('sign');
  const block = path.join(root, 'block.cjs');
  fs.writeFileSync(block, [
    "const fs = require('node:fs/promises');",
    "const rename = fs.rename;",
    "fs.rename = async (a, b) => { if (require('node:path').basename(b) === 'latest.qsu') {",
    "  throw Object.assign(Error('busy destination'), { code: 'EPERM', syscall: 'rename' });",
    "} return rename(a, b); };",
  ].join('\n'));
  const result = exec(['publish'], ['--require', block]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /busy destination/);
  assert.deepEqual(read('feed/latest.qsu'), old);
  assert.deepEqual(fs.readdirSync(q('feed')).sort(), ['latest.qsu','versions']);
  assert.equal(run('publish').previous, 2);
  assert.deepEqual(read('feed/latest.qsu'), read('feed/versions/3.qsu'));
});

test('block releases publish only complete verified objects and roll back with the old file set', t => {
  const { run, fail, config, change, q, send, read, root } = fixture(t);
  config.image.transfer = 'blocks';
  fs.writeFileSync(q('config.json'), JSON.stringify(config));
  const base = Buffer.alloc(180000, 111);
  change(base);
  run('build', '--base');
  assert.equal(sha(read('base.qsapp.blocks/' + sha(base) + '.qsb')), sha(base));
  const v2 = Buffer.alloc(192000, 112);
  change(v2);
  const published = send();
  assert(published.transfer.resourceBytes > 192000);
  assert.equal(run('publish').transfer.writtenBytes, 0);
  const old = read('feed/latest.qsu');
  const v3 = Buffer.alloc(199999, 113);
  change(v3);
  run('build');
  run('sign');
  const local = q('.release/blocks/' + sha(v3) + '.qsb');
  fs.writeFileSync(local, Buffer.alloc(v3.length));
  fail(['publish'], /digest/);
  assert.deepEqual(read('feed/latest.qsu'), old);
  fs.writeFileSync(local, v3);
  const update = run('publish');
  assert.equal(update.transfer.writtenBytes, v3.length);
  assert.equal(run('history', '--verify').live, 3);
  fs.unlinkSync(q('.release/blocks/' + sha(v2) + '.qsb'));
  fail(['history', '--verify'], /Missing block/);
  assert.equal(run('rollback', '2').version, 4);
  run('sign');
  assert.equal(run('publish').transfer.writtenBytes, 0);
  const mirror = path.join(root, 'mirror');
  assert.equal(run('publish', '--dir', mirror).transfer.writtenBytes, published.transfer.writtenBytes);
  assert.deepEqual(fs.readFileSync(path.join(mirror, 'blocks', sha(v2) + '.qsb')), v2);
  assert.equal(run('history', '--verify').live, 4);
  run('rollback', '1');
  run('sign');
  assert.equal(run('publish').transfer.writtenBytes, base.length);
  assert.equal(run('history', '--verify').live, 5);
});
