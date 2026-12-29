// The active view can only read the single allowed task type. Each new
// renderer reconstructs the thumbnail and PNG from durable ordered events.
const painting = (() => {
  const tasks = window.quietshift.tasks;
  const $ = id => document.getElementById(id);
  const ctx = $('artPreview').getContext('2d');
  const image = $('artImage');
  const meter = $('artMeter');
  const pieces = [];
  const from64 = raw => Uint8Array.from(atob(raw), c => c.charCodeAt(0));
  let current, key, cursor = 0, pid = null, result = null, url, timer, epoch = 0, problem;
  function accept(event) {
    if (event.seq !== cursor + 1) throw Error('进度记录不连续');
    const { rows, tile, png } = event.data;
    if (tile) {
      const rgb = from64(tile);
      const line = ctx.createImageData(320, 2);
      for (let i = 0; i < 640; i++) {
        line.data.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
        line.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(line, 0, rows / 6 - 2);
      meter.value = rows;
    } else pieces.push(from64(png));
    cursor = event.seq;
  }
  function render(done) {
    $('artPercent').textContent = (done ? 100 : Math.min(99, Math.floor(100 * meter.value / 1080))) + '%';
    $('artPid').textContent = pid ? '工作进程 ' + pid : '排队中';
    $('artState').textContent = done ? '绘制完成 · 可预览或保存原图' :
      meter.value === 1080 ? '正在生成 PNG' : '已绘制 ' + meter.value + ' / 1080 行 · 升级时继续';
  }
  async function complete(task) {
    const blob = new Blob(pieces, { type: 'image/png' });
    const sha = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const digest = Array.from(new Uint8Array(sha), x => x.toString(16).padStart(2, '0')).join('');
    if (task.result.bytes !== blob.size || task.result.sha256 !== digest) throw Error('原图校验失败');
    url = URL.createObjectURL(blob);
    image.src = url;
    await image.decode();
    if (image.naturalWidth !== 1920 || image.naturalHeight !== 1080) throw Error('原图尺寸不符');
    $('artSave').href = url;
    $('artSize').textContent = '1920 × 1080 · ' + Math.ceil(blob.size / 1024) + ' KiB';
    $('artOpen').disabled = false;
    result = task.result;
    render(true);
  }
  async function poll(n) {
    if (epoch !== n || result || problem) return;
    try {
      if (!key) key = (await tasks.list(1))[0]?.key;
      if (epoch !== n) return;
      if (key) {
        do {
          current = await tasks.read(key, cursor, 64);
          if (epoch !== n) return;
          if (current.task.workerPid) pid = current.task.workerPid;
          for (const event of current.events) accept(event);
          if (cursor !== current.next) throw Error('进度读取失败');
        } while (current.next < current.task.seq);
        render(false);
        if (current.done) {
          if (current.task.state !== 'completed') throw Error('后台任务已中断');
          await complete(current.task);
          return;
        }
      }
    } catch (e) {
      if (epoch !== n) return;
      problem = e.message;
      $('artState').textContent = '暂时无法读取原图 · 请重新打开演示';
      return;
    }
    timer = setTimeout(() => poll(n), 150);
  }
  $('artOpen').onclick = () => $('artModal').showModal();
  $('artClose').onclick = () => $('artModal').close();
  return {
    active(enabled) {
      clearTimeout(timer);
      const n = ++epoch;
      // Start after the engage command has returned to the supervisor.
      if (enabled) timer = setTimeout(() => poll(n), 15);
    },
    inspect() { return { key: key ?? null, pid, cursor, rows: meter.value, result, problem: problem ?? null,
      width: image.naturalWidth, height: image.naturalHeight, ready: !$('artOpen').disabled }; },
  };
})();
