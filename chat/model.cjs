'use strict';

const path = require('node:path');
const net = require('node:net');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');

class ModelError extends Error {}

async function openLocal(home, threads = 3) {
  const reserve = net.createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const { port } = reserve.address();
  await new Promise(resolve => reserve.close(resolve));
  const url = 'http://127.0.0.1:' + port + '/v1/chat/completions';
  const key = randomBytes(32).toString('hex');
  const guard = fork(path.join(__dirname, 'guard.cjs'), [], {
    windowsHide: true, silent: true, env: { ...process.env, QS_CHAT_KEY: '' },
  });
  let ended = false, pid;
  const done = new Promise(resolve => {
    guard.on('error', () => { ended = true; resolve(); });
    guard.once('exit', () => { ended = true; resolve(); });
  });
  async function close() {
    if (guard.connected) guard.disconnect();
    await done;
  }
  guard.on('message', info => { pid = info.pid; });
  guard.send({ home: path.resolve(home), port, key, threads });
  const until = Date.now() + 60000;
  while (Date.now() < until && !ended) {
    await delay(100);
    if (!pid) continue;
    try {
      const response = await fetch(new URL('/v1/models', url), {
        headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(1200), redirect: 'error',
      });
      if (response.ok && (await response.json()).data?.some(m => m.id === 'Qwen2.5-0.5B-Instruct')) {
        return { url, key, model: 'Qwen2.5-0.5B-Instruct', local: true, budget: 7000, pid, close };
      }
      await response.body?.cancel();
    } catch { /* still loading the model */ }
  }
  await close();
  throw Error('无法启动本地推理引擎，请检查模型和运行库');
}

function endpoint({ url, key = '', model, budget = 32000 }) {
  const target = new URL(url);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname);
  if ((target.protocol !== 'https:' && !(target.protocol === 'http:' && local)) ||
      target.username || target.password || target.hash || !model || model.length > 120 ||
      typeof model !== 'string' || /[\x00-\x1f]/u.test(model)) {
    throw Error('请提供 HTTPS 或本机接口地址与模型名');
  }
  if (!Number.isSafeInteger(budget) || budget < 256 || budget > 500000) throw Error('上下文预算无效');
  return { url: target.href, key, model, local, budget, close: async () => {} };
}

// A network read can split a code point, CRLF, one JSON object or several
// SSE frames. Only dispatch after the event separator. Require [DONE].
async function* events(body, inspect) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', data = [], bytes = 0, size = 0;
  for await (const block of body) {
    inspect?.(block);
    bytes += block.length;
    if (bytes > 32 * 1024 * 1024) throw new ModelError('响应过大');
    text += decoder.decode(block, { stream: true });
    let index;
    while ((index = text.search(/[\r\n]/)) !== -1) {
      if (text[index] === '\r' && index === text.length - 1) break;
      const line = text.slice(0, index);
      text = text.slice(index + (text.startsWith('\r\n', index) ? 2 : 1));
      if (!line) {
        if (data.length) yield data.join('\n');
        data = [];
        size = 0;
      } else if (line === 'data' || line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
        size += line.length;
      }
      if (size > 512 * 1024) throw new ModelError('模型事件过大');
    }
    if (text.length > 512 * 1024) throw new ModelError('模型事件过大');
  }
  decoder.decode();
}

async function complete(provider, messages, signal, append, probe = {}) {
  const timeout = new AbortController();
  let timer;
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(), provider.timeout || 90000);
  }
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (provider.key) headers.Authorization = 'Bearer ' + provider.key;
  const options = {
    model: provider.model, stream: true, messages,
    ...(provider.pid ? { max_tokens: 900, temperature: 0.35, seed: 37 } : {}),
  };
  arm();
  try {
    probe.request?.(options);
    const response = await fetch(provider.url, {
      method: 'POST', headers, body: JSON.stringify(options), redirect: 'error',
      signal: AbortSignal.any([timeout.signal, signal]),
    });
    if (!response.ok || !response.headers.get('content-type')?.match(/^text\/event-stream(?:;|$)/i)) {
      await response.body?.cancel();
      throw new ModelError('模型接口未返回事件流，HTTP ' + response.status);
    }
    let finish = '', any = false;
    for await (const value of events(response.body, block => { arm(); probe.bytes?.(block); })) {
      signal.throwIfAborted();
      if (value.trim() === '[DONE]') {
        if (!any) throw new ModelError('模型没有返回文字');
        if (finish && finish !== 'stop' && finish !== 'length') throw new ModelError('回答未正常结束');
        return finish === 'length' ? 'limit' : 'complete';
      }
      const data = JSON.parse(value);
      if (data.error || !Array.isArray(data.choices)) throw new ModelError('模型返回了异常事件');
      const choice = data.choices.find(c => (c.index ?? 0) === 0);
      if (!choice) continue;
      const part = choice.delta?.content;
      if (part != null && typeof part !== 'string') throw new ModelError('仅支持文本事件流');
      if (part) { append(part); any = true; }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    throw new ModelError('连接提前结束，已保留部分回复');
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (timeout.signal.aborted) throw new ModelError('等待模型超时，已保留部分回复');
    if (error instanceof ModelError) throw error;
    throw new ModelError('模型连接中断或数据无效，已保留部分回复');
  } finally { clearTimeout(timer); }
}

module.exports = { openLocal, endpoint, complete };
