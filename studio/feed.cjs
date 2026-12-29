'use strict';
const path = require('node:path');
const { ensure, integer, sha, plain } = require('./common.cjs');
const { handler, read, json, binary } = require('./http.cjs');

const health = require('./health.cjs');
const BUCKETS = 10000;
const bucket = (app, device) => parseInt(sha('quietshift/rollout/1\n' + app + '\n' + device).slice(0,12),16) % BUCKETS;
const errors = ['transfer','health','activation','handover','integrity','interrupted','timeout'];

// Select just before committing. A pause or reissue that arrived while requests
// were queued must apply to the entire batch. Never cache verification across batches.
function createOffers(s) {
  const pending=new Map();
  const query=sql=>s.db.prepare(sql);
  const seen=query(`INSERT INTO devices VALUES (?,?,?,?) ON CONFLICT(project,device)
    DO UPDATE SET version=MAX(version,excluded.version),seen=excluded.seen`);
  const add=query('INSERT OR IGNORE INTO offers VALUES (?,?,?,?)');
  const pinned=query('SELECT 1 FROM offers WHERE project=? AND device=? AND version=?');
  function flush(id) {
    const batch=pending.get(id);
    if (!batch)return;
    pending.delete(id);
    clearTimeout(batch.timer);
    const groups=new Map();
    try {
      const latest=s.latest(id);
      ensure(latest,'暂无版本',404);
      for(const q of batch.list) {
        const eligible=latest.paused?pinned.get(id,q.device,latest.version):
          latest.percent===100 || bucket(id,q.device)<latest.percent*100;
        const version=latest.version-(eligible?0:1);
        if(!groups.has(version))groups.set(version,[]);
        groups.get(version).push(q);
      }
      for(const [version,group] of groups) {
        try {
          const r=version===latest.version?latest:s.release(id,version);
          const raw=s.signed(r);
          if(group.some(q=>q.record))s.tx(()=>{
            const now=Date.now();
            for(const {device,record} of group)if(record){
              seen.run(id,device,version,now);
              add.run(id,device,version,now);
            }
          });
          for(const q of group)q.resolve({raw,hash:r.hash});
        } catch(e) {for(const q of group)q.reject(e);}
      }
    } catch(e) {for(const q of batch.list)q.reject(e);}
  }
  return (id,device,record)=>new Promise((resolve,reject)=>{
    if(!pending.has(id))pending.set(id,{list:[],timer:setTimeout(flush,2,id)});
    const batch=pending.get(id);
    batch.list.push({device,record,resolve,reject});
    if(batch.list.length===128)flush(id);
  });
}
function record(s,id,device,e) {
  const { version, attempt, result, reason, duration, reused, resumed, downloaded } = e;
  ensure(integer(version) && typeof attempt === 'string' && /^[a-f0-9]{32}$/.test(attempt) &&
    integer(duration,0,604800000) && (result === 'success' ? reason === '' :
    result === 'failure' ? errors.includes(reason) : result === 'skipped' && reason === 'superseded'), '无效事件');
  ensure(s.one('SELECT 1 FROM offers WHERE project=? AND device=? AND version=?',id,device,version), '未下发该版本',403);
  const { total } = s.release(id,version);
  const sum = reused + resumed + downloaded;
  ensure([reused,resumed,downloaded].every(n => integer(n,0,total)) &&
    (result === 'success' ? sum === total : sum <= total), '传输计数不一致');
  const values = [id,device,version,attempt,result,reason,duration,reused,downloaded,resumed];
  const row = s.run('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?,?,?,?,?)',...values,Date.now());
  if (!row.changes) {
    const existing = s.one('SELECT * FROM events WHERE project=? AND device=? AND attempt=?',id,device,attempt);
    ensure(values.every((v,i) => Object.values(existing)[i] === v),'事件编号冲突',409);
  }
  if (row.changes && integer(e.completedAt) && Date.now()-e.completedAt>=60000)
    s.run('INSERT INTO delayed VALUES(?,?,?,?,?)',id,device,attempt,version,Date.now()-e.completedAt);
  return { recorded:!!row.changes };
}
function feed(ctx) {
  const s = ctx.store;
  const offer=createOffers(s);
  return handler(async(req,res) => {
    const m = /^\/v1\/([a-z0-9][a-z0-9._-]{0,79})\/([a-f0-9]{64})\/([a-f0-9]{32})\/(latest\.qsu|events|blocks\/([a-f0-9]{64})\.qsb)$/.exec(req.url);
    ensure(m && !req.headers.origin,'未知通道',404);
    const [,id,access,uid,route,hash] = m;
    const p = s.project(id);
    const lab = ctx.labAccess(p) === access;
    ensure(lab || p.access === access, '无效通道',404);
    const device = (lab ? 'l' : 'r') + uid;
    if (route === 'events') {
      ensure(req.method === 'POST', '方法不支持',405);
      const event=await read(req,1024);
      const trusted=health.authenticate(s,id,device,req.headers.authorization);
      const result=s.tx(()=>{
        const saved=record(s,id,device,event);
        if (trusted && saved.recorded) health.vote(s,id,device,event);
        return saved;
      });
      if (trusted) ctx.health.schedule(id);
      return json(res,result);
    }
    ensure(['GET','HEAD'].includes(req.method), '方法不支持',405);
    if (hash) {
      ensure(s.one(`SELECT 1 FROM objects b JOIN offers o ON b.project=o.project AND b.version=o.version
        WHERE b.project=? AND b.hash=? AND o.device=? LIMIT 1`, id,hash,device), '未分配资源',404);
      const block = plain(path.join(s.folder(id),'blocks',hash + '.qsb'),1048576);
      ensure(sha(block) === hash, '资源校验失败',503);
      return binary(req,res,block,hash,true);
    }
    const result=await offer(id,device,req.method==='GET');
    binary(req,res,result.raw,result.hash);
  });
}

