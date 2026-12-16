'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, nativeTheme, screen, powerMonitor, safeStorage, dialog, shell, clipboard,
} = require('electron');

const { createVault, readBackup, checkMaster } = require('../core/vault.cjs');
const { listView } = require('../core/entries.cjs');
const { health, tier } = require('../core/strength.cjs');
const { createSession } = require('../core/session.cjs');
const { createService } = require('../core/service.cjs');
const { createPipeServer, pipeAddress, writeBridgeConfig } = require('../core/pipe-server.cjs');
const { createAgents, cmdQuote } = require('../core/agents.cjs');
const { readFile, readCsv, toCsv, toEnv, MAX_BYTES } = require('../core/importers.cjs');
const { generatePassword } = require('../core/generate.cjs');
const { randomToken } = require('../core/crypto.cjs');
const { createSettings } = require('./settings.cjs');
const { createAskQueue } = require('./ask-queue.cjs');
const { createTyper, createClipboard, installBridge, findBrowser, openBrowserPage, watchDownloads } = require('./helpers.cjs');

const VERSION = require('../package.json').version;
const WIN = process.platform === 'win32';
const argv = process.argv.slice(1);
const smokeArg = argv.find(arg => arg.startsWith('--smoke-test'));
const SMOKE = smokeArg ? (smokeArg.includes('=') ? smokeArg.split('=')[1] : argv[argv.indexOf(smokeArg) + 1]) : null;
const HIDDEN = argv.includes('--hidden');
const DEV_URL = process.env.DAYKEY_DEV_URL || null;
const PANEL_WIDTH = 380;
// The colour behind the page before it paints, close to the wall of the glass look.
const BACKGROUND = { light: '#dfe4fb', dark: '#1d2140' };
const background = () => (nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light);

if (SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'daykey-smoke-')));
  // Screenshots of hidden or virtual displays fail with the GPU on.
  app.disableHardwareAcceleration();
}
if (!SMOKE && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const userData = app.getPath('userData');
const settings = createSettings(path.join(userData, 'settings.json'));

// 浅色 / 深色: the pages read the colour scheme from the system, so the choice in Settings is set here.
function applyAppearance() {
  nativeTheme.themeSource = settings.get().appearance;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setBackgroundColor(background());
  }
}
applyAppearance();
nativeTheme.on('updated', () => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setBackgroundColor(background());
  }
});

// 外层 DPAPI: on Windows the vault file is sealed to this Windows account as well as encrypted with the master
// password. safeStorage takes text, so the bytes travel as base64.
function outerSeal() {
  if (!WIN || !safeStorage.isEncryptionAvailable()) return null;
  return {
    seal: buffer => safeStorage.encryptString(Buffer.from(buffer).toString('base64')),
    open: buffer => Buffer.from(safeStorage.decryptString(Buffer.from(buffer)), 'base64'),
  };
}

let vault;
let session;
let service;
let ask;
let typer;
let secretClipboard;
let agents;
let bridge = { path: null };
let pipeServer = null;
let mainWindow = null;
let panelWindow = null;
let tray = null;
let quitting = false;
let pendingImport = null;
let guided = null;
let panelAnimation = null;

function bridgeSource() {
  const name = WIN ? 'daykey-bridge.exe' : 'daykey-bridge';
  return app.isPackaged ? path.join(process.resourcesPath, 'bin', name) : path.join(__dirname, '..', 'build', 'bin', name);
}

function bridgeTarget() {
  if (!WIN) return bridgeSource();
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Daykey', 'bin', 'daykey-bridge.exe');
}

function appPath() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

// ---------- state shared with the windows ----------

function state() {
  const current = settings.get();
  return {
    version: VERSION,
    platform: process.platform,
    exists: vault.exists(),
    unlocked: vault.unlocked(),
    locksAt: session.endsAt(),
    count: vault.unlocked() ? vault.entries().length : null,
    canUndo: vault.unlocked() ? vault.canUndo() : false,
    sealed: Boolean(outerSeal()),
    settings: current,
    bridge: { path: bridge.path, error: bridge.error || null },
    guided: guided ? { target: guided.target } : null,
  };
}

