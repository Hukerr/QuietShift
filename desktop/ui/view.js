'use strict';

const $ = id => document.getElementById(id);
const note = $('note');
const protocol = 'quietshift/desktop/1';
let version, pid, platform, lab;
let composing = false, lastChange = 0, visible = false;
let post, lastCounted;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function state() {
  return {
    schema: 1, text: note.value,
    start: note.selectionStart, end: note.selectionEnd,
    direction: note.selectionDirection, scroll: note.scrollTop,
  };
}

function refresh() {
  if (lastCounted !== note.value) {
    lastCounted = note.value;
    $('count').textContent = note.value.length.toLocaleString('zh-CN') + ' / 30,000';
    if (window.draftStatistics) $('stats').textContent = window.draftStatistics(note.value);
  }
  const selection = note.selectionEnd - note.selectionStart;
  $('position').textContent = selection ? '已选择 ' + selection + ' 个字符' : '光标位置 ' + note.selectionStart;
}

function changed() {
  refresh();
  if (note.readOnly || !post) return;
  lastChange = performance.now();
  post({ event: 'state', data: state() });
}

function restore(s) {
  if (s?.schema !== 1 || typeof s.text !== 'string' || s.text.length > 30000 ||
      !Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start < 0 ||
      s.start > s.end || s.end > s.text.length || !Number.isFinite(s.scroll) ||
      !['none', 'forward', 'backward'].includes(s.direction)) throw Error('不兼容的草稿格式');
  note.readOnly = true;
  note.value = s.text;
  note.setSelectionRange(s.start, s.end, s.direction);
  note.scrollTop = s.scroll;
  if (note.value !== s.text || note.selectionStart !== s.start || note.selectionEnd !== s.end) {
    throw Error('草稿或选区恢复失败');
  }
  refresh();
}

note.addEventListener('compositionstart', () => { composing = true; });
note.addEventListener('compositionend', () => { composing = false; changed(); });
note.addEventListener('input', changed);
note.addEventListener('scroll', changed);
document.addEventListener('selectionchange', changed);
$('start').addEventListener('click', () => {
  $('start').disabled = true;
  note.focus({ preventScroll: true });
  post({ event: 'start' });
});

function panel({ stage, detail, job, start }) {
  if (stage) $('stage').textContent = stage;
  if (detail) $('detail').textContent = detail;
  if (job) $('job').textContent = job;
  $('start').disabled = !start;
}

async function handle({ method, params, native }) {
  switch (method) {
    case 'hello':
      ({ version, pid, platform, lab } = native);
      $('platform').textContent = platform;
      $('pid').textContent = 'PID ' + pid;
      $('version').textContent = 'v' + version;
      document.body.classList.toggle('new', version > 1);
      return { protocol, version, pid };
    case 'restore':
      if (params) restore(params.state);
      else {
        note.value = '这是一份还没写完的草稿。\n\n试着修改这句话，或者选中几个字。升级期间可以继续写，停笔片刻后，新窗口会接手这里的内容。\n\n今天想记下的事：';
        refresh();
      }
      return true;
    case 'snapshot':
      if (composing || (!params?.afterFocus &&
          (performance.now() - lastChange < 600 || !native.focused || native.minimized || native.maximized))) {
        return { busy: true };
      }
      // Seal the last snapshot in the same renderer turn. If an edit
      // slipped in, the supervisor will re-engage this host and retry.
      if (params?.afterFocus) note.readOnly = true;
      return { state: state(), bounds: native.bounds };
    case 'freeze':
      note.readOnly = true;
      return { state: state(), bounds: native.bounds };
    case 'show':
      visible = true;
      note.focus({ preventScroll: true });
      // The native show call can complete before Chromium gains focus.
      if (params?.verifyFocus) {
        for (let i = 0; i < 12 && !document.hasFocus(); i++) await wait(16);
        return document.hasFocus();
      }
      return true;
    case 'hide':
      visible = false;
      note.readOnly = true;
      return true;
    case 'engage':
      note.readOnly = false;
      note.focus({ preventScroll: true });
      changed();
      return true;
    case 'health':
      return visible && native.visible && !note.readOnly && note.isConnected;
    case 'job':
      if (params.op === 'panel') { panel(params); return true; }
      if (params.op === 'inspect') {
        return { state: state(), platform, native, stats: $('stats').textContent, editable: !note.readOnly,
          active: document.activeElement === note, focused: document.hasFocus() };
      }
      if (params.op === 'count') {
        const text = note.value;
        await wait(Math.min(params.ms, 60000));
        return { units: text.length, pid, version };
      }
      if (lab && params.op === 'input') {
        if (note.readOnly) throw Error('草稿正在交接');
        note.focus();
        note.setRangeText(params.text, note.selectionStart, note.selectionEnd, 'end');
        if (params.selection) note.setSelectionRange(...params.selection);
        if (params.scroll != null) note.scrollTop = params.scroll;
        note.dispatchEvent(new InputEvent('input', { data: params.text, inputType: 'insertText' }));
        return state();
      }
      if (lab && params.op === 'ime') {
        note.dispatchEvent(new CompositionEvent(params.start ? 'compositionstart' : 'compositionend'));
        return true;
      }
      throw Error('未知任务');
    default: throw Error('未知命令');
  }
}

async function receive(message) {
  const { id } = message;
  try { post({ id, result: await handle(message) }); }
  catch (error) { post({ id, error: error.message }); }
}

if (window.__TAURI__) {
  const { Channel, invoke } = window.__TAURI__.core;
  const pipe = new Channel();
  pipe.onmessage = receive;
  post = data => invoke('send_frame', { data });
  invoke('attach', { pipe });
} else {
  post = window.notes.send;
  window.notes.listen(receive);
}
