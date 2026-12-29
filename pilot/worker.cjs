'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createHash, randomUUID } = require('node:crypto');
const engine = process.env.QS_PILOT_ENGINE || path.join(__dirname, 'engine');
const { openLocal, complete } = require(path.join(engine,'model.cjs'));

function receipt(key, kind) {
  // Opening a second time for the same effect is a hard error even after a crash.
  if (!/^(chat|file)-[a-f0-9]{32}$/.test(key)) throw Error('Bad task id');
  fs.writeFileSync(key + '.receipt', JSON.stringify({ key, kind, pid: process.pid }), { flag: 'wx' });
}

async function chat(question, { key, emit, signal }) {
  if (typeof question !== 'string' || !question.trim() || question.length > 1500) throw Error('Invalid prompt');
  const ai = await openLocal(path.join(engine, 'ai'), 1);
  const hash = createHash('sha256');
  let chunks = 0, chars = 0;
  try {
    const finish = await complete(ai, [{ role:'user', content:question }], signal, text => {
      emit(text);
      chunks++;
      chars += [...text].length;
      hash.update(text);
    }, { request: () => receipt(key, 'chat'),
      bytes: process.env.QS_TEST_SSE === '1' ? raw => fs.appendFileSync(key + '.sse', raw) : undefined });
    return { chunks, chars, sha256: hash.digest('hex'), finish, engine: ai.pid };
  } finally { await ai.close(); }
}

async function file(_, { key, signal, emit }) {
  // Local test origin with a finite, reproducible payload and backpressure.
  // Neither the window nor a signed release chooses a URL or a destination.
  const ticket = '/' + randomUUID();
  const part = key + '.part', block = 256 * 1024, size = block * 256;
  const server = http.createServer((req, res) => {
    if (req.url !== ticket || req.method !== 'GET') return res.writeHead(404).end();
    async function write() {
      receipt(key, 'file');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': size });
      for (let i = 0; i < 256 && !res.destroyed; i++) {
        signal.throwIfAborted();
        if (!res.write(Buffer.alloc(block, i))) await once(res, 'drain', {signal});
        await delay(90, null, { signal });
      }
      res.end();
    }
    write().catch(() => res.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let handle;
  try {
    const url = 'http://127.0.0.1:' + server.address().port + ticket;
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok || Number(response.headers.get('content-length')) !== size) throw Error('Incomplete sample');
    handle = fs.openSync(part, 'wx');
    let n = 0, last = 0;
    const hash = createHash('sha256');
    for await (const data of response.body) {
      signal.throwIfAborted();
      if (fs.writeSync(handle, data) !== data.length) throw Error('Short write');
      hash.update(data);
      n += data.length;
      if (n - last >= block || n === size) emit(last = n);
    }
    const sha256 = hash.digest('hex');
    if (n !== size || sha256 !== '8cdd304b881a6fd5ff4fcae6abb5457d4dfdca3f5725d34e4c58c3a6bc7a1d34') throw Error('Corrupt sample');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(part, key + '.bin');
    return { bytes:n, sha256 };
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
    fs.rmSync(part, { force:true });
    server.close();
    server.closeAllConnections();
  }
}

module.exports = { chat, file };
