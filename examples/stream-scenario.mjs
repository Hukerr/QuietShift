// This scenario uses only public SDK APIs, a local publisher and real HTTP clients.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { streamHost } from './stream-host.mjs';

const run = promisify(execFile);
const id = 'example.stream.formatter.v1';
const frames = (version, prefix) => ['one', 'two', 'three'].map(word => ({ version, text: prefix + word }));

async function* readReply(url, signal) {
  const response = await fetch(url, { signal });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        assert.ok(line.startsWith('data: '));
        yield JSON.parse(line.slice(6));
      }
    }
    assert.equal(buffer, '');
  } finally {
    await reader.cancel().catch(error => { if (!signal.aborted) throw error; });
    reader.releaseLock();
  }
}

async function collect(stream) {
  const result = [];
  for await (const frame of stream) result.push(frame);
  return result;
}

export async function scenario(openUpdater, cli) {
  const dir = await mkdtemp(join(tmpdir(), 'quietshift-stream-'));
  const publisher = (...args) => run(process.execPath, [cli, ...args], { cwd: dir, timeout: 10000 });
  const source = join(dir, 'latest.qsu');
  const publish = async (version, prefix) => {
    await writeFile(join(dir, 'rules.json'), JSON.stringify({ prefix }));
    await publisher('sign', 'private.pem', id, String(version), 'rules.json', 'latest.qsu');
  };
  const disposed = [], errors = [];
  let server, updater, resume, cancelled;
  const hold = new Promise(resolve => { resume = resolve; });
  const stopped = new Promise(resolve => { cancelled = resolve; });
  const deadline = AbortSignal.timeout(20000);
  let requests = 0;
  // Pause replies 1 and 3 at the first token. No timing assumptions about the network.
  async function* tokens(signal) {
    const request = ++requests;
    try {
      yield 'one';
      if (request === 1 || request === 3) {
        deadline.throwIfAborted();
        signal.throwIfAborted();
        await Promise.race([hold, once(signal, 'abort'), once(deadline, 'abort')]);
        deadline.throwIfAborted();
        signal.throwIfAborted();
      }
      yield 'two';
      yield 'three';
    } finally {
      if (request === 3 && signal.aborted) cancelled();
    }
  }

  try {
    await publisher('keygen', 'private.pem', 'public.pem');
    updater = await openUpdater({
      id, source, cacheDir: join(dir, 'cache'), publicKey: await readFile(join(dir, 'public.pem'), 'utf8'),
      fallback: { prefix: 'old-' }, baseVersion: 1, intervalMs: 0,
      prepare(bytes) {
        const rule = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (typeof rule.prefix !== 'string') throw Error('Missing prefix');
        return rule;
      },
      dispose: (_, v) => disposed.push(v),
      onError: error => errors.push(error),
    });
    server = streamHost(updater, tokens, error => errors.push(error));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/reply';
    const old = readReply(url, deadline);
    const first = (await old.next()).value;
    assert.deepEqual(first, frames(1, 'old-')[0]);
    await publish(2, 'new-');
    assert.equal(await updater.check(), 'activated');
    assert.deepEqual(await collect(readReply(url, deadline)), frames(2, 'new-'));
    console.log('New reply finished on v2 while v1 is still streaming.');

    const interrupt = new AbortController();
    deadline.throwIfAborted();
    deadline.addEventListener('abort', () => interrupt.abort(), { once: true });
    const abandoned = readReply(url, interrupt.signal);
    assert.deepEqual((await abandoned.next()).value, frames(2, 'new-')[0]);
    await publish(3, 'bad-');
    const bytes = await readFile(source);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(source, bytes);
    await assert.rejects(updater.check(), /signature/i);
    assert.deepEqual(await collect(readReply(url, deadline)), frames(2, 'new-'));
    await publish(4, 'last-');
    assert.equal(await updater.check(), 'activated');
    assert.deepEqual(disposed, []);
    assert.deepEqual(await collect(readReply(url, deadline)), frames(4, 'last-'));
    interrupt.abort();
    await abandoned.return();
    await Promise.race([stopped, once(deadline, 'abort')]);
    deadline.throwIfAborted();
    console.log('Damaged v3 rejected. Disconnected v2 client stopped its generator.');
    resume();
    assert.deepEqual([first, ...await collect(old)], frames(1, 'old-'));
    await updater.close();
    assert.deepEqual(disposed, [2, 1, 4]);
    assert.deepEqual(errors, []);
    console.log('PASS all v1 frames in order. Released once each:', disposed.join(', '));
  } finally {
    resume();
    server?.close();
    server?.closeAllConnections();
    await updater?.close();
    await rm(dir, { recursive: true, force: true });
  }
}
