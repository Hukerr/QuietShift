#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, createPrivateKey, generateKeyPairSync } = require('node:crypto');
const { validateId, publicKeys, decode, encode, readLocal, commit } = require('./wire.cjs');

async function sameFile(input, output) {
  if (path.resolve(input) === path.resolve(output)) return true;
  const a = await fs.stat(input, { bigint: true });
  try {
    const b = await fs.stat(output, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function main([command, ...args]) {
  if (command === 'keygen' && args.length === 2) {
    const [secret, pub] = args;
    const pair = generateKeyPairSync('ed25519');
    const handle = await fs.open(secret, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
      } finally { await handle.close(); }
      await fs.writeFile(pub, pair.publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
    } catch (error) {
      await fs.rm(secret, { force: true });
      throw error;
    }
    console.log('Created keys. Keep the private key out of the application and the feed.');
    return;
  }
  if (command === 'sign' && args.length === 5) {
    const [secret, id, number, input, output] = args;
    if (await sameFile(secret, output) || await sameFile(input, output)) throw Error('Use a separate output file');
    if (!/^[1-9][0-9]*$/.test(number)) throw new Error('Invalid release number');
    const key = createPrivateKey(await fs.readFile(secret));
    await commit(output, encode(id, Number(number), await readLocal(input), key));
    console.log('Signed', id, number, output);
    return;
  }
  if (command === 'verify' && args.length === 3) {
    const [pub, id, input] = args;
    validateId(id);
    const keys = publicKeys(await fs.readFile(pub));
    const raw = await readLocal(input);
    const { version, payloadBytes } = decode(raw, id, keys);
    console.log(JSON.stringify({ component: id, version, payloadBytes,
      bundleSha256: createHash('sha256').update(raw).digest('hex') }));
    return;
  }
  throw new Error('Usage: quietshift keygen PRIVATE.pem PUBLIC.pem\n' +
    '       quietshift sign PRIVATE.pem COMPONENT VERSION INPUT OUTPUT.qsu\n' +
    '       quietshift verify PUBLIC.pem COMPONENT INPUT.qsu');
}
main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
