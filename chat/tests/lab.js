// Loaded by the native host only for dedicated acceptance-test children.
window.chatLab = async function (p, native) {
  function inspect() {
    const last = rows.at(-1);
    const item = last && $('m' + last.id);
    return {
      native, state: snapshotState(), active, composing, working, saving, focused: document.hasFocus(),
      waiting: !!busy(native, false), lastInput: Math.round(performance.now() - changedAt),
      editable: !composerBox.readOnly && !composerBox.inert, focus: document.activeElement.id,
      title: $('title').textContent, threads: $('threads').querySelectorAll('.thread').length,
      html: item?.querySelector('.markdown')?.innerHTML || '',
      files: drafts.map(f => f.name), count: rows.length, row: last, progress, saved: !saveFailed && !saveTimer && !saving,
      code: !!window.enhanceCode, outline: !$('outline').hidden, find: !$('find').hidden,
      hits: $('hits').textContent, toast: $('toast').hidden ? '' : $('toast').textContent,
      theme: document.documentElement.className,
    };
  }
  if (p.op === 'inspect') return inspect();
  if (!active) throw Error('Window inactive');
  if (p.op === 'input') {
    composerBox.focus();
    composerBox.value = p.value;
    composerBox.setSelectionRange(...(p.selection || [p.value.length, p.value.length, 'none']));
    composerBox.dispatchEvent(new InputEvent('input', { data: p.value, inputType: 'insertText' }));
  } else if (p.op === 'ime') {
    composerBox.dispatchEvent(new CompositionEvent(p.start ? 'compositionstart' : 'compositionend'));
  } else if (p.op === 'upload') {
    const dt = new DataTransfer();
    dt.items.add(new File([p.body], p.name, { type: 'text/plain' }));
    $('upload').files = dt.files;
    $('upload').dispatchEvent(new Event('change'));
  } else if (p.op === 'click') {
    const button = p.thread ? document.querySelector('.thread[data-id="' + p.thread + '"]') : $(p.button);
    if (!button || button.disabled || button.hidden) throw Error('Unavailable ' + p.button);
    button.click();
  } else if (p.op === 'find') {
    $('needle').value = p.text;
    $('needle').dispatchEvent(new InputEvent('input'));
  } else if (p.op === 'render') {
    const host = el('div');
    markdown(host, p.value);
    return host.innerHTML;
  } else throw Error('Unsupported test operation');
  while (working || viewLoads) await pause(10);
  return inspect();
};
