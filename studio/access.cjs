'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const { token, sha, ensure, integer, label } = require('./common.cjs');
const actors = new AsyncLocalStorage();
const read = new Set(['state','files']);
const write = new Set(['stage','upload','discard','preflight','sample','publish','download','rollout','lab']);
function init(s) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS grants(
    id TEXT PRIMARY KEY,project TEXT REFERENCES projects,name TEXT,role TEXT,
    verifier TEXT UNIQUE,created INTEGER,expires INTEGER,revoked INTEGER DEFAULT 0);`);
  if (!s.all('PRAGMA table_info(audit)').some(r=>r.name==='actor'))
    s.db.exec("ALTER TABLE audit ADD COLUMN actor TEXT DEFAULT '旧版记录'");
}
function authorize(ctx,header) {
  if (header==='Bearer '+ctx.token) return {role:'admin',name:'本机管理员'};
  ensure(/^Bearer [a-f0-9]{64}$/.test(header),'请从启动入口重新打开控制台',401);
  const a=ctx.store.one(`SELECT id,role,project,name,expires FROM grants
    WHERE verifier=? AND revoked=0 AND expires>?`,sha(header.slice(7)),Date.now());
  ensure(a && ['publisher','observer'].includes(a.role),'凭据无效或已过期',401);
  return a;
}
function check(s,a,op,id) {
  if (a.role==='admin') return;
  ensure(s.one('SELECT 1 FROM grants WHERE id=? AND revoked=0 AND expires>?',a.id,Date.now()),'授权已失效',401);
  ensure((read.has(op) || (a.role==='publisher' && write.has(op))) &&
    (id===a.project || op==='state' && !id),'没有该操作或应用的权限',403);
}
function grant(s,id,{role,name,hours}) {
  s.project(id,true);
  ensure(['publisher','observer'].includes(role) && integer(hours,1,720),'请指定角色和 1 至 720 小时的有效期');
  name=label(name);
  const code=token(32), key=token(), created=Date.now();
  s.run('INSERT INTO grants VALUES(?,?,?,?,?,?,?,0)',key,id,name,role,sha(code),created,created+3600000*hours);
  s.log(id,'授权成员',name+' · '+role+' · '+hours+'h · '+key.slice(0,8));
  return {id:key,token:code};
}
function revoke(s,id,key) {
  ensure(typeof key==='string' && s.run('UPDATE grants SET revoked=1 WHERE project=? AND id=? AND revoked=0',
    id,key).changes===1,'授权不存在');
  s.log(id,'撤销授权',key.slice(0,8));
}
function actor() {
  const a=actors.getStore();
  return a ? a.name+(a.id?' · '+a.id.slice(0,8):'') : '系统';
}
function recheck(s,id) {
  const a=actors.getStore();
  if(a) check(s,a,'publish',id);
}
module.exports={init,authorize,check,grant,revoke,actor,recheck,actors};
