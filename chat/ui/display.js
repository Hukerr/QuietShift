'use strict';

const $ = id => document.getElementById(id);
const glyphs = {
  plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M6 18L18 6', up: 'M12 20V4M5 11l7-7 7 7',
  down: 'M12 4v16M5 13l7 7 7-7', stop: 'M7 7h10v10H7z', more: 'M5 12h.8M12 12h.8M19 12h.8',
  search: 'M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0M16 16l5 5',
  find: 'M8 3h9a2 2 0 0 1 2 2v6M13 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3M7 7h8M7 11h3M19 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0M18 18l3 3',
  moon: 'M21 13a9 9 0 1 1-10-10 7.5 7.5 0 0 0 10 10',
  sun: 'M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M18 18l1.5 1.5M5 19l1.5-1.5M18 6l1.5-1.5',
  sidebar: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1M9 4v16',
  drive: 'M3 15l3-10h12l3 10m-18 0h18v5H3zM6 17.5h.5m2.5 0h.5',
  info: 'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M12 11v6m0-10v.3',
  pin: 'M15 3l6 6M16 4l-8 5-4 1 10 10 1-4 5-8M9 15l-6 6',
  box: 'M3 4h18v4H3zM5 8v12h14V8m-9 4h4',
  edit: 'M14 5l5 5M4 20l4-1L21 6l-3-3L5 16zM12 20h8',
  feather: 'M3 21L16 8M7 17l1-8 5-5a5 5 0 1 1 7 7l-2 2h-5l3 2-2 2z',
  code: 'M7 6l-5 6 5 6M17 6l5 6-5 6m-7 2 4-16',
  compass: 'M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M16 8l-2 6-6 2 2-6z',
  attach: 'M20 12l-8 8a6 6 0 0 1-8-8L14 2a4 4 0 0 1 6 6L10 18a2 2 0 0 1-3-3l9-9',
  chip: 'M 5 5 h 14 v 14 H 5 Z M 9 9 h 6 v 6 H 9 Z M 9 2 v 3 M 15 2 v 3 M 9 19 v 3 M 15 19 v 3 M 2 9 h 3 M 2 15 h 3 M 19 9 h 3 M 19 15 h 3',
  copy: 'M 8 8 h 13 v 13 H 8 Z M 5 16 H 3 V 3 h 13 v 2',
  chat: 'M21 13a5 5 0 0 1-5 5H9l-5 3v-6a4 4 0 0 1-1-3V8a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5z',
  outline: 'M8 6h13M8 12h13M8 18h13M3 6h.5m-.5 6h.5m-.5 6h.5',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5m-10 4h6m-6 4h4',
};
function el(tag, cls, label) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (label != null) node.textContent = label;
  return node;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svg.namespaceURI, 'path');
  p.setAttribute('d', glyphs[name]);
  svg.append(p);
  return svg;
}
function button(name, title, fn, label = '') {
  const b = el('button', '', label);
  b.title = title;
  b.ariaLabel = title;
  if (name) b.prepend(icon(name));
  b.onclick = fn;
  return b;
}
for (const n of document.querySelectorAll('[data-icon]')) {
  n.prepend(icon(n.dataset.icon));
  if (n.title) n.ariaLabel = n.title;
}

