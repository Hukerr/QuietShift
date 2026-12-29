'use strict';

const qs = window.quietshift;
const el = name => document.getElementById(name);
const box = el('note'), board = el('scene').getContext('2d');
const ink = ["#80b3ac","#a6c6b0","#f9e1b0","#d65132","#84a19b","#528385","#2e615e","#ed9651","#aac5ae","#74a59c","#203d40"];
const pages = [];
let next = 0, generation = 0, worker = null, phase = 'waiting', created = null, hold = false;
function draw({x, colors, span}) {
  for (let y=0; y<64; y++) {
    board.fillStyle = ink[parseInt(colors[y],16)];
    board.fillRect(x,y,span,1);
  }
  pages[x] = colors;
}
async function paint(token) {
  if (!qs.tasks) { el('task').textContent = '未连接绘图服务'; return; }
  const key = 'sunset';
  try {
    const receipt = await qs.tasks.submit({key, type:'panorama', input:null});
    if (token !== generation) return;
    created = receipt.created;
    while (token === generation) {
      const page = await qs.tasks.read(key,next,64);
      if (token !== generation) return;
      for (const {seq,data} of page.events) {
        if (seq !== next + 1) throw Error('画卷缺列');
        draw(data);
        next = seq;
      }
      worker = page.task.workerPid;
      phase = page.task.state;
      el('worker').textContent = worker ? '画师 PID  ' + worker : '准备中';
      el('task').textContent = '落日归帆    ' + next + ' / 320 列' +
        (page.done ? (phase === 'completed' ? '    已完成' : '    已中断') : '');
      el('progress').style.width = (100 * next / 320) + '%';
      if (page.done) break;
      if (next === page.task.seq) await new Promise(resolve => setTimeout(resolve,65));
    }
  } catch (e) {
    if (token === generation) { el('task').textContent = '绘图中断'; console.error(e); }
  }
}

function count() { el('count').textContent = [...box.value].length + ' 字'; }
function capture() {
  return {schema:1, text:box.value, start:[...box.value.slice(0,box.selectionStart)].length,
    end:[...box.value.slice(0,box.selectionEnd)].length, backward:box.selectionStart !== box.selectionEnd &&
      box.selectionDirection === 'backward'};
}
function restore(state) {
  if (state.schema !== 1 || typeof state.text !== 'string' || [...state.text].length > 40000) return false;
  const chars = [...state.text];
  box.value = state.text;
  box.setSelectionRange(chars.slice(0,state.start).join('').length, chars.slice(0,state.end).join('').length,
    state.backward ? 'backward' : 'forward');
  count();
  const result = capture();
  return Object.keys(result).every(k => result[k] === state[k]);
}
box.addEventListener('input', () => {
  if (box.value.length > 40000) box.value = [...box.value].slice(0,40000).join('');
  count(); qs.changed();
});
document.addEventListener('selectionchange', qs.changed);
qs.registerState({
  capture, restore,
  onActive(enabled) {
    generation++;
    if (!enabled) return;
    el('version').textContent = '第 ' + qs.version + ' 版   ·   Tauri';
    box.focus();
    count();
    paint(generation);
  },
  isBusy: () => hold,
  healthCheck: () => box.isConnected && qs.active,
  onJob(data) {
    switch (data.op) {
      case 'edit':
        if (!qs.active || !restore(data.state)) throw Error('Invalid edit');
        box.focus(); qs.changed(); return capture();
      case 'hold': hold = data.enabled; return true;
      case 'get': return qs.tasks.get(data.key);
      case 'cancel': return qs.tasks.cancel(data.key);
      case 'inspect': return {framework:'tauri', state:capture(), active:qs.active,
        focused:document.hasFocus() && box === document.activeElement, origin:qs.origin,
        next, worker, phase, created, weave:next === 320 ? pages.join('') : null};
      default: throw Error('Unknown operation');
    }
  }
});
