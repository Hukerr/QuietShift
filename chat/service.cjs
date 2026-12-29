'use strict';

const { complete } = require('./model.cjs');

class Service {
  constructor(store, provider, notify, probe = () => ({})) {
    this.store = store;
    this.provider = provider;
    this.notify = notify;
    this.probe = probe;
    this.tasks = new Map();
  }
  send(id, draft) {
    if (this.closing) throw Error('程序正在退出');
    if (this.tasks.size >= 2) throw Error('已有两条对话在生成，请稍后重试');
    const turn = this.store.begin(id, draft, this.provider.model, this.provider.budget);
    const task = { controller: new AbortController(), turn, seq: 0 };
    this.tasks.set(id, task);
    task.done = this.generate(task).finally(() => this.tasks.delete(id));
    return turn.answer;
  }
  async generate(task) {
    const { controller: { signal }, turn: { id, answer, messages } } = task;
    let status, error = '';
    const emit = fields => this.notify({ id, answer, seq: task.seq, ...fields });
    try {
      status = await complete(this.provider, messages, signal, chunk => {
        this.store.append(answer, chunk, task.seq + 1);
        task.seq++;
        emit({ chunk });
      }, this.probe(answer));
    } catch (cause) {
      status = signal.aborted ? (this.closing ? 'interrupted' : 'stopped') : 'error';
      error = signal.aborted ? '' : cause.message;
    }
    try {
      this.store.end(answer, status, error);
      emit({ status, error });
    } catch {
      emit({ status: 'error', error: '无法写入本地数据库，请检查磁盘空间' });
    }
  }
  stop(id) { this.tasks.get(id)?.controller.abort(); }
  async close() {
    this.closing = true;
    for (const task of this.tasks.values()) task.controller.abort();
    await Promise.allSettled([...this.tasks.values()].map(t => t.done));
  }
}

module.exports = { Service };
