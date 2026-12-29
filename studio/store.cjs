'use strict';
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Worker } = require('node:worker_threads');
const wire = require('quietshift/engine/wire.cjs');
const { Invalid, ensure, sha, token, integer, label, plain, dir } = require('./common.cjs');
const Vault = require('./vault.cjs');
const health = require('./health.cjs');
const access = require('./access.cjs');
const Uploads = require('./uploads.cjs');

function connect(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, name TEXT, kind TEXT, access TEXT, first INTEGER,
      signer TEXT, archived INTEGER DEFAULT 0, created INTEGER);
    CREATE TABLE IF NOT EXISTS samples(project TEXT PRIMARY KEY REFERENCES projects);
    CREATE TABLE IF NOT EXISTS keys(
      project TEXT REFERENCES projects, fingerprint TEXT, pem TEXT, alias TEXT,
      trusted INTEGER, PRIMARY KEY(project,fingerprint));
    CREATE TABLE IF NOT EXISTS releases(
      project TEXT REFERENCES projects, version INTEGER, title TEXT, notes TEXT, created INTEGER,
      percent INTEGER, paused INTEGER DEFAULT 0, fromVersion INTEGER, fingerprint TEXT, hash TEXT,
      resources TEXT, size INTEGER, bytes INTEGER, written INTEGER, total INTEGER,
      entry TEXT, page TEXT, hooks TEXT, PRIMARY KEY(project,version));
    CREATE TABLE IF NOT EXISTS objects(
      project TEXT, version INTEGER, hash TEXT, PRIMARY KEY(project,hash,version),
      FOREIGN KEY(project,version) REFERENCES releases);
    CREATE TABLE IF NOT EXISTS devices(
      project TEXT REFERENCES projects, device TEXT, version INTEGER, seen INTEGER,
      PRIMARY KEY(project,device));
    CREATE TABLE IF NOT EXISTS offers(
      project TEXT, device TEXT, version INTEGER, firstSeen INTEGER,
      PRIMARY KEY(project, device, version), FOREIGN KEY(project,version) REFERENCES releases);
    CREATE TABLE IF NOT EXISTS events(
      project TEXT, device TEXT, version INTEGER, attempt TEXT, result TEXT, reason TEXT,
      duration INTEGER, reused INTEGER, downloaded INTEGER, resumed INTEGER, created INTEGER,
      PRIMARY KEY(project,device,attempt), FOREIGN KEY(project, version) REFERENCES releases);
    CREATE TABLE IF NOT EXISTS delayed(
      project TEXT,device TEXT,attempt TEXT,version INTEGER,lag INTEGER,
      PRIMARY KEY(project,device,attempt), FOREIGN KEY(project,device,attempt) REFERENCES events);
    CREATE INDEX IF NOT EXISTS projectEvents ON events(project,version,created);
    CREATE TABLE IF NOT EXISTS audit(project TEXT, action TEXT, detail TEXT, created INTEGER);`);
  return db;
}
function worker(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'build-worker.cjs'), { workerData: data });
    w.once('message', v => v.error ? reject(new Invalid(v.error)) : resolve(v));
    w.once('error', reject);
    w.once('exit', () => reject(Error('Build worker exited')));
  });
}
class Store extends Vault {
  constructor(root) {
    super();
    this.root = dir(path.resolve(root));
    this.vault = dir(path.join(this.root, 'keys'));
    this.data = dir(path.join(this.root, 'artifacts'));
    this.uploads = new Uploads(this.root);
    this.db = connect(path.join(this.root, 'studio.sqlite'));
    this.busy = new Set();
    health.init(this);
    access.init(this);
  }
  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  one(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const v = fn(); this.db.exec('COMMIT'); return v; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  log(id, action, detail) {
    this.run('INSERT INTO audit(project,action,detail,created,actor) VALUES (?,?,?,?,?)', id, action, detail, Date.now(), access.actor());
  }
  folder(id) { return path.join(this.data, sha(id)); }
  bundle(id, hash) { return path.join(this.folder(id), hash + '.qsu'); }
  project(id, writable = false) {
    ensure(typeof id === 'string', '项目编号无效');
    const p = this.one('SELECT * FROM projects WHERE id=?', id);
    ensure(p, '未找到应用', 404);
    if (writable) {
      ensure(!this.busy.has(id), '此项目正在构建或验证，请稍后重试', 409);
      ensure(!p.archived, '请先恢复应用', 409);
    }
    return p;
  }
  latest(id) { return this.one('SELECT * FROM releases WHERE project=? ORDER BY version DESC LIMIT 1', id); }
  release(id, version) {
    ensure(integer(version), '版本号无效');
    const r = this.one('SELECT * FROM releases WHERE project=? AND version=?', id, version);
    ensure(r, '找不到该历史版本', 404);
    return r;
  }
  create({ id, name, kind, first = 1, mode = 'generate', alias, example = false }) {
    ensure(typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(id), '应用 ID 只支持小写字母、数字、点、横线和下划线');
    ensure(['electron','python','tauri'].includes(kind) && integer(first), '请检查平台或起始序号');
    name = label(name);
    ensure(!this.one('SELECT 1 FROM projects WHERE id=?', id), '应用 ID 已存在', 409);
    ensure(['generate','external'].includes(mode), '需要签名密钥');
    ensure(!example || (kind === 'electron' && mode === 'generate' && first === 1), '示例需要独立的 Electron 应用');
    const k = this.material({ mode, alias });
    dir(this.folder(id));
    this.tx(() => {
      this.run('INSERT INTO projects VALUES (?,?,?,?,?,?,0,?)', id, name, kind, token(32), first, k.fingerprint, Date.now());
      this.run('INSERT INTO keys VALUES (?,?,?,?,1)', id, k.fingerprint, k.pem, k.alias);
      if (example) this.run('INSERT INTO samples VALUES (?)', id);
      this.log(id, '创建应用', kind + ' · ' + k.alias);
    });
    return id;
  }
  edit(id, { name, archived }) {
    this.project(id);
    ensure(!this.busy.has(id), '项目正在构建或验证', 409);
    ensure(typeof archived === 'boolean', '归档状态无效');
    this.run('UPDATE projects SET name=?,archived=? WHERE id=?', label(name), +archived, id);
    this.log(id, archived ? '归档应用' : '更新应用', label(name));
  }
  pem(r) {
    return this.one('SELECT pem FROM keys WHERE project=? AND fingerprint=?',r.project,r.fingerprint).pem;
  }
  signed(r) {
    const raw = plain(this.bundle(r.project, r.hash));
    ensure(sha(raw) === r.hash && wire.decode(raw, r.project, wire.publicKeys(this.pem(r))).version === r.version,
      '更新包与记录不一致');
    return raw;
  }
  async publish(id, request, automatic=false, dry=false) {
    const p = this.project(id, true);
    const last = this.latest(id);
    const { fromVersion: from = null, percent, version } = request;
    ensure(integer(version) && version === (last ? last.version + 1 : p.first), '版本已变化，请刷新后重新发布', 409);
    ensure(integer(percent,1,100) && (percent === 100 || (last && !from)), '首版和紧急回退均需全量发布');
    ensure(!last || last.percent === 100 || from, '请先完成灰度，或选择历史版本紧急回退', 409);
    const guard = () => health.current(this,id,last?.version);
    const canCommit = () => {
      if (!automatic) access.recheck(this,id);
      const g=guard();
      ensure(from || !health.isFrozen(g),'本版已熔断，请由管理员解除或回退',409);
      ensure(automatic || g?.state!=='pending','自动回退正在签发',409);
      if (automatic) ensure(g?.state==='pending' && from===last.version-1,'策略已变化',409);
    };
    canCommit();
    const title = label(request.title, 90);
    const notes = label(request.notes ?? '', 4000, 0);
    const old = from === null ? null : this.release(id, from);
    ensure(!old || old.version < last.version, '请选择较早的版本');
    const t = old ? this.uploads.stage(id) : request.stage;
    const u = this.uploads.staged(id, t);
    u.writing = true;
    this.busy.add(id);
    try {
      const { entry, page, hooks } = request;
      const doc = await worker({
        input: { entry, page, hooks, files: u.files }, source: u.source, kind: p.kind,
        dry, version, blocks: dir(path.join(this.folder(id), 'blocks')), scratch: path.join(u.home, 'new'),
        history: old && { id, version: from, hash: old.hash, file: this.bundle(id, old.hash), pem: this.pem(old) }
      });
      const signer = this.one('SELECT * FROM keys WHERE project=? AND fingerprint=? AND trusted=1', id, p.signer);
      ensure(signer, '签名公钥未受信任');
      const k = this.secret(signer.alias);
      ensure(k.fingerprint === p.signer, '签名密钥已变更，请核对公钥指纹');
      const raw = wire.encode(id, version, Buffer.from(doc.body), k.key);
      const proof=wire.decode(raw,id,wire.publicKeys(signer.pem));
      ensure(proof.version===version && proof.body.equals(Buffer.from(doc.body)),'签名预检未通过');
      const checks={...doc.checks,version,files:doc.resources.length,size:doc.size,
        blocks:doc.hashes.length,fingerprint:k.fingerprint,manifest:sha(doc.body)};
      if(dry) {
        canCommit();
        this.log(id,'发布预检通过','v'+version+' · '+checks.files+' 个文件');
        return checks;
      }
      if (request.manifest!==undefined)
        ensure(request.manifest===checks.manifest && request.fingerprint===checks.fingerprint,'预检后资源或签名已改变，请重新检查',409);
      const hash = sha(raw);
      // The feed reads only committed rows. An interruption can leave a content-addressed orphan,
      // but never a visible draft or a partially populated set of resources.
      await wire.commit(this.bundle(id, hash), raw);
      this.signed({ project: id, version, hash, fingerprint: p.signer });
      this.tx(() => {
        canCommit();
        this.run(`INSERT INTO releases VALUES (?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?)`,
          id, version, title, notes, Date.now(), percent, from, p.signer, hash, JSON.stringify(doc.resources),
          doc.size, raw.length, doc.written, doc.total, doc.entry, doc.page, old?.hooks ?? (p.kind === 'electron' ? hooks : ''));
        const add = this.db.prepare('INSERT INTO objects VALUES (?,?,?)');
        for (const h of doc.hashes) add.run(id,version,h);
        if (last && !old) health.arm(this,id,version);
        if (old && health.isFrozen(guard())) health.change(this,guard(),'restored','已重新签发 v'+version);
        this.log(id, automatic ? '自动回退' : old ? '紧急回退' : '发布', 'v' + version + ' · ' + percent + '%' + (old ? ' ← v' + from : ''));
      });
      return { version, hash, percent };
    } catch (e) {
      this.log(id, dry?'发布预检未通过':'发布失败', 'v' + version);
      throw e;
    } finally {
      this.busy.delete(id);
      if (dry && !old) {
        u.writing=false;u.touched=Date.now();
        require('node:fs').rmSync(path.join(u.home,'new'),{recursive:true,force:true});
      } else this.uploads.cleanup(t);
    }
  }
  rollout(id, { version, percent, paused }) {
    this.project(id,true);
    const latest = this.latest(id);
    ensure(latest && version === latest.version && latest.percent < 100, '仅能调整最新灰度版本', 409);
    ensure(!health.isFrozen(health.current(this,id,version)),'已触发健康保护，暂时锁定灰度设置',409);
    ensure(integer(percent, latest.percent, 100) && typeof paused === 'boolean' &&
      (!paused || percent === latest.percent), '灰度范围只能扩大。暂停时保持当前比例。');
    this.run('UPDATE releases SET percent=?,paused=? WHERE project=? AND version=?', percent,+paused,id,version);
    this.log(id, paused ? '暂停灰度' : '调整灰度', 'v' + version + ' · ' + percent + '%');
  }
}
module.exports = Store;
