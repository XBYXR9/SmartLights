/*
 * SmartLights - Electron main process.
 * Owns the project store, the windows (control + projector output),
 * file saving/loading and the phone remote server.
 */
'use strict';

const { app, BrowserWindow, ipcMain, dialog, screen, session, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { createStore, demoProject, normalizeProject, nextSceneId } = require('./shared/store');
const { createRemoteServer, makePin, validPin } = require('./server');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const userDir = () => app.getPath('userData');

// "Software graphics" mode: draws with the CPU when the graphics card/driver can't run WebGL.
let bootSettings = {};
try { bootSettings = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8')); } catch (e) { bootSettings = {}; }
if (bootSettings.softwareGL) {
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
}
function setSoftwareGL(on) {
  settings.softwareGL = !!on;
  saveSettings();
  app.relaunch();
  app.exit(0);
}
const AUTOSAVE = () => path.join(userDir(), 'autosave.smartlights.json');
const SETTINGS = () => path.join(userDir(), 'settings.json');

let control = null;
let output = null;
let store = null;
let remote = null;
let settings = {};
let projectPath = null;
let dirty = false;
let gpuRetryAsked = false;

// ---------------- settings ----------------
function loadJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
function saveSettings() {
  try { fs.writeFileSync(SETTINGS(), JSON.stringify(settings, null, 2)); } catch (e) { /* ignore */ }
}
function loadSettings() {
  settings = Object.assign({
    remoteEnabled: false,
    remotePort: 8737,
    remotePin: makePin(),
    outputDisplayId: null,
    lastProjectPath: null,
    softwareGL: false,
  }, loadJSON(SETTINGS()) || {});
  // older versions used a short 4-digit PIN: replace it with a long one
  if (!validPin(settings.remotePin)) settings.remotePin = makePin();
  saveSettings();
}

// ---------------- store ----------------
let autosaveTimer = null;
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    try { fs.writeFileSync(AUTOSAVE(), JSON.stringify(store.state)); } catch (e) { console.error('autosave failed', e); }
  }, 800);
}

function broadcast(channel, ...args) {
  for (const w of [control, output]) if (w && !w.isDestroyed()) w.webContents.send(channel, ...args);
}

function initStore() {
  const saved = loadJSON(AUTOSAVE());
  store = createStore(saved ? normalizeProject(saved) : demoProject());
  // view-only flags never start switched on
  store.dispatch({ type: 'global:update', changes: { blackout: false, testPattern: false, editOnOutput: false } });
  store.clearHistory();
  projectPath = settings.lastProjectPath && fs.existsSync(settings.lastProjectPath) ? settings.lastProjectPath : null;
  store.subscribe((state, meta) => {
    broadcast('state', state, { canUndo: store.canUndo, canRedo: store.canRedo, action: meta && meta.action && meta.action.type });
    if (remote) remote.pushState(state);
    if (!(meta && meta.action && meta.action.type === 'global:update')) dirty = true;
    scheduleAutosave();
    updateTitle();
  });
}

function updateTitle() {
  if (!control || control.isDestroyed()) return;
  const name = projectPath ? path.basename(projectPath) : store.state.name;
  control.setTitle(`${name}${dirty && projectPath ? ' •' : ''} — SmartLights`);
}

// Autoplay: step through scenes on a timer.
let autoplayLast = Date.now();
setInterval(() => {
  if (!store) return;
  const ap = store.state.global.autoplay;
  if (!ap.enabled || !store.state.scenes.length) { autoplayLast = Date.now(); return; }
  if (Date.now() - autoplayLast >= ap.interval * 1000) {
    autoplayLast = Date.now();
    const id = nextSceneId(store.state);
    if (id) store.dispatch({ type: 'scene:apply', id });
  }
}, 250);

// ---------------- windows ----------------
const webPrefs = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  backgroundThrottling: false,
};

function createControl() {
  control = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0d0f14',
    title: 'SmartLights',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
    webPreferences: webPrefs,
  });
  control.on('page-title-updated', (e) => e.preventDefault());
  control.loadFile(path.join(__dirname, 'control', 'index.html'));
  control.once('ready-to-show', () => { control.show(); updateTitle(); });
  control.on('closed', () => {
    control = null;
    if (output && !output.isDestroyed()) output.destroy();
    app.quit();
  });
  lockNavigation(control);
}

function pickDisplay(displayId) {
  const all = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  if (displayId != null) {
    const d = all.find((x) => String(x.id) === String(displayId));
    if (d) return d;
  }
  // Prefer a display that is not the primary one (usually the projector)
  return all.find((x) => x.id !== primary.id) || primary;
}

function outputStatus() {
  const open = !!(output && !output.isDestroyed());
  return { open, fullscreen: open ? output.isFullScreen() : false, displayId: settings.outputDisplayId };
}
function sendOutputStatus() {
  if (control && !control.isDestroyed()) control.webContents.send('output:status', outputStatus());
}

function reportAspect() {
  if (!output || output.isDestroyed()) return;
  const [w, h] = output.getContentSize();
  if (w > 0 && h > 0) store.dispatch({ type: 'global:update', changes: { outputAspect: w / h } });
}

