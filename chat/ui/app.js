'use strict';

const composerBox = $('draft');
const timeline = $('timeline');
const invoke = window.__TAURI__.core.invoke;
let current, drafts = [], rows = [], archived = false, model, progress;
let active = false, composing = false, following = true, changedAt = 0, working = 0;
let saveTimer, searchTimer, saveTail = Promise.resolve(), lastSaved, saving = 0;
let generation = 0, viewLoads = 0, newest = new Map(), version, pid, lab, dragging = false;
let saveFailed = false, holding = false;

function touch() { changedAt = performance.now(); }
async function request(request) {
  const result = await invoke('query', { request });
  if (result.error) throw Error(result.error);
  return result.value;
}
function warn(e) { toast(e?.message || String(e)); }
function lock(value) {
  composerBox.readOnly = value || !!current?.archived;
  $('main').inert = value;
  $('rail').inert = value;
}
async function run(action, freeze = false) {
  if (!active || working || composing) return;
  working++;
  touch();
  if (freeze) lock(true);
  try { await action(); }
  catch (e) { warn(e); }
  finally {
    working--;
    if (freeze && active) {
      lock(false);
      composerBox.focus({ preventScroll: true });
    }
    touch();
  }
}
function draftState() {
  return {
    id: current.id, draft: composerBox.value, start: composerBox.selectionStart,
    end: composerBox.selectionEnd, direction: composerBox.selectionDirection,
  };
}
function sync(label, failed = false) {
  $('sync').textContent = label;
  $('sync').classList.toggle('error', failed);
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!active || !current || current.archived) return saveTail;
  const state = draftState();
  const key = JSON.stringify(state);
  if (lastSaved === key && !saving && !saveFailed) return saveTail;
  saving++;
  sync('正在保存…');
  const job = saveTail.then(async () => {
    if (key === lastSaved && !saveFailed) return;
    await request({ op: 'save', ...state });
    lastSaved = key;
    saveFailed = false;
    current.draft = state.draft;
  });
  saveTail = job.catch(() => { saveFailed = true; }).finally(() => {
    saving--;
    if (!saving) sync(saveFailed ? '保存失败，内容仍在窗口中' : '已保存到此设备', saveFailed);
  });
  return job;
}
function edited() {
  if (!active || composerBox.readOnly) return;
  touch();
  composer();
  clearTimeout(saveTimer);
  if (!composing) {
    sync('正在保存…');
    saveTimer = setTimeout(() => { save().then(() => refreshList()).catch(warn); }, 140);
  }
}
function composer() {
  composerBox.style.height = 'auto';
  composerBox.style.height = Math.min(composerBox.scrollHeight + 2, 185) + 'px';
  $('chars').textContent = composerBox.value.length ? composerBox.value.length + ' / 12000' : '';
  const busy = rows.at(-1)?.status === 'sending';
  const b = $('send');
  b.classList.toggle('stop', busy);
  b.replaceChildren(icon(busy ? 'stop' : 'up'));
  b.title = b.ariaLabel = busy ? '停止生成' : '发送消息';
  b.disabled = !busy && !composerBox.value.trim() && !drafts.length;
  $('attach').disabled = drafts.length >= 4;
}
function filters() { return { query: $('filter').value, archived }; }
async function refreshList(offset = 0) {
  const n = ++generation;
  const list = await request({ op: 'list', ...filters(), offset });
  if (generation === n) paintThreads(list, offset, !offset);
}
function tabs() {
  $('archive').classList.toggle('chosen', archived);
  $('recent').classList.toggle('chosen', !archived);
}
function theme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  $('theme').replaceChildren(icon(dark ? 'sun' : 'moon'));
  $('theme').title = dark ? '浅色模式' : '深色模式';
}
function toEnd() {
  timeline.scrollTop = timeline.scrollHeight;
  following = true;
  $('bottom').hidden = true;
}
function paintProgress(info) {
  progress = info;
  $('build').textContent = 'v' + version;
  $('phase').textContent = info.label;
  $('version').classList.toggle('updating', info.busy);
}
function updateTitle() {
  $('title').textContent = current.title;
  const count = current.count;
  $('caption').textContent = current.archived ? '已归档' :
    (rows.at(-1)?.status === 'sending' ? '生成中 · 可以切换对话' : '本地会话 · ' +
    ((count ?? rows.length) + ' 条消息'));
  for (const [id, label] of [['pin', current.pinned ? '取消置顶' : '置顶'], ['move', current.archived ? '取消归档' : '归档']]) {
    $(id).lastChild.textContent = label;
  }
}

