'use strict';

const { createServer } = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

function query({ store, service, progress, canWrite }, msg) {
  const { op, id } = msg;
  const { provider } = service;
  switch (op) {
    case 'health': return store.one('SELECT 1 AS ok').ok === 1;
    case 'view': {
      const selected = Number(store.get('current'));
      const view = store.view({ id: selected, query: msg.query, archived: msg.archived });
      return {
        ...view, progress: progress(),
        model: { name: provider.model, label: provider.pid ? '本机离线模型' : new URL(provider.url).host,
          local: provider.local, budget: provider.budget },
      };
    }
    case 'list': return store.list(msg.query, msg.archived, msg.offset);
    case 'page': return store.page(id, msg.before);
    case 'file': return store.file(id, msg.file);
    case 'latest': return store.one('SELECT * FROM messages WHERE thread=? ORDER BY id DESC LIMIT 1', id) ?? null;
  }
  if (!canWrite()) throw Error('当前窗口尚未接管会话');
  switch (op) {
    case 'select': store.select(id); return id;
    case 'create': return store.create();
    case 'theme':
      if (!['light', 'dark'].includes(msg.value)) throw Error('主题不可用');
      store.set('theme', msg.value);
      return true;
  }
  if (id !== Number(store.get('current'))) throw Error('已切换会话，请重试');
  switch (op) {
    case 'change': store.change(id, msg.field, msg.value); break;
    case 'save': store.save(msg); break;
    case 'attach': return store.attach(id, msg.files);
    case 'detach': store.detach(id, msg.file); break;
    case 'send': return service.send(id, msg.draft);
    case 'stop': service.stop(id); break;
    default: throw Error('未知请求');
  }
  return true;
}

async function workspace({ store, service, progress, activePid, started, lab }) {
  const name = '\\\\.\\pipe\\quietshift-chat-' + randomBytes(20).toString('hex');
  const tickets = new Map();
  const clients = new Set();
  const server = createServer(socket => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(5000, () => socket.destroy());
    let owner;
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    lines.on('error', () => socket.destroy());
    lines.on('line', line => {
      if (!owner) {
        owner = tickets.get(line);
        if (!owner) return socket.destroy();
        tickets.delete(line);
        socket.setTimeout(0);
        return;
      }
      try {
        if (line.length > 1024 * 1024) throw Error('请求过大');
        const value = query({ store, service, progress, canWrite: () => owner.pid === activePid() },
          JSON.parse(line));
        socket.write(JSON.stringify({ value }) + '\n');
      } catch (error) {
        socket.write(JSON.stringify({ error: error.code?.startsWith('ERR_SQLITE') ?
          '本地数据库写入失败，请检查磁盘' : error.message }) + '\n');
      }
    });
  });
  server.listen(name);
  await once(server, 'listening');
  function launch({ file, folder, version }) {
    const ticket = randomBytes(32).toString('hex');
    const env = { ...process.env, QS_CHAT_PIPE: name, QS_CHAT_TICKET: ticket };
    for (const variable of ['QS_CHAT_KEY', 'QS_CHAT_URL', 'QS_CHAT_TEST', 'OPENAI_API_KEY']) delete env[variable];
    if (lab) env.QS_CHAT_TEST = '1';
    const child = spawn(file, [], { cwd: folder, stdio: ['pipe', 'pipe', 'inherit'], env, windowsHide: false });
    tickets.set(ticket, child);
    child.once('close', () => tickets.delete(ticket));
    started(child, version);
    return child;
  }
  async function close() {
    for (const client of clients) client.destroy();
    await new Promise(resolve => server.close(resolve));
  }
  return { launch, close };
}

module.exports = { workspace, query };
