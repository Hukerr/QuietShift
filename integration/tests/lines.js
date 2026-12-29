// The second live update counts lines instead.
document.body.dataset.feature = 'lines';
function stats() {
  document.querySelector('#count').textContent = draft.value.split('\n').length + ' 行';
}
draft.addEventListener('input', stats);
stats();