function broadcast() {
  for (const window of [mainWindow, panelWindow]) {
    if (window && !window.isDestroyed()) window.webContents.send('state:changed', state());
  }
  updateTray();
}

function afterUnlock() {
  session.setHours(settings.get().lockHours);
  session.start();
  ask.unlocked();
  broadcast();
}

function lockVault() {
  vault.lock();
  session.stop();
  service.clearGrants();
  ask.locked();
  secretClipboard.clearNow();
  pendingImport = null;
  broadcast();
}

// ---------- windows ----------

function load(window, page) {
  if (DEV_URL) window.loadURL(`${DEV_URL}/${page}`);
  else window.loadFile(path.join(__dirname, '..', 'dist', page));
}

function harden(window) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
}

function createMainWindow({ show = true } = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (show) { mainWindow.show(); mainWindow.focus(); }
    return mainWindow;
  }
  mainWindow = new BrowserWindow({
    width: 1120, height: 740, minWidth: 780, minHeight: 560, show: false, frame: false,
    title: 'Daykey', backgroundColor: background(),
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  harden(mainWindow);
  load(mainWindow, 'index.html');
  if (show) mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', event => {
    if (quitting || SMOKE || !tray) return;
    event.preventDefault();
    mainWindow.hide();
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  return mainWindow;
}

function panelBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  return { x: area.x + area.width - PANEL_WIDTH, y: area.y, width: PANEL_WIDTH, height: area.height };
}

function createPanelWindow() {
  if (panelWindow && !panelWindow.isDestroyed()) return panelWindow;
  const bounds = panelBounds();
  panelWindow = new BrowserWindow({
    ...bounds, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, title: 'Daykey',
    backgroundColor: background(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  panelWindow.setAlwaysOnTop(true, 'pop-up-menu');
  harden(panelWindow);
  load(panelWindow, 'panel.html');
  panelWindow.on('closed', () => { panelWindow = null; });
  return panelWindow;
}

// 右侧滑出: the panel slides in from the right edge of the screen.
function slidePanel(open, { focus }) {
  const window = createPanelWindow();
  const target = panelBounds();
  clearInterval(panelAnimation);
  if (!open) {
    if (window.isVisible()) window.hide();
    return;
  }
  // A request that only needs a click must not take the keyboard away from the field the agent wants filled.
  window.setFocusable(focus);
  const wasVisible = window.isVisible();
  if (!wasVisible) window.setBounds({ ...target, x: target.x + PANEL_WIDTH });
  if (focus) { window.show(); window.focus(); } else window.showInactive();
  if (wasVisible) { window.setBounds(target); return; }
  const start = Date.now();
  panelAnimation = setInterval(() => {
    const t = Math.min(1, (Date.now() - start) / 220);
    const eased = 1 - (1 - t) ** 3;
    if (!window.isDestroyed()) window.setBounds({ ...target, x: Math.round(target.x + PANEL_WIDTH * (1 - eased)) });
    if (t >= 1) clearInterval(panelAnimation);
  }, 16);
}

function showPanel(head) {
  const window = createPanelWindow();
  const send = () => window.webContents.send('panel:update', head);
  if (window.webContents.isLoading()) window.webContents.once('did-finish-load', send);
  else send();
  slidePanel(true, { focus: head.type !== 'confirm' });
}

function hidePanel() {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.webContents.send('panel:update', null);
    slidePanel(false, {});
  }
}

// The user's own unlock (at sign-in, or from the tray) uses the same panel as an agent's.
function askUnlock(reason) {
  if (!vault.exists()) { createMainWindow(); return; }
  if (vault.unlocked()) return;
  ask.unlock({ agent: null, agentName: null, reason }).then(opened => { if (opened) broadcast(); });
}

function updateTray() {
  if (!tray) return;
  const zh = settings.get().language !== 'en';
  const t = (cn, en) => (zh ? cn : en);
  const open = vault.unlocked();
  tray.setToolTip(open ? t('Daykey：已解锁', 'Daykey: unlocked') : t('Daykey：已上锁', 'Daykey: locked'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('打开 Daykey', 'Open Daykey'), click: () => createMainWindow() },
    open ? { label: t('立即上锁', 'Lock now'), click: lockVault } : { label: t('解锁…', 'Unlock…'), click: () => askUnlock('tray') },
    { label: settings.get().agentsPaused ? t('恢复 agent 取用', 'Resume agent access') : t('暂停 agent 取用', 'Pause agent access'),
      click: () => { settings.update({ agentsPaused: !settings.get().agentsPaused }); broadcast(); } },
    { type: 'separator' },
    { label: t('退出', 'Quit'), click: () => { quitting = true; app.quit(); } },
  ]));
}

