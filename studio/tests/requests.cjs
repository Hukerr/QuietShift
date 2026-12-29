'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const tls = require('node:tls');
const { openStudio } = require('../server.cjs');

async function workspace(options={}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'qs-studio-'));
  const ctx = await openStudio({root,...options});
  const previous = tls.getCACertificates('default');
  if (ctx.ca) tls.setDefaultCACertificates([fs.readFileSync(ctx.ca,'ascii')]);
  return { ...ctx, ...requests(ctx), root, async finish() {
    await ctx.close();
    tls.setDefaultCACertificates(previous);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:6});
  } };
}
function requests({host,token}) {
  async function request(data,file,extra={}) {
    const headers={Authorization:'Bearer '+token,'content-type':'application/json',...extra};
    if (file) headers['x-qs-file']=Buffer.from(JSON.stringify(data)).toString('base64');
    return fetch('http://'+host+(file?'/upload':'/api'),{method:'POST',body:file??JSON.stringify(data),headers});
  }
  async function api(data,status=200,file) {
    const r=await request(data,file);
    if (data.op==='download' && r.ok) return Buffer.from(await r.arrayBuffer());
    const output=await r.json();
    assert.equal(r.status,status,output.error || 'HTTP status');
    return output;
  }
  async function release(id,version,entry,files,options={}) {
    const {stage}=await api({op:'stage',id});
    for (const [name,raw] of Object.entries(files)) {
      await api({id,stage,name},200,Buffer.from(raw));
    }
    return api({id,op:'publish',stage,entry,page:'index.html',hooks:'hooks.js',
      version,title:'测试 v'+version,percent:100,...options});
  }
  return {request,api,release};
}
module.exports = { workspace, requests };
