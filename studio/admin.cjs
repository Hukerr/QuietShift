'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { ensure, integer, Invalid } = require('./common.cjs');
const { handler, json, read, binary } = require('./http.cjs');

const health = require('./health.cjs');
const access = require('./access.cjs');
const backup = require('./backup.cjs');
const assets = new Map([['/','index.html'],['/view.js','view.js'],['/controls.js','controls.js'],['/studio.css','studio.css'],['/icon.svg','icon.svg']]);
const media = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml' };
const sampleFiles = ['main.cjs','index.html','editor.js','paper.css','vendor/LICENSE','vendor/markdown-it.umd.min.js','hooks.js'];

function uploadInfo(raw) {
  try {
    const data = JSON.parse(raw.toString('utf8'));
    if (typeof data.name === 'string') return data;
  } catch {}
  throw new Invalid('缺少文件信息');
}

async function sample(store,id,request,dry=false) {
  ensure(store.project(id,true).kind === 'electron' && store.one('SELECT 1 FROM samples WHERE project=?',id),
    '请新建独立的折页示例应用');
  const t = store.uploads.stage(id);
  try {
    for (const name of sampleFiles) {
      let raw = fs.readFileSync(path.join(__dirname,'sample',name));
      if (name === 'paper.css') {
        const color = ['#215d52','#3950ad','#944e34'][request.version % 3];
        raw = Buffer.concat([raw, Buffer.from('\n#edition{color:' + color + '}\n')]);
      }
      await store.uploads.upload(id,t,name,Readable.from([raw]),raw.length);
    }
    return await store.publish(id,{ ...request, fromVersion:null, stage:t, entry:'main.cjs',page:'index.html',hooks:'hooks.js' },false,dry);
  } finally { store.uploads.cleanup(t); }
}

function admin(ctx) {
  const s = ctx.store;
  return handler(async (req,res) => {
    ensure(req.headers.host === ctx.host, '请求地址不匹配', 403);
    if (req.method === 'GET' && assets.has(req.url)) {
      const file = assets.get(req.url);
      res.setHeader('Content-Type',media[path.extname(file)] + '; charset=utf-8');
      return res.end(fs.readFileSync(path.join(__dirname,'ui',file)));
    }
    ensure(req.method === 'POST','只接受 POST',405);
    const actor=access.authorize(ctx,req.headers.authorization);
    return access.actors.run(actor,()=>dispatch(req,res,actor));
  },true);
  async function dispatch(req,res,actor) {
    ensure(!req.headers.origin || req.headers.origin === 'http://' + ctx.host, '请求来源不匹配',403);
    if (req.url === '/upload') {
      const { id, stage, name } = uploadInfo(Buffer.from(req.headers['x-qs-file'] || '', 'base64url'));
      access.check(s,actor,'upload',id);
      s.project(id,true);
      await s.uploads.upload(id,stage,name,req, Number(req.headers['content-length']));
      return json(res,{ ok:true });
    }
    ensure(req.url === '/api','地址无效',404);
    const body = await read(req);
    const { op, id } = body;
    access.check(s,actor,op,id);
    const owner=actor.role==='admin';
    if (op === 'state') {
      const projects = s.all(`SELECT id,name,kind,archived,first,created,signer,
        EXISTS(SELECT 1 FROM samples WHERE project=id) AS example,
        (SELECT MAX(version) FROM releases WHERE project=id) AS version FROM projects ORDER BY archived,created DESC`)
        .filter(p=>owner || actor.project===p.id);
      const current = projects.find(p => p.id === id) || projects[0];
      const state = { projects, active:current?.id, actor,
        ...(owner && {root:s.root,aliases:s.aliases(),feed:ctx.feed,ca:ctx.ca,keyDir:s.vault}),
        local:!!ctx.ca, platform:process.platform + '-' + process.arch };
      if (owner) Object.assign(state,{backups:backup.history(s.root),copying:!!ctx.copy});
      if (current) {
        const key = current.id;
        const releases = s.all(`SELECT version,title,notes,created,percent,paused,fromVersion,fingerprint,hash,
          size,bytes,written,total,entry,page,hooks FROM releases WHERE project=? ORDER BY version DESC`,key);
        state.policy=health.policy(s,key);
        state.guard=health.report(s,key,releases[0]?.version);
        state.registered=s.one('SELECT COUNT(*) AS n FROM managed WHERE project=? AND revoked=0',key).n;
        state.decisions=s.all('SELECT version FROM guards WHERE project=? ORDER BY version DESC LIMIT 12',key)
          .map(r=>health.report(s,key,r.version));
        if (owner) state.members=s.all('SELECT id,role,name,created,expires,revoked FROM grants WHERE project=? ORDER BY created DESC',key);
        if (owner) state.managed=s.all('SELECT name,substr(device,2) AS id,created,revoked FROM managed WHERE project=? ORDER BY created DESC',key);
        Object.assign(state,{ releases, busy:s.busy.has(key), keys:owner?s.keys(key):[],
          audit:s.all('SELECT action,detail,created,actor FROM audit WHERE project=? ORDER BY rowid DESC LIMIT 40',key)
            .map(row=>owner?row:{...row,detail:''}),
          stats:ctx.stats(key,body.version,body.lab === true) });
      }
      return json(res,state);
    }
    if (['backup','verifyBackup','restore'].includes(op)) return json(res,await backup.manage(ctx,body));
    if (op === 'create') return json(res,{ id:s.create(body) });
    if (op === 'stop') {
      ensure(body.confirm === true,'请确认停止');
      ensure(!s.busy.size && !ctx.copy,'请等待任务完成',409);
      setImmediate(ctx.close);
      return json(res,{ ok:true });
    }
    const p = s.project(id);
    switch (op) {
      case 'grant': return json(res,s.tx(()=>access.grant(s,id,body)));
      case 'ungrant': s.tx(()=>access.revoke(s,id,body.grant)); break;
      case 'policy': s.tx(()=>health.configure(s,id,body)); break;
      case 'resolve': s.tx(()=>health.resolve(s,id,body)); ctx.health.schedule(id); break;
      case 'enroll': return json(res,s.tx(()=>health.enroll(s,p,ctx.config(p),body.name)));
      case 'revoke': s.tx(()=>health.revoke(s,id,body.device)); break;
      case 'edit': s.edit(id,body); break;
      case 'trust': s.tx(() => s.trust(id,body)); break;
      case 'rollout': s.tx(() => s.rollout(id,body)); break;
      case 'stage': s.project(id,true); return json(res,{ stage:s.uploads.stage(id) });
      case 'discard': s.uploads.staged(id,body.stage); s.uploads.cleanup(body.stage); break;
      case 'preflight': return json(res,body.sample===true?await sample(s,id,body,true):await s.publish(id,body,false,true));
      case 'publish': return json(res,await s.publish(id,body));
      case 'sample': return json(res,await sample(s,id,body));
      case 'files': return json(res,JSON.parse(s.release(id,body.version).resources));
      case 'download': {
        const r = s.release(id,body.version);
        return binary(req,res,s.signed(r),r.hash);
      }
      case 'config': return json(res,ctx.config(p));
      case 'lab':
        ensure(integer(body.count,1,24),'选择 1 至 24 个测试客户端');
        return json(res,await ctx.lab(p,body.count,body.fault === true));
      default: throw new Invalid('操作不存在',404);
    }
    json(res,{ ok:true });
  }
}
module.exports = { admin, sample };
