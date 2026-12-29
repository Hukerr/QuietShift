'use strict';
// This is the QuietShift maintainer's offline key. It is never an application key.
// On Windows protect the PKCS#8 at rest with CurrentUser DPAPI.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const directory=path.join(os.homedir(),'.quietshift','sdk-signing');
const win=process.platform==='win32';
const file=path.join(directory,'auto-v1.'+(win?'dpapi':'pem'));

function dpapi(input,action) {
  const script='$ErrorActionPreference="Stop";Add-Type -AssemblyName System.Security;'+
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());'+
    '$r=[Security.Cryptography.ProtectedData]::'+action+'($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);'+
    '[Console]::Write([Convert]::ToBase64String($r))';
  const r=spawnSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000,
      input:input.toString('base64'),encoding:'utf8',stdio:['pipe','pipe','pipe']});
  if (r.status!==0 || !r.stdout) throw Error('Cannot use CurrentUser DPAPI');
  return Buffer.from(r.stdout,'base64');
}

function openKey() {
  const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink!==1 || stat.size>8192 || path.relative(fs.realpathSync.native(file),file) ||
      (!win && (stat.mode & 0o077))) throw Error('Unsafe key file');
  const bytes=fs.readFileSync(file);
  const key=crypto.createPrivateKey(win?dpapi(bytes,'Unprotect'):bytes);
  if(key.asymmetricKeyType!=='ed25519') throw Error('Ed25519 required');
  return key;
}

function createKey() {
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  if (path.relative(fs.realpathSync.native(directory),directory)) throw Error('Linked directory');
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const pem=Buffer.from(privateKey.export({format:'pem',type:'pkcs8'}));
  fs.writeFileSync(file,win?dpapi(pem,'Protect'):pem,{mode:0o600,flag:'wx',flush:true});
  if(!crypto.createPublicKey(openKey()).equals(publicKey)) throw Error('Key check failed');
  return publicKey.export({format:'pem',type:'spki'});
}

if(require.main===module) {
  if (process.argv.length!==3 || process.argv[2]!=='create') throw Error('Use create once, only on the signing workstation');
  process.stdout.write(createKey());
}
module.exports={openKey};
