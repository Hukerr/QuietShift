'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { publicKeys } = require('quietshift/engine/wire.cjs');
const { Invalid, ensure, sha, token, plain } = require('./common.cjs');

const PEM = { type: 'spki', format: 'pem' };
const aliasOk = n => typeof n === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(n);
function identity(pem) {
  const [key] = publicKeys(pem);
  return { pem: key.export(PEM), fingerprint: sha(key.export({ type: 'spki', format: 'der' })) };
}

class Vault {
  aliases() {
    return fs.readdirSync(this.vault).filter(n => n.endsWith('.pem') && aliasOk(n.slice(0,-4)))
      .map(n => n.slice(0,-4)).sort();
  }
  secret(alias) {
    ensure(aliasOk(alias), '私钥引用无效');
    try {
      const key = crypto.createPrivateKey(plain(path.join(this.vault, alias + '.pem'), 8192));
      ensure(key.asymmetricKeyType === 'ed25519', '仅支持 Ed25519');
      return { ...identity(crypto.createPublicKey(key).export(PEM)), key, alias };
    } catch { throw new Invalid('找不到私钥，或文件不是有效的 Ed25519 私钥'); }
  }
  material(input) {
    if (input.mode === 'external') return this.secret(input.alias);
    if (input.mode === 'public') {
      ensure(typeof input.pem === 'string' && input.pem.length <= 2048 &&
        /^-----BEGIN PUBLIC KEY-----[A-Za-z0-9+=/ \r\n]+-----END PUBLIC KEY-----$/.test(input.pem.trim()), '请仅粘贴 SPKI 公钥');
      try { return identity(input.pem); }
      catch { throw new Invalid('需要有效的 Ed25519 公钥'); }
    }
    ensure(input.mode === 'generate', '请选择签名密钥');
    const name = 'sign-' + token(8);
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(path.join(this.vault, name + '.pem'),
      privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600, flush: true });
    return this.secret(name);
  }
  trust(id, input) {
    const p = this.project(id, true);
    const { action, fingerprint: fp } = input;
    const active = this.all('SELECT * FROM keys WHERE project=? AND trusted=1', id);
    if (action === 'add') {
      ensure(active.length < 4 || input.mode !== 'generate', '最多同时信任四把公钥');
      const k = this.material(input);
      ensure(active.length < 4 || active.some(r => r.fingerprint === k.fingerprint), '最多同时信任四把公钥');
      this.run(`INSERT INTO keys VALUES (?,?,?,?,1) ON CONFLICT(project,fingerprint)
        DO UPDATE SET alias=COALESCE(excluded.alias,alias), trusted=1`, id, k.fingerprint, k.pem, k.alias ?? null);
      this.log(id, '添加信任', k.fingerprint);
      return;
    }
    const k = active.find(r => r.fingerprint === fp);
    ensure(k, '未信任的密钥');
    if (action === 'sign') {
      ensure(this.secret(k.alias).fingerprint === fp, '引用的私钥已变更');
      ensure(input.ack === true, '请先将新公钥分发到客户端');
      this.run('UPDATE projects SET signer=? WHERE id=?', fp, id);
      this.log(id, '切换签名', fp);
    } else {
      ensure(action === 'remove' && p.signer !== fp, '不能移除当前签名公钥');
      const recent = this.all('SELECT * FROM releases WHERE project=? ORDER BY version DESC LIMIT 2', id);
      const protectedVersion=recent.length && this.one("SELECT 1 FROM guards WHERE project=? AND version=? AND state='watching'",id,recent[0].version);
      const serving = recent.slice(0, recent[0]?.percent === 100 && !recent[0].paused && !protectedVersion ? 1 : 2);
      ensure(!serving.some(r => r.fingerprint === fp), '仍有在线版本使用该公钥');
      this.run('UPDATE keys SET trusted=0 WHERE project=? AND fingerprint=?', id, fp);
      this.log(id, '移除信任', fp);
    }
  }
  keys(id) {
    return this.all('SELECT fingerprint,pem,alias,trusted FROM keys WHERE project=?', id).map(k => {
      try { return { ...k, ready: !!k.alias && this.secret(k.alias).fingerprint === k.fingerprint }; }
      catch { return { ...k, ready: false }; }
    });
  }
}
module.exports = Vault;
