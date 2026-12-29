'use strict';

// build-hosts.cjs embeds the renderer and isolated preload as a single signed file.
const { version, resources } = module.notes;
const { app, BrowserWindow, ipcMain, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const root = fs.realpathSync(process.env.QS_NOTES_DIR);
const profile = path.join(root, 'profile');
fs.mkdirSync(profile);
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.setAppUserModelId('app.quietshift.lab');
app.commandLine.appendSwitch('disable-background-networking');

const emit = data => process.stdout.write(JSON.stringify(data) + '\n');
process.stdout.on('error', () => app.exit(1));
// Electron's Windows bootstrap can substitute an empty process.stdin even
// though the inherited file descriptor is connected to the supervisor.
const commands = process.platform === 'win32'
  ? fs.createReadStream('', { fd: 0, autoClose: false }) : process.stdin;
commands.on('error', () => app.exit(1));

app.whenReady().then(async () => {
  for (const [name, content] of Object.entries(resources)) {
    fs.writeFileSync(path.join(root, name), content, { flag: 'wx', mode: 0o600 });
  }
  session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const win = new BrowserWindow({
    show: false, width: 860, height: 648, useContentSize: true,
    minWidth: 630, minHeight: 480, title: 'QuietShift · 随手笺',
    backgroundColor: '#f2f5ef',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(root, 'preload.cjs'), backgroundThrottling: false,
    },
  });
  win.removeMenu();
  win.center();
  win.setBounds(win.getBounds());
  win.on('close', e => { e.preventDefault(); emit({ event: 'quit' }); });
  const web = win.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-navigate', e => e.preventDefault());
  web.on('render-process-gone', () => app.exit(2));
  ipcMain.on('notes:reply', (e, data) => {
    if (e.senderFrame === web.mainFrame) emit(data);
  });
  await win.loadFile(path.join(root, 'index.html'));
  const input = createInterface({ input: commands });
  input.on('close', () => app.exit(0));
  input.on('line', line => {
    const msg = JSON.parse(line);
    try {
      if (msg.method === 'restore' && msg.params?.bounds) {
        const { x, y, width, height } = msg.params.bounds;
        const target = { x, y, width, height };
        win.setBounds(target);
        // On fractional Windows scales the outer rect may be rounded out
        // by one DIP. Measure and compensate instead of drifting per restart.
        const actual = win.getBounds();
        if (actual.width !== width || actual.height !== height) {
          win.setBounds({ x, y, width: width * 2 - actual.width, height: height * 2 - actual.height });
        }
      }
      if (msg.method === 'show') {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        web.focus();
      }
      if (msg.method === 'hide') {
        // Windows gives a restored BrowserWindow its normal activation
        // lifecycle. Hiding alone leaves Chromium with stale focus on rollback.
        if (process.platform === 'win32') win.minimize();
        win.hide();
      }
      const { x, y, width, height } = win.getBounds();
      const native = {
        version, platform: 'Electron', pid: process.pid, lab: Boolean(process.env.QS_NOTES_TEST),
        visible: win.isVisible(), focused: win.isFocused(), minimized: win.isMinimized(),
        maximized: win.isMaximized() || win.isFullScreen(), bounds: { x, y, width, height },
      };
      web.send('notes:request', { ...msg, native });
    } catch (error) { emit({ id: msg.id, error: error.message }); }
  });
}).catch(error => { console.error(error); app.exit(1); });
