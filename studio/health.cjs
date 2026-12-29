'use strict';
// Only operators can enroll voters. Legacy/shared feed credentials are not votes.
const { ensure, integer, label, sha, token } = require('./common.cjs');
const OFF = {mode:'off',minimum:20,threshold:20};
function init(s) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS policies(project TEXT PRIMARY KEY REFERENCES projects,
    mode TEXT,minimum INTEGER,threshold INTEGER);
    CREATE TABLE IF NOT EXISTS managed(project TEXT REFERENCES projects, device TEXT, name TEXT,
      verifier TEXT, created INTEGER, revoked INTEGER DEFAULT 0, PRIMARY KEY(project,device));
    CREATE TABLE IF NOT EXISTS guards(project TEXT,version INTEGER,mode TEXT,minimum INTEGER,
      threshold INTEGER,state TEXT,reason TEXT,changed INTEGER,PRIMARY KEY(project,version),
      FOREIGN KEY(project,version) REFERENCES releases);
    CREATE TABLE IF NOT EXISTS votes(project TEXT,version INTEGER,device TEXT,failed INTEGER,
      PRIMARY KEY(project,version,device),FOREIGN KEY(project,version) REFERENCES guards);
    CREATE INDEX IF NOT EXISTS versionVotes ON votes(project,version,failed);`);
}
function policy(s,id) {
  return s.one('SELECT mode,minimum,threshold FROM policies WHERE project=?',id) || {...OFF};
}
function configure(s,id,{mode,minimum,threshold,ack}) {
  s.project(id,true);
  ensure(['off','pause','rollback'].includes(mode) && integer(minimum,2,100000) &&
    integer(threshold,1,100),'至少 2 台设备，失败率为 1 至 100 的整数');
  ensure(mode!=='rollback'||ack===true,'请确认自动签发权限');
  s.run('INSERT OR REPLACE INTO policies VALUES(?,?,?,?)',id,mode,minimum,threshold);
  s.log(id,'设置后续发布策略',mode+' · ≥ '+minimum+' 台 · ≥ '+threshold+'%');
}
function enroll(s,p,config,name) {
  s.project(p.id,true);
  const id=token(),secret=token(32);
  s.run('INSERT INTO managed VALUES(?,?,?,?,?,0)',p.id,'r'+id,label(name),sha(secret),Date.now());
  s.log(p.id,'登记设备',name+' · '+id.slice(0,8));
  return {...config,registration:{id,secret}};
}
function revoke(s,id,device) {
  s.project(id,true);
  ensure(typeof device==='string' && s.run('UPDATE managed SET revoked=1 WHERE project=? AND device=? AND revoked=0',
    id,'r'+device).changes===1,'没有可撤销的设备');
  s.log(id,'撤销设备',device.slice(0,8));
}
function authenticate(s,id,device,bearer) {
  if(device[0]!=='r') return false;
  const m=s.one('SELECT verifier,revoked FROM managed WHERE project=? AND device=?',id,device);
  if (!m && !bearer) return false;
  ensure(m && !m.revoked && /^Bearer [0-9a-f]{64}$/.test(bearer) &&
    sha(bearer.slice(7))===m.verifier,'设备凭据无效',403);
  return true;
}
function current(s,id,version) {
  if (!version) return;
  return s.one('SELECT * FROM guards WHERE project=? AND version=?',id,version);
}
function isFrozen(g) {
  return ['paused','pending','failed'].includes(g?.state);
}
function report(s,id,version) {
  const g=current(s,id,version);
  if(!g) return null;
  const tally=s.one('SELECT COUNT(*) AS samples,TOTAL(failed) AS failures FROM votes WHERE project=? AND version=?',id,version);
  return {...g,...tally};
}
function arm(s,id,version) {
  const {mode,minimum,threshold}=policy(s,id);
  if(mode!=='off') s.run('INSERT INTO guards VALUES(?,?,?,?,?,?,?,?)',
    id,version,mode,minimum,threshold,'watching','',Date.now());
}
function change(s,g,state,reason) {
  s.run('UPDATE guards SET state=?,reason=?,changed=? WHERE project=? AND version=?',
    state,reason,Date.now(),g.project,g.version);
  s.log(g.project,'健康策略 · '+state,'v'+g.version+' · '+reason);
}
function vote(s,id,device,e) {
  if (e.result!=='success' && !(e.result==='failure' && ['activation','health','handover'].includes(e.reason))) return;
  const g=current(s,id,e.version);
  if (g?.state!=='watching' || s.latest(id).version!==e.version || s.project(id).archived) return;
  if (!s.run('INSERT OR IGNORE INTO votes VALUES(?,?,?,?)',id,e.version,device,+(e.result==='failure')).changes) return;
  const {samples,failures}=report(s,id,e.version);
  if (samples<g.minimum || failures*100<g.threshold*samples) return;
  change(s,g,g.mode==='rollback'?'pending':'paused',failures+' / '+samples+' 台失败');
  s.run('UPDATE releases SET paused=1 WHERE project=? AND version=?',id,e.version);
}
function resolve(s,id,{version,action,ack}) {
  s.project(id,true);
  const g=current(s,id,version);
  ensure(ack===true && integer(version) && g && s.latest(id).version===version &&
    ['failed','paused'].includes(g.state),'当前版本不可处理',409);
  if (action==='resume') {
    change(s,g,'released','管理员解除本版保护');
    s.run('UPDATE releases SET paused=0 WHERE project=? AND version=?',id,version);
  } else {
    ensure(action==='retry' && g.state==='failed','请选择可用操作');
    change(s,g,'pending','管理员重试');
  }
}
// Freeze and the decisive vote share a transaction. Pending work is replayable.
// A successful reissue and its terminal state are also committed together.
function scheduler(s) {
  const active=new Map();
  let closing=false;
  function schedule(id) {
    if (closing || active.has(id)) return;
    const latest=s.latest(id);
    const g=current(s,id,latest?.version);
    if(g?.state!=='pending') return;
    const job=(async()=>{
      while(s.busy.has(id)) await new Promise(done=>setTimeout(done,40));
      if(closing || s.latest(id).version!==g.version || current(s,id,g.version).state!=='pending') return;
      try {
        await s.publish(id,{version:g.version+1,percent:100,fromVersion:g.version-1,
          title:'自动恢复 v'+(g.version-1),notes:'v'+g.version+' 触发健康策略。'+g.reason},true);
      } catch {
        if (s.latest(id).version===g.version) s.tx(()=>change(s,g,'failed','签发失败，检查签名密钥、历史资源和磁盘'));
      }
    })();
    active.set(id,job);
    job.catch(()=>console.error('健康策略执行失败，保持暂停')).finally(()=>active.delete(id));
  }
  for (const row of s.all("SELECT project FROM guards WHERE state='pending'")) schedule(row.project);
  return {schedule,async drain(){closing=true;await Promise.allSettled([...active.values()]);}};
}
module.exports={init,policy,configure,enroll,revoke,authenticate,current,isFrozen,report,arm,change,vote,resolve,scheduler};
