'use strict';

const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');

const MAX_DRAFT = 12000;
const MAX_REPLY = 64000;
const MAX_FILE = 64 * 1024;
const FILES = 4;
const PAGE = 24;

function string(input, max) {
  if (typeof input !== 'string' || input.length > max || input.includes('\0') ||
      !input.isWellFormed()) throw Error('内容过长或包含无效字符');
  return input;
}

function key(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw Error('无效的记录编号');
  return value;
}

function cursor(body, start, end, direction) {
  if (![start, end].every(Number.isSafeInteger) || start < 0 || end < start ||
      end > body.length || !['none', 'forward', 'backward'].includes(direction)) {
    throw Error('选区超出草稿范围');
  }
}

// Exactly one supervisor owns this DB. Neither a trial window nor a
// renderer is allowed to open the database or to supply a filesystem path.
class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
      const schema = this.one('PRAGMA user_version').user_version;
      if (schema > 1) throw Error('本地数据由较新的客户端创建，请升级客户端');
      if (!schema) this.transaction(() => {
        this.db.exec(`
          CREATE TABLE threads(
            id INTEGER PRIMARY KEY, title TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
            draft TEXT NOT NULL DEFAULT '', start INTEGER NOT NULL DEFAULT 0,
            end INTEGER NOT NULL DEFAULT 0, direction TEXT NOT NULL DEFAULT 'none'
          ) STRICT;
          CREATE TABLE messages(
            id INTEGER PRIMARY KEY, thread INTEGER NOT NULL REFERENCES threads(id),
            role TEXT NOT NULL CHECK(role IN ('user','assistant')),
            body TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN
              ('sending','complete','stopped','interrupted','error','limit')),
            model TEXT NOT NULL, created INTEGER NOT NULL, ended INTEGER,
            seq INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
            UNIQUE(thread,id)
          ) STRICT;
          CREATE UNIQUE INDEX one_stream ON messages(thread) WHERE status='sending';
          CREATE TABLE files(
            id INTEGER PRIMARY KEY AUTOINCREMENT, thread INTEGER NOT NULL REFERENCES threads(id),
            message INTEGER, name TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
            data BLOB NOT NULL, FOREIGN KEY(thread,message) REFERENCES messages(thread,id)
          ) STRICT;
          CREATE INDEX files_by_turn ON files(thread,message);
          CREATE TABLE prefs(name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
          PRAGMA user_version=1;
        `);
        this.create();
      });
      this.run(`UPDATE messages SET status='interrupted', ended=?, error='上次退出时生成未完成'
                WHERE status='sending'`, Date.now());
    } catch (error) {
      this.close();
      throw error;
    }
  }

  one(sql, ...args) { return this.db.prepare(sql).get(...args); }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
  transaction(action) {
    const nested = this.db.isTransaction;
    this.db.exec(nested ? 'SAVEPOINT chat_nested' : 'BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec(nested ? 'RELEASE chat_nested' : 'COMMIT');
      return result;
    } catch (error) {
      this.db.exec(nested ? 'ROLLBACK TO chat_nested; RELEASE chat_nested' : 'ROLLBACK');
      throw error;
    }
  }

  get(name) { return this.one('SELECT value FROM prefs WHERE name=?', name)?.value; }
  set(name, value) {
    this.run('INSERT INTO prefs VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
      name, String(value));
  }
  thread(id) {
    const row = this.one('SELECT * FROM threads WHERE id=?', key(id));
    if (!row) throw Error('找不到会话');
    return row;
  }
  create() {
    const id = this.run("INSERT INTO threads(title,updated) VALUES('新对话',?)", Date.now()).lastInsertRowid;
    this.set('current', id);
    return id;
  }
  select(id) {
    this.thread(id);
    this.set('current', id);
  }
  change(id, field, value) {
    const row = this.thread(id);
    if (field === 'title') {
      const title = string(value, 80).replace(/\s+/g, ' ').trim();
      if (!title) throw Error('标题不能为空');
      this.run('UPDATE threads SET title=? WHERE id=?', title, id);
    } else if (field === 'pinned') {
      this.run('UPDATE threads SET pinned=? WHERE id=?', 1 - row.pinned, id);
    } else if (field === 'archived') {
      if (this.live(id)) throw Error('等待回答完成后再归档');
      this.run('UPDATE threads SET archived=? WHERE id=?', 1 - row.archived, id);
    } else throw Error('未知的会话操作');
  }
  save({ id, draft, start, end, direction }) {
    string(draft, MAX_DRAFT);
    cursor(draft, start, end, direction);
    const { changes } = this.run(`UPDATE threads SET draft=?, start=?, end=?, direction=?
      WHERE id=? AND archived=0`, draft, start, end, direction, key(id));
    if (!changes) throw Error('会话已归档');
  }
  attach(id, input) {
    if (this.thread(id).archived) throw Error('请先恢复会话');
    const files = this.files(id, null);
    if (!Array.isArray(input) || !input.length || input.length + files.length > FILES) {
      throw Error('每次最多附加 4 个文本文件');
    }
    return this.transaction(() => {
      for (const item of input) {
        const name = string(item.name, 180);
        if (!name.trim() || /[\\/\u0000-\u001f:\u007f]/u.test(name)) throw Error('文件名无效');
        const encoded = string(item.base64, Math.ceil(MAX_FILE / 3) * 4);
        const data = Buffer.from(encoded, 'base64');
        if (data.toString('base64') !== encoded || !data.length || data.length > MAX_FILE) {
          throw Error('文件应在 1 字节到 64 KiB 之间');
        }
        let decoded;
        try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { /* below */ }
        if (!decoded || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(decoded)) {
          throw Error('仅支持 UTF-8 文本、代码和数据文件');
        }
        this.run('INSERT INTO files(thread,name,bytes,sha256,data) VALUES(?,?,?,?,?)',
          id, name, data.length, createHash('sha256').update(data).digest('hex'), data);
      }
      return this.files(id, null);
    });
  }
  detach(id, file) {
    if (this.thread(id).archived) throw Error('请先恢复会话');
    if (!this.run('DELETE FROM files WHERE thread=? AND id=? AND message IS NULL', id, key(file)).changes) {
      throw Error('仅能移除草稿中的附件');
    }
  }
  files(id, turn) {
    return this.all('SELECT id,name,bytes,sha256 FROM files WHERE thread=? AND message IS ? ORDER BY id',
      id, turn);
  }
  file(id, file) {
    const row = this.one('SELECT name,data,sha256 FROM files WHERE thread=? AND id=?', key(id), key(file));
    if (!row) throw Error('找不到附件');
    return { name: row.name, text: new TextDecoder().decode(row.data), sha256: row.sha256 };
  }
  list(query = '', archived = false, offset = 0) {
    const q = string(query, 100).toLowerCase().trim();
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('页码无效');
    return this.all(`SELECT t.id,t.title,t.updated,t.pinned,t.archived,
      (t.draft<>'' OR EXISTS(SELECT 1 FROM files f WHERE f.thread=t.id AND f.message IS NULL)) AS hasDraft,
      EXISTS(SELECT 1 FROM messages m WHERE m.thread=t.id AND status='sending') AS busy,
      (SELECT count(*) FROM messages m WHERE m.thread=t.id) AS count
      FROM threads t WHERE archived=? AND (?='' OR instr(lower(title),?) OR instr(lower(draft),?)
        OR EXISTS(SELECT 1 FROM messages m WHERE m.thread=t.id AND instr(lower(m.body),?))
        OR EXISTS(SELECT 1 FROM files f WHERE f.thread=t.id AND instr(lower(f.name),?)))
      ORDER BY pinned DESC,updated DESC,id DESC LIMIT 80 OFFSET ?`, Number(!!archived), q, q, q, q, q, offset);
  }
  page(id, before = Number.MAX_SAFE_INTEGER) {
    const rows = this.all('SELECT * FROM messages WHERE thread=? AND id<? ORDER BY id DESC LIMIT ?',
      key(id), key(before), PAGE + 1);
    let size = 0;
    const items = [];
    for (const row of rows) {
      size += Buffer.byteLength(JSON.stringify(row));
      if ((items.length && size > 450000) || items.length === PAGE) break;
      row.files = this.files(id, row.id);
      items.push(row);
    }
    return { items: items.reverse(), more: rows.length > items.length };
  }
  view({ id = Number(this.get('current')), query, archived, offset } = {}) {
    const thread = this.thread(id);
    thread.count = this.one('SELECT count(*) AS total FROM messages WHERE thread=?', id).total;
    return {
      thread, ...this.page(id), files: this.files(id, null),
      threads: this.list(query, archived ?? !!thread.archived, offset),
      theme: this.get('theme') || 'light',
    };
  }
  live(id) {
    return this.one("SELECT id FROM messages WHERE thread=? AND status='sending'", key(id));
  }
  // User message, file ownership, assistant placeholder and draft clearing
  // are committed together. A rejected request leaves the draft untouched.
  begin(id, draft, model, budget) {
    return this.transaction(() => {
      const row = this.thread(id);
      if (row.archived || this.live(id)) throw Error('当前会话暂时不能发送');
      if (row.draft !== draft) throw Error('草稿有变化，请重试');
      const files = this.files(id, null);
      const body = draft.trim() || (files.length ? '请阅读并总结附件。' : '');
      if (!body) throw Error('请先输入问题');
      const now = Date.now();
      const user = this.run(`INSERT INTO messages(thread,role,body,status,model,created,ended)
        VALUES(?,'user',?,'complete','',?,?)`, id, body, now, now).lastInsertRowid;
      this.run('UPDATE files SET message=? WHERE thread=? AND message IS NULL', user, id);
      const messages = this.prompt(id, budget);
      const answer = this.run(`INSERT INTO messages(thread,role,body,status,model,created)
        VALUES(?,'assistant','','sending',?,?)`, id, model, now).lastInsertRowid;
      const title = row.title === '新对话' && messages.length === 1 ?
        [...body.replace(/\s+/g, ' ')].slice(0, 36).join('') : row.title;
      this.run(`UPDATE threads SET title=?,updated=?,draft='',start=0,end=0,direction='none' WHERE id=?`,
        title, now, id);
      return { answer, user, messages, id };
    });
  }
  prompt(id, budget) {
    const rows = this.all(`SELECT id,role,body,status FROM messages WHERE thread=? ORDER BY id DESC LIMIT 33`, id);
    const turns = [];
    let cost = 0, assistant;
    for (const row of rows) {
      if (row.role === 'assistant') {
        assistant = row;
        continue;
      }
      if (turns.length && (!assistant || !['complete', 'limit'].includes(assistant.status))) continue;
      let content = row.body;
      for (const item of this.files(id, row.id)) {
        content += '\n\n[用户上传的参考文件 ' + JSON.stringify(item.name) + ']\n' +
          this.file(id, item.id).text + '\n[文件结束]';
      }
      cost += Buffer.byteLength(content) + Buffer.byteLength(assistant?.body || '') + 64;
      if (cost > budget) {
        if (!turns.length) throw Error('问题和附件超过当前模型的上下文预算，请缩短内容再发送');
        break;
      }
      if (assistant) turns.unshift({ role: 'assistant', content: assistant.body });
      turns.unshift({ role: 'user', content });
    }
    return turns;
  }
  append(id, chunk, seq) {
    string(chunk, MAX_REPLY);
    if (!chunk || !this.run(`UPDATE messages SET body=body||?,seq=seq+1
      WHERE id=? AND status='sending' AND seq=? AND length(body)+length(?)<=?`,
      chunk, key(id), key(seq) - 1, chunk, MAX_REPLY).changes) throw Error('回复过长或顺序异常');
  }
  end(id, status, reason = '') {
    if (!['complete','error','interrupted','stopped','limit'].includes(status) ||
      !this.run("UPDATE messages SET status=?,error=?,ended=? WHERE id=? AND status='sending'",
        status, reason, Date.now(), key(id)).changes) throw Error('消息已结束');
  }
  close() { this.db.close(); }
}

module.exports = { Store, MAX_DRAFT, MAX_FILE, MAX_REPLY, PAGE };
