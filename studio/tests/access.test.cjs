'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {workspace,requests}=require('./requests.cjs');
const wire=require('quietshift/engine/wire.cjs');
const id='app.one', other='app.two';
async function grant(t) {
  const s=await workspace();
  t.after(()=>s.finish());
  const admin=(op,fields={},status)=>s.api({id,op,...fields},status);
  for (const project of [id,other]) await admin('create',{id:project,name:project,kind:'python'});
  await s.release(id,1,'start.py',{'start.py':'print(1)'});
  const role=async role=>{
    const auth=await admin('grant',{role,name:role,hours:24});
    const api=requests({host:s.host,token:auth.token});
    return {...api,auth,run:(op,fields={},status)=>api.api({op,id,...fields},status)};
  };
  return {...s,admin,releaseUser:await role('publisher'),reader:await role('observer')};
}
test('access rights are enforced on both routes before a stage or project can be accessed',async t=>{
  const {admin,reader,releaseUser,store}=await grant(t);
  await admin('grant',{name:'no',role:'admin',hours:1},400);
  await admin('grant',{name:'no',role:'publisher',hours:721},400);
  for(const user of [releaseUser,reader]){
    const page=await user.api({op:'state'});
    assert.deepEqual(page.projects.map(p=>p.id),[id]);
    assert(!page.root && !page.keyDir && !page.aliases && !page.members && !page.managed);
    assert(!JSON.stringify(page).includes('sign-'));
    assert(!JSON.stringify(page).includes(user.auth.token));
    assert(!JSON.stringify(await admin('state')).includes(user.auth.token));
    assert.equal((await user.run('files',{version:1})).length,1);
    await user.run('files',{version:1,id:other},403);
    await user.run('state',{id:other},403);
    for(const op of ['policy','resolve','enroll','revoke','create','stop','edit','trust','grant','ungrant','config','backup','restore'])
      await user.run(op,{role:'admin'},403);
  }
  const {stage}=await releaseUser.run('stage');
  for(const op of ['stage','publish','discard','sample','download','rollout','lab','preflight'])
    await reader.run(op,{stage},403);
  await reader.api({id,stage,name:'start.py'},403,Buffer.from('abc'));
  await releaseUser.api({id:other,stage,name:'start.py'},403,Buffer.from('abc'));
  await releaseUser.api({id,stage,name:'start.py'},200,Buffer.from('print(2)'));
  await releaseUser.run('publish',{stage,entry:'start.py',version:2,title:'second',percent:100});
  const v=await admin('state');
  assert.equal(v.audit[0].actor,'publisher · '+releaseUser.auth.id.slice(0,8));
  await admin('ungrant',{grant:releaseUser.auth.id});
  await releaseUser.run('state',{},401);
  store.run('UPDATE grants SET expires=1 WHERE id=?',reader.auth.id);
  await reader.run('state',{},401);
});
test('revoking a grant during a build prevents even an already signed bundle from becoming live',async t=>{
  const {releaseUser,admin,store}=await grant(t);
  const {stage}=await releaseUser.run('stage');
  await releaseUser.api({id,stage,name:'start.py'},200,Buffer.from('print(2)'));
  const original=wire.commit;
  wire.commit=async(...args)=>{
    await original(...args);
    await admin('ungrant',{grant:releaseUser.auth.id});
  };
  try {
    await releaseUser.run('publish',{stage,entry:'start.py',version:2,title:'second',percent:100},401);
    assert.equal(store.latest(id).version,1);
  } finally { wire.commit=original; }
});
