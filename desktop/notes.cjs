'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

function suffix(kind) {
  if (kind === 'tauri') return '.exe';
  if (kind === 'electron') return '.cjs';
  throw Error('Expected tauri or electron');
}

function launcher({ from, to, electron, test = false, childStarted }) {
  return ({ file, folder, version }) => {
    const kind = version === 1 ? from : to;
    const env = { ...process.env, QS_NOTES_DIR: folder };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.QS_NOTES_TEST;
    if (test) env.QS_NOTES_TEST = '1';
    if (kind === 'electron' && !electron) throw Error('Set QS_ELECTRON to the Electron executable');
    const child = spawn(kind === 'electron' ? path.resolve(electron) : file,
      kind === 'electron' ? [file] : [], {
        cwd: folder, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: false, env,
      });
    childStarted?.(child, version);
    return child;
  };
}

module.exports = { launcher, suffix };
