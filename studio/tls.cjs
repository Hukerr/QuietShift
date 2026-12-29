'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const tls = require('node:tls');
const { ensure, token, plain, dir } = require('./common.cjs');
const { commit } = require('quietshift/engine/wire.cjs');

// Local-only server identity, scoped to one Studio workspace. No system trust changes.
async function local(root) {
  const folder = dir(path.join(root, 'tls'));
  const file = path.join(folder, 'local.json');
  const ca = path.join(folder, 'localhost.pem');
  function load(data) {
    const cert = new X509Certificate(Buffer.from(data.der,'base64'));
    ensure(cert.checkIP('127.0.0.1'), '本机证书不匹配');
    const options = { pfx: Buffer.from(data.pfx,'base64'), passphrase: data.password };
    tls.createSecureContext(options);
    return { cert, options };
  }
  if (fs.existsSync(file)) {
    const { cert, options } = load(JSON.parse(plain(file, 65536)));
    if (+new Date(cert.validTo) > Date.now() + 86400000) {
      if (!fs.existsSync(ca) || plain(ca).toString() !== cert.toString()) await commit(ca, cert.toString());
      return { options, ca };
    }
  }
  const password = token(24);
  const env = { ...process.env, QS_TLS_PASSWORD: password };
  let pfx, der;
  if (process.platform === 'win32') {
    const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const r = spawnSync(exe,['-NoProfile','-NonInteractive','-Command',
      fs.readFileSync(path.join(__dirname,'local.ps1'),'utf8')], { env, windowsHide:true, timeout:30000, encoding:'utf8' });
    ensure(r.status === 0, '无法生成本机证书，请配置服务端证书');
    [pfx,der] = r.stdout.trim().split(/\s+/);
  } else {
    const temp = fs.mkdtempSync(path.join(folder,'cert-'));
    try {
      function ssl(...args) {
        const r = spawnSync('openssl',args,{ cwd:temp,env,timeout:30000 });
        ensure(r.status === 0,'请安装 OpenSSL 3 或配置服务端证书');
        return r.stdout;
      }
      ssl('req','-x509','-newkey','rsa:2048','-nodes','-days','60','-keyout','key','-out','cert',
        '-subj','/CN=QuietShift Studio Local','-addext','subjectAltName=IP:127.0.0.1');
      pfx = ssl('pkcs12','-export','-inkey','key','-in','cert','-passout','env:QS_TLS_PASSWORD').toString('base64');
      der = new X509Certificate(fs.readFileSync(path.join(temp,'cert'))).raw.toString('base64');
    } finally { fs.rmSync(temp,{ recursive:true,force:true }); }
  }
  const data = { pfx,der,password };
  const { cert, options } = load(data);
  await commit(file,JSON.stringify(data));
  await commit(ca,cert.toString());
  return { options, ca };
}
module.exports = local;
