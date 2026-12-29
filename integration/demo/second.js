// Included in release 2 and reissued as release 4.
{
  const field = document.getElementById('draft');
  const edition = document.getElementById('edition');
  function bytes() {
    const release = document.querySelector('script[data-version]')?.dataset.version;
    if (!release) return;
    const label = release === '4' ? '第 4 版 · 恢复字节统计' : '第 2 版';
    edition.textContent = label + ' · ' + new TextEncoder().encode(field.value).length + ' 字节';
  }
  field.addEventListener('input', bytes);
  document.addEventListener('DOMContentLoaded', bytes);
}