function stats(s,id,version,lab) {
  const prefix = (lab ? 'l' : 'r') + '%';
  const filter = integer(version) ? ' AND version=?' : '';
  const args = [id,prefix,...(filter ? [version] : [])];
  const clause = ' WHERE project=? AND device LIKE ?' + filter;
  const totals = s.one(`SELECT COUNT(*) AS attempts, COUNT(DISTINCT device) AS reporting,
    TOTAL(result='success') AS success, TOTAL(result='failure') AS failed, TOTAL(result='skipped') AS skipped,
    ROUND(AVG(CASE WHEN result='success' THEN duration END)) AS avgMs,
    TOTAL(CASE WHEN result='success' THEN reused+resumed ELSE 0 END) AS saved,
    TOTAL(downloaded) AS downloaded FROM events` + clause,...args);
  const { devices } = s.one('SELECT COUNT(DISTINCT device) AS devices FROM offers' + clause,...args);
  const reasons = s.all('SELECT reason,COUNT(*) AS n FROM events' + clause +
    " AND result='failure' GROUP BY reason ORDER BY n DESC", ...args);
  const recent = s.all(`SELECT version,substr(device,2,8) AS device,duration,result,reason,reused,resumed,downloaded,created
    FROM events` + clause + ' ORDER BY rowid DESC LIMIT 60',...args);
  const series = s.all(`SELECT version,TOTAL(result='success') AS ok,TOTAL(result='failure') AS failed,
    TOTAL(result='skipped') AS skipped FROM events` + clause +
    ' GROUP BY version ORDER BY version DESC LIMIT 30',...args);
  const {delayed}=s.one('SELECT COUNT(*) AS delayed FROM delayed'+clause,...args);
  return { ...totals,devices,lab,reasons,recent,series,delayed };
}
module.exports = { feed, stats, bucket, createOffers };
