'use strict';

const { join, resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { decode, publicKeys } = require('../node/wire.cjs');
const { component } = require('./releases.cjs');

const dir = resolve(process.argv[2] || join(__dirname, 'build'));
const keys = publicKeys(readFileSync(join(dir, 'chat.pem')));
const images = new Set();
for (let version = 1; version <= 4; version++) {
  let image;
  if (version === 1) image = readFileSync(join(dir, 'chat.exe'));
  else {
    const data = readFileSync(join(dir, 'v' + version + '.qsu'));
    const bundle = decode(data, component, keys);
    if (bundle.version !== version) throw Error('Wrong release number');
    image = bundle.body;
  }
  if (image.readUInt16LE(0) !== 0x5a4d || image.readUInt16LE(image.readUInt32LE(60) + 4) !== 0x8664) {
    throw Error('Expected a native Windows x64 image');
  }
  const digest = createHash('sha256').update(image).digest('hex');
  if (images.has(digest)) throw Error('Repeated image');
  images.add(digest);
  console.log('Windows x64 v' + version, digest);
}
