'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('notes', {
  send: data => ipcRenderer.send('notes:reply', data),
  listen: handler => ipcRenderer.on('notes:request', (_, data) => handler(data)),
});
