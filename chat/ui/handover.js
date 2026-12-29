'use strict';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const post = data => invoke('send_frame', { data });
let visible = false, restored, pressed = false;
document.addEventListener('pointerdown', () => { pressed = true; }, true);
for (const name of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(name, () => { pressed = false; }, true);

// Never put the continuously changing answer (or its scrollHeight) into the
// equality check. An idle seat at the live tail is a stable reading position.
function snapshotState() {
  const filter = document.activeElement === $('filter');
  return {
    schema: 1, ...draftState(), inputScroll: composerBox.scrollTop,
    archive: archived, filter: $('filter').value, fold: document.body.classList.contains('fold'),
    rail: $('threads').scrollTop, oldest: rows[0]?.id || 0, following, scroll: following ? 0 : timeline.scrollTop,
    focus: filter ? 'filter' : 'draft', from: filter ? $('filter').selectionStart : 0,
    to: filter ? $('filter').selectionEnd : 0,
  };
}
function busy(native, final) {
  return composing || saveFailed || holding || dragging || pressed || working || saving || !!saveTimer ||
    viewLoads || $('modal').open || $('actions').matches(':popover-open') || !$('findbox').hidden ||
    (timeline.contains(getSelection()?.anchorNode) && !getSelection()?.isCollapsed) ||
    performance.now() - changedAt < 850 ||
    (!final && (!native.focused || native.minimized));
}
function focusView() {
  if (restored?.focus === 'filter') $('filter').focus({ preventScroll: true });
  else if (!current.archived) composerBox.focus({ preventScroll: true });
}
async function displayJob(p, native) {
  if (p.op === 'row') { patch(p.row); return true; }
  if (p.op === 'progress') { paintProgress(p.info); return true; }
  if (p.op === 'showcase') {
    if (current.id !== 2 || rows.length || composerBox.value !== p.prompt || drafts.length) return false;
    await run(submit, true);
    return true;
  }
  if (p.op === 'flush') {
    while (working || viewLoads) await pause(15);
    await save();
    await saveTail;
    return !saveFailed;
  }
  if (!lab) throw Error('未知操作');
  return window.chatLab(p, native);
}
async function handle({ method, params, native }) {
  switch (method) {
    case 'hello':
      ({ version, pid, lab } = native);
      lock(true);
      return { protocol: 'quietshift/desktop/1', version, pid };
    case 'restore': {
      active = false;
      lock(true);
      restored = params?.state;
      if (restored && restored.schema !== 1) throw Error('窗口状态版本不兼容');
      await hydrate(restored);
      if (restored && (restored.draft !== composerBox.value || restored.start !== composerBox.selectionStart ||
          restored.end !== composerBox.selectionEnd)) {
        // A newly committed edit may have beaten an older checkpoint while
        // rolling back. SQLite is authoritative, never overwrite it here.
        restored = null;
      }
      return true;
    }
    case 'snapshot': {
      if (busy(native, params?.afterFocus)) return { busy: true };
      const state = snapshotState();
      if (params?.afterFocus) {
        restored = state;
        active = false;
        lock(true);
      }
      return { state, bounds: native.bounds };
    }
    case 'freeze':
      await save();
      active = false;
      lock(true);
      return { state: snapshotState(), bounds: native.bounds };
    case 'show':
      visible = true;
      if (params?.verifyFocus) {
        for (let i = 0; i < 15 && !document.hasFocus(); i++) await pause(16);
        if (!document.hasFocus()) return false;
      }
      return true;
    case 'hide':
      active = visible = false;
      lock(true);
      return true;
    case 'engage': {
      // Catch up on deltas committed between offscreen restore and taking
      // the foreground. Later deliveries carry the full text and sequence.
      const row = await request({ op: 'latest', id: current.id });
      if (row) patch(row);
      active = true;
      lock(false);
      focusView();
      if (following) toEnd();
      return true;
    }
    case 'health':
      return visible && native.visible && active && current != null && composerBox.isConnected &&
        $('messages').children.length === rows.length && await request({ op: 'health' });
    case 'job': return displayJob(params, native);
    default: throw Error('未知窗口命令');
  }
}
async function receive(message) {
  try { await post({ id: message.id, result: await handle(message) }); }
  catch (e) { await post({ id: message.id, error: e?.message || String(e) }); }
}
const pipe = new window.__TAURI__.core.Channel();
pipe.onmessage = receive;
invoke('attach', { pipe });
