'use strict';
// Promote a pair of already signed releases. Never pass an application
// secret or a QuietShift private key to CI. Only fast-forward updates are allowed.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {verify,verifyPair,pinned,read,advance,root}=require('./pack.cjs');
const {need,BUNDLED,version}=require('../quietshift-auto/bootstrap/format.cjs');
const REF='refs/heads/quietshift-sdk',NAME='auto-v1.qsu',TOOLS='tools-v1.qsu',REPO='Hukerr/QuietShift';
const oid=/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
function git(cwd,args,input,raw=false) {
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'QuietShift SDK',GIT_AUTHOR_EMAIL:'41898282+github-actions[bot]@users.noreply.github.com',
    GIT_COMMITTER_NAME:'QuietShift SDK',GIT_COMMITTER_EMAIL:'41898282+github-actions[bot]@users.noreply.github.com'};
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.QUIETSHIFT_SIGNING_KEY;
  const r=spawnSync('git',args,{cwd,env,input,windowsHide:true,timeout:90000,maxBuffer:6000000});
  need(r.status===0,'Git '+args[0]+' failed');
  return raw?r.stdout:r.stdout.toString().trim();
}

function publish(cwd,raw,{key=pinned.key,source=root,initial=false,builder,adapters}={}) {
  const {sdk:release,kit}=builder?verifyPair(raw,builder,key,source,adapters):{sdk:verify(raw,key,source)};
  need(kit || release.n<version('1.2.0').n,'missing tools attachment');
  const cmd=(args,input,binary)=>git(cwd,args,input,binary);
  const remote=()=>cmd(['ls-remote','--heads','origin',REF]);
  const line=remote();
  const [prior,ref]=line.split('\t');
  let old,priorTools;
  if(prior) {
    need(oid.test(prior) && ref===REF,'branch');
    cmd(['fetch','--quiet','--no-tags','--no-write-fetch-head','--refmap=','origin',REF]);
    need(remote()===line,'another publication in progress');
    const entries=cmd(['ls-tree','-z',prior]).split('\0').filter(Boolean);
    const ok=(i,name)=>/^100644 blob [a-f0-9]{40,64}\t[^\t]+$/.test(entries[i]) && entries[i].split('\t')[1]===name;
    need(ok(0,NAME) && (entries.length===1 || entries.length===2 && ok(1,TOOLS)),'unexpected branch contents');
    const get=name=>cmd(['cat-file','blob',prior+':'+name],undefined,true);
    if(entries.length===2) {
      need(kit,'cannot remove tools');
      ({sdk:old,kit:priorTools}=verifyPair(get(NAME),get(TOOLS),key,null));
    } else {
      old=verify(get(NAME),key,null);
      need(old.n<version('1.2.0').n,'missing prior tools');
    }
  }
  const status=advance(old,release);
  if(kit) need(advance(priorTools,kit)===status,'split promotion');
  if(status==='published') {
    need(!initial || !prior,'channel already initialized');
    const entries=[[NAME,raw],...(kit?[[TOOLS,builder]]:[])];
    const tree=cmd(['mktree'],entries.map(([name,bytes])=>{
      const blob=cmd(['hash-object','-w','--stdin'],bytes);
      need(oid.test(blob),'Git blob');
      return '100644 blob '+blob+'\t'+name+'\n';
    }).join(''));
    need(oid.test(tree),'Git tree');
    const id=cmd(['commit-tree',tree,...(prior?['-p',prior]:[]),'-m','QuietShift Auto SDK '+release.version]);
    need(oid.test(id),'Git commit');
    cmd(['push','--quiet','origin',id+':'+REF]);
    need(remote()===id+'\t'+REF,'remote readback');
  }
  return {status,version:release.version,sha256:release.hash,toolsSha256:kit?.hash};
}

function releaseEvent(event,env,head,build=BUNDLED) {
  const tag='v'+build;
  const r=event.release;
  need(env.GITHUB_EVENT_NAME==='release' && env.GITHUB_REPOSITORY===REPO &&
    event.repository?.full_name===REPO && event.repository.private===false &&
    event.action==='published' && r?.draft===false && r.prerelease===false &&
    version(build).rc===1000 && r.tag_name===tag && env.GITHUB_REF==='refs/tags/'+tag &&
    oid.test(head) && env.GITHUB_SHA===head,'release event');
  function asset(name) {
    const rows=r.assets.filter(a=>a.name===name);
    need(rows.length===1 && rows[0].state==='uploaded' && Number.isSafeInteger(rows[0].size) &&
      rows[0].size>0 && rows[0].size<=4194304,'release attachment');
    return rows[0];
  }
  return version(build).n<version('1.2.0').n?asset(NAME):[asset(NAME),asset(TOOLS)];
}

function main() {
  const cwd=path.resolve(__dirname,'../..');
  const [op,file,other,...rest]=process.argv.slice(2);
  need(op==='github' && file && other && !rest.length,'use github RUNTIME TOOLS');
  need(/^https:\/\/github\.com\/Hukerr\/QuietShift(?:\.git)?$/i.test(git(cwd,['remote','get-url','origin'])),'official remote');
  const raw=read(file),builder=read(other);
  const assets=releaseEvent(JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH)),process.env,
    git(cwd,['rev-parse','HEAD']));
  const {sdk,kit}=verifyPair(raw,builder);
  for(const [i,image] of [sdk,kit].entries()) {
    const asset=assets[i];
    need(asset.size===image.raw.length && (!asset.digest || asset.digest==='sha256:'+image.hash),'asset mismatch');
  }
  console.log(JSON.stringify(publish(cwd,raw,{builder})));
}
if(require.main===module) {
  try {main();}catch(e){console.error(e.message);process.exitCode=1;}
}
module.exports={publish,releaseEvent};
