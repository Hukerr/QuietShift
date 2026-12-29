'use strict';

// Integration-only handlers. Test endpoints and files are fixed by the harness,
// no executable, path, credentials or URL are ever taken from a renderer.
const fs = require('node:fs');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { pipeline } = require('node:stream/promises');
const { complete } = require('./model.cjs');
const config = require('./workload.json');
const block = 256 * 1024;
const source = '../sample.bin';

function start({ key, type }) {
  fs.appendFileSync('effects.jsonl', JSON.stringify({ key, type, worker: process.pid }) + '\n');
}
exports.answer = async function answer(_, context) {
  start(context);
  const { emit, signal } = context;
  const status = await complete({ model: config.model, pid: config.modelPid, url: config.url + '/answer' },
    [{ role: 'user', content: config.prompt }], signal, chunk => emit(chunk));
  return { status };
};
exports.upload = async function upload(_, context) {
  start(context);
  const { signal, emit, key } = context;
  async function* bytes() {
    let sent = 0;
    for await (const data of fs.createReadStream(source, { highWaterMark: block, signal })) {
      yield data;
      emit(sent += data.length);
      await delay(36, undefined, { signal });
    }
  }
  const reply = await fetch(config.url + '/upload', { method: 'PUT', redirect: 'error', body: bytes(),
    headers: { 'Content-Length': String(config.size), 'Idempotency-Key': key }, duplex: 'half', signal });
  if (!reply.ok) throw Error('Upload failed');
  return reply.json();
};
exports.download = async function download(_, context) {
  start(context);
  const { emit, signal } = context;
  const response = await fetch(config.url + '/download', { signal, redirect: 'error' });
  if (!response.ok) throw Error('Download failed');
  let received = 0, last = 0;
  const sha = createHash('sha256');
  await pipeline(response.body, async function* count(chunks) {
    for await (const part of chunks) {
      received += part.length;
      sha.update(part);
      if (received - last >= block || received === config.size) emit(last = received);
      yield part;
    }
  }, fs.createWriteStream('download.bin', { flags: 'wx' }), { signal });
  if (received !== config.size) throw Error('Truncated download');
  return { bytes: received, sha256: sha.digest('hex') };
};
exports.video = async function video(_, context) {
  start(context);
  const { emit, signal } = context;
  const child = spawn(config.ffmpeg, [
    '-nostdin', '-v', 'error', '-stats_period', '0.25', '-progress', 'pipe:1',
    '-re', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24', '-frames:v', '480',
    '-c:v', 'mpeg4', '-threads', '2', '-q:v', '4', '-pix_fmt', 'yuv420p', '-n', 'export.mp4',
  ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const closed = once(child, 'close');
  const abort = () => child.kill();
  signal.addEventListener('abort', abort);
  let frame = 0;
  try {
    const lines = createInterface({ input: child.stdout });
    await Promise.all([closed, (async () => {
      for await (const line of lines) {
        const next = Number(/^frame=(\d+)$/.exec(line)?.[1]);
        if (next > frame) emit(frame = next);
      }
    })()]);
    signal.throwIfAborted();
    if (child.exitCode !== 0 || frame !== 480) throw Error('Export failed');
    return { frame, pid: child.pid };
  } finally {
    signal.removeEventListener('abort', abort);
    if (child.exitCode === null) child.kill();
  }
};
