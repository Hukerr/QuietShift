'use strict';
// This worker never loads application code. Only the fixed SDK packages are executable.
const { parentPort, workerData } = require('node:worker_threads');
const { ensure, sha, plain, fileName } = require('./common.cjs');
const wire = require('quietshift/engine/wire.cjs');

function build({ kind, version, input, source, history, blocks, scratch, dry }) {
  const electron = kind === 'electron';
  const image = electron ? require('quietshift-electron/image.cjs') : require('quietshift-native/image.cjs');
  const chunks = electron ? require('quietshift-electron/blocks.cjs') : require('quietshift-native/blocks.cjs');
  let body;
  if (history) {
    const raw = plain(history.file);
    ensure(sha(raw) === history.hash, '历史包与发布记录不一致');
    const old = wire.decode(raw, history.id, wire.publicKeys(history.pem));
    ensure(old.version === history.version, '历史版本与记录不一致');
    body = image.reissue(old.body, old.version, version);
  } else {
    const { files, entry, page, hooks } = input;
    const args = { version, root: source, blockDir: scratch, seedDir: blocks };
    fileName(entry);
    if (electron) {
      fileName(page);
      fileName(hooks);
      ensure(files.includes(hooks) && entry !== hooks && page !== hooks, '请选择交接钩子文件');
      body = image.packApp({ ...args, transfer: 'blocks', main: entry, page, hooks,
        files: files.filter(name => name !== hooks) });
    } else {
      body = image.packApp({ ...args, framework: kind, entry, files });
    }
  }
  const doc = image.parseImage(body, version);
  ensure((doc.framework ?? 'electron') === kind, '框架不匹配');
  const checks=require('./preflight.cjs').inspect(doc,chunks.reader([blocks,scratch]),chunks.assemble);
  const copied = chunks.copy(doc, [blocks, scratch], dry ? undefined : blocks);
  if(!dry) chunks.copy(doc, [blocks]);
  const resources = [], hashes = new Set();
  let size = 0;
  for (const [name, value] of doc.entries) {
    if (typeof value === 'string') {
      // Ignore the SDK-generated release serial when comparing the source page.
      const raw = Buffer.from(Buffer.from(value, 'base64').toString('utf8').replace(
        '<script src="./quietshift-hooks.js" data-version="' + version + '"></script>\n</body>', '</body>'));
      resources.push({ name, size: raw.length, hash: sha(raw) });
      size += raw.length;
    } else {
      resources.push({ name, size: value.size, hash: value.sha256 });
      size += value.size;
      for (const [, hash] of value.blocks) hashes.add(hash);
    }
  }
  return { body, checks, resources, hashes: [...hashes], size, written: copied.writtenBytes,
    total: copied.resourceBytes, entry: doc.entry ?? doc.main, page: doc.page ?? '' };
}
try { parentPort.postMessage(build(workerData)); }
catch (e) {
  // Do not expose absolute paths or input excerpts.
  parentPort.postMessage({ error: e.code ? '文件无法读取或写入 (' + e.code + ')' :
    (e.name === 'SyntaxError' ? '资源格式不正确' : e.message.slice(0, 180)) });
}
