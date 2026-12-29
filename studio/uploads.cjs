'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { Invalid, ensure, token, integer, fileName, dir } = require('./common.cjs');

class Uploads {
  constructor(home) {
    this.temp = dir(path.join(home,'work'));
    this.pending = new Map();
    for (const n of fs.readdirSync(this.temp)) {
      if (/^stage-[0-9a-f]{32}$/.test(n)) this.cleanup(n.slice(6));
    }
  }
  cleanup(t) {
    ensure(typeof t === 'string' && /^[a-f0-9]{32}$/.test(t), '上传编号错误');
    this.pending.delete(t);
    try { fs.rmSync(path.join(this.temp, 'stage-' + t), { recursive: true, force: true }); }
    catch { /* retry on next start */ }
  }
  stage(id) {
    for (const [t,u] of this.pending) if (!u.writing && Date.now() - u.touched > 3600000) this.cleanup(t);
    ensure(this.pending.size < 20, '临时上传过多，请清理后再试', 409);
    const t = token();
    const home = dir(path.join(this.temp, 'stage-' + t));
    const source = dir(path.join(home, 'app'));
    this.pending.set(t, { id, home, source, touched: Date.now(), size: 0, files: [], writing: false });
    return t;
  }
  staged(id,t) {
    const u = this.pending.get(t);
    ensure(u && u.id === id && !u.writing, '上传已过期或仍在写入', 409);
    return u;
  }
  async upload(id, t, name, stream, length) {
    const u = this.staged(id, t);
    fileName(name);
    ensure(u.files.length < 256 && integer(length, 0, 2 ** 31 - u.size), '单次发布最多 256 个文件，共 2 GiB');
    const norm = s => s.toUpperCase().normalize('NFC');
    ensure(!u.files.some(s => norm(s) === norm(name)), '文件名重复');
    const file = path.join(u.source, name);
    dir(path.dirname(file));
    let count = 0;
    u.writing = true;
    try {
      await pipeline(stream, new Transform({
        transform(chunk, enc, cb) {
          count += chunk.length;
          cb(count > length ? new Invalid('文件大小不一致') : null, chunk);
        }
      }), fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
      ensure(count === length, '文件传输不完整');
      u.files.push(name);
      u.size += length;
      u.touched = Date.now();
    } catch (e) { this.cleanup(t); throw e; }
    finally { u.writing = false; }
  }
}
module.exports = Uploads;
