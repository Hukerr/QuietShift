// Release 3 counts lines as the draft changes.
{
  const field = document.getElementById('draft');
  const edition = document.getElementById('edition');
  function lines() {
    edition.textContent = '第 3 版 · ' + field.value.split('\n').length + ' 行';
  }
  field.addEventListener('input', lines);
  document.addEventListener('DOMContentLoaded', lines);
}
