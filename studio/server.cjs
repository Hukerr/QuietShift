'use strict';
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const { createHmac } = require('node:crypto');
const { fork,spawn } = require('node:child_process');
const { once } = require('node:events');
const { claim } = require('quietshift/engine/owner.cjs');
const { ensure, dir, token, plain, sha, integer } = require('./common.cjs');
const { admin } = require('./admin.cjs');
const { feed,stats } = require('./feed.cjs');
const Store = require('./store.cjs');
const local = require('./tls.cjs');

function lab(ctx,p,count,fault) {
  ensure(!p.archived && ctx.ca, '验证台仅适用于本机模式');
  const latest = ctx.store.latest(p.id);
  ensure(latest, '请先发布一版');
  // During a rollout an unenrolled device can still fetch the larger, stable image.
  const stable = latest.percent === 100 && !latest.paused ? latest : ctx.store.release(p.id,latest.version - 1);
  ensure(Math.max(latest.total,stable.total) * count <= 2 ** 31, '请减少测试设备数，单轮最多校验 2 GiB 资源');
  ctx.store.project(p.id,true);
  ctx.store.busy.add(p.id);
  return runLab(ctx,p,count,fault).finally(()=>ctx.store.busy.delete(p.id));
}
async function runLab(ctx,p,count,fault) {
  const child = fork(path.join(__dirname,'lab.cjs'),[],{
    windowsHide:true,stdio:['ignore','ignore','inherit','ipc'],execArgv:[],
    env:{...process.env,NODE_EXTRA_CA_CERTS:ctx.ca}
  });
  return new Promise((resolve,reject) => {
    let response;
    const timer = setTimeout(()=>child.kill(),240000);
    child.on('message',msg => { response=msg; });
    child.once('error',reject);
    child.once('close',code=>{
      clearTimeout(timer);
      if (!response || code !== 0) reject(Error('Lab unavailable'));
      else resolve(response);
    });
    child.send({config:ctx.config(p,true),folder:path.join(ctx.store.root,'lab',sha(p.id)),count,fault});
  });
}

async function listen(server,port,host,limit=128) {
  ensure(integer(port,0,65535),'端口设置错误');
  ensure(integer(limit,1,12288),'连接上限需为 1 至 12288 的整数');
  server.maxConnections = limit;
  server.headersTimeout = 15000;
  server.requestTimeout = 600000;
  server.listen({port,host,exclusive:true});
  await once(server,'listening');
  return server.address().port;
}
async function openStudio({ root, port=0, feedPort=0, feedConnections=128, bind='127.0.0.1', cert, key, origin } = {}) {
  const rootDir = dir(path.resolve(root));
  const unlock = await claim(rootDir);
  const ctx = { token:token(32) };
  let management, clients, closing;
  ctx.close = () => closing ??= (async()=>{
    await Promise.all([management,clients].filter(s=>s?.listening).map(s=>new Promise(resolve=>{
      s.close(resolve);
      s.closeIdleConnections();
    })));
    await ctx.health?.drain();
    await ctx.copy?.catch(()=>{});
    ctx.store?.db.close();
    await unlock();
  })();
  try {
    ctx.store = new Store(rootDir);
    if (origin || cert || key || bind !== '127.0.0.1') {
      ensure(origin && cert && key && new URL(origin).protocol === 'https:' && new URL(origin).origin === origin,
        '私有部署需要 HTTPS 源地址、服务端证书和私钥');
    }
    const identity = cert ? { options:{ cert:plain(cert,1048576),key:plain(key,65536) } } : await local(rootDir);
    ctx.ca = identity.ca;
    ctx.labAccess = p => createHmac('sha256',ctx.token).update(p.id).digest('hex');
    ctx.stats = (id,version,test) => stats(ctx.store,id,version,test);
    ctx.config = (p,test=false) => ({
      appId:p.id,kind:p.kind,
      publicKey:ctx.store.all('SELECT pem FROM keys WHERE project=? AND trusted=1',p.id).map(k=>k.pem),
      endpoint:ctx.feed+'/v1/'+p.id+'/'+(test ? ctx.labAccess(p) : p.access)+'/'
    });
    ctx.lab = (p,count,fault) => lab(ctx,p,count,fault);
    clients = https.createServer({minVersion:'TLSv1.2',...identity.options},feed(ctx));
    const n = await listen(clients,feedPort,bind,feedConnections);
    ctx.feed = origin || ('https://127.0.0.1:' + n);
    management = http.createServer(admin(ctx));
    ctx.host = '127.0.0.1:'+await listen(management,port,'127.0.0.1');
    ctx.health=require('./health.cjs').scheduler(ctx.store);
    ctx.url = 'http://' + ctx.host + '/#' + ctx.token;
    return ctx;
  } catch (e) { await ctx.close(); throw e; }
}
function browser(url) {
  let command = 'xdg-open', args = [url];
  if (process.platform === 'win32') {
    command = path.join(process.env.SystemRoot,'System32/rundll32.exe');
    args = ['url.dll,FileProtocolHandler',url];
  } else if (process.platform === 'darwin') command = 'open';
  const child = spawn(command,args,{windowsHide:true,stdio:'ignore',detached:true});
  child.on('error',()=>console.error('请手动打开上方地址'));
  child.unref();
}
async function main() {
  const env = process.env;
  const base = env.LOCALAPPDATA || path.join(os.homedir(),'.local','share');
  // 0.8 writes positional audit rows and cannot safely reopen an upgraded database.
  const root = env.QS_STUDIO_HOME || path.join(base,'QuietShift','Studio-0.9');
  process.umask(0o077);
  const ctx = await openStudio({root,port:Number(env.QS_STUDIO_PORT || '17370'),
    feedPort:Number(env.QS_FEED_PORT || '17371'),feedConnections:Number(env.QS_FEED_CONNECTIONS||128),
    origin:env.QS_FEED_ORIGIN,cert:env.QS_TLS_CERT,
    key:env.QS_TLS_KEY,bind:env.QS_FEED_BIND});
  console.log('QuietShift Studio 0.9.0\n管理地址仅限本人访问\n' + ctx.url + '\n更新服务 ' + ctx.feed);
  if (ctx.ca) console.log('本机客户端证书 ' + ctx.ca);
  if (!env.QS_STUDIO_HOME && require('node:fs').existsSync(path.join(base,'QuietShift','Studio','studio.sqlite')))
    console.log('发现旧版工作区。当前使用独立的 0.9 目录，迁移方法见 OPERATIONS.md。');
  if (process.argv.includes('--open') && env.QS_STUDIO_OPEN !== '0') browser(ctx.url);
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>void ctx.close());
}
if (require.main === module) main().catch(e=>{
  console.error(e.code === 'EADDRINUSE' ? '端口已占用，请检查已打开的 Studio 和端口设置' : e.message);
  process.exitCode=1;
});
module.exports = { openStudio };
