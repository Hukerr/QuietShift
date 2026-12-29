'use strict';

// Deliberately do not call close(). Children must exit on stdin EOF.
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { openUpdater } = require('../../node');
const { openDesktop } = require('../sdk');

const pids = [];
openDesktop({
  ...JSON.parse(process.argv[2]), openUpdater, intervalMs: 0, timeoutMs: 4000,
  launch({ file, folder }) {
    const child = spawn(process.execPath, [file], { cwd: folder, stdio: ['pipe', 'pipe', 'ignore'] });
    pids.push(child.pid);
    return child;
  },
  onPhase({ phase }) {
    if (phase === 'observing') {
      writeFileSync(process.argv[3], JSON.stringify(pids));
      process.exit(76);
    }
  },
}).then(app => app.check()).then(() => process.exit(77), error => {
  console.error(error);
  process.exit(78);
});