function patch(row) {
  if (viewLoads) { newest.set(row.thread, row); return; }
  if (row.thread === current?.id && rows.at(-1)?.id === row.id) {
    const prev = rows.at(-1);
    if (prev.status !== 'sending' || row.seq < prev.seq) return;
    rows[rows.length - 1] = row;
    updateTurn($('m' + row.id), row);
    if (following) toEnd();
    if (row.status !== 'sending') { composer(); updateTitle(); }
  }
  if (row.status !== 'sending') refreshList().catch(warn);
}
async function older() {
  if (!rows.length || $('older').hidden) return;
  const page = await request({ op: 'page', id: current.id, before: rows[0].id });
  const height = timeline.scrollHeight;
  rows.unshift(...page.items);
  $('messages').prepend(...page.items.map(paintTurn));
  $('older').hidden = !page.more;
  timeline.scrollTop += timeline.scrollHeight - height;
}
async function hydrate(state) {
  generation++;
  viewLoads++;
  try {
    const data = await request({ op: 'view', id: state?.id, archived: state?.archive, query: state?.filter || '' });
    current = data.thread;
    model = data.model;
    rows = data.items;
    drafts = data.files;
    paintProgress(data.progress);
    theme(data.theme === 'dark');
    $('modelname').textContent = model.name;
    $('connection').textContent = model.local ? '本机推理 · AI 内容仅供参考' : '将发送到 ' + model.label;
    $('connection').title = model.label;
    document.body.classList.toggle('fold', !!state?.fold);
    $('filter').value = state?.filter || '';
    archived = state?.archive ?? !!current.archived;
    tabs();
    paintThreads(data.threads, 0);
    $('threads').scrollTop = state?.rail || 0;
    updateTitle();
    $('welcome').hidden = !!rows.length || !!current.archived;
    $('history').hidden = !rows.length;
    $('older').hidden = !data.more;
    $('messages').replaceChildren(...rows.map(paintTurn));
    $('composer').hidden = !!current.archived;
    $('unarchive').hidden = !current.archived;
    paintFiles($('files'), drafts, true);
    composerBox.value = current.draft;
    composerBox.setSelectionRange(current.start, current.end, current.direction);
    lastSaved = JSON.stringify(draftState());
    saveFailed = false;
    composer();
    composerBox.scrollTop = state?.inputScroll || 0;
    while (state?.oldest && rows[0]?.id > state.oldest && !$('older').hidden) await older();
    following = state?.following ?? true;
    if (following) toEnd();
    else timeline.scrollTop = state.scroll;
    $('bottom').hidden = following;
    if (state?.focus === 'filter') $('filter').setSelectionRange(state.from, state.to);
  } finally {
    viewLoads--;
    if (!viewLoads) { const updates = newest; newest = new Map(); for (const row of updates.values()) patch(row); }
  }
}
function select(id) {
  return run(async () => {
    await save();
    if (!$('findbox').hidden) $('endfind').click();
    const next = await request(id ? { op: 'select', id } : { op: 'create' });
    await hydrate({ id: next, fold: document.body.classList.contains('fold') });
  }, true);
}
async function submit() {
  if (current.archived || composing || $('send').disabled) return;
  if (rows.at(-1)?.status === 'sending') {
    await request({ op: 'stop', id: current.id });
    return;
  }
  await save();
  const state = snapshotState();
  await request({ op: 'send', id: current.id, draft: composerBox.value });
  await hydrate({ ...state, following: true, oldest: null });
}
function change(field, value) {
  return run(async () => {
    await save();
    await request({ op: 'change', id: current.id, field, value });
    const state = snapshotState();
    if (field === 'archived') state.archive = !current.archived;
    await hydrate(state);
  }, true);
}
function upload(files) {
  return run(async () => {
    if (current.archived || files.length + drafts.length > 4) throw Error('每次最多 4 份附件');
    if (!files.length) return;
    const input = [];
    for (const file of files) {
      if (!file.size || file.size > 65536) throw Error('每个文件须为非空 UTF-8 文本，最大 64 KiB');
      const buf = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < buf.length; i += 8192) binary += String.fromCharCode(...buf.subarray(i, i + 8192));
      input.push({ name: file.name, base64: btoa(binary) });
    }
    drafts = await request({ op: 'attach', id: current.id, files: input });
    paintFiles($('files'), drafts, true);
    composer();
    await refreshList();
    composerBox.focus();
  });
}
$('create').onclick = () => select();
$('send').onclick = () => run(submit, true);
$('older').onclick = () => run(older);
$('bottom').onclick = toEnd;
$('toggle').onclick = () => { document.body.classList.toggle('fold'); if (following) toEnd(); };
$('theme').onclick = () => run(async () => {
  const dark = !document.documentElement.classList.contains('dark');
  await request({ op: 'theme', value: dark ? 'dark' : 'light' });
  theme(dark);
});
$('dismiss').onclick = () => $('modal').close();
$('more').onclick = () => $('actions').togglePopover();
$('actions').addEventListener('click', () => $('actions').hidePopover());
$('pin').onclick = () => change('pinned');
$('move').onclick = $('unarchive').onclick = () => change('archived');
$('rename').onclick = () => {
  const input = el('input');
  input.maxLength = 80;
  input.value = current.title;
  const row = el('div', 'row');
  const confirm = button(null, '保存', () => { $('modal').close(); change('title', input.value); }, '保存');
  confirm.className = 'primary';
  input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) confirm.click(); };
  row.append(input, confirm);
  popup('重命名对话', row);
  input.select();
};
$('recent').onclick = $('archive').onclick = e => {
  archived = e.currentTarget.id === 'archive';
  tabs();
  refreshList().catch(warn);
};
$('filter').oninput = () => {
  touch();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refreshList().catch(warn), 140);
};
$('filter').onkeydown = e => { if (e.key === 'Escape') { $('filter').value = ''; $('filter').oninput(); composerBox.focus(); } };
$('storage').onclick = $('model').onclick = () => popup('澄言 · 本地工作区',
  el('p', '', model.name + ' · ' + model.label),
  el('p', '', '会话、草稿和附件以明文存入本机 SQLite。附件需为 UTF-8 文本，每次最多 4 个，每个最多 64 KiB。'),
  el('p', '', '发送时会把问题、附件内容和可容纳的最近对话交给当前模型。当前输入预算约 ' + model.budget + ' 字节。' +
    (model.local ? '本机服务处理请求。' : '请确认信任该外部服务，再发送资料。')),
  el('small', '', 'QuietShift Chat · v' + version + ' · 进程 ' + pid));
