'use strict';
// Portable opt-in glue for quietshift-electron 0.6 and quietshift-native 0.7.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const wire = require('quietshift/engine/wire.cjs');

const random = () => crypto.randomBytes(16).toString('hex');

function deviceId(dir, registration) {
  if (registration && !/^[a-f0-9]{32}$/.test(registration.id)) throw Error('Invalid registration');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const file = path.join(dir,'studio.id');
  if (!fs.existsSync(file)) {
    try { fs.writeFileSync(file,registration?.id ?? random(),{flag:'wx',mode:0o600}); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const id = fs.readFileSync(file,'utf8');
  if (!/^[a-f0-9]{32}$/.test(id) || registration && registration.id!==id) throw Error('Invalid local installation identifier');
  return id;
}

function connect(config, { device, telemetry = false, outboxDir, onReportError, onProgress, onRelease, onPhase } = {}) {
  const { appId, publicKey, endpoint, kind, registration } = config;
  if (registration && (registration.id!==device || !/^[a-f0-9]{64}$/.test(registration.secret)))
    throw Error('Invalid Studio registration');
  wire.validateId(appId);
  wire.publicKeys(publicKey);
  if (wire.sourceKind(endpoint) !== 'https' || !['electron','python','tauri'].includes(kind) ||
      new URL(endpoint).search || !endpoint.endsWith('/') || typeof device !== 'string' ||
      !/^[a-f0-9]{32}$/.test(device)) throw Error('Invalid Studio client configuration');
  const url = endpoint + device + '/';
  const attempts = new Map();
  const queue = telemetry === true ? require('./outbox.cjs')({
    folder:outboxDir,url,registration,onError:onReportError
  }) : null;
  function finish(version,result,reason = '') {
    const a = attempts.get(version);
    if (!a) return;
    attempts.delete(version);
    const duration = Math.min(604800000,Math.round(performance.now()-a.start));
    const body = JSON.stringify({ version, attempt:a.id, duration,result,reason,completedAt:Date.now(),
      downloaded:a.downloadedBytes, reused:a.reusedBytes, resumed:a.resumedBytes });
    queue.persist(body);
  }
  const options = { appId, publicKey, updateUrl:url+'latest.qsu',
    onProgress(e) {
      if (telemetry === true && !e.offline) {
        if (e.phase === 'starting') attempts.set(e.version,{id:random(),start:performance.now()});
        const a = attempts.get(e.version);
        if (a) {
          Object.assign(a,e);
          if (e.phase === 'interrupted') finish(e.version,'failure','transfer');
        }
      }
      return onProgress?.(e);
    },
    onPhase(e) {
      if (e.phase === 'observing' && attempts.has(e.version)) attempts.get(e.version).observed = true;
      return onPhase?.(e);
    },
    onRelease(e) {
      const a = attempts.get(e.version);
      if (a) {
        if (e.type === 'selected') a.selected = true;
        if (e.type === 'activated') finish(e.version,'success');
        if (e.type === 'quarantined') finish(e.version,'failure',a.observed ? 'health':'activation');
        if (e.type === 'superseded') finish(e.version,'skipped','superseded');
        if (e.type === 'queued') {
          for (const [v,old] of attempts) {
            if (v < e.version && !old.selected) finish(v,'skipped','superseded');
          }
        }
      }
      return onRelease?.(e);
    }
  };
  return { options, flush:async () => queue?.flush(), close:async () => queue?.close(),
    reportStatus:() => queue?.status() ?? null };
}

function codecs(kind) {
  if (kind === 'electron') return { image:require('quietshift-electron/image.cjs'),
    transfer:require('quietshift-electron/transfer.cjs'), chunks:require('quietshift-electron/blocks.cjs') };
  return { image:require('quietshift-native/image.cjs'),
    transfer:require('quietshift-native/transfer.cjs'), chunks:require('quietshift-native/blocks.cjs') };
}

// Provision a new installation in an empty directory. The caller must authenticate the
// admin-exported config out of band. Never use this to overwrite an installed application.
async function install(config,directory,device) {
  const { options } = connect(config,{device});
  const { image,transfer,chunks } = codecs(config.kind);
  const root = path.resolve(directory);
  function requireEmptyTarget() {
    if (fs.lstatSync(root,{throwIfNoEntry:false}))
      throw Object.assign(Error('EEXIST: installation already exists'),{code:'EEXIST'});
  }
  requireEmptyTarget();
  const cacheDir = fs.mkdtempSync(path.join(path.dirname(root),'.qs-install-'));
  try {
    const {raw} = await wire.readSource(options.updateUrl,null,30000);
    const {body,version} = wire.decode(raw,options.appId,wire.publicKeys(options.publicKey));
    const doc = image.parseImage(body,version);
    if ((doc.framework ?? 'electron') !== config.kind) throw Error('Wrong target');
    const baseFile = path.join(cacheDir,'base.qsapp');
    const stage = transfer.createTransfer({ baseFile, report:() => {} });
    await stage(body,{ version,offline:false,source:options.updateUrl,cacheDir,timeoutMs:30000,
      signal:new AbortController().signal,begin:async()=>{},probe:async()=>{},retained:async()=>[] });
    // A crash during download or copying leaves the visible installation untouched.
    const prepared = path.join(cacheDir,'prepared');
    fs.mkdirSync(prepared,{mode:0o700});
    chunks.copy(doc,[transfer.cachePath(cacheDir)],path.join(prepared,'base.qsapp.blocks'));
    await wire.commit(path.join(prepared,'base.qsu'),raw);
    await wire.commit(path.join(prepared,'base.qsapp'),body);
    await wire.commit(path.join(prepared,'install.json'),JSON.stringify({appId:config.appId,kind:config.kind,version}));
    requireEmptyTarget();
    fs.renameSync(prepared,root);
    return { baseFile:path.join(root,'base.qsapp'),version };
  } finally { fs.rmSync(cacheDir,{recursive:true,force:true}); }
}
// Authenticate the original provisioned base on subsequent starts, including offline starts.
async function installed(config,directory) {
  const root = path.resolve(directory);
  const baseFile = path.join(root,'base.qsapp');
  const raw = await wire.readLocal(path.join(root,'base.qsu'));
  const { body, version } = wire.decode(raw,config.appId,wire.publicKeys(config.publicKey));
  const meta = JSON.parse(await wire.readLocal(path.join(root,'install.json'),4096));
  if (meta.kind !== config.kind || meta.appId !== config.appId || meta.version !== version ||
      !(await wire.readLocal(baseFile)).equals(body)) throw Error('Mismatched Studio installation');
  const doc = codecs(config.kind).image.parseImage(body,version);
  if ((doc.framework ?? 'electron') !== config.kind) throw Error('Wrong target');
  return {baseFile,version};
}
module.exports = { connect, deviceId, install, installed };
