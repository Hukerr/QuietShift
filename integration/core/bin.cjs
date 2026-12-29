#!/usr/bin/env node
'use strict';

const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const [command, ...args] = process.argv.slice(2);

async function main() {
  if (!command || command === '--help' || command === '-h') {
    console.log([
      'quietshift init',
      'quietshift build [VERSION | --base]',
      'quietshift sign',
      'quietshift publish [--dir FOLDER]',
      'quietshift history [--verify]',
      'quietshift rollback VERSION',
      'quietshift serve --cert SERVER.pem --key SERVER.key [--port PORT]',
      'quietshift pack VERSION OUTPUT.qsapp',
      'quietshift keygen PRIVATE.pem PUBLIC.pem',
      'quietshift sign PRIVATE.pem COMPONENT VERSION INPUT OUTPUT.qsu',
      'quietshift verify PUBLIC.pem COMPONENT INPUT.qsu',
    ].join('\n'));
    return;
  }
  if (command === '--version' || command === '-v') return console.log(require('./package.json').version);
  if (['init','pack','build','publish','history','rollback','serve'].includes(command) ||
      (command === 'sign' && !args.length)) {
    const project = createRequire(resolve('package.json'));
    let adapter;
    try { adapter = project.resolve('quietshift-electron/cli.cjs'); }
    catch { throw Error('Install quietshift-electron@0.6.0 in this Electron project first.'); }
    if (require(project.resolve('quietshift-electron/package.json')).version !== require('./package.json').version) {
      throw Error('Use matching quietshift and quietshift-electron versions.');
    }
    return require(adapter)(command, args);
  }
  require('./engine/bin.cjs');
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