function createTray() {
  const image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  if (image.isEmpty()) return;
  tray = new Tray(image);
  tray.on('click', () => createMainWindow());
  updateTray();
}

// ---------- IPC ----------

function handle(channel, from, fn) {
  ipcMain.handle(channel, async (event, payload) => {
    const sender = event.sender;
    const fromMain = mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents;
    const fromPanel = panelWindow && !panelWindow.isDestroyed() && sender === panelWindow.webContents;
    if ((from === 'main' && !fromMain) || (from === 'panel' && !fromPanel) || (!fromMain && !fromPanel)) {
      return { ok: false, error: { code: 'forbidden', message: 'Not allowed from this window.' } };
    }
    try {
      return { ok: true, value: await fn(payload || {}, event) };
    } catch (error) {
      return { ok: false, error: { code: error.code || 'error', message: error.message || String(error) } };
    }
  });
}

function needOpen() {
  if (!vault.unlocked()) {
    const error = new Error('The vault is locked.');
    error.code = 'locked';
    throw error;
  }
}

function listEntries() {
  needOpen();
  const entries = vault.entries();
  const report = health(entries);
  return entries.map(entry => {
    const item = report.get(entry.id);
    return listView(entry, { health: item, tier: tier(item) });
  });
}

const EDITABLE = ['kind', 'title', 'url', 'username', 'password', 'notes', 'tags', 'provider', 'envName', 'agents'];
function pick(input) {
  return Object.fromEntries(EDITABLE.filter(key => Object.hasOwn(input || {}, key)).map(key => [key, input[key]]));
}

function importRows(rows, source) {
  needOpen();
  const summary = vault.importRows(rows, { source });
  broadcast();
  return summary;
}

function readImport(name, text) {
  const result = readFile(name, text);
  if (result.needsMapping) {
    pendingImport = { name, text };
    return { kind: 'mapping', name: path.basename(name), headers: result.headers };
  }
  pendingImport = null;
  return { kind: 'summary', format: result.format, summary: importRows(result.rows, result.format.id) };
}

async function chooseFile(filters) {
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const result = await dialog.showOpenDialog(owner, { properties: ['openFile'], filters });
  return result.canceled ? null : result.filePaths[0];
}

async function saveFile(defaultPath, filters, data) {
  const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const result = await dialog.showSaveDialog(owner, { defaultPath: path.join(app.getPath('documents'), defaultPath), filters });
  if (result.canceled || !result.filePath) return null;
  fs.writeFileSync(result.filePath, data, { mode: 0o600 });
  return result.filePath;
}

async function requireMaster(master) {
  if (!(await vault.verify(String(master || '')))) {
    const error = new Error('The master password is wrong.');
    error.code = 'wrong-password';
    throw error;
  }
}

function which(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extensions = WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map(ext => ext.toLowerCase()) : [''];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const file = path.join(dir, name + ext);
      try { if (fs.statSync(file).isFile()) return file; } catch { /* next */ }
    }
  }
  return null;
}

