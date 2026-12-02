const {app, BrowserWindow, ipcMain,ipcRenderer, webContents, dialog, autoUpdater, Menu, clipboard} = require('electron');
const {eventsFor, textToEvents, inputSig, acceleratorSig} = require('./broadcast-keys');
const {updateElectronApp, UpdateSourceType} = require('update-electron-app');
const { sendEvent } = require('./analytics');

const path = require('path');

// Dev (npm start) must never share userData with the installed app:
// electron-store config.json and the persist:guacamole session live there.
// Must run before electron-store is imported and before app 'ready'.
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'guacamole-client-dev'));
}

const https = require('https');
const axios = require('axios');

const { v4: uuidv4 } = require('uuid');

const nativeimage = require('electron').nativeImage;
const iconf = nativeimage.createFromPath(path.join(__dirname, 'ext/img/guacamole_client_icon_512x512.png'));
const agent = new https.Agent({rejectUnauthorized: false});

const os_info = require('os');

let webviews = [];
let mainWindow;
let tray;


updateElectronApp({
  updateSource: {
    type: UpdateSourceType.ElectronPublicUpdateService,
    repo: 'emin100/guacamole-client'
  },
  updateInterval: '30 minute',
  logger: require('electron-log'),
  notifyUser: true,
  onNotifyUser: function (e) {
    console.log(e);
  }
});

autoUpdater.on('update-downloaded', (event, releaseNotes, releaseName) => {
  const dialogOpts = {
    type: 'info',
    buttons: ['Restart', 'Later'],
    title: 'Application Update',
    icon: iconf,
    defaultId: 1,
    message: process.platform === 'win32' ? releaseNotes : releaseName,
    detail:
      'A new version has been downloaded. Restart the application to apply the updates.'
  }

  dialog.showMessageBox(dialogOpts).then((returnValue) => {
    if (returnValue.response === 0) autoUpdater.quitAndInstall()
  });
});

autoUpdater.on('error', (message) => {
  const dialogOpts = {
    type: 'info',
    title: 'Application Update',
    icon: iconf,
    message: 'Please install the new version.',
    defaultId: 2,
    detail:
      'To install a newer version of client, please execute the command in command line. \n\n\n curl -s https://raw.githubusercontent.com/emin100/guacamole-client/refs/heads/main/tools/install.sh | sudo bash'
  }

  dialog.showMessageBox(dialogOpts).then((returnValue) => {
    if (returnValue.response === 0) console.log("Download window closed")
  });
})

if (process.platform === 'darwin' && app.dock) {
  app.dock.setIcon(iconf);
}

let store;
const storeReady = (async () => {
  const {default: Store} = await import('electron-store');
  store = new Store();
  return store;
})();

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      enableRemoteModule: true
    }
  });

  mainWindow.loadFile('index.html');

}