function openOutput(displayId) {
  if (displayId !== undefined && displayId !== null) { settings.outputDisplayId = displayId; saveSettings(); }
  const display = pickDisplay(settings.outputDisplayId);
  const primary = screen.getPrimaryDisplay();
  const onProjector = display.id !== primary.id;
  if (output && !output.isDestroyed()) {
    output.setFullScreen(false);
    output.setBounds(display.bounds);
    if (onProjector) setTimeout(() => output && output.setFullScreen(true), 150);
    output.show();
    sendOutputStatus();
    return;
  }
  const b = display.bounds;
  output = new BrowserWindow({
    x: onProjector ? b.x : b.x + 80,
    y: onProjector ? b.y : b.y + 80,
    width: onProjector ? b.width : Math.round(b.width * 0.5),
    height: onProjector ? b.height : Math.round(b.height * 0.5),
    backgroundColor: '#000000',
    frame: !onProjector,
    autoHideMenuBar: true,
    title: 'SmartLights Output',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: webPrefs,
  });
  output.setMenuBarVisibility(false);
  output.loadFile(path.join(__dirname, 'output', 'index.html'));
  output.once('ready-to-show', () => {
    if (onProjector) output.setFullScreen(true);
  });
  output.webContents.on('did-finish-load', () => { reportAspect(); sendOutputStatus(); });
  output.on('resize', reportAspect);
  output.on('enter-full-screen', () => { reportAspect(); sendOutputStatus(); });
  output.on('leave-full-screen', () => { reportAspect(); sendOutputStatus(); });
  output.on('closed', () => { output = null; sendOutputStatus(); });
  lockNavigation(output);
  sendOutputStatus();
}