function exec(file, args) {
  return new Promise(resolve => {
    const shim = WIN && /\.(cmd|bat)$/i.test(file);
    const child = shim
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${[file, ...args].map(cmdQuote).join(' ')}"`], { windowsVerbatimArguments: true, windowsHide: true })
      : spawn(file, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), 30000);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: error.message }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

function startGuided(target) {
  needOpen();
  if (guided) guided.watcher.stop();
  const downloads = app.getPath('downloads');
  if (target === 'google') {
    // A web address: the default browser goes straight to Google Password Manager's settings, where Export is.
    shell.openExternal('https://passwords.google.com/options?ep=1');
  } else {
    const browser = findBrowser(target);
    if (!browser) {
      const error = new Error(`${target === 'edge' ? 'Edge' : 'Chrome'} was not found on this PC.`);
      error.code = 'no-browser';
      throw error;
    }
    // The browser's own settings page cannot be given on the command line: see openBrowserPage.
    openBrowserPage({ browser, binary: bridge.path, dir: path.join(userData, 'open'), zh: settings.get().language !== 'en' })
      .catch(error => ({ status: 'manual', url: browser.url, reason: error.message }))
      .then(result => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('import:guided-page', { target, status: result.status, url: result.url, how: browser.how });
      });
  }
  const watcher = watchDownloads({
    dir: downloads,
    onFile(file) {
      guided = null;
      let summary = null;
      let error = null;
      try {
        const text = fs.readFileSync(file, 'utf8');
        const result = readCsv(text);
        if (result.needsMapping) throw new Error('The exported file has unexpected columns.');
        summary = importRows(result.rows, target);
      } catch (caught) {
        error = caught.message;
      }
      let deleted = false;
      if (settings.get().deleteGuidedExport && !error) {
        try { fs.unlinkSync(file); deleted = true; } catch { /* in use */ }
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('import:guided-done', { target, summary, error, file, deleted });
        mainWindow.show();
      }
      broadcast();
    },
    onTimeout() { guided = null; broadcast(); },
  });
  guided = { target, watcher };
  broadcast();
  return { watching: downloads };
}

