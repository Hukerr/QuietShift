(() => {
  'use strict';
  const { tasks } = window.quietshift;
  const version = Number(document.currentScript.dataset.version);
  const draft = document.getElementById('draft');
  const edition = document.getElementById('edition');
  const preview = document.getElementById('preview');
  const types = ['answer', 'download', 'upload', 'video'];
  const jobs = new Map();
  let active = false, blocked = false, submitted = null;
  const key = type => 'single:' + type;
  const privateRequest = { type: 'private', key: 'other', input: {} };
  const text = '第 ' + version + ' 版';
  const restore = () => {
    draft.value = '任务进度与草稿分开保存。\n窗外下着雨。🍃 ' + crypto.randomUUID();
    draft.focus();
    draft.setSelectionRange(2, 8, 'backward');
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    preview.textContent = '';
  };
  restore();
  async function submit() {
    const rows = await Promise.all(types.map(type => tasks.submit({
      key: key(type), type, input: { revision: 1 },
    })));
    submitted = rows.map(r => r.created);
    try { await tasks.submit(privateRequest); }
    catch { return submitted; }
    throw Error('Unexpected ability to submit private work');
  }
  async function sample() {
    await Promise.all(types.map(async type => {
      const prev = jobs.get(type) ?? { seq: 0, value: type === 'answer' ? '' : 0 };
      let page;
      do {
        page = await tasks.read(key(type), prev.seq, 64);
        for (const event of page.events) {
          if (event.seq !== ++prev.seq) throw Error('Renderer sequence mismatch');
          if (type === 'answer') prev.value += event.data;
          else {
            if (prev.value >= event.data) throw Error('Regressing progress');
            prev.value = event.data;
          }
        }
        if (prev.seq !== page.next) throw Error('Renderer cursor mismatch');
      } while (page.next < page.task.seq);
      jobs.set(type, { ...prev, pid: page.task.workerPid, state: page.task.state,
        done: page.done, error: page.task.error });
    }));
    preview.textContent = jobs.get('answer').value;
    edition.textContent = text + ' · ' + types.slice(1).map(k => jobs.get(k).value).join(' / ');
    if ((await tasks.list()).length !== 4) throw Error('Unexpected task list');
    return { version, active, blocked, focus: document.hasFocus(), submitted, text: preview.textContent,
      selection: [draft.value, draft.selectionStart, draft.selectionEnd, draft.selectionDirection],
      jobs: Object.fromEntries(jobs) };
  }
  window.quietshift.registerState({
    capture() { return { draft: draft.value, start: draft.selectionStart, end: draft.selectionEnd }; },
    async restore(data) {
      try { await tasks.list(); return false; }
      catch { blocked = true; }
      draft.value = data.draft;
      draft.focus();
      draft.setSelectionRange(data.start, data.end, 'backward');
      return true;
    },
    onActive(value) { active = value; },
    healthCheck() { return active && !document.body.inert && Boolean(tasks); },
    onJob(op) {
      if (op === 'submit') return submit();
      if (op === 'sample') return sample();
      throw Error('Bad command');
    },
  });
})();
