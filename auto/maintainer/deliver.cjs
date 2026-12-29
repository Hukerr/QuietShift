'use strict';
// A release publishes an already signed file. Never pass an application
// secret or a QuietShift private key to CI. Only fast-forward updates are allowed.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {verify,pinned,read,advance,root}=require('./pack.cjs');
const {need,BUNDLED,version}=require('../quietshift-auto/bootstrap/format.cjs');
const REF='refs/heads/quietshift-sdk',NAME='auto-v1.qsu',REPO='Hukerr/QuietShift';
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

function publish(cwd,raw,{key=pinned.key,source=root,initial=false}={}) {
  const release=verify(raw,key,source);
  const cmd=(args,input,binary)=>git(cwd,args,input,binary);
  const remote=()=>cmd(['ls-remote','--heads','origin',REF]);
  const line=remote();
  const [prior,ref]=line.split('\t');
  let old;
  if(prior) {
    need(oid.test(prior) && ref===REF,'branch');
    cmd(['fetch','--quiet','--no-tags','--no-write-fetch-head','--refmap=','origin',REF]);
    need(remote()===line,'another publication in progress');
    const entry=cmd(['ls-tree','-z',prior]);
    need(/^100644 blob [a-f0-9]{40,64}\tauto-v1\.qsu\0$/.test(entry),'unexpected branch contents');
    old=verify(cmd(['cat-file','blob',prior+':'+NAME],undefined,true),key,null);
  }
  const status=advance(old,release);
  if(status==='published') {
    need(!initial || !prior,'channel already initialized');
    const blob=cmd(['hash-object','-w','--stdin'],raw);
    need(oid.test(blob),'Git blob');
    const tree=cmd(['mktree'],'100644 blob '+blob+'\t'+NAME+'\n');
    need(oid.test(tree),'Git tree');
    const id=cmd(['commit-tree',tree,...(prior?['-p',prior]:[]),'-m','QuietShift Auto SDK '+release.version]);
    need(oid.test(id),'Git commit');
    cmd(['push','--quiet','origin',id+':'+REF]);
    need(remote()===id+'\t'+REF,'remote readback');
  }
  return {status,version:release.version,sha256:release.hash};
}

function releaseEvent(event,env,head,build=BUNDLED) {
  const tag='v'+build;
  const r=event.release;
  need(env.GITHUB_EVENT_NAME==='release' && env.GITHUB_REPOSITORY===REPO &&
    event.repository?.full_name===REPO && event.repository.private===false &&
    event.action==='published' && r?.draft===false && r.prerelease===false &&
    version(build).rc===1000 && r.tag_name===tag && env.GITHUB_REF==='refs/tags/'+tag &&
    oid.test(head) && env.GITHUB_SHA===head,'release event');
  const assets=r.assets.filter(a=>a.name===NAME);
  need(assets.length===1 && assets[0].state==='uploaded' && assets[0].size<=4194304,'release attachment');
  return assets[0];
}

function main() {
  const cwd=path.resolve(__dirname,'../..');
  const [op,file,...rest]=process.argv.slice(2);
  need((op==='seed' || op==='github') && file && !rest.length,'use seed|github FILE');
  need(/^https:\/\/github\.com\/Hukerr\/QuietShift(?:\.git)?$/i.test(git(cwd,['remote','get-url','origin'])),'official remote');
  const raw=read(file);
  if(op==='github') {
    const asset=releaseEvent(JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH)),process.env,
      git(cwd,['rev-parse','HEAD']));
    need(asset.size===raw.length && (!asset.digest || asset.digest==='sha256:'+verify(raw).hash),'asset mismatch');
  } else {
    need(!process.env.GITHUB_ACTIONS && BUNDLED==='1.0.0-rc.4','seed only once');
  }
  console.log(JSON.stringify(publish(cwd,raw,{initial:op==='seed'})));
}
if(require.main===module) {
  try {main();}catch(e){console.error(e.message);process.exitCode=1;}
}
module.exports={publish,releaseEvent};
