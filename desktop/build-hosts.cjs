'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function buildHosts(kind, directory) {
  const out = path.resolve(directory);
  fs.mkdirSync(out, { recursive: true });
  const host = path.join(__dirname, 'hosts', kind);
  if (kind === 'electron') {
    const resources = {};
    for (const name of ['index.html', 'style.css', 'view.js']) {
      resources[name] = fs.readFileSync(path.join(__dirname, 'ui', name), 'utf8');
    }
    resources['preload.cjs'] = fs.readFileSync(path.join(host, 'preload.cjs'), 'utf8');
    const source = fs.readFileSync(path.join(host, 'main.cjs'), 'utf8');
    const stats = fs.readFileSync(path.join(__dirname, 'features/statistics.js'), 'utf8');
    for (const version of [1, 2]) {
      const file = path.join(out, 'notes-v' + version + '.cjs');
      if (version === 2) resources['view.js'] = stats + '\n' + resources['view.js'];
      const image = "'use strict';\nmodule.notes = " + JSON.stringify({ version, resources }) + ';\n' + source;
      fs.writeFileSync(file, image);
      console.log(file);
    }
  } else if (kind === 'tauri') {
    if (process.platform !== 'win32') throw Error('This Tauri build targets Windows');
    const target = path.resolve(process.env.CARGO_TARGET_DIR || path.join(host, 'target'));
    for (const version of [1, 2]) {
      const args = ['build', '--locked', '--release', '--target-dir', target];
      if (version === 2) args.push('--features', 'second');
      execFileSync('cargo', args, { cwd: host, stdio: 'inherit' });
      const file = path.join(out, 'notes-v' + version + '.exe');
      fs.copyFileSync(path.join(target, 'release', 'quietshift-notes.exe'), file);
      console.log(file);
    }
  } else throw Error('Expected electron or tauri');
}

if (require.main === module) {
  buildHosts(process.argv[2], process.argv[3] || path.join(__dirname, 'build'));
}

module.exports = { buildHosts };
