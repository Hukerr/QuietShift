'use strict';
const { ensure, Invalid } = require('./common.cjs');

function json(res, output, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(output ?? {}));
}
async function read(req, max = 16384) {
  ensure(req.headers['content-type']?.split(';')[0] === 'application/json', '请发送 JSON',415);
  const data = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    ensure(n <= max,'请求过大',413);
    data.push(chunk);
  }
  let obj;
  try { obj = JSON.parse(Buffer.concat(data).toString('utf8')); }
  catch { throw new Invalid('请求格式无效'); }
  ensure(obj && typeof obj === 'object' && !Array.isArray(obj),'需要 JSON 对象');
  return obj;
}
function handler(fn, admin = false) {
  return async (req,res) => {
    res.setHeader('Cache-Control','private, no-store, no-transform');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'");
    try { await fn(req,res); }
    catch (e) {
      if (res.headersSent) return res.destroy();
      if (!(e instanceof Invalid) && admin) console.error('Studio operation failed', e.code || e.name);
      json(res,{ error: admin && e instanceof Invalid ? e.message : '请求未完成，请检查文件、权限或重试' },
        e instanceof Invalid ? e.status : 503);
    }
  };
}
function binary(req,res,raw,hash,rangeAllowed=false) {
  const tag = '"' + hash + '"';
  res.setHeader('ETag',tag);
  if ((req.headers['if-none-match'] || '').split(',').some(v => v.trim().replace(/^W\//,'') === tag)) {
    return res.writeHead(304).end();
  }
  let status = 200;
  if (rangeAllowed) {
    res.setHeader('Accept-Ranges','bytes');
    const range = req.headers.range, match = req.headers['if-range'];
    if (range && (!match || match === tag)) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!m || Number(m[1]) >= raw.length || (m[2] && Number(m[2]) < Number(m[1]))) {
        return res.writeHead(416,{ 'Content-Range':'bytes */' + raw.length }).end();
      }
      const lo = Number(m[1]), hi = Math.min(raw.length-1,Number(m[2] || (raw.length-1)));
      status = 206;
      res.setHeader('Content-Range', 'bytes ' + lo + '-' + hi + '/' + raw.length);
      raw = raw.subarray(lo,hi+1);
    }
  }
  res.writeHead(status,{'Content-Type':'application/octet-stream','Content-Length':raw.length});
  res.end(req.method === 'HEAD' ? undefined : raw);
}
module.exports = { handler, json, read, binary };