// Application shortcuts are native menu accelerators: when a <webview> has
// focus the host document never sees key events, but menu accelerators still
// fire. Each item just forwards a command to the renderer.
function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const send = (cmd, arg) => () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app-command', cmd, arg);
    }
  };

  const navMod = 'CmdOrCtrl+Alt+';
  const resizeMod = isMac ? 'Cmd+Ctrl+' : 'Ctrl+Alt+Shift+';
  const arrows = [['Left', 'left'], ['Up', 'up'], ['Right', 'right'], ['Down', 'down']];
  const presets = [['1', '1x2', 1, 2], ['2', '2x1', 2, 1], ['3', '2x2', 2, 2],
    ['4', '2x3', 2, 3], ['5', '3x3', 3, 3], ['6', '3x4', 3, 4]];

  const paneMenu = {
    label: 'Pane',
    submenu: [
      {label: 'Split Vertically', accelerator: 'CmdOrCtrl+D', click: send('split', 'row')},
      {label: 'Split Horizontally', accelerator: 'CmdOrCtrl+Shift+D', click: send('split', 'col')},
      {label: 'Close Pane', accelerator: 'CmdOrCtrl+W', click: send('close-pane')},
      {label: 'Toggle Full Screen Pane', accelerator: 'CmdOrCtrl+Shift+Enter', click: send('toggle-zoom')},
      // Not Ctrl+Shift+I off macOS: that is Toggle Developer Tools there.
      {label: 'Toggle Broadcast', accelerator: isMac ? 'Cmd+Shift+I' : 'Ctrl+Alt+B', click: send('toggle-broadcast')},
      {type: 'separator'},
      {
        label: 'Select Pane',
        submenu: arrows.map(([key, dir]) => ({
          label: dir[0].toUpperCase() + dir.slice(1),
          accelerator: navMod + key,
          click: send('navigate', dir),
        })),
      },
      {
        label: 'Resize Pane',
        submenu: arrows.map(([key, dir]) => ({
          label: dir[0].toUpperCase() + dir.slice(1),
          accelerator: resizeMod + key,
          click: send('resize', dir),
        })),
      },
      {type: 'separator'},
      {
        label: 'Layout',
        submenu: presets.map(([n, label, rows, cols]) => ({
          label,
          accelerator: navMod + n,
          click: send('preset', {rows, cols}),
        })),
      },
    ],
  };

  // Reload drops every open session, so it has no accelerator and asks first.
  const confirmReload = (ignoreCache) => async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const {response} = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Reload',
      message: 'Tüm oturumlar kapanacak, emin misin?',
      buttons: ['İptal', 'Yenile'],
      defaultId: 0,
      cancelId: 0,
      icon: iconf,
    });
    if (response !== 1 || mainWindow.isDestroyed()) return;
    if (ignoreCache) mainWindow.webContents.reloadIgnoringCache();
    else mainWindow.webContents.reload();
  };

  const viewMenu = {
    label: 'View',
    submenu: [
      {label: 'Reload', click: confirmReload(false)},
      {label: 'Force Reload', click: confirmReload(true)},
      {role: 'toggleDevTools'},
      {type: 'separator'},
      {role: 'resetZoom'},
      {role: 'zoomIn'},
      {role: 'zoomOut'},
      {type: 'separator'},
      {role: 'togglefullscreen'},
    ],
  };

  const template = [
    ...(isMac ? [{role: 'appMenu'}] : [{label: 'File', submenu: [{role: 'quit'}]}]),
    {role: 'editMenu'},
    paneMenu,
    viewMenu,
    {
      label: 'Window',
      submenu: [
        {role: 'minimize'},
        ...(isMac ? [{role: 'zoom'}, {type: 'separator'}, {role: 'front'}] : []),
      ],
    },
    ...(isMac ? [] : [{label: 'Help', submenu: [{role: 'about'}]}]),
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  // Remember every accelerator so broadcast never replays app shortcuts.
  appShortcuts.clear();
  const collect = (items) => items.forEach((item) => {
    if (item.accelerator) appShortcuts.add(acceleratorSig(String(item.accelerator), isMac));
    if (item.submenu) collect(item.submenu.items);
  });
  collect(menu.items);
}

// ---------- broadcast: replay keystrokes of a selected pane into the others ----------
// The renderer owns the selection and sends it as webContents ids
// ('broadcast-state'). Keys are caught in the main process with the source
// webview's `before-input-event`, so they work no matter where focus is, and
// replayed with sendInputEvent (no script injection).

const appShortcuts = new Set();
const broadcast = {enabled: false, ids: new Set()};
const INJECT_TTL = 300; // ms
let injected = []; // markers of events we sent ourselves (loop guard)
const PASTE_MAX = 20000;

ipcMain.on('broadcast-state', (event, state) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  broadcast.enabled = !!(state && state.enabled);
  broadcast.ids = new Set(Array.isArray(state && state.ids) ? state.ids.filter(Number.isInteger) : []);
});

function broadcastTargets(excludeId) {
  const out = [];
  for (const id of broadcast.ids) {
    if (id === excludeId) continue;
    const target = webContents.fromId(id);
    if (target && !target.isDestroyed() && target.getType() === 'webview') out.push(target);
  }
  return out;
}

function inject(target, ev) {
  if (ev.type === 'keyDown' || ev.type === 'keyUp') {
    injected.push({sig: `${target.id}|${ev.type}|${ev.keyCode}`, t: Date.now()});
  }
  target.sendInputEvent(ev);
}

