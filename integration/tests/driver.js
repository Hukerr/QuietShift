// Injected only into the temporary black-box test image as an ordinary onJob hook.
async onJob(data) {
  if (data.op === 'long') {
    const paragraphs = field.value.split('\n');
    let total = 0;
    window.counting = true;
    for (let i = 0; i < paragraphs.length; i += 4) {
      for (const row of paragraphs.slice(i, i + 4)) total += Array.from(row).length;
      await new Promise(resolve => setTimeout(resolve, data.ms));
    }
    window.counting = false;
    return { total, rows: paragraphs.length, edition: edition.textContent };
  }
  if (data.op === 'ime') {
    field.dispatchEvent(new CompositionEvent(data.start ? 'compositionstart' : 'compositionend', { bubbles: true }));
  } else if (data.op === 'busy') {
    field.setAttribute('aria-busy', data.value.toString());
  } else if (data.op === 'write' || data.op === 'select') {
    field.focus();
    if (data.op === 'write') {
      field.value = data.text;
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: data.text }));
    }
    field.setSelectionRange(data.start, data.end, data.direction);
    field.scrollTop = data.scroll;
    preview.scrollTop = data.preview;
  } else if (data.op === 'type') {
    field.setRangeText(data.value, field.value.length, field.value.length, 'end');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: data.value }));
  } else if (data.op !== 'read') throw Error('Unexpected test job');
  return {
    state: this.capture(), edition: edition.textContent, feature: document.body.dataset.feature ?? null,
    focus: document.activeElement === field && document.hasFocus(), enabled: !document.body.inert,
    counting: Boolean(window.counting), markdown: preview.querySelector('h1')?.textContent,
    bridge: Object.keys(window.quietshift).sort(), sandbox: typeof window.require === 'undefined',
    stats: document.querySelector('#count').textContent,
  };
},