$('version').onclick = () => popup('后台升级 · 当前 v' + version,
  el('p', '', progress.detail), ...progress.log.map(item => el('p', '', item)),
  el('small', '', 'v2 复制代码　v3 对话目录　v4 对话内查找'));
$('attach').onclick = () => { holding = true; $('upload').click(); };
$('upload').onchange = () => { holding = false; upload([...$('upload').files]); $('upload').value = ''; };
$('upload').oncancel = () => { holding = false; touch(); };
document.ondragover = e => { e.preventDefault(); dragging = true; $('composer').classList.add('drag'); };
document.ondragleave = () => { dragging = false; $('composer').classList.remove('drag'); };
document.ondrop = e => { e.preventDefault(); document.ondragleave(); upload([...e.dataTransfer.files]); };
composerBox.onpaste = e => {
  if (e.clipboardData.files.length) { e.preventDefault(); upload([...e.clipboardData.files]); }
};
for (const b of document.querySelectorAll('[data-prompt]')) b.onclick = () => {
  composerBox.focus();
  composerBox.setRangeText(b.dataset.prompt, composerBox.selectionStart, composerBox.selectionEnd, 'end');
  edited();
};
composerBox.oninput = edited;
document.addEventListener('compositionstart', () => {
  composing = true;
  clearTimeout(saveTimer);
  saveTimer = null;
  touch();
}, true);
document.addEventListener('compositionend', () => {
  composing = false;
  touch();
  edited();
}, true);
composerBox.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !composing && !e.isComposing && rows.at(-1)?.status !== 'sending') {
    e.preventDefault();
    $('send').click();
  }
};
document.addEventListener('selectionchange', () => {
  if (active && document.activeElement === composerBox && !composing && !composerBox.readOnly &&
      lastSaved !== JSON.stringify(draftState())) edited();
});
for (const type of ['pointerdown','pointerup','keydown','wheel','touchstart']) {
  document.addEventListener(type, touch, { capture: true, passive: true });
}
document.addEventListener('keydown', e => {
  if (!active || composing || $('modal').open || !e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (['n','k','f','r','p'].includes(k)) e.preventDefault();
  if (k === 'n') select();
  if (k === 'k') { document.body.classList.remove('fold'); $('filter').focus(); $('filter').select(); }
  if (k === 'f' && window.installFind) $('find').click();
});
timeline.onscroll = () => {
  following = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 35;
  $('bottom').hidden = following;
};
if (window.chatOutline) {
  $('outline').hidden = false;
  $('outline').onclick = () => window.chatOutline($('messages'), popup);
}
window.installFind?.($, callback => run(async () => {
  while (!$('older').hidden) await older();
  callback();
}));
