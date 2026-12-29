'use strict';

const draft = document.querySelector('#draft');
const preview = document.querySelector('#preview');
const md = window.markdownit({ html: false });
md.disable(['image', 'link', 'autolink']);

function position() {
  const start = draft.selectionStart;
  const lines = draft.value.slice(0, start).split('\n');
  document.querySelector('#position').textContent = '行 ' + lines.length + '　列 ' + (lines.at(-1).length + 1);
}
function render() {
  preview.innerHTML = md.render(draft.value);
  document.querySelector('#count').textContent = Array.from(draft.value).length + ' 字符';
  position();
}
document.addEventListener('selectionchange', position);
draft.addEventListener('input', render);

for (const button of document.querySelectorAll('[data-open]')) {
  button.onclick = () => {
    const { open, close = '' } = button.dataset;
    const start = draft.selectionStart, end = draft.selectionEnd;
    const text = open + draft.value.slice(start, end) + close;
    if (draft.value.length + open.length + close.length > draft.maxLength) return;
    draft.focus();
    draft.setRangeText(text, start, end, 'select');
    draft.setSelectionRange(start + open.length, end + open.length);
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  };
}
document.querySelector('#copy').onclick = async () => {
  const hint = document.querySelector('#hint');
  try {
    await navigator.clipboard.writeText(draft.value);
    hint.textContent = '已复制文稿';
  } catch { hint.textContent = '请选中文稿后按 Ctrl+C'; }
  draft.focus();
  setTimeout(() => { hint.textContent = '临时草稿 · 关闭前请复制保存'; }, 2600);
};
render();
