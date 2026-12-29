'use strict';

const { app, BrowserWindow } = require('electron');
const path = require('node:path');

function createWindow({ show = true, preload } = {}) {
  const win = new BrowserWindow({
    show, width: 1060, height: 718, minWidth: 760, minHeight: 490,
    title: '折页 · Markdown', backgroundColor: '#faf9f5',
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(__dirname, 'index.html')).catch(error => {
    console.error(error);
    app.exit(1);
  });
  return win;
}

// Electron owns the bootstrap module. Start only when this directory is the application root.
if (path.relative(__dirname, app.getAppPath()) === '') {
  app.whenReady().then(() => createWindow());
  app.on('window-all-closed', () => app.quit());
}
module.exports = { createWindow };