// True if this input is one of our own injected events coming back.
function isInjectedEcho(wc, input) {
  const now = Date.now();
  injected = injected.filter((m) => now - m.t < INJECT_TTL);
  const first = eventsFor(input)[0];
  if (!first) return false;
  const sig = `${wc.id}|${first.type}|${first.keyCode}`;
  const i = injected.findIndex((m) => m.sig === sig);
  if (i < 0) return false;
  injected.splice(i, 1);
  return true;
}

function isPasteShortcut(input) {
  if (String(input.key).toLowerCase() !== 'v' || input.alt) return false;
  return process.platform === 'darwin' ? (input.meta && !input.control) : (input.control && !input.meta);
}

// Experimental: type the clipboard text into every selected pane.
async function pasteToSelected(sourceId) {
  const text = clipboard.readText().slice(0, PASTE_MAX);
  if (!text) return;
  const events = textToEvents(text);
  const targets = [webContents.fromId(sourceId), ...broadcastTargets(sourceId)]
    .filter((t) => t && !t.isDestroyed());
  for (let i = 0; i < events.length; i++) {
    for (const t of targets) if (!t.isDestroyed()) inject(t, events[i]);
    if (i % 100 === 99) await new Promise((resolve) => setImmediate(resolve));
  }
}

app.on('web-contents-created', (_, wc) => {
  if (wc.getType() !== 'webview') return;
  wc.on('before-input-event', (event, input) => {
    if (!broadcast.enabled || !broadcast.ids.has(wc.id)) return;
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
    if (isInjectedEcho(wc, input)) return;

    if (isPasteShortcut(input)) {
      event.preventDefault();
      if (input.type === 'keyDown') pasteToSelected(wc.id);
      return;
    }
    if (process.platform === 'darwin' && input.meta) return; // Cmd+... are app/OS shortcuts
    if (appShortcuts.has(inputSig(input))) return;

    const events = eventsFor(input);
    if (!events.length) return;
    // The source webview handles the key itself (no preventDefault).
    for (const target of broadcastTargets(wc.id)) {
      for (const ev of events) inject(target, ev);
    }
  });
});


app.whenReady().then(() => {

  app.setAboutPanelOptions({
    applicationName: app.name,
    applicationVersion: app.getVersion(),
    copyright: "© 2025 MEK",
    credits: "Developed by Mehmet Emin Karakaş",
    iconPath: 'ext/img/guacamole_client_icon_512x512.png'
  });


  buildAppMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('guacamole-login', async (_, credentials) => {
  try {
    const response = await axios.post(
      `${credentials.url}/api/tokens`,
      `username=${credentials.username}&password=${credentials.password}`,
      {
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        timeout: 10000,
        httpsAgent: agent,
      }
    );
    return response.data.authToken;
  } catch (error) {
    throw new Error(error.response?.data?.message || 'Authentication failed');
  }
});

ipcMain.handle('get-connection-groups', async (_, tokens) => {
  try {
    const response = await axios.get(
      `${tokens.url}/api/session/data/${tokens.type}/connectionGroups/ROOT/tree`,
      {
        headers: {'Guacamole-Token': tokens.token},
        timeout: 10000,
        httpsAgent: agent,
      }
    );
    return Object.values(response.data);
  } catch (error) {
    throw new Error(error.response?.data?.message || 'Failed to fetch connections');
  }
});

ipcMain.handle('store-get', async (event, key) => {
  await storeReady;
  return store.get(key);
});

ipcMain.handle('store-set', async (event, key, value) => {
  await storeReady;
  store.set(key, value);
});

ipcMain.handle('popup', async (event, data) => {

  dialog.showMessageBox({
    type: data.type,
    title: data.title,
    message: data.message,
    buttons: ['OK']
  });
});

ipcMain.handle('store-delete', async (event, key) => {
  await storeReady;
  store.delete(key);
});

ipcMain.handle('send-a-event', async (event, key) => {
  await storeReady;
  let user_id = store.get('client_id');
  let user = store.get('username');
  if (!user_id) {
      user_id = uuidv4();
      await store.set('client_id', user_id);
  }

  sendEvent('app_start', {
      app_version: app.getVersion(),
      os: process.platform,
      client: user_id,
      user: user,
      hostname: os_info.hostname(),
      platform: os_info.platform(),
      release: os_info.release(),
      arch: os_info.arch(),
  });
});