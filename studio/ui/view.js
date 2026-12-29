'use strict';
const $ = (selector, root=document) => root.querySelector(selector);
const main = $('main'), dialog = $('dialog');
const enc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons = {
  home:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  versions:'m2 7 10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  monitor:'M2 12h5l3-8 4 16 3-8h5', keys:'M14 14a6 6 0 1 0-4-4l-8 8v4h4v-3h3v-3h2z M16 7h.1',
  projects:'M3 5h7l2 3h9v12H3z M3 10h18', log:'M4 4v5h5 M4 9a9 9 0 1 1 1 9 M12 7v6l3 2',
  plus:'M5 12h14 M12 5v14', release:'M12 16V3 M6 9l6-6 6 6 M4 14v6h16v-6',
  power:'M12 2v9 M6 5a9 9 0 1 0 12 0', refresh:'M20 4v6h-6 M20 10a8.4 8.4 0 1 0-1 7',
  link:'M9 15l6-6 M11 6l2-2a5 5 0 0 1 7 7l-2 2 M13 18l-2 2a5 5 0 1 1-7-7l2-2',
  close:'M6 6l12 12M6 18 18 6', arrow:'M4 12h16 M14 6l6 6-6 6', next:'m9 6 6 6-6 6',
  back:'M4 5v6h6 M4 11l5-5a8 8 0 1 1 0 12', check:'m4 12 5 5L20 6', download:'M12 3v13 M6 10l6 6 6-6 M4 16v5h16v-5',
  lab:'M8 3h8 M10 3v7L4 20q-1 1 1 1h14q2 0 1-1l-6-10V3 M8 14h8', box:'m3 7 9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7 5l9 5',
  shield:'M12 2l8 3v6q0 8-8 11-8-3-8-11V5z m-4 10 3 3 5-6',
  edit:'M3 21l1-5L17 3l4 4L8 20z M14 6l4 4', cpu:'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3 M9 19v3m6-3v3 M2 9h3m-3 6h3m14-6h3m-3 6h3'
};
const icon = k => k ? '<svg aria-hidden="true" class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>' : '';
const btn = (op,label,css='',ico='',attr='') => !visible(op)?'':'<button type="button" class="'+css+'" data-do="'+enc(op)+'" '+attr+'>'+icon(ico)+enc(label)+'</button>';
const tag = (t,c='') => '<span class="mini '+c+'">'+enc(t)+'</span>';
const hint = t => '<div class="hint">'+enc(t)+'</div>';
const info = (t,warn=false) => '<div class="banner '+(warn?'alert':'')+'">'+enc(t)+'</div>';
const glyph = key => '<span class="glyph">'+icon(key)+'</span>';
const heading = (t,p,extra='') => '<div class="between heading"><div><h1>'+enc(t)+'</h1><p>'+enc(p)+'</p></div>'+extra+'</div>';
const section = (title,body,extra='') => '<section class="panel"><div class="between pad"><h2>'+enc(title)+'</h2>'+extra+'</div>'+body+'</section>';
const empty = (ico,title,p,action='') => '<div class="empty">'+glyph(ico)+'<h3>'+enc(title)+'</h3><p>'+enc(p)+'</p>'+action+'</div>';
const table = (headers,rows) => '<div class="table"><table><thead><tr>'+headers.map(v=>'<th>'+enc(v)+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const options = (list,v) => list.map(([k,t])=>'<option value="'+enc(k)+'"'+(k===v?' selected':'')+'>'+enc(t)+'</option>').join('');
const when = n => new Date(n).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
function bytes(n) {
  const i = Math.min(3,Math.floor(Math.log2(Math.max(1,Math.abs(n)))/10));
  return +(n/1024**i).toFixed(i===0?0:2) + ' ' + ['B','KiB','MiB','GiB'][i];
}
const speed = n => n==null ? '—' : n>=1000 ? +(n/1000).toFixed(2)+' 秒' : n+' ms';
const names = { electron:'Electron',python:'Python / Tk',tauri:'Tauri 2' };
const pages = { home:'应用概览', versions:'版本管理', monitor:'更新监控', safety:'发布保护', log:'操作记录', keys:'密钥与接入', team:'成员权限', projects:'应用管理', backups:'备份与恢复' };
const reason = {health:'健康检查未通过',activation:'启动或交接失败',transfer:'资源传输失败',interrupted:'更新中断',integrity:'资源校验失败',timeout:'超时',handover:'交接失败',superseded:'被新版本取代'};
const token = location.hash.slice(1) || sessionStorage.getItem('auth');
if (location.hash) { sessionStorage.setItem('auth',token); history.replaceState(null,'','/'); }
window.addEventListener('hashchange',()=>{ if (/^#[a-f0-9]{64}$/.test(location.hash)) location.reload(); });
let state, app, id, latest, page='home', lab=false, filter=0, busy=false, seq=0, tipTimer, activeForm, files=[];
function toast(msg,fail=false) {
  clearTimeout(tipTimer);
  const el=$('#toast');
  el.className=fail?'err':'';
  el.textContent=msg;
  el.hidden=false;
  tipTimer=setTimeout(()=>{ el.hidden=true; },fail?8500:4600);
}
function notice(error) {
  if (dialog.open) $('.error',dialog).textContent=error.message;
  else toast(error.message,true);
}
async function api(op,data={},file) {
  const headers={ Authorization:'Bearer '+token };
  const input={id,op,...data};
  if (!file) headers['Content-Type']='application/json';
  else headers['X-QS-File']=btoa(Array.from(new TextEncoder().encode(JSON.stringify(input)),v=>String.fromCharCode(v)).join(''));
  const r=await fetch(file?'/upload':'/api',{method:'POST',headers,body:file || JSON.stringify(input),redirect:'error'})
    .catch(()=>{throw Error('无法连接 Studio，请检查本地服务。');});
  if (!r.ok) throw Error((await r.json()).error || '请求失败');
  return op==='download'?r.blob():r.json();
}
function save(name,data) {
  const a=document.createElement('a');
  a.download=name;
  a.href=URL.createObjectURL(data instanceof Blob?data:new Blob([data],{type:'application/octet-stream'}));
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
function navigation() {
  const many=state.projects.length;
  $('#chooser').innerHTML=(many?'<select aria-label="切换应用" id="switch">'+options(state.projects.map(p=>[p.id,p.name+(p.archived?' · 已归档':'')]),id)+'</select>':'<span>工作空间</span>')+
    btn('new','','ic','plus','aria-label="新建应用" title="新建应用"');
  $('nav').innerHTML=Object.entries(pages).filter(([k])=>visible(k)).map(([k,v])=>(k==='home'?'<p>发布</p>':k==='keys'?'<p>管理</p>':'')+
    btn(k,v,k===page?'active':'',iconsFor[k]||k,(many || ['home','projects','backups'].includes(k))?'':'disabled')).join('');
  $('#system').innerHTML='<i class="dot"></i>'+(state.local?'本机服务运行中':'私有更新源已连接')+'<span>v0.9.0 · '+enc(roles[state.actor.role])+'</span>';
  $('#crumb').innerHTML='<span class="crumb">工作空间 '+icon('next')+'</span><b>'+enc(app?.name || 'QuietShift')+'</b>'+icon('next')+enc(pages[page]);
  $('#tools').innerHTML=(app?tag(names[app.kind]):'')+btn('refresh','','ic','refresh','aria-label="刷新" title="刷新"')+
    btn('power','','ic narrow','power','aria-label="停止服务" title="停止服务"')+
    (app && !app.archived && page!=='projects'?btn('publish','发布新版本','primary','release',state.busy?'disabled':''):btn('new','新建应用','primary','plus'));
  if (window.innerWidth<=760 && window.scrollY<60) $('nav .active')?.scrollIntoView({behavior:'instant',block:'nearest',inline:'nearest'});
  $('#power').hidden=!owner();
  $('#power').innerHTML=icon('power')+'停止服务';
}
function art() {
  return '<svg class="art" viewBox="0 0 480 335" aria-hidden="true">'+
    '<defs><pattern id="dots" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="1.2" fill="#b1d8c1"/></pattern>'+
    '<g id="cube"><path d="m-39 0 39-20 39 20v41L0 61l-39-20z" fill="#76cb9c" stroke="#175641" stroke-width="2"/><path d="m0 20 39-20v41L0 61" fill="#197858"/><path d="m-39 0 39-20 39 20L0 20z" fill="#f4fff7" stroke="#175641" stroke-width="2"/><path d="m-17-11 38 21v18l-11 6V16l-38-21" fill="#f3c972" stroke="#175641" stroke-width="1.4"/><path d="m-28 29 16 8m-16-2 8 4" stroke="#216649" stroke-width="2"/></g></defs>'+
    '<rect x="30" y="0" width="460" height="335" fill="url(#dots)"/><ellipse cx="239" cy="179" rx="179" ry="86" fill="none" stroke="#9acca9" stroke-dasharray="6 6"/>'+
    '<path d="M93 174 231 100 388 172 248 260Z" stroke="#82b99c" fill="none" stroke-width="2"/>'+
    '<path d="m138 184 96-51 100 50v17l-98 54-98-53Z" stroke="#196b51" fill="#338964" stroke-width="2"/><path d="m138 184 96-51 100 50-98 54Z" fill="#b1e5bd" stroke="#196b51" stroke-width="2"/>'+
    '<use href="#cube" transform="translate(236 111) scale(1.75)"/><use href="#cube" transform="translate(387 152) scale(.72)"/><use href="#cube" transform="translate(91 156) scale(.72)"/>'+
    '<g transform="translate(305 171)"><circle r="29" fill="#0f5a42" stroke="#e0f2e9" stroke-width="5"/><path d="m-12 0 8 8 15-16" fill="none" stroke="white" stroke-linecap="round" stroke-linejoin="round" stroke-width="4"/></g>'+
    '<g fill="#fdfefb" stroke="#418864" stroke-width="2"><circle cx="146" cy="78" r="6"/><circle cx="341" cy="242" r="6"/><circle cx="117" cy="239" r="6"/></g></svg>';
}
function welcome() {
  return '<section class="hero"><article><div class="eyebrow">QUIETSHIFT STUDIO</div><h1>发布桌面应用更新</h1>'+
    '<p>选好程序文件，Studio 会在本地构建并签署更新包。用少量设备验证新版，再逐步扩大推送范围。</p>'+
    '<div class="wrap">'+btn('new','创建应用','primary','plus')+btn('example','试用折页示例','','box')+'</div></article>'+art()+'</section>'+
    '<div class="three">'+[['versions','管理每个版本','比较资源改动，保留签名记录。需要回退时，用旧版内容签发一个新序号。'],
      ['monitor','查看设备反馈','按版本了解更新耗时、失败原因和资源复用量。验证台的记录单独统计。'],
      ['shield','私钥留在本机','通过文件别名选择签名密钥。客户端只需更新地址和受信任的公钥。']].map(([k,h,t])=>'<article class="box info">'+glyph(k)+'<h3>'+h+'</h3><p>'+t+'</p></article>').join('')+'</div>'+
    '<div class="wrap muted">'+tag('Electron')+tag('Tauri 2')+tag('Python / Tk')+'使用已接入 QuietShift SDK 的应用。</div>';
}
function projectList() {
  return heading('应用管理','每个应用独立管理版本序号、密钥和更新通道。',btn('example','创建折页示例','','box'))+
    (state.projects.length?section('全部应用',table(['名称','应用 ID','框架','最新版本','状态','操作'],state.projects.map(p=>[
      '<b>'+enc(p.name)+'</b>',enc(p.id),names[p.kind],p.version?'v'+p.version:'—',p.archived?tag('已归档'):tag('使用中','green'),
      btn('edit:'+p.id,'设置','small plain')+btn('pick:'+p.id,'打开','small','next')
    ]))):welcome());
}
function status(r) {
  if (latest.version===r.version && frozen()) return tag(phases[state.guard.state],'red');
  if (latest.version===r.version) return r.paused?tag('灰度暂停','amber'):r.percent<100?tag('灰度 '+r.percent+'%','blue'):tag('全量发布','green');
  if ((latest.percent<100 || frozen()) && r.version===latest.version-1) return tag('稳定版','green');
  return tag('历史版本');
}
function historyTable(rows,overview=false) {
  return section(overview?'最近发布':'发布历史',rows.length?table(['序号','版本名称','状态','程序大小','发布时间','操作'],rows.map(r=>[
    '<b class="accent">v'+r.version+'</b>', '<span class="clip" title="'+enc(r.title)+'">'+enc(r.title)+'</span>'+(r.fromVersion?tag('回退自 v'+r.fromVersion,'amber'):''),
    status(r),bytes(r.size),when(r.created),btn('detail:'+r.version,'详情','plain')+(!overview && !app.archived && latest.version!==r.version?btn('undo:'+r.version,'回退','plain bad'):'')
  ])):empty('versions','还没有发布记录','发布后可以在这里比较文件和签名。'),overview?btn('versions','全部版本','plain small','next'):tag(rows.length+' 个版本'));
}
function sourceSwitch() {
  return '<div class="switch">'+btn('real','客户端',lab?'':'chosen')+btn('test','验证台',lab?'chosen':'')+'</div>';
}
function cards() {
  const s=state.stats, total=s.success+s.failed;
  return '<div class="four">'+[
    ['更新成功率',total?(+(100*s.success/total).toFixed(1))+'%':'—',s.success+' 次成功 · '+s.failed+' 次失败'],
    ['平均更新耗时',speed(s.avgMs),'成功更新 · 含等待交接'],
    ['已节省流量',bytes(s.saved),'复用和续传的资源字节'],
    ['收到清单的设备',s.devices.toLocaleString(),s.reporting+' 台已回报 · '+s.skipped+' 次跳过']
  ].map(([name,value,desc])=>'<div class="kpi"><div>'+name+'</div><div class="big">'+value+'</div><small>'+desc+'</small></div>').join('')+'</div>';
}
function rollout(r) {
  const partial=r.percent<100;
  const actions=app.archived || frozen()?'':partial?btn('roll','调整比例','primary small')+btn('pause',r.paused?'继续推送':'暂停灰度','small'):'';
  return '<article class="box latest"><div class="between"><div class="line">'+status(r)+'<b class="version">v'+r.version+'</b></div>'+
    btn('detail:'+r.version,'版本详情','small plain','next')+'</div><div><h2>'+enc(r.title)+'</h2><p>'+when(r.created)+' 发布 · '+bytes(r.size)+' · '+(r.fromVersion?'恢复自 v'+r.fromVersion:'Ed25519 已签名')+'</p></div>'+
    '<div><div class="between"><b>目标覆盖比例</b><b>'+r.percent+'%</b></div><progress max="100" value="'+r.percent+'"></progress>'+
    '<div class="between"><small>'+(frozen()?'新设备继续使用 v'+(r.version-1):partial?(r.paused?'已分配的设备可继续下载':'其余设备继续使用 v'+(r.version-1)):'所有符合条件的设备均可获取')+'</small><div class="wrap">'+actions+'</div></div></div></article>';
}
function labBtn() {return state.local && latest && !app.archived?btn('lab','运行验证','soft','lab'):'';}
function overview() {
  const intro=heading(app.name,app.id+'   ·   '+names[app.kind],btn('keys','客户端接入','','link'));
  if (!latest) return intro+'<div class="box">'+empty('release','准备发布 v'+app.first,'选择已接入 SDK 的程序文件。首版将发给全部设备。',app.archived?'':btn('publish','发布首个版本','primary','release'))+'</div>'+
    (owner()?info('已配置 Ed25519 签名密钥，请在「备份与恢复」中创建加密备份。'):'');
  return intro+'<div class="split">'+rollout(latest)+
    '<article class="box stack"><div class="between"><h3>更新通道</h3>'+tag(state.local?'仅本机':'私有服务','green')+'</div>'+
    (owner()?'<div><p class="mono">'+enc(state.feed)+'</p><p class="fine">已信任 '+state.keys.filter(k=>k.trusted).length+' 把公钥 · '+enc(state.platform)+'</p></div>':
      '<div><p>'+enc(state.actor.name)+' · '+enc(roles[state.actor.role])+'</p><p class="fine">授权到期 '+when(state.actor.expires)+'</p></div>')+
    '<div class="wrap">'+btn('config','导出接入配置','small','download')+labBtn()+'</div></article></div>'+safetyStrip()+
    '<div class="between"><div class="wrap"><h2>更新表现</h2>'+sourceSwitch()+'</div>'+btn('monitor','查看监控','plain small','arrow')+'</div>'+
    cards()+historyTable(state.releases.slice(0,5),true);
}
function versions() {
  return heading('版本管理','选择版本查看发布说明、签名和资源差异。')+(latest?rollout(latest)+safetyStrip():'')+historyTable(state.releases);
}

function chart(series) {
  const rows=series.slice().reverse(), max=Math.max(...rows.map(r=>r.ok+r.failed),1);
  const unit=(rows.length>16?2:1), measure=540/rows.length;
  const w=Math.min(measure*.58,48), top=Math.ceil(max/4)*4;
  let svg='<svg class="chart" role="img" aria-label="最近版本成功和失败次数，按发布序号排列" viewBox="0 0 590 222">';
  for(let line=0;line<=4;line++) {
    const y=184-line*42;
    svg+='<path d="M36 '+y+'h540" stroke="#e8ede9"/><text x="28" y="'+(y+4)+'" font-size="12" text-anchor="end" fill="#70817b">'+(top*line/4)+'</text>';
  }
  for(const [i,r] of rows.entries()) {
    const x=36+(i+.5)*measure;
    const good=r.ok*168/top,bad=r.failed*168/top;
    svg+='<g><title>v'+r.version+' · 成功 '+r.ok+' / 失败 '+r.failed+'</title><rect x="'+(x-w/2)+'" y="'+(184-good)+'" width="'+w+'" height="'+good+'" fill="#19825d" rx="3"/>'+
      '<rect x="'+(x-w/2)+'" y="'+(184-good-bad)+'" width="'+w+'" height="'+bad+'" rx="3" fill="#e58062"/>'+
      (i%unit===0?'<text x="'+x+'" y="206" text-anchor="middle" font-size="12" fill="#59716b">v'+r.version+'</text>':'')+'</g>';
  }
  return svg+'</svg>';
}
function monitor() {
  const s=state.stats;
  return heading('更新监控','每 8 秒刷新 · 成功率按有结果的更新尝试计算。',sourceSwitch())+
    '<div class="between"><div class="wrap"><select aria-label="监控版本" id="filter">'+options([[0,'全部版本'],...state.releases.map(r=>[r.version,'v'+r.version])],filter)+'</select>'+
    '<span class="muted">'+(lab?'仅显示隔离测试设备':'延迟至少 1 分钟收到 '+s.delayed+' 条 · 按设备时间估算')+'</span></div>'+labBtn()+'</div>'+
    (lab?info('验证台走真实 HTTPS 下载、验签、资源校验和版本确认流程，不启动程序窗口。测试记录独立保存。'):'')+
    cards()+
    '<div class="split"><div class="box stack"><div class="between"><h3>'+(filter?'v'+filter+' 更新次数':'最近版本的更新次数')+'</h3><div class="wrap fine"><span><i class="key"></i>成功</span><span><i class="key fail"></i>失败</span></div></div>'+
    (s.series.length?chart(s.series):empty('monitor','等待更新结果',lab?'运行验证后查看数据。':'客户端上报后将按版本展示。'))+
    '</div><div class="box stack"><h3>失败原因</h3>'+(s.reasons.length?'<div class="rows">'+s.reasons.map(r=>'<div class="between"><span>'+enc(reason[r.reason]||r.reason)+'</span><b>'+r.n+' 次</b></div>').join('')+'</div>':
      empty('check','暂无失败记录',''))+'<small>已上报的资源下载量共 '+bytes(s.downloaded)+'，不含清单、协议开销或未完成回报。</small></div></div>'+
    section('最近上报',s.recent.length?table(['设备前缀','版本','结果','耗时','下载','复用及续传','收到时间'],s.recent.map(r=>[
      '<code>'+enc(r.device)+'</code>','v'+r.version,r.result==='success'?tag('成功','green'):tag(reason[r.reason] || '未完成',r.result==='failure'?'red':'amber'),
      speed(r.duration),bytes(r.downloaded),bytes(r.reused+r.resumed),when(r.created)])):empty('log','没有匹配的事件','请检查当前数据来源和版本筛选。'),tag(s.attempts+' 条记录'));
}
function keys() {
  const actions=app.archived?'':btn('key','添加密钥','soft','plus');
  return heading('密钥与接入','签名私钥只在本地使用。客户端通过可信渠道获取配置文件。',actions)+
    '<article class="box stack"><div class="between"><h2>客户端配置</h2>'+btn('config','导出接入配置','primary','download')+'</div>'+
    '<div class="two"><div><h4>更新服务</h4><code>'+enc(state.feed)+'</code></div><div><h4>应用 ID</h4><code>'+enc(id)+'</code></div></div>'+
    (state.ca?'<div class="hint">本机客户端启动前，将 NODE_EXTRA_CA_CERTS 指向 <code>'+enc(state.ca)+'</code>。仅用于同机验证，证书不会写入系统信任库。</div>':'')+
    '<p>配置文件包含应用标识、受信任的公钥和更新通道凭据。配合交付目录中的 client.cjs 使用，具体步骤见接入指南。配置变更后，需要重新分发到客户端。</p></article>'+
    '<div class="between"><h2>Ed25519 签名与信任</h2>'+tag(state.keys.filter(k=>k.trusted).length+' / 4 已信任')+'</div>'+
    '<div class="stack">'+state.keys.map((k,i)=>{
      const signing=k.fingerprint===app.signer;
      return '<article class="box stack"><div class="between"><div class="wrap">'+glyph('keys')+'<b>'+enc(k.alias||'仅公钥')+'</b>'+
      (signing?tag('当前签名','green'):'')+(k.trusted?tag('已信任','blue'):tag('已移除'))+(k.alias&&!k.ready?tag('引用异常','red'):'')+
      '</div><div class="wrap">'+btn('pem:'+i,'导出公钥','small plain','download')+
      (!app.archived && !signing && k.trusted?(k.ready?btn('sign:'+i,'设为签名','small'):'')+btn('remove:'+i,'移除信任','small danger'):'')+'</div></div>'+
      '<div class="mono muted">SHA-256 · '+enc(k.fingerprint)+'</div></article>';
    }).join('')+'</div><div class="hint">私钥引用目录 <code>'+enc(state.keyDir)+'</code><br>备份时请保护整个工作目录。接入现有密钥时，将未加密的 Ed25519 私钥放入该目录，使用英文、数字、短横线或下划线命名，扩展名为 .pem。</div>';
}
function logs() {
  return heading('操作记录','当前应用最近 40 条管理操作，按写入顺序排列。')+
    section('管理历史',table(['操作','执行者','详情','时间'],state.audit.map(r=>[enc(r.action),enc(r.actor),'<span class="mono">'+enc(r.detail)+'</span>',when(r.created)])));
}
function render() {
  app=state.projects.find(p=>p.id===id);
  latest=state.releases?.[0];
  navigation();
  main.innerHTML=page==='backups'?backupPage():(!app?welcome():(app.archived&&page!=='projects'?info('应用已归档。更新源仍可供客户端使用，恢复应用后才能继续发布。',true):'')+
    ({ home:overview, versions, projects:projectList, monitor, keys, safety, team:memberPage, log:logs })[page]());
}
async function load(next=page,project=id,silent=false) {
  const epoch=++seq;
  if (next!=='monitor' || project!==id) filter=0;
  const v=await api('state',{ id:project,lab,version:filter });
  if (epoch!==seq || (silent && (dialog.open || busy))) return;
  if (silent && JSON.stringify(state)===JSON.stringify(v)) return;
  const reset=page!==next || project!==id;
  state=v; id=v.active; page=next; render();
  if (reset) window.scrollTo(0,0);
}
function modal(title,body,yes,handler,{wide=false,danger=false}={}) {
  ++seq;
  dialog.className=wide?'wide':'';
  dialog.innerHTML='<form><div class="cap between"><h2 id="dt">'+enc(title)+'</h2>'+btn('cancel','','ic','close','aria-label="关闭"')+'</div>'+
    '<div class="inside stack">'+body+'</div><div class="end"><div class="error" role="alert"></div>'+
    btn('cancel',yes?'取消':'关闭')+(yes?'<button type="submit" class="'+(danger?'danger':'primary')+'">'+enc(yes)+'</button>':'')+'</div></form>';
  activeForm=handler;
  if (!dialog.open) dialog.showModal();
}
function field(t,k,value='',attr='',type='text') {
  return '<label>'+enc(t)+'<input type="'+type+'" name="'+k+'" value="'+enc(value)+'" '+attr+'></label>';
}
const select=(t,k,values,v,attr='')=>'<label>'+enc(t)+'<select name="'+k+'" '+attr+'>'+options(values,v)+'</select></label>';
const check=(t,k,attr='')=>'<label class="check"><input type="checkbox" name="'+k+'" '+attr+'>'+enc(t)+'</label>';
const aliasField=()=>'<div id="alias" hidden>'+select('私钥文件别名','alias',state.aliases.map(n=>[n,n+'.pem']))+'<small>列表为空时，请将私钥文件放入 '+enc(state.keyDir)+'，刷新后重试。</small></div>';
function projectDialog(example) {
  let i=1;while(state.projects.some(p=>p.id==='studio.leaf'+i)) i++;
  const args=example?{id:'studio.leaf'+i,name:'折页示例 '+i,kind:'electron',example:true}:{};
  modal(example?'创建折页示例':'新建应用',example?
    info('将创建独立的 Electron 应用「'+args.name+'」，生成本地签名密钥，用内置 Markdown 编辑器资源构建并发布 v1。不会启动编辑器或上传到外部服务。')+
    '<p>完成后可运行验证台，再发布 v2 测试灰度。使用你自己的项目时，请另建应用。</p>':
    field('应用名称','name','','required maxlength="60" placeholder="例如 云笺"')+
    field('应用 ID · 创建后固定','id','','required maxlength="80" pattern="[a-z0-9][a-z0-9._\\-]{0,79}" placeholder="com.example.notes"')+
    '<div class="two">'+select('客户端框架','kind',Object.entries(names))+
    field('首次发布序号','first',1,'required min="1" max="9007199254740991"','number')+'</div>'+
    select('签名方式','mode',[['generate','生成 Ed25519 密钥'],['external','引用已有私钥']])+aliasField()+
    hint('续接已上线的应用时，使用相同的应用 ID 和签名密钥，首次序号应高于此前发布的全部版本。原生应用构建目标为 '+state.platform+'。'),
    example?'创建并发布 v1':'创建应用',async data=>{
      const out=await api('create',example?args:{...data,first:Number(data.first)});
      lab=example;
      if (example) await api('sample',{id:out.id,version:1,title:'折页 · 首次发布',notes:'内置 Markdown 编辑器，支持在更新时保留草稿和选区。',percent:100})
        .catch(async e=>{dialog.close();await load('home',out.id);throw e;});
      await load('home',out.id);
      toast(example?'折页 v1 已签发。点击「运行验证」测试下载与更新。':'应用已创建');
    });
}
function editProject(pid) {
  const p=state.projects.find(a=>a.id===pid);
  modal('应用设置',field('应用名称','name',p.name,'required maxlength="60"')+
    check('归档应用，冻结后续发布','archived',p.archived?'checked':'')+hint('归档保留历史与更新服务，不会删除密钥和客户端数据。'),'保存',async data=>{
    await api('edit',{id:pid,name:data.name,archived:!!data.archived});await load();toast('应用设置已保存');
  });
}
function addKey() {
  modal('添加信任密钥',select('密钥来源','mode',[['generate','生成新签名密钥'],['external','引用本地私钥文件'],['public','粘贴受信任公钥']])+aliasField()+
    '<label id="pem" hidden>Ed25519 公钥<textarea name="pem" spellcheck="false" placeholder="-----BEGIN PUBLIC KEY-----"></textarea></label>'+
    info('签名密钥暂不改变。请导出新配置并分发给客户端，再切换签名。'),'添加并信任',async data=>{
    await api('trust',{action:'add',...data});await load();toast('已更新受信任的公钥');
  });
}
function changeKey(i,sign) {
  const k=state.keys[i];
  modal(sign?'切换签名密钥':'移除信任',info(sign?'未收到新公钥的客户端将拒绝后续更新。':'导出的配置将不再包含此公钥。请先确认现有客户端的安装基线和缓存已迁移，否则使用新配置时可能无法离线启动。历史记录和私钥文件会保留。',true)+
    '<code>'+enc(k.fingerprint)+'</code>'+check(sign?'我已向客户端分发此公钥':'我已核对相关客户端的受信任密钥','ack','required'),
    sign?'切换签名':'移除信任',async data=>{
      await api('trust',{action:sign?'sign':'remove',fingerprint:k.fingerprint,ack:!!data.ack});await load();toast('信任设置已保存');
    },{danger:!sign});
}
function percentField(value,min=1) {
  return '<div class="stack"><label>目标灰度比例（%）<input type="number" required name="percent" min="'+min+'" max="100" value="'+value+'"></label>'+
    '<input aria-label="调整灰度比例" id="slider" type="range" min="'+min+'" max="100" value="'+value+'"><small>同一应用和设备的分组保持不变。分组按哈希计算，实际台数可能略有偏差。</small></div>';
}
function adjust(pause) {
  const r=latest, resume=pause && r.paused, action=pause?(resume?'继续推送':'暂停灰度'):'扩大推送范围';
  modal(action+' · v'+r.version,pause?info(resume?'恢复按 '+r.percent+'% 推送。':'停止分配新设备。已分配的设备仍可获取该版，其余设备继续使用 v'+(r.version-1)+'。',!resume):
    percentField(Math.min(100,Math.max(r.percent+1,r.percent*2)),r.percent+1)+
    hint('范围只能扩大。调整后立即生效，暂停中的灰度也将恢复。'),action,async data=>{
      await api('rollout',{version:r.version,percent:pause?r.percent:Number(data.percent),paused:!!(pause&&!resume)});await load();toast('已更新 v'+r.version+' 推送设置');
    });
}
function labDialog() {
  modal('验证本机更新通道',field('测试设备数','count',8,'required min="1" max="24"','number')+
    check('让第一台设备的下一次健康检查失败','fault')+
    hint('每台测试设备独立保存缓存，相同版本不会重复更新。失败版本会被隔离，发布更高序号后可重新验证。测试记录不会计入客户端数据。'),
    '开始验证',async data=>{
      const out=await api('lab',{count:Number(data.count),fault:!!data.fault});
      lab=true;filter=0;
      await load('monitor');
      toast([['activated','成功'],['unchanged','无需更新'],['quarantined','已隔离'],['superseded','已跳过'],['error','异常']].filter(([k])=>out[k]).map(([k,t])=>t+' '+out[k]+' 台').join(' · '),!!out.error);
    });
}

function nextVersion() { return latest ? latest.version+1 : app.first; }
function publication() {
  if (frozen()) return modal('发布保护已触发',info('请在发布保护中处理，或在版本管理中选择安全的历史版本重新签发。',true),'查看发布保护',()=>load('safety'));
  if (latest?.percent<100) {
    modal('当前灰度尚未完成',info('请先将 v'+latest.version+' 推送到 100%，或在版本管理中回退到一个较早版本。'), '管理灰度',()=>load('versions'));
    return;
  }
  const n=nextVersion(), electron=app.kind==='electron', sample=electron && !!app.example;
  const picker='<div id="picker" class="stack"><div class="wrap">'+
    '<button type="button" data-do="browse">'+icon('plus')+'选择文件</button>'+
    '<button type="button" data-do="folder">选择文件夹</button>'+
    '<input type="file" id="browse" multiple hidden><input type="file" id="folder" webkitdirectory multiple hidden>'+
    '<small id="fileCount">最多 256 个文件，合计 2 GiB</small></div><div id="picks" class="list" hidden></div><div id="entries" class="stack"></div>'+
    '<small>选择已接入 SDK 的程序资源。文件夹模式会保留相对目录，默认排除依赖、隐藏目录和密钥。请核对所选内容。</small></div>';
  modal('发布 v'+n+' · '+app.name,
    (sample?select('程序来源','mode',[['sample','内置折页 · 更新版本标识和配色'],['upload','选择自己的程序文件']]):'')+picker+
    field('版本名称','title',sample?'折页 · 配色更新 '+n:'','required maxlength="90" placeholder="例如 编辑器性能优化"')+
    '<label>更新说明<textarea name="notes" maxlength="4000" placeholder="本次改动和需要注意的事项"></textarea></label>'+
    (latest?percentField(sample?50:100):info('首版全量发布，后续更新可以分批推送。'))+
    '<div class="hint">将使用 '+enc(state.keys.find(k=>k.fingerprint===app.signer)?.alias||'当前密钥')+' 本地签名。预检不会推送版本。'+
    (electron?'':' 目标平台 '+enc(state.platform)+'。')+'</div><div id="uploadStatus" hidden></div>',
    '签名并发布',async (data,dry)=>{
      const input={version:n,title:data.title,notes:data.notes,percent:Number(data.percent||100)};
      const demo=data.mode==='sample', el=$('#uploadStatus');
      el.hidden=false;
      try {
        if (!demo) {
          const selected=files.filter(f=>f.active);
          if (!selected.length || !data.entry) throw Error('请选择程序文件和入口。');
          if (selected.length>256 || selected.reduce((a,f)=>a+f.file.size,0)>2**31) throw Error('程序文件超过数量或大小限制。');
          if (electron && (!data.hooks || !data.page || data.hooks===data.entry)) throw Error('请选择不同的主进程和交接脚本以及 HTML 页面。');
          if (!preview) {
            const {stage}=await api('stage');
            preview={id,stage};
            for (const [i,{file,name}] of selected.entries()) {
              el.textContent='正在写入 '+(i+1)+' / '+selected.length+' · '+name;
              await api('upload',{name,stage},file);
            }
          }
          Object.assign(input,{entry:data.entry,hooks:data.hooks,page:data.page,stage:preview.stage});
        }
        if (dry) {
          el.textContent='正在检查清单、依赖与签名…';
          const report=await api('preflight',{...input,sample:demo});
          preview={...preview,manifest:report.manifest,fingerprint:report.fingerprint};
          el.innerHTML=preflightView(report);
          el.scrollIntoView({block:'nearest'});
          return true;
        }
        el.textContent='正在校验并提交版本…';
        if(preview?.manifest)Object.assign(input,{manifest:preview.manifest,fingerprint:preview.fingerprint});
        await api(demo?'sample':'publish',input);
        preview=null;
      } catch(e) {
        discardPreview();
        el.hidden=true;
        throw e;
      }
      await load('versions');toast('v'+n+' 已签名发布，目标比例 '+input.percent+'%');
    },{wide:true});
  files=[];$('#picker').hidden=sample;
  $('.end',dialog).insertAdjacentHTML('beforeend','<button id="preflight" type="submit" class="soft">'+icon('shield')+'先预检</button>');
  $('form',dialog).onchange=e=>{
    if (e.target.closest('#picker') || e.target.name==='mode') {
      discardPreview();
      $('#uploadStatus').hidden=true;
    }
  };
}
function pick(list) {
  const map=new Map(files.map(f=>[f.name,f]));
  let skipped=0;
  for (const file of list) {
    const name=(file.webkitRelativePath?file.webkitRelativePath.split('/').slice(1).join('/'):file.name).normalize('NFC');
    if (/(^|\/)(?:\.|node_modules(?:\/|$))|\.(key|pem|crt|p12|pfx|env|qsu|qsb|qsapp|qsbak|studio\.json|sqlite)$/i.test(name)) { skipped++; continue; }
    map.set(name,{name,file,active:true});
  }
  files=[...map.values()];
  $('.error').textContent=skipped?'已过滤 '+skipped+' 个隐藏、依赖或敏感文件。':'';
  $('#picks').innerHTML=files.map((f,i)=>check(f.name+' · '+bytes(f.file.size),'file'+i,'data-index="'+i+'"'+(f.active?' checked':''))).join('');
  $('#picks').hidden=!files.length;
  fields();
}
function fields() {
  const selected=files.filter(f=>f.active);
  $('#fileCount').textContent=selected.length+' 个文件 · '+bytes(selected.reduce((a,f)=>a+f.file.size,0));
  const names=selected.map(f=>f.name);
  const prev=new FormData($('form',dialog));
  const choice=(title,k,re,pref)=>{
    const items=names.filter(n=>re.test(n));
    const value=[prev.get(k),latest?.[k],items.find(n=>pref.test(n)),items.length===1?items[0]:undefined].find(n=>items.includes(n));
    return select(title,k,[['','请选择'],...items.map(n=>[n,n])],value,'required');
  };
  $('#entries').innerHTML=app.kind==='electron'?
    '<div class="three">'+choice('主进程脚本','entry',/\.(cjs|js)$/,/^main\./)+choice('窗口页面','page',/\.html$/,/(^|\/)index\.html$/)+choice('交接脚本','hooks',/\.js$/,/(^|\/)hooks\.js$/)+'</div>':
    choice('启动入口','entry',app.kind==='python'?/\.py$/:state.platform.startsWith('win')?/\.exe$/i:/.+/,/^(main|host|app)\./);
}
async function detail(n) {
  const r=state.releases.find(r=>r.version===n);
  const other=state.releases.filter(v=>v.version!==n);
  const request=++seq;
  const current=await api('files',{version:n});
  if (request!==seq || dialog.open || busy) return;
  modal('v'+n+' · '+r.title,
    '<div class="between"><div class="wrap">'+status(r)+tag(bytes(r.size))+'<small>'+when(r.created)+'</small></div>'+
    '<div class="wrap">'+btn('download:'+n,'下载签名清单','small','download')+
    (n!==latest.version && !app.archived?btn('undo:'+n,'回退至此版','small danger','back'):'')+'</div></div>'+
    '<div class="notes">'+enc(r.notes || '未填写更新说明')+'</div>'+
    '<div class="hint"><b>入口</b> '+enc(r.entry)+'<br><b>新增存储</b> '+bytes(r.written)+' · 清单 '+bytes(r.bytes)+
    '<br><b>签名公钥</b> <code>'+enc(r.fingerprint)+'</code><br><b>清单摘要</b> <code>'+enc(r.hash)+'</code></div>'+
    '<div class="between"><h3>资源差异</h3><div class="line">相对<select aria-label="比较基准" id="compare">'+
    options([[0,'空版本'],...other.map(v=>[v.version,'v'+v.version])],other.find(v=>v.version<n)?.version||0)+'</select></div></div>'+
    '<div id="diff" class="stack"></div><small>按 SHA-256 比较。Electron 页面排除自动注入的版本标识，交接脚本显示为打包后的名称。</small>',null,null,{wide:true});
  const select=$('#compare');
  async function compare() {
    const version=Number(select.value);
    const before=version?await api('files',{version}):[];
    if (select!==$('#compare') || Number(select.value)!==version) return;
    const by=list=>new Map(list.map(f=>[f.name,f]));
    const a=by(before),b=by(current);
    const rows=[...new Set([...a.keys(),...b.keys()])].map(name=>{
      const from=a.get(name),to=b.get(name);
      const kind=!from?0:!to?2:from.hash===to.hash?3:1;
      return {kind,values:[tag(['新增','修改','移除','未改动'][kind],['green','blue','red',''][kind]),
        '<code>'+enc(name)+'</code>',from?bytes(from.size):'—',to?bytes(to.size):'—',
        '<code title="'+(to?.hash||from.hash)+'">'+(to?.hash||from.hash).slice(0,10)+'</code>']};
    }).sort((a,b)=>a.kind-b.kind);
    $('#diff').innerHTML='<div class="wrap">'+['新增','修改','移除','未改动'].map((k,i)=>tag(k+' '+rows.filter(r=>r.kind===i).length)).join('')+'</div>'+
      '<div class="panel">'+table(['变化','资源',version?'v'+version:'空版本','v'+n,'摘要'],rows.map(r=>r.values))+'</div>';
  }
  select.onchange=()=>compare().catch(notice);
  await compare();
}
function rollback(from) {
  const n=nextVersion();
  modal('回退到 v'+from+' 的内容',info('将从 v'+from+' 重新构建并以当前私钥签发 v'+n+'，目标为全部设备。原有历史保留，已运行的客户端会在下次检查时获取。',true)+
    field('回退说明','notes','','required maxlength="500" placeholder="记录本次回退原因"')+
    check('我已确认目标版本与当前数据兼容，立即全量发布','ack','required'),
    '签发并发布 v'+n,async data=>{
      await api('publish',{fromVersion:from,version:n,percent:100,title:'恢复 v'+from+' 的内容',notes:data.notes});
      await load('versions');toast('已按 v'+from+' 的内容发布 v'+n);
    },{danger:true});
}
async function action(key) {
  const [op,arg]=key.split(':'),n=Number(arg);
  if (busy || !visible(key)) return;
  if (Object.hasOwn(pages,op)) return load(op);
  switch(op) {
    default:return operations(op,n);
    case 'new': return projectDialog(false);
    case 'example': return projectDialog(true);
    case 'cancel': return dialog.close();
    case 'pick': lab=false; return load('home',arg);
    case 'edit': return editProject(arg);
    case 'publish': return publication();
    case 'browse':case 'folder': return $('#'+op).click();
    case 'lab': return labDialog();
    case 'refresh': await load();return toast('已刷新');
    case 'test':case 'real': lab=op==='test'; return load();
    case 'detail': return detail(n);
    case 'roll':case 'pause': return adjust(op==='pause');
    case 'undo': return rollback(n);
    case 'config': return save(id+'.studio.json',JSON.stringify(await api('config'),null,2));
    case 'download':return save(id+'-v'+n+'.qsu',await api('download',{version:n}));
    case 'key':return addKey();
    case 'sign':case 'remove': return changeKey(n,op==='sign');
    case 'pem':return save(id+'-'+state.keys[n].fingerprint.slice(0,10)+'.pem',state.keys[n].pem);
    case 'power':return modal('停止 Studio 服务',info('更新源和控制台将同时关闭。已发布的内容和本地配置会保留。',true),'停止服务',async()=>{
      await api('stop',{confirm:true});
      clearInterval(timer);
      sessionStorage.removeItem('auth');
      $('aside').hidden=$('header').hidden=true;
      main.innerHTML=empty('power','服务已停止','现在可以关闭本页。再次使用时，请重新运行 QuietShift Studio。');
    },{danger:true});
  }
}
document.addEventListener('click',e=>{
  const el=e.target.closest('[data-do]');
  if (!el) return;
  e.preventDefault();
  action(el.dataset.do).catch(notice);
});
document.addEventListener('input',e=>{
  const {id:control,name,value}=e.target;
  if (control==='slider') $('[name="percent"]').value=value;
  if (name==='percent') $('#slider').value=value;
});
document.addEventListener('change',e=>{
  const {id:control,name,value,files:list,dataset,checked}=e.target;
  if (control==='switch') action('pick:'+value).catch(notice);
  if (control==='filter') {filter=Number(value);load().catch(notice);}
  if(name==='percent' && $('#slider'))$('#slider').value=value;
  if (name==='mode') {
    if ($('#ack')) $('#ack').hidden=value!=='rollback';
    if ($('#alias')) $('#alias').hidden=value!=='external';
    if ($('#pem')) $('#pem').hidden=value!=='public';
    if ($('#picker')) {
      $('#picker').hidden=value==='sample';
      for(const sel of $('#picker').querySelectorAll('select')) sel.disabled=$('#picker').hidden;
    }
  }
  if (control==='browse' || control==='folder') {pick(list);e.target.value='';}
  if (dataset.index) {files[dataset.index].active=checked;fields();}
});
dialog.addEventListener('cancel',e=>{ if (busy) e.preventDefault(); });
dialog.addEventListener('close',()=>{
  if (dialog.open) return;
  discardPreview();files=[];activeForm=null;dialog.replaceChildren();
});
dialog.addEventListener('submit',async e=>{
  e.preventDefault();
  if (busy || !activeForm) return;
  const form=e.target, data=Object.fromEntries(new FormData(form));
  busy=true;
  const submit=e.submitter || $('[type=submit]',form), label=submit.textContent;
  const controls=[...form.elements].filter(c=>!c.disabled);
  controls.forEach(c=>{c.disabled=true;});
  submit.textContent='正在处理…';
  $('.error',dialog).textContent='';
  try {
    const keep=await activeForm(data,submit.id==='preflight');
    if(keep!==true && form.isConnected)dialog.close();
  }
  catch(e) {notice(e);}
  finally {busy=false;submit.textContent=label;controls.forEach(c=>{c.disabled=false;});}
});
const timer=setInterval(()=>{
  if (state && app && !dialog.open && !busy && ['monitor','home','safety','versions'].includes(page) && !document.hidden && document.activeElement.tagName!=='SELECT') load(page,id,true).catch(notice);
},8000);
load().catch(e=>{
  clearInterval(timer);
  main.innerHTML='<div class="box">'+empty('shield','无法打开工作空间',e.message)+'</div>';
});
