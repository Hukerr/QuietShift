'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { generateKeyPairSync, createHash } = require('node:crypto');
const { encode } = require('../node/wire.cjs');

const { component } = require('./releases.cjs');
function build(out) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Requires Windows x64');
  const cwd = path.join(__dirname, 'host');
  const target = path.resolve(process.env.CARGO_TARGET_DIR || path.join(cwd, 'target'));
  fs.mkdirSync(out, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  fs.writeFileSync(path.join(out, 'chat.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  for (const version of [1, 2, 3, 4]) {
    const args = ['build', '--release', '--locked', '--target-dir', target];
    if (version > 1) args.push('--features', 'v' + version);
    execFileSync('cargo', args, { cwd, stdio: 'inherit' });
    const file = fs.readFileSync(path.join(target, 'release', 'quietshift-chat.exe'));
    const dest = version === 1 ? 'chat.exe' : 'v' + version + '.qsu';
    fs.writeFileSync(path.join(out, dest), version === 1 ? file : encode(component, version, file, privateKey));
    console.log(dest, file.length, createHash('sha256').update(file).digest('hex'));
  }
}

if (require.main === module) build(path.resolve(process.argv[2] || path.join(__dirname, 'build')));
module.exports = { component };