let toastTimer;
function toast(message) {
  $('toast').hidden = false;
  $('toast').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
function popup(title, ...nodes) {
  $('subject').textContent = title;
  $('detail').replaceChildren(...nodes);
  $('modal').showModal();
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('已复制'); }
  catch { toast('复制失败，请选中后按 Ctrl C'); }
}
const md = window.markdownit({ html: false, breaks: true, linkify: false, maxNesting: 24 });
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml('[图片] ' + tokens[i].content);
md.renderer.rules.link_open = () => '<span>';
md.renderer.rules.link_close = () => '</span>';
function markdown(node, text) {
  // The only HTML sink uses markdown-it with HTML turned off. No model
  // links navigate the WebView or cause images to be fetched.
  node.innerHTML = md.render(text);
  window.enhanceCode?.(node, copy);
}
const clock = stamp => new Date(stamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const when = stamp => new Date().toDateString() === new Date(stamp).toDateString() ?
  clock(stamp) : new Date(stamp).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
function paintThreads(rows, offset, replace = true) {
  const list = $('threads');
  if (replace) list.replaceChildren();
  if (!offset && !rows.length) list.append(el('p', 'empty', '暂无相关对话'));
  for (const row of rows) {
    const b = button(row.pinned ? 'pin' : 'chat', row.title, () => select(row.id));
    b.className = 'thread' + (row.id === current.id ? ' active' : '') + (row.busy ? ' live' : '');
    b.dataset.id = row.id;
    const span = el('span');
    span.append(el('b', '', row.title), el('small', '', when(row.updated) + ' · ' +
      (row.busy ? '生成中' : row.hasDraft ? '有草稿' : row.count + ' 条消息')));
    b.append(span);
    list.append(b);
  }
  if (rows.length === 80) {
    const more = button(null, '更多对话', () => { more.remove(); refreshList(offset + 80); }, '更多对话');
    list.append(more);
  }
}
function paintFiles(container, files, removable) {
  container.replaceChildren();
  for (const f of files) {
    const chip = el('div', 'file');
    const preview = button('file', f.name, () => run(async () => {
      const file = await request({ op: 'file', id: current.id, file: f.id });
      popup(file.name, el('small', '', 'UTF-8 · ' + f.bytes + ' B · SHA-256 ' + file.sha256),
        el('pre', '', file.text));
    }));
    preview.append(el('span', '', f.name), el('small', '', f.bytes < 1024 ? f.bytes + ' B' : Math.ceil(f.bytes / 1024) + ' K'));
    chip.append(preview);
    if (removable) chip.append(button('x', '移除 ' + f.name, () => run(async () => {
      await request({ op: 'detach', id: current.id, file: f.id });
      drafts = drafts.filter(item => item.id !== f.id);
      paintFiles(container, drafts, true);
      composer();
      await refreshList();
    })));
    container.append(chip);
  }
}
function paintTurn(row) {
  const node = el('article', row.role);
  node.dataset.id = row.id;
  node.id = 'm' + row.id;
  const user = row.role === 'user';
  const meta = el('div', 'meta');
  if (!user) {
    const mark = document.querySelector('#welcome svg').cloneNode(true);
    mark.setAttribute('width', 26);
    mark.setAttribute('height', 26);
    meta.append(mark, el('b', '', '澄言'), el('span', '', row.model));
  }
  meta.append(el('time', '', clock(row.created)));
  node.append(meta);
  if (user) {
    if (row.files.length) {
      const files = el('div', 'attachments');
      paintFiles(files, row.files, false);
      node.append(files);
    }
    meta.prepend(button('copy', '复制提问', () => copy(row.body)));
    node.append(el('div', 'question', row.body));
  } else {
    node.append(el('div', 'markdown'), el('div', 'tools'));
    updateTurn(node, row);
  }
  return node;
}
function updateTurn(node, row) {
  const busy = row.status === 'sending';
  node.classList.toggle('generating', busy);
  node.dataset.seq = row.seq;
  node.dataset.status = row.status;
  markdown(node.querySelector('.markdown'), row.body);
  const tools = node.querySelector('.tools');
  tools.classList.toggle('warn', !busy && row.status !== 'complete');
  const labels = { sending: '正在生成', complete: '已完成', stopped: '已停止', interrupted: '已中断', error: '请求失败', limit: '已达模型输出上限' };
  const time = row.ended ? ' · ' + ((row.ended - row.created) / 1000).toFixed(1) + ' 秒' : '';
  tools.replaceChildren(el('span', '', (row.error || labels[row.status]) + ' · ' + [...row.body].length + ' 字' + time));
  if (!busy) tools.append(button('copy', '复制 Markdown', () => copy(row.body)));
}
