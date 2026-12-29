'use strict';
const roles={admin:'管理员',publisher:'发布人员',observer:'只读观察员'};
const modes={off:'仅监控',pause:'暂停推送',rollback:'自动回退'};
const phases={watching:'观察中',paused:'已熔断',pending:'回退签发中',failed:'签发失败',restored:'已回退',released:'已解除'};
const owner=()=>state.actor.role==='admin';
const frozen=()=>['paused','pending','failed'].includes(state.guard?.state);
const rate=g=>g.samples?+(100*g.failures/g.samples).toFixed(2)+'%':'—';
const iconsFor={safety:'shield',team:'cpu',backups:'box'};
function visible(op) {
  if(!state?.actor || owner())return true;
  const type=op.split(':')[0];
  if(['keys','new','projects','example','config','team','backups','power','policy','enroll'].includes(type))return false;
  return state.actor.role!=='observer' || !['publish','download','roll','pause','lab','undo'].includes(type);
}
function safetyStrip(){
  const g=state.guard;
  const last=state.decisions[0];
  if (!g && last?.state==='restored' && last.version+1===latest?.version) {
    return '<div class="protection between"><div class="wrap">'+glyph('shield')+
      '<div><b>v'+last.version+' 已回退 · 当前 v'+latest.version+'</b><p>'+
      last.samples+' 台有效设备中有 '+last.failures+' 台失败，已按 v'+latest.fromVersion+
      ' 的内容重新签发。</p></div></div>'+btn('safety','查看保护记录','small','next')+'</div>';
  }
  const title=g?'v'+g.version+' · '+phases[g.state]:'后续发布 · '+modes[state.policy.mode];
  const desc=frozen()?'已停止分配新设备。'+g.reason:g?
    g.samples+' 台已回报，'+g.failures+' 台失败 · 满 '+g.minimum+' 台且失败率达到 '+g.threshold+'% 时'+modes[g.mode]:
    state.registered+' 台已登记 · '+(state.policy.mode==='off'?'可以设置自动暂停或回退。':'新策略从下一次常规发布开始生效。');
  return '<div class="protection between '+(frozen()?'stopped':'')+'"><div class="wrap">'+glyph('shield')+
    '<div><b>'+enc(title)+'</b><p>'+enc(desc)+'</p></div></div>'+btn('safety','发布保护','small','next')+'</div>';
}
function safety() {
  const p=state.policy,g=state.guard, sample=g?.samples||0;
  const latestTitle=g?'v'+g.version+' · '+modes[g.mode]:latest?'v'+latest.version+' 未启用自动操作':'尚未发布';
  const controls=owner()&&!app.archived;
  const infoText=g?'本次发布采用签发时的规则。':'首版、手动回退和自动回退版本只记录结果。';
  const rows=state.decisions.map(d=>['v'+d.version,enc(modes[d.mode]),d.failures+' / '+d.samples,rate(d),d.minimum+' 台 · '+d.threshold+'%',
    tag(d.version!==latest?.version && d.state==='watching'?'观察结束':phases[d.state],d.state==='restored'?'blue':d.state==='watching'?'':'amber'),enc(d.reason||'—')]);
  return heading('发布保护','按已登记设备的首次有效结果判断版本健康状况，每 8 秒刷新。',controls?btn('policy','设置策略','soft','edit'):'')+
    (frozen()?info('已停止为 v'+g.version+' 分配新设备。'+g.reason+'。此前取得清单的设备仍可继续。',true):'')+
    '<div class="split"><article class="box stack watch"><div class="between"><h2>'+enc(latestTitle)+'</h2>'+
    (g?tag(phases[g.state],frozen()?'amber':'green'):tag('仅监控'))+'</div>'+
    '<div class="between"><div class="wrap"><div class="metric"><small>有效设备</small><strong>'+sample+'<small> 台</small></strong></div>'+
    '<div class="metric"><small>健康失败</small><strong>'+ (g?.failures||0)+'<small> 台</small></strong></div>'+
    '<div class="metric"><small>失败率</small><strong>'+(g?rate(g):'—')+'</strong></div></div></div>'+
    (g?'<div><progress value="'+Math.min(sample,g.minimum)+'" max="'+g.minimum+'"></progress><p class="fine">至少 '+g.minimum+' 台上报，且失败率达到 '+g.threshold+'% 时'+modes[g.mode]+'。</p></div>':'<p>'+infoText+'</p>')+
    (controls && frozen() && g.state!=='pending'?'<div class="wrap">'+(g.state==='failed'?btn('retry','重试自动回退','primary small'):'')+
      btn('resume','解除保护并继续推送','danger small')+btn('versions','查看历史版本','small')+'</div>':'')+
    '</article><article class="box stack"><div class="between"><h3>下次发布</h3>'+glyph('shield')+'</div><h2>'+modes[p.mode]+'</h2>'+
    '<p>'+(p.mode==='off'?'收集结果，保留手动决策。':'至少 '+p.minimum+' 台，失败率 ≥ '+p.threshold+'%。'+(p.mode==='rollback'?'用前一版内容签发更高序号。':'等待管理员处理。'))+'</p>'+
    tag(state.registered+' 台设备已登记',p.mode!=='off'&&state.registered<p.minimum?'amber':'green')+'</article></div>'+
    info('仅统计开启上报的已登记设备。下载失败、重复回报、旧版客户端和本机验证台不会触发自动操作。')+
    (rows.length?section('最近的保护记录',table(['版本','策略','失败 / 有效','失败率','触发条件','状态','处理记录'],rows)):'')+
    (owner()?section('已登记设备',state.managed.length?table(['设备名称','设备标识','登记时间','状态','操作'],state.managed.map((d,i)=>[
      enc(d.name),'<code>'+enc(d.id.slice(0,12))+'</code>',when(d.created),d.revoked?tag('已撤销'):tag('有效','green'),
      !d.revoked&&controls?btn('revoke:'+i,'撤销','plain bad'):'—'])):empty('cpu','尚无登记设备','每台设备单独导出一份配置，在首次安装时使用。'),
      controls?btn('enroll','登记设备','small','plus'):''):'');
}
function policyDialog() {
  const p=state.policy;
  modal('设置发布保护',select('达到条件后的操作','mode',Object.entries(modes),p.mode)+
    '<div class="two">'+field('最少有效设备数','minimum',p.minimum,'required min="2" max="100000"','number')+
    field('失败率阈值（%）','threshold',p.threshold,'required min="1" max="100"','number')+'</div>'+
    hint('从下一次常规发布开始生效。设备数和失败率同时达到阈值才会触发。请确保已登记的设备数量足够。')+
    '<div id="ack" class="stack"'+(p.mode==='rollback'?'':' hidden')+'>'+info('将自动使用当前签名密钥，把前一版内容签发为新的全量版本。请先确认数据兼容性。',true)+
    check('允许 Studio 自动签发回退版本','ack')+'</div>','保存策略',async d=>{
      if(d.mode==='rollback'&&!d.ack)throw Error('请确认自动签发权限。');
      await api('policy',{mode:d.mode,minimum:+d.minimum,threshold:+d.threshold,ack:!!d.ack});await load();toast('策略已保存，适用于后续发布');
    });
}
function memberPage() {
  const rows=state.members.map((m,i)=> {
    const live=!m.revoked && m.expires>Date.now();
    return [enc(m.name),enc(roles[m.role]),'<code>'+enc(m.id.slice(0,8))+'</code>',when(m.expires),
      live?tag('有效','green'):tag(m.revoked?'已撤销':'已过期'),live?btn('ungrant:'+i,'撤销','plain bad'):'—'];
  });
  return heading('成员权限','仅授权访问当前应用。管理界面始终只监听本机。',app.archived?'':btn('grant','授权成员','soft','plus'))+
    '<div class="three">'+[['keys','管理员','管理所有应用、密钥和备份，调整保护策略和授权。'],['release','发布人员','预检、签发、回退、调整推送比例，运行本机验证。'],['monitor','只读观察员','查看版本、资源差异、保护状态和更新监控。']].map(([k,t,b])=>'<div class="box info">'+glyph(k)+'<h3>'+t+'</h3><p>'+b+'</p></div>').join('')+'</div>'+
    section('应用授权',rows.length?table(['成员','角色','授权编号','到期时间','状态','操作'],rows):empty('shield','尚未授权成员','管理员使用本机启动地址，无需创建授权。'))+
    hint('授权链接只展示一次。请用可信渠道交付，可通过受控本机环境或独立隧道访问。更换端口时需同步调整链接。');
}
function backupPage() {
  const rows=state.backups.map((v,i)=>[when(v.created),'<code>'+enc(v.name)+'</code>',bytes(v.bytes),
    btn('verifyBackup:'+i,'检查','plain')+btn('restore:'+i,'恢复到新目录','small')]);
  return heading('备份与恢复','覆盖整个工作空间，包含所有应用的私钥、签名版本、授权、策略和监控记录。',
      btn('backup','加密备份','primary','box',state.copying?'disabled':''))+
    '<div class="box stack"><div class="wrap">'+glyph('box')+'<h3>本机备份目录</h3></div><code>'+enc(state.root)+'.backups</code>'+
    '<p>请另存一份到受保护的异机位置。临时上传、客户端缓存、外部 HTTPS 证书和环境变量需单独处理。</p></div>'+
    section('本地快照',rows.length?table(['创建时间','文件名','大小','操作'],rows):empty('box','还没有加密备份','创建第一份备份后，可以检查完整性或恢复到独立工作区。'))+
    info('恢复会创建新目录，当前服务保持运行。迁移时先核对最新序号和证书，再使用 QS_STUDIO_HOME 启动恢复副本。不要让两个工作区同时向同一批设备发布。',true);
}
function copyDialog(op,i){
  const name=state.backups[i]?.name,create=op==='backup';
  const title={backup:'加密备份',verifyBackup:'检查备份',restore:'恢复到新目录'}[op];
  const attrs='required minlength="12" maxlength="256" autocomplete="new-password"';
  modal(title,(create?info('请将口令与备份文件分开保存。口令遗失后无法恢复备份。',true):'<code>'+enc(name)+'</code>')+
    field('备份口令 · 至少 12 个字符','pass','',attrs,'password')+
    (create?field('再次输入口令','repeat','',attrs,'password'):''),
    title,async d=>{
      if(create && d.pass!==d.repeat)throw Error('两次输入的口令不一致。');
      const r=await api(op,{name,pass:d.pass});
      await load();
      modal(title+'完成',info(r.projects+' 个应用 · '+r.versions+' 个签名版本 · '+r.files+' 个文件')+
        '<code>'+enc(r.dest||state.root+'.backups/'+r.name)+'</code>'+
        (r.dest?hint('新副本尚未启动。保留当前工作区，切换前请核对版本、授权状态、更新源地址和证书。'):''));
    });
}
function operations(op,i) {
  switch(op) {
    case 'policy':return policyDialog();
    case 'enroll':return modal('登记设备',field('设备名称','name','','required maxlength="60"')+
      info('将下载包含独立凭据的配置。只交付给这台设备，并在启动时启用 --report。'), '登记并导出',async d=>{
        const cfg=await api('enroll',d);
        save(id+'-'+cfg.registration.id.slice(0,8)+'.studio.json',JSON.stringify(cfg,null,2));await load();
      });
    case 'grant':return modal('授权成员',field('成员名称','name','','required maxlength="60"')+
      select('角色','role',[['observer',roles.observer],['publisher',roles.publisher]])+
      field('有效期（小时）','hours',24,'required min="1" max="720"','number')+
      hint('发布人员可以使用当前签名密钥发布程序。仅向可信成员授予该权限。'),'生成授权链接',async d=>{
        const r=await api('grant',{...d,hours:+d.hours});await load();
        modal('授权已创建',info('请复制后妥善交付。关闭后无法再次查看该链接。',true)+
          '<label>本机授权链接<textarea id="invite" readonly spellcheck="false">'+enc(location.origin+'/#'+r.token)+'</textarea></label>'+
          btn('copy','复制链接','soft'));
      });
    case 'copy':return navigator.clipboard.writeText($('#invite').value).then(()=>toast('链接已复制，请妥善保管'));
    case 'ungrant':case 'revoke':{
      const device=op==='revoke',item=(device?state.managed:state.members)[i];
      return modal('撤销授权',info('撤销「'+item.name+'」的'+(device?'回报资格。已有记录和公共更新通道保留。':'访问权限。原授权链接立即失效。'),true),
        '确认撤销',async()=>{await api(op,device?{device:item.id}:{grant:item.id});await load();},{danger:true});
    }
    case 'resume':case 'retry':{
      const version=latest.version;
      return modal('处理 v'+version,info(op==='retry'?'再次尝试签发前一版本。':'将解除本版保护，按原目标比例继续推送。本版不再触发自动保护。',true),
        '确认处理',async()=>{await api('resolve',{version,action:op,ack:true});await load();},{danger:true});
    }
    case 'backup':case 'verifyBackup':case 'restore':return copyDialog(op,i);
  }
}

let preview;
function discardPreview() {
  const old=preview;
  preview=null;
  if(old?.stage) api('discard',{stage:old.stage,id:old.id}).catch(()=>{});
}
function preflightView(r) {
  return '<article class="banner stack"><div class="between"><h3>v'+r.version+' 预检通过</h3>'+tag('尚未发布','green')+'</div>'+
    '<div class="wrap">'+tag(r.files+' 个文件 · '+bytes(r.size))+tag(r.blocks+' 个资源块')+tag(r.dependencies.length+' 项静态依赖')+'</div>'+
    '<div><b>签名验证成功</b> · '+enc(r.sdk)+'<div class="mono">'+enc(r.fingerprint)+'</div></div>'+
    '<div><b>运行条件</b> · '+enc(r.runtime)+'<p>发布时会重新核对清单和签名。预检不执行程序，动态依赖需在客户端验证。</p></div>'+
    r.warnings.map(w=>info(w,true)).join('')+'</article>';
}
