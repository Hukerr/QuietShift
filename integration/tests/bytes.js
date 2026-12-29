// The first live update counts UTF-8 bytes.
document.body.dataset.feature = 'bytes';
function stats() {
  document.querySelector('#count').textContent = new TextEncoder().encode(draft.value).length + ' B';
}
draft.addEventListener('input', stats);
stats();