function lockNavigation(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

// ---------------- project files ----------------
const FILTERS = [{ name: 'SmartLights show', extensions: ['json'] }];

async function saveProject(saveAs) {
  let file = projectPath;
  if (!file || saveAs) {
    const r = await dialog.showSaveDialog(control, {
      title: 'Save show',
      defaultPath: (store.state.name || 'My show').replace(/[\\/:*?"<>|]+/g, '') + '.smartlights.json',
      filters: FILTERS,
    });
    if (r.canceled || !r.filePath) return { ok: false };
    file = r.filePath;
  }
  fs.writeFileSync(file, JSON.stringify(store.state, null, 2));
  projectPath = file;
  settings.lastProjectPath = file;
  saveSettings();
  dirty = false;
  updateTitle();
  return { ok: true, path: file };
}

async function openProject(file) {
  if (!file) {
    const r = await dialog.showOpenDialog(control, { title: 'Open show', filters: FILTERS, properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    file = r.filePaths[0];
  }
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    store.dispatch({ type: 'project:replace', project: data });
    store.clearHistory();
    projectPath = file;
    settings.lastProjectPath = file;
    saveSettings();
    dirty = false;
    updateTitle();
    return { ok: true, path: file };
  } catch (e) {
    dialog.showErrorBox('Could not open show', 'That file is not a SmartLights show.\n\n' + e.message);
    return { ok: false, error: e.message };
  }
}

function newProject(demo) {
  store.dispatch({ type: 'project:new', demo: !!demo });
  store.clearHistory();
  projectPath = null;
  settings.lastProjectPath = null;
  saveSettings();
  dirty = false;
  updateTitle();
}

// ---------------- remote ----------------
async function remoteInfo() {
  const info = remote ? await remote.info() : { running: false };
  return Object.assign({ supported: true, enabled: settings.remoteEnabled, port: settings.remotePort, pin: settings.remotePin }, info);
}
async function setRemote(opts = {}) {
  if (opts.port) settings.remotePort = Math.max(1024, Math.min(65535, opts.port | 0));
  if (opts.newPin) settings.remotePin = makePin();
  if (opts.enabled !== undefined) settings.remoteEnabled = !!opts.enabled;
  saveSettings();
  if (remote) { await remote.stop(); remote = null; }
  if (settings.remoteEnabled) {
    remote = createRemoteServer({
      root: __dirname,
      store,
      pin: settings.remotePin,
      onClients: () => notifyRemote(),
    });
    try {
      await remote.start(settings.remotePort);
    } catch (e) {
      remote = null;
      settings.remoteEnabled = false;
      saveSettings();
      const info = await remoteInfo();
      info.error = `Could not start the phone remote on port ${settings.remotePort} (${e.code || e.message}). Try another port.`;
      return info;
    }
  }
  const info = await remoteInfo();
  notifyRemote(info);
  return info;
}
async function notifyRemote(info) {
  if (control && !control.isDestroyed()) control.webContents.send('remote:changed', info || await remoteInfo());
}

// ---------------- IPC ----------------
function initIPC() {
  ipcMain.on('dispatch', (e, action) => store.dispatch(action));
  ipcMain.handle('state:get', () => store.state);
  ipcMain.handle('state:meta', () => ({ canUndo: store.canUndo, canRedo: store.canRedo }));
  ipcMain.on('audio', (e, data) => {
    if (output && !output.isDestroyed() && e.sender !== output.webContents) output.webContents.send('audio', data);
  });
  ipcMain.handle('output:open', (e, displayId) => openOutput(displayId));
  ipcMain.handle('output:close', () => { if (output && !output.isDestroyed()) output.close(); });
  ipcMain.handle('output:fullscreen', () => {
    if (output && !output.isDestroyed()) output.setFullScreen(!output.isFullScreen());
  });
  ipcMain.handle('output:status', () => outputStatus());
  ipcMain.handle('displays', () => {
    const primary = screen.getPrimaryDisplay();
    return screen.getAllDisplays().map((d, i) => ({
      id: d.id,
      label: `${d.label || 'Display ' + (i + 1)} — ${d.size.width}×${d.size.height}${d.id === primary.id ? ' (main screen)' : ''}`,
      primary: d.id === primary.id,
    }));
  });
  ipcMain.handle('media:pick', async () => {
    const r = await dialog.showOpenDialog(control, {
      title: 'Choose an image or video',
      properties: ['openFile'],
      filters: [{ name: 'Images and videos', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'mp4', 'webm', 'mov', 'm4v', 'ogv'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const kind = /\.(mp4|webm|mov|m4v|ogv)$/i.test(file) ? 'video' : 'image';
    return { url: pathToFileURL(file).href, kind, name: path.basename(file) };
  });
  ipcMain.handle('project:save', (e, saveAs) => saveProject(saveAs));
  ipcMain.handle('project:open', () => openProject());
  ipcMain.handle('project:new', (e, demo) => newProject(demo));
  ipcMain.handle('project:current', () => ({ path: projectPath }));
  ipcMain.handle('remote:get', () => remoteInfo());
  ipcMain.handle('remote:set', (e, opts) => setRemote(opts));
  // A window could not start WebGL: retry once in software graphics mode.
  ipcMain.on('gpu-failed', () => {
    if (settings.softwareGL || gpuRetryAsked) return;
    gpuRetryAsked = true;
    const r = dialog.showMessageBoxSync(control, {
      type: 'warning',
      buttons: ['Restart in software mode', 'Not now'],
      defaultId: 0,
      title: 'Graphics problem',
      message: 'Your graphics card could not start the 3D graphics (WebGL).',
      detail: 'SmartLights can restart using "software graphics". It works on every computer but is slower. You can switch back any time in the Help menu.',
    });
    if (r === 0) setSoftwareGL(true);
  });
  ipcMain.handle('open-external', (e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
}

// ---------------- menu ----------------
function sendCommand(cmd) { if (control && !control.isDestroyed()) control.webContents.send('command', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Empty Show', accelerator: 'CmdOrCtrl+N', click: () => newProject(false) },
        { label: 'New Demo Show', click: () => newProject(true) },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => openProject() },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => saveProject(false) },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => saveProject(true) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => sendCommand('undo') },
        { label: 'Redo', accelerator: process.platform === 'win32' ? 'Ctrl+Y' : 'Shift+CmdOrCtrl+Z', click: () => sendCommand('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      ],
    },
    {
      label: 'Show',
      submenu: [
        { label: 'Open Projector Output', accelerator: 'CmdOrCtrl+P', click: () => openOutput() },
        { label: 'Toggle Output Fullscreen', accelerator: 'F11', click: () => { if (output && !output.isDestroyed()) output.setFullScreen(!output.isFullScreen()); } },
        { label: 'Blackout', accelerator: 'CmdOrCtrl+B', click: () => store.dispatch({ type: 'global:update', changes: { blackout: !store.state.global.blackout } }) },
        { label: 'Test Pattern', accelerator: 'CmdOrCtrl+T', click: () => store.dispatch({ type: 'global:update', changes: { testPattern: !store.state.global.testPattern } }) },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'How to use SmartLights', click: () => sendCommand('help') },
        { label: 'Use software graphics (if the picture is black)', type: 'checkbox', checked: !!settings.softwareGL, click: (item) => setSoftwareGL(item.checked) },
        { label: 'SmartLights on GitHub', click: () => shell.openExternal('https://github.com/xbyxr9/smartlights') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------- app lifecycle ----------------
app.on('second-instance', () => {
  if (control) { if (control.isMinimized()) control.restore(); control.focus(); }
});

app.whenReady().then(async () => {
  loadSettings();
  initStore();
  initIPC();
  buildMenu();
  // allow the microphone (for music-reactive effects), nothing else
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' || permission === 'fullscreen'));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' || permission === 'fullscreen');
  createControl();
  if (settings.remoteEnabled) setRemote({});
  screen.on('display-added', sendOutputStatus);
  screen.on('display-removed', sendOutputStatus);
});

app.on('before-quit', () => {
  try { fs.writeFileSync(AUTOSAVE(), JSON.stringify(store.state)); } catch (e) { /* ignore */ }
  if (remote) remote.stop();
});

app.on('window-all-closed', () => app.quit());
