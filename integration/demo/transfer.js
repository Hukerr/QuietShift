// While a candidate is being observed (or after a recovered launch), display
// its actual version immediately. Confirmed transfer totals arrive separately.
document.addEventListener('DOMContentLoaded', () => {
  const n = Number(document.querySelector('script[data-version]')?.dataset.version);
  if (n > 1) document.getElementById('updateLabel').textContent = '正在使用第 ' + n + ' 版';
});
// Included in each demo edition. The supervisor supplies measured SDK totals.
function showTransfer(message) {
  if (message === 'painting') return painting.inspect();
  if (message === 'edition') return document.getElementById('edition').textContent;
  if (message?.op !== 'transfer') throw Error('Unknown job');
  const { version, reusedBytes, localBytes, totalBytes, ready } = message;
  const label = document.getElementById('updateLabel');
  const result = document.getElementById('updateSummary');
  const meter = document.getElementById('reuseMeter');
  const format = n => n.toLocaleString('zh-CN') + ' B';
  label.textContent = ready ? '第 ' + version + ' 版已就绪 · 停笔片刻即可切换' :
    '第 ' + version + ' 版已生效' + (version === 4 ? ' · 升级完成' : '');
  meter.max = totalBytes;
  meter.value = reusedBytes;
  meter.hidden = false;
  const pct = localBytes === 0 ? '100' : (100 * reusedBytes / totalBytes).toFixed(1);
  result.textContent = '复用 ' + pct + '% · 新读入 ' + format(localBytes);
  result.title = '本机已有 ' + format(reusedBytes) + '，资源共 ' + format(totalBytes) + '，不含签名清单。';
  return { text: label.textContent + '  ' + result.textContent, reused: meter.value, total: meter.max };
}
