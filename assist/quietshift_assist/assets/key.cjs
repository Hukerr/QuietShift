'use strict';
// The caller supplies an external file. Only the public key is installed.
const fs = require('node:fs');
const path = require('node:path');
const { createPrivateKey, createPublicKey, generateKeyPairSync } = require('node:crypto');
const file = process.argv[2];
const root = fs.realpathSync.native(__dirname);
const parent = fs.realpathSync.native(path.dirname(file));
const real = path.join(parent, path.basename(file));
const inside = path.relative(root, real);
if (!path.isAbsolute(file) || path.relative(real, file) ||
    !(inside.startsWith('..' + path.sep) || path.isAbsolute(inside))) throw Error('Supply an external key path');
const dest = path.join(root,'quietshift','release.pem');
const before = fs.lstatSync(real, { throwIfNoEntry:false });
if (!before) {
  if (fs.existsSync(dest)) throw Error('Restore the original private key');
  const key = generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'});
  fs.writeFileSync(real,key,{flag:'wx',mode:0o600});
} else if (!before.isFile() || before.nlink !== 1 || before.size > 8192) throw Error('Invalid private key');
const secret = createPrivateKey(fs.readFileSync(real));
if (secret.asymmetricKeyType !== 'ed25519') throw Error('Expected Ed25519');
const pub = createPublicKey(secret).export({type:'spki',format:'pem'});
if (!fs.existsSync(dest)) fs.writeFileSync(dest,pub,{flag:'wx'});
else if (fs.readFileSync(dest,'utf8') !== pub) throw Error('Wrong key');