function registerIpc() {
  handle('app:state', 'any', () => state());
  handle('app:quit', 'main', () => { quitting = true; app.quit(); });
  handle('window:minimize', 'main', () => mainWindow.minimize());
  handle('window:close', 'main', () => mainWindow.close());
  handle('window:open-main', 'panel', () => { createMainWindow(); });

  handle('vault:create', 'main', async ({ master }) => {
    checkMaster(master);
    await vault.create(master);
    afterUnlock();
    return state();
  });
  handle('vault:unlock', 'main', async ({ master }) => {
    await vault.unlock(String(master || ''));
    afterUnlock();
    return state();
  });
  handle('vault:lock', 'any', () => { lockVault(); return state(); });
  handle('vault:list', 'main', () => listEntries());
  handle('vault:reveal', 'main', ({ id }) => {
    needOpen();
    const entry = vault.find(id);
    if (!entry) throw Object.assign(new Error('That entry no longer exists.'), { code: 'not-found' });
    return { password: entry.password, history: entry.history };
  });
  handle('vault:add', 'main', ({ entry }) => { needOpen(); const added = vault.add(pick(entry)); broadcast(); return added.id; });
  handle('vault:update', 'main', ({ id, patch }) => { needOpen(); vault.update(id, pick(patch)); broadcast(); return true; });
  handle('vault:remove', 'main', ({ id }) => { needOpen(); vault.remove(id); broadcast(); return true; });
  handle('vault:copy', 'main', ({ id, field }) => {
    needOpen();
    const entry = vault.find(id);
    const value = field === 'username' ? entry?.username : entry?.password;
    if (!value) throw Object.assign(new Error('Nothing to copy.'), { code: 'empty' });
    return secretClipboard.copy(value);
  });
  handle('vault:generate', 'any', options => generatePassword(options));
  // 允许读明文 is the one switch that lets a secret reach a model, so turning it on asks for the master password.
  handle('vault:set-readable', 'main', async ({ id, allow, master }) => {
    needOpen();
    if (allow) await requireMaster(master);
    vault.update(id, { allowPlaintext: Boolean(allow) });
    broadcast();
    return true;
  });
  handle('vault:dedupe', 'main', () => { needOpen(); const joined = vault.removeDuplicates(); broadcast(); return joined; });
  handle('vault:change-master', 'main', async ({ current, next }) => { needOpen(); await vault.changeMaster(String(current || ''), String(next || '')); return true; });

  handle('import:file', 'main', async () => {
    needOpen();
    const file = await chooseFile([
      { name: 'Passwords', extensions: ['csv', 'json', 'env', 'txt', 'dkv'] },
      { name: 'All files', extensions: ['*'] },
    ]);
    if (!file) return null;
    if (fs.statSync(file).size > MAX_BYTES) throw new Error('The file is larger than 20 MB.');
    if (file.toLowerCase().endsWith('.dkv')) {
      pendingImport = { name: file, buffer: fs.readFileSync(file) };
      return { kind: 'backup', name: path.basename(file) };
    }
    return readImport(file, fs.readFileSync(file, 'utf8'));
  });
  handle('import:text', 'main', ({ name, text }) => {
    needOpen();
    if (String(text).length > MAX_BYTES) throw new Error('The file is larger than 20 MB.');
    return readImport(String(name || 'pasted.txt'), String(text || ''));
  });
  handle('import:mapping', 'main', ({ mapping }) => {
    needOpen();
    if (!pendingImport?.text) throw new Error('Choose the file again.');
    const { rows } = readCsv(pendingImport.text, { mapping });
    pendingImport = null;
    return { kind: 'summary', format: { id: 'generic', label: 'CSV' }, summary: importRows(rows, 'csv') };
  });
  handle('import:backup', 'main', async ({ master }) => {
    needOpen();
    if (!pendingImport?.buffer) throw new Error('Choose the backup again.');
    const entries = await readBackup(pendingImport.buffer, String(master || ''), { outer: outerSeal() });
    pendingImport = null;
    const rows = entries.map(entry => ({ ...entry, id: undefined }));
    return { kind: 'summary', format: { id: 'daykey', label: 'Daykey' }, summary: importRows(rows, 'daykey') };
  });
  handle('import:undo', 'main', () => { needOpen(); vault.undoImport(); broadcast(); return true; });
  handle('import:guided', 'main', ({ target }) => startGuided(['chrome', 'edge', 'google'].includes(target) ? target : 'chrome'));
  handle('import:guided-cancel', 'main', () => { guided?.watcher.stop(); guided = null; broadcast(); return true; });

  handle('export:csv', 'main', async ({ master }) => {
    needOpen();
    await requireMaster(master);
    return saveFile('daykey-passwords.csv', [{ name: 'CSV', extensions: ['csv'] }], toCsv(vault.entries()));
  });
  handle('export:env', 'main', async ({ master }) => {
    needOpen();
    await requireMaster(master);
    return saveFile('daykey-api-keys.env', [{ name: '.env', extensions: ['env'] }], toEnv(vault.entries()));
  });
  handle('export:backup', 'main', async () => {
    needOpen();
    const day = new Date().toISOString().slice(0, 10);
    return saveFile(`daykey-backup-${day}.dkv`, [{ name: 'Daykey backup', extensions: ['dkv'] }], vault.backupBytes());
  });

  handle('log:list', 'main', () => { needOpen(); return vault.logs().slice(0, 500); });
  handle('agents:status', 'main', () => agents.status());
  handle('agents:connect', 'main', async ({ id, mode }) => {
    if (!bridge.path) throw new Error(bridge.error || 'The bridge is not installed.');
    return agents.connect(id, mode === 'mcp' ? 'mcp' : 'skill');
  });
  handle('agents:disconnect', 'main', ({ id }) => agents.disconnect(id));
  handle('bridge:info', 'main', () => ({ path: bridge.path, error: bridge.error || null, quoted: bridge.path ? cmdQuote(bridge.path) : null }));
  handle('settings:set', 'any', ({ patch }) => {
    const before = settings.get();
    const next = settings.update(patch || {});
    if (next.lockHours !== before.lockHours) session.setHours(next.lockHours);
    if (next.autostart !== before.autostart) setAutostart();
    if (next.appearance !== before.appearance) applyAppearance();
    broadcast();
    return next;
  });

  handle('panel:state', 'panel', () => ({ request: ask.current(), state: state() }));
  handle('panel:unlock', 'panel', async ({ master }) => {
    await vault.unlock(String(master || ''));
    afterUnlock();
    return true;
  });
  handle('panel:answer', 'panel', ({ id, answer }) => ask.answer(Number(id), ['once', 'grant', 'deny'].includes(answer) ? answer : 'deny'));
  handle('panel:dismiss', 'panel', ({ id }) => {
    const current = ask.current();
    if (!current || current.id !== Number(id)) return false;
    return ask.answer(current.id, current.type === 'unlock' ? false : current.type === 'confirm' ? 'deny' : null);
  });
  handle('panel:propose', 'panel', ({ id, entry }) => {
    needOpen();
    const current = ask.current();
    if (!current || current.id !== Number(id) || current.type !== 'propose') return false;
    const added = vault.add({ ...pick(entry), source: current.agent });
    broadcast();
    return ask.answer(current.id, added);
  });
  handle('panel:generate', 'panel', options => generatePassword(options));
}

