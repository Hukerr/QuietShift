'use strict';
(() => {
  const app = window.quietshift;
  const byId = id => document.getElementById(id);
  const note = byId('note');
  const upgraded = edition.version === '2.0';
  let activated = false, last = null;
  const refresh = () => edition.recount(note.value);
  function display(stage) {
    if (upgraded) {
      document.body.className = stage === 'done' ? 'done' : 'new';
      byId('headline').textContent = '已自动更新到 2.0';
      byId('help').textContent = '草稿还在。试试右侧新加的字数统计。';
      byId('status').textContent = stage === 'done' ? '更新完成，接着写吧' : '新版正在检查运行状态';
    } else {
      byId('status').textContent = ({
        released:'开发者已发布 2.0，正在自动获取',
        verified:'新版已验证，停笔一秒就能更新',
        waiting:'可以继续写，停笔一秒后自动切换',
        failure:'更新未完成，仍可继续使用 1.0',
        reverted:'新版出现异常，已自动恢复 1.0'
      })[stage] || '即将模拟开发者发布新版';
    }
  }
  function capture() {
    return {text:note.value,start:note.selectionStart,end:note.selectionEnd,
      direction:note.selectionDirection,top:note.scrollTop};
  }
  function restore(saved) {
    note.value = saved.text;
    note.setSelectionRange(saved.start,saved.end,saved.direction);
    note.scrollTop = saved.top;
    refresh();
    return true;
  }
  byId('version').textContent = 'v'+edition.version;
  note.setSelectionRange(note.value.length,note.value.length);
  refresh();
  display('ready');
  if (!app) return;
  function edited() {
    if (!activated) return;
    const now = capture();
    if (last && Object.keys(now).every(key => last[key] === now[key])) return;
    last = now;
    app.changed();
  }
  for (const name of ['input','scroll','select','selectionchange','keyup','pointerup']) {
    note.addEventListener(name,edited);
  }
  note.addEventListener('input',refresh);
  app.registerState({
    capture,restore,
    onActive(active) {
      activated = active;
      if (active) {
        const state = capture();
        note.focus({preventScroll:true});
        restore(state);
        last = capture();
      }
    },
    healthCheck() {
      return app.origin === (upgraded ? 2000000000001 : 1000000000001) &&
        !!note.isConnected && (!upgraded || byId('extra').textContent.includes('字'));
    },
    onJob({stage}) {
      if (stage) display(stage);
      return {state:capture(),focus:document.activeElement===note,active:activated,
        version:edition.version,extra:byId('extra').textContent,status:byId('status').textContent};
    }
  });
})();
