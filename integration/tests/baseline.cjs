'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

const root = process.cwd();
const editor = require('./leaf');
app.setPath('userData', fs.mkdtempSync(path.join(root, 'profile-')));
const timeout = setTimeout(() => app.exit(2), 15000);
app.whenReady().then(async () => {
  const win = editor.createWindow();
  const web = win.webContents;
  await once(web, 'did-finish-load');
  assert(win.isVisible());
  await sleep(320);
  fs.writeFileSync('baseline.png', (await web.capturePage()).toPNG());
  const view = await web.executeJavaScript(`(() => {
    const field = document.getElementById('draft');
    const title = document.querySelector('article h1')?.textContent;
    field.setSelectionRange(2, 4);
    document.querySelector('[data-open="**"]').click();
    return [title, field.value.slice(0,8), document.querySelector('h1 strong')?.textContent,
      typeof window.require, typeof window.quietshift];
  })()`);
  assert.deepEqual(view, ['雨后，去河边', '# **雨后**', '雨后', 'undefined', 'undefined']);
  console.log('PASS standalone Electron', process.versions.electron, process.pid, view);
  clearTimeout(timeout);
  app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
