'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { packApp, unpack } = require('../electron/image.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'qs-image-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, data) => fs.writeFileSync(path.join(root, name), data);
  fs.mkdirSync(path.join(root, 'ui'));
  put('ui/折页.html', '<body>汉字</body>');
  put('foo.cjs', 'module.exports = {};');
  put('hooks.js', 'capture()');
  put('publisher.pem', 'excluded key');
  put('icon.png', Buffer.from([255, 0, 4]));
  const options = { root, version: 4, main: 'foo.cjs', page: 'ui/折页.html',
    hooks: 'hooks.js', files: ['ui/折页.html', 'foo.cjs', 'icon.png'] };
  function load(raw, n = 4) {
    put('input.bin', raw);
    return unpack(path.join(root, 'input.bin'), root, n);
  }
  return { root, put, options, load };
}

test('bounded image round trip keeps binary files and adds hooks only in the image', t => {
  const { root, options, load } = fixture(t);
  const bytes = packApp(options);
  assert.deepEqual(bytes, packApp(options));
  const { main, page } = load(bytes);
  assert.equal(fs.readFileSync(page, 'utf8'), '<body>汉字<script src="./quietshift-hooks.js" data-version="4"></script>\n</body>');
  assert.equal(fs.readFileSync(path.join(root, options.page), 'utf8'), '<body>汉字</body>');
  assert.deepEqual(fs.readFileSync(path.join(root, 'app/icon.png')), Buffer.from([255, 0, 4]));
  assert.equal(fs.readFileSync(main, 'utf8'), 'module.exports = {};');
  assert(!fs.existsSync(path.join(root, 'app/publisher.pem')));
});

test('validate the allowlist again before creating files even for publisher-signed images', t => {
  const { options, load } = fixture(t);
  const image = JSON.parse(packApp(options));
  for (const name of ['../a', 'a/..', '/c', '\\evil', 'foo:ads', 'x//z', 'con.txt', 'x/com1.exe',
    'a.asar/member', 'ui/折页.HTML', 'foo.cjs/child', 'UI', 'x\\y', 'node_modules/fs.js', 'x.']) {
    assert.throws(() => load(JSON.stringify({ ...image, entries: [...image.entries, [name, '']] })), /image path/);
  }
  assert.throws(() => load(JSON.stringify(image), 3), /release number/);
  assert.throws(() => packApp({ ...options, version: '1.0' }), /integer/);
  assert.throws(() => packApp({ ...options, hooks: '../publisher.pem' }), /Unsafe/);
  assert.throws(() => packApp({ ...options, files: [...options.files, 'publisher.pem'] }), /secret/);
  assert.throws(() => packApp({ ...options, hooks: 'publisher.pem' }), /secret/);
  image.entries[0][1] = 'invalid!?';
  assert.throws(() => load(JSON.stringify(image)), /encoding/);
});

test('reject directory links, malformed pages and oversized files at build time', t => {
  const { root, put, options } = fixture(t);
  fs.symlinkSync(path.join(root, 'ui'), path.join(root, 'link'), 'junction');
  assert.throws(() => packApp({ ...options, files: [...options.files, 'link/折页.html'] }), /linked/);
  fs.linkSync(path.join(root, 'publisher.pem'), path.join(root, 'asset.bin'));
  assert.throws(() => packApp({ ...options, files: [...options.files, 'asset.bin'] }), /linked/);
  put('wrong.txt', '-----BEGIN PRIVATE KEY-----\nplaceholder\n-----END PRIVATE KEY-----');
  assert.throws(() => packApp({ ...options, files: [...options.files, 'wrong.txt'] }), /private key/);
  put('ui/折页.html', '<body>');
  assert.throws(() => packApp(options), /body/);
  put('ui/折页.html', '<body></body>');
  fs.truncateSync(path.join(root, 'icon.png'), 17 * 1024 * 1024);
  assert.throws(() => packApp(options), /oversized/);
});

test('large binary insertion resynchronizes, reuses previous blocks and round trips exactly', t => {
  const { root, put, options } = fixture(t);
  const first = require('node:crypto').randomBytes(20 * 1024 ** 2);
  const edit = Buffer.concat([Buffer.alloc(200 * 1024, 42), first]);
  const settings = { ...options, transfer: 'auto', blockDir: path.join(root, 'image.bin.blocks') };
  put('icon.png', first);
  const original = JSON.parse(packApp(settings));
  assert.equal(original.format, 'quietshift/electron/2');
  const blocks = image => image.entries.find(([key]) => key === 'icon.png')[1].blocks;
  const old = new Set(blocks(original).map(row => row[1]));
  put('icon.png', edit);
  const image = packApp(settings);
  const fresh = blocks(JSON.parse(image)).filter(([, hash]) => !old.has(hash));
  assert(fresh.reduce((sum, [size]) => sum + size, 0) < first.length / 4);
  assert(image.length < 20000);
  put('image.bin', image);
  unpack(path.join(root, 'image.bin'), root, 4);
  assert(fs.readFileSync(path.join(root, 'app/icon.png')).equals(edit));
});

test('block references reject invalid dimensions, paths, digest mismatch and missing blocks', t => {
  const { root, options, load } = fixture(t);
  const dir = path.join(root, 'input.bin.blocks');
  const image = JSON.parse(packApp({ ...options, transfer: 'blocks', blockDir: dir }));
  const resource = image.entries.find(([name]) => name === 'icon.png')[1];
  const [size, hash] = resource.blocks[0];
  for (const row of [[size,'../' + hash], [size, 1], [2 ** 31, hash], [size + 1, hash], [0,hash]]) {
    resource.blocks[0] = row;
    assert.throws(() => load(JSON.stringify(image)), /block/);
  }
  resource.blocks[0] = [size, hash];
  const reset = () => fs.rmSync(path.join(root, 'app'), { recursive: true });
  resource.sha256 = '0'.repeat(64);
  assert.throws(() => load(JSON.stringify(image)), /file digest/);
  reset();
  resource.sha256 = hash;
  const file = path.join(dir, hash + '.qsb');
  fs.writeFileSync(file, Buffer.alloc(size));
  assert.throws(() => load(JSON.stringify(image)), /block digest/);
  reset();
  fs.unlinkSync(file);
  assert.throws(() => load(JSON.stringify(image)), /Missing block/);
});
