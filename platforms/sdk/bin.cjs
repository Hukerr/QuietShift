#!/usr/bin/env node
'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const { validateId, commit } = require('quietshift/engine/wire.cjs');
const { names } = require('./image.cjs');
const { run } = require('./release.cjs');

async function setup(root, appId, args) {
  const creating = appId !== undefined;
  const mixed = creating && args.at(-1) === '--mixed';
  if (mixed) args.pop();
  const [framework, ...files] = args;
  const entry = files[0];
  names(framework, entry, files);
  const home = path.join(root, 'quietshift');
  const config = path.join(home, 'config.json');
  let json;
  if (creating) {
    validateId(appId);
    json = { runtime: { appId, version: 1, updateUrl: 'quietshift/feed/latest.qsu',
      frameworks: mixed ? ['python', 'tauri'] : [framework] }, release: { directory: 'quietshift/feed' } };
    await fs.mkdir(home, { mode: 0o700 });
  } else {
    if (path.relative(home, await fs.realpath(home))) throw Error('Linked project directory');
    const stat = await fs.lstat(config);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 262144) throw Error('Unsafe config');
    json = JSON.parse(await fs.readFile(config));
    if (!json.runtime.frameworks.includes(framework)) throw Error('Framework not enabled at installation');
  }
  json.image = { framework, entry, files };
  await commit(config, Buffer.from(JSON.stringify(json, null, 2) + '\n'));
  if (creating) {
    await fs.writeFile(path.join(home, '.gitignore'), '.release/\nfeed/\n', { flag: 'wx' });
  }
  console.log(JSON.stringify({ appId: json.runtime.appId, ...json.image, config: 'quietshift/config.json' }));
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') return console.log([
    'quietshift-native init APP_ID (python|tauri) ENTRY [FILE ...] [--mixed]',
    'quietshift-native target (python|tauri) ENTRY [FILE ...]',
    'quietshift-native build [--base|VERSION]',
    'quietshift-native sign',
    'quietshift-native publish [--dir FOLDER]',
    'quietshift-native rollback VERSION',
    'quietshift-native history [--verify]',
    'quietshift-native serve --cert SERVER.pem --key SERVER.key [--port PORT]',
    'quietshift-native start [--python ABSOLUTE_PATH]',
  ].join('\n'));
  if (cmd === '--version') return console.log(require('./package.json').version);
  const root = await fs.realpath('.');
  if (cmd === 'init') {
    if (!args.length) throw Error('Supply an application id and host');
    return setup(root, args.shift(), args);
  }
  if (cmd === 'target') return setup(root, undefined, args);
  if (cmd === 'start' && (!args.length || args.length === 2 && args[0] === '--python')) {
    const { openProject } = require('./index.cjs');
    const app = await openProject({ root, python: args[1], onPhase: s => {
      if (s.failed) process.exitCode = 1;
      console.log(JSON.stringify({ phase: s.phase, pid: s.pid, version: s.version }));
    } });
    for (const sig of ['SIGINT','SIGTERM']) process.once(sig, () => app.close().catch(console.error));
    return;
  }
  if (!['build','sign','publish','rollback','history','serve'].includes(cmd)) throw Error('Invalid native command');
  await run(root, cmd, args);
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
