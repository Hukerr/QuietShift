'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { packApp, validateApp } = require('./image.cjs');

function init(root) {
  const appFile = path.join(root, 'package.json');
  const project = createRequire(appFile);
  if (!fs.existsSync(appFile)) throw Error('Run quietshift init beside package.json');
  const pkg = JSON.parse(fs.readFileSync(appFile, 'utf8'));
  if (!pkg.devDependencies?.electron && !pkg.dependencies?.electron) {
    throw Error('Electron was not detected in package.json. Declare and install electron@>=38 first.');
  }
  for (const name of ['quietshift', 'quietshift-electron', 'electron']) {
    let file;
    try { file = project.resolve(name + '/package.json'); }
    catch { throw Error('Missing project dependency: ' + name); }
    const version = JSON.parse(fs.readFileSync(file, 'utf8')).version;
    if (name === 'electron' ? !(parseInt(version, 10) >= 38) : !/^0\.6\./.test(version)) {
      throw Error('Unsupported ' + name + ' version ' + version);
    }
  }
  const main = String(pkg.main || 'index.js').replace(/^\.\//, '');
  if (!Array.isArray(pkg.files)) throw Error('Declare the exact application files in package.json files.');
  const files = [...pkg.files];
  if (!files.includes(main)) files.unshift(main);
  const pages = files.filter(name => typeof name === 'string' && name.endsWith('.html'));
  if (pages.length !== 1 || !/\.(?:js|cjs)$/.test(main) || main.endsWith('.js') && pkg.type === 'module') {
    throw Error('Expected a CommonJS entry and one .html in an explicit package.json files list.');
  }
  // Only exact paths are supported. Never crawl a project tree for signing.
  for (const file of files) {
    if (typeof file !== 'string' || path.isAbsolute(file) || file.includes('\\') ||
        file.split('/').some(s => !s || s === '.' || s === '..') ||
        /[*?{}\[\]:]|\.(?:pem|key|p12|pfx|env|qsu|qsapp)$/i.test(file) ||
        !fs.existsSync(path.join(root, file)) || !fs.lstatSync(path.join(root, file)).isFile()) {
      throw Error('List only application files, without globs or secrets. Check ' + String(file));
    }
  }
  const id = String(pkg.name || 'editor').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 80);
  const config = {
    runtime: { appId: 'local.' + id + '.' + process.platform + '.' + process.arch,
      version: 1, updateUrl: './quietshift/feed/latest.qsu', autoCheck: true, checkInterval: 1800000,
      idleTime: 2000, autoRollback: true },
    release: { directory: './quietshift/feed' },
    image: { transfer: 'auto', main, page: pages[0], files, hooks: 'quietshift/hooks.js' },
  };
  const dest = path.join(root, 'quietshift');
  if (fs.existsSync(dest)) throw Error('quietshift already exists. No files changed.');
  const temp = fs.mkdtempSync(path.join(root, 'quietshift-init-'));
  try {
    for (const name of ['hooks.js', 'start.cjs', 'preview.cjs']) {
      fs.copyFileSync(path.join(__dirname, 'templates', name), path.join(temp, name));
    }
    fs.writeFileSync(path.join(temp, '.gitignore'), '.release/\nfeed/\nbase.qsapp\nbase.qsapp.blocks/\n');
    fs.writeFileSync(path.join(temp, 'config.json'), JSON.stringify(config, null, 2) + '\n');
    // Validate the full list, symlinks, HTML and the size budget before installing.
    validateApp({ ...config.image, root, version: 1, hooks: path.basename(temp) + '/hooks.js' });
    fs.renameSync(temp, dest);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  console.log('Electron detected. Created quietshift/config.json, hooks.js, start.cjs and preview.cjs.');
  console.log('Check createWindow({show, preload}), image.files and the state hooks before testing.');
  console.log('Preview: node quietshift/preview.cjs');
  console.log('Release: quietshift build, quietshift sign, quietshift publish');
}

module.exports = function run(command, args) {
  const root = process.cwd();
  if (command === 'init' && !args.length) return init(root);
  if (command === 'pack' && args.length === 2 && /^[1-9][0-9]*$/.test(args[0])) {
    const { image } = JSON.parse(fs.readFileSync(path.join(root, 'quietshift/config.json'), 'utf8'));
    if (fs.existsSync(args[1])) throw Error('EEXIST: output already exists');
    const bytes = packApp({ ...image, root, version: Number(args[0]), blockDir: args[1] + '.blocks', seedDir: null });
    fs.writeFileSync(args[1], bytes, { flag: 'wx', mode: 0o600 });
    console.log('Packed', args[1], bytes.length);
    return;
  }
  if (command === 'pack' || command === 'init') throw Error('Usage: quietshift init | quietshift pack VERSION OUTPUT.qsapp');
  return require('./release.cjs').run(root, command, args);
};