function setAutostart() {
  if (!WIN || SMOKE || !app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: settings.get().autostart, path: appPath(), args: ['--hidden'] });
}

// ---------- start ----------

async function startPipe() {
  const token = randomToken();
  const address = pipeAddress({ dir: userData });
  pipeServer = createPipeServer({ address, token, handle: request => service.handle(request) });
  await pipeServer.listen();
  writeBridgeConfig(path.join(userData, 'bridge.json'), { pipe: address, token, appPath: appPath(), version: VERSION });
}

async function boot() {
  vault = createVault({ file: path.join(userData, 'vault.dkv'), outer: outerSeal() });
  session = createSession({ hours: settings.get().lockHours, onExpire: lockVault });
  ask = createAskQueue({ isUnlocked: () => vault.unlocked(), onShow: showPanel, onHide: hidePanel });
  bridge = installBridge({ source: bridgeSource(), target: bridgeTarget() });
  typer = createTyper({ binary: () => bridge.path, excludePids: () => [process.pid] });
  secretClipboard = createClipboard({ clipboard, binary: () => bridge.path });
  service = createService({ vault, session, ask, typer, clipboard: secretClipboard, settings: () => settings.get(), version: VERSION });
  agents = createAgents({
    home: os.homedir(), appData: app.getPath('appData'), localAppData: process.env.LOCALAPPDATA, bridgePath: bridge.path || bridgeTarget(), exec, which,
  });
  // Skills written by an earlier version name the bridge and its commands: keep them current.
  if (bridge.path) { try { agents.refreshSkills(); } catch { /* shown as "changed" on the agents page */ } }
  registerIpc();
  await startPipe();

  // Locks on time even across sleep: checked every half minute and whenever the PC wakes or is unlocked.
  setInterval(() => session.check(), 30 * 1000).unref();
  for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => session.check());
}

app.on('second-instance', (_event, args) => {
  if (args.includes('--hidden')) askUnlock('start');
  else createMainWindow();
});

app.on('before-quit', () => {
  quitting = true;
  ask?.cancelAll();
  secretClipboard?.clearNow();
  pipeServer?.close();
  try { vault?.lock(); } catch { /* quitting */ }
});

app.on('window-all-closed', () => {
  if (!tray || SMOKE) app.quit();
});

app.whenReady().then(async () => {
  await boot();
  if (SMOKE) {
    require('./smoke.cjs').run({ app, SMOKE, vault, ask, bridge, settings, createMainWindow, getMain: () => mainWindow, getPanel: () => panelWindow, afterUnlock, lockVault, outerSeal, userData, broadcast, applyAppearance });
    return;
  }
  createTray();
  setAutostart();
  // 开机解锁: started with Windows (hidden), Daykey only slides in its unlock panel.
  if (HIDDEN && vault.exists()) askUnlock('start');
  else createMainWindow();
});
