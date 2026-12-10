// Desktop shell: runs the local service inside the main process, shows it in a window, and keeps it
// alive in the system tray so the daily check keeps running.
const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, shell, safeStorage, Notification, ipcMain, net: electronNet } = require('electron');
const { pathToFileURL } = require('node:url');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { createDataDirs } = require('./datadir.cjs');

const APP_NAME = '业界动态监测';
const ROOT = path.join(__dirname, '..');
const START_HIDDEN = process.argv.includes('--hidden');
app.setName(APP_NAME);
// ---------------------------------------------------------------- user folder, green (portable) version
// Settings and the key store live in the system user folder (%APPDATA%\业界动态监测 on Windows) for the installed
// version AND every green copy: a new version — unzipped anywhere — reads them first, so nothing is set up twice.
// A file NewsMonitor.portable next to NewsMonitor.exe marks a green copy: its default data directory is <app>\data,
// the log stays beside the exe, and no Start-menu shortcut is created.
const EXE_DIR = process.env.NM_PORTABLE_DIR || path.dirname(app.getPath('exe'));
const canWrite = (d) => { try { fs.mkdirSync(d, { recursive: true }); const t = path.join(d, `.w${process.pid}`); fs.writeFileSync(t, ''); fs.unlinkSync(t); return true; } catch { return false; } };
const PORTABLE_ASKED = process.env.NM_PORTABLE === '1' || (app.isPackaged && fs.existsSync(path.join(EXE_DIR, 'NewsMonitor.portable')));
const PORTABLE = PORTABLE_ASKED && canWrite(EXE_DIR);
const USER_DIR = path.join(app.getPath('appData'), APP_NAME);
app.setPath('userData', USER_DIR);
if (process.platform === 'win32') app.setAppUserModelId('com.newsmonitor.desktop');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null; let tray = null; let server = null; let serverMod = null; let port = 0; let quitting = false;
const userData = () => app.getPath('userData');
// ---------------------------------------------------------------- the global settings file, in the user folder
process.env.NM_SETTINGS_FILE = process.env.NM_SETTINGS_FILE || path.join(USER_DIR, 'NewsMonitor.settings.json');
process.env.NM_SETTINGS_FALLBACK_DIR = userData();
// where the importer looks for earlier versions (sibling folders of this application folder, the installed version)
process.env.NM_APP_DIR = process.env.NM_APP_DIR || (PORTABLE || app.isPackaged ? EXE_DIR : '');
process.env.NM_INSTALLED_USERDATA = USER_DIR;
// optional preset (e.g. the model key of a privately shared package) beside the exe — read by the service only
process.env.NM_PRESET_FILE = process.env.NM_PRESET_FILE || path.join(app.isPackaged || PORTABLE ? EXE_DIR : ROOT, 'NewsMonitor.preset.json');
const SETTINGS_EXISTED = fs.existsSync(process.env.NM_SETTINGS_FILE);
const migratedFrom = migrateOldSettings();
const gs = require('../server/global-settings.cjs');
// what the app should tell the user about the settings on this start (shown once, then acknowledged):
//   new      — no settings in the user folder yet: new settings were created
//   migrated — an older version's settings file was imported by default
//   existing — the shared settings were last used by another version / another green copy: adopted by default
{
  const meta = gs.section('meta');
  const kind = !SETTINGS_EXISTED ? (migratedFrom ? 'migrated' : 'new') : (meta.lastAppVersion !== app.getVersion() || meta.lastAppDir !== EXE_DIR ? 'existing' : 'same');
  process.env.NM_RUN_DIR = EXE_DIR;
  process.env.NM_SETTINGS_STATUS = JSON.stringify({ kind, from: migratedFrom, last: meta.lastAppVersion ? { version: meta.lastAppVersion, dir: meta.lastAppDir, at: meta.lastAck } : null, current: { version: app.getVersion(), dir: EXE_DIR, portable: PORTABLE } });
}
if (!gs.has('desktop')) { // one-time import of v0.2–v0.3 desktop.json
  let old = {}; try { old = JSON.parse(fs.readFileSync(path.join(userData(), 'desktop.json'), 'utf8')); } catch { /* none */ }
  gs.setSection('desktop', old);
}

/** v0.4.0 – v0.4.4 kept the settings file next to the exe (and green copies a profile\ key store there). On the first
 *  start without a settings file in the user folder, the newest old one is copied in: beside this exe (unzipped over
 *  the old version), in sibling version folders (unzipped side by side) or in the installed version's folder. */
function migrateOldSettings() {
  const target = process.env.NM_SETTINGS_FILE;
  if (fs.existsSync(target)) return null;
  const found = [];
  const add = (f) => { try { if (fs.existsSync(f) && path.resolve(f) !== path.resolve(target)) found.push({ f, t: fs.statSync(f).mtimeMs }); } catch { /* ignore */ } };
  add(path.join(app.isPackaged || PORTABLE ? EXE_DIR : ROOT, 'NewsMonitor.settings.json'));
  for (const par of [path.dirname(EXE_DIR), path.dirname(path.dirname(EXE_DIR))]) {
    let list = []; try { list = fs.readdirSync(par, { withFileTypes: true }); } catch { continue; }
    for (const e of list) if (e.isDirectory() && /newsmonitor|业界动态监测/i.test(e.name)) { add(path.join(par, e.name, 'NewsMonitor.settings.json')); add(path.join(par, e.name, 'NewsMonitor', 'NewsMonitor.settings.json')); }
  }
  if (process.env.LOCALAPPDATA) add(path.join(process.env.LOCALAPPDATA, 'Programs', 'NewsMonitor', 'NewsMonitor.settings.json'));
  if (!found.length) return null;
  const src = found.sort((a, b) => b.t - a.t)[0].f; const base = path.dirname(src);
  try {
    const j = JSON.parse(fs.readFileSync(src, 'utf8').replace(/^﻿/, ''));
    // green copies stored their data folder relative to the app folder — make it absolute so the same data opens
    const abs = (p) => (p && !path.isAbsolute(p) ? path.join(base, p) : p);
    if (j.desktop) {
      if (j.desktop.dataDir) j.desktop.dataDir = abs(j.desktop.dataDir);
      else if (fs.existsSync(path.join(base, 'data', 'monitor.db'))) j.desktop.dataDir = path.join(base, 'data');
      j.desktop.dataDirHistory = (j.desktop.dataDirHistory || []).map((h) => ({ ...h, path: abs(h.path) }));
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(j, null, 2));
    // the API key was sealed with that copy's key store: bring it along when this user folder has none yet
    for (const f of ['Local State', 'master.key.enc']) {
      const from = path.join(base, 'profile', f); const to = path.join(USER_DIR, f);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.copyFileSync(from, to);
    }
    process.env.NM_SETTINGS_MIGRATED_FROM = src;
    return src;
  } catch (e) { process.env.NM_SETTINGS_MIGRATE_ERROR = `${src}: ${e.message}`; return null; }
}
// a green copy moved elsewhere: if the remembered data folder is gone but <app>\data has data, use that
const prefs = () => {
  const d = gs.section('desktop');
  const abs = (p) => (p && !path.isAbsolute(p) ? path.join(EXE_DIR, p) : p);       // relative = written by v0.4.2–v0.4.4
  let dataDir = abs(d.dataDir);
  if (PORTABLE && (!dataDir || !fs.existsSync(path.join(dataDir, 'monitor.db'))) && fs.existsSync(path.join(EXE_DIR, 'data', 'monitor.db'))) dataDir = path.join(EXE_DIR, 'data');
  return { ...d, dataDir, dataDirHistory: (d.dataDirHistory || []).map((h) => ({ ...h, path: abs(h.path) })) };
};
const setPref = (k, v) => gs.patchSection('desktop', { [k]: v });
const setPrefSafe = setPref;
const dd = createDataDirs({ prefs, setPref: setPrefSafe, defaultDir: () => (PORTABLE ? path.join(EXE_DIR, 'data') : path.join(USER_DIR, 'data')), log: (level, msg, err) => mainLog(level, msg, err) });
const dataDir = () => dd.current();

// ---------------------------------------------------------------- the one log file, next to the application
// installed: beside NewsMonitor.exe; development: the app folder. The service (same process) writes the same file.
const LOG = process.env.NM_LOG_FILE || (PORTABLE || app.isPackaged ? path.join(EXE_DIR, 'NewsMonitor.log') : path.join(ROOT, 'NewsMonitor.log'));
process.env.NM_LOG_FILE = LOG;
function mainLog(level, message, err) {
  const e = { time: new Date().toISOString(), level, module: 'desktop', message: err ? `${message}：${err.message || err}` : message, ...(err && err.stack ? { stack: err.stack } : {}) };
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, JSON.stringify(e) + '\n'); } catch { try { fs.mkdirSync(dataDir(), { recursive: true }); fs.appendFileSync(path.join(dataDir(), 'NewsMonitor.log'), JSON.stringify(e) + '\n'); } catch { /* nowhere to write */ } }
}

// ---------------------------------------------------------------- master key for model API keys (OS keychain / DPAPI)
function masterKey() {
  if (!safeStorage.isEncryptionAvailable()) return '';
  const f = path.join(userData(), 'master.key.enc');
  try {
    if (fs.existsSync(f)) return safeStorage.decryptString(fs.readFileSync(f));
    const k = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, safeStorage.encryptString(k)); return k;
  } catch { return ''; }
}

// ---------------------------------------------------------------- local service
const freePort = (preferred) => new Promise((resolve) => {
  const s = net.createServer().once('error', () => { const s2 = net.createServer().listen(0, '127.0.0.1', () => { const p = s2.address().port; s2.close(() => resolve(p)); }); })
    .listen(preferred, '127.0.0.1', () => s.close(() => resolve(preferred)));
});

async function startServer() {
  port = await freePort(5320);
  fs.mkdirSync(dataDir(), { recursive: true });
  process.env.NM_DATA_DIR = dataDir();
  process.env.NM_DESKTOP = '1';
  // the model connection runs exactly as in the PPT agent: keys sealed by safeStorage, requests through net.fetch
  // (system proxy + Windows certificate store); the site crawler uses net.fetch as well
  globalThis.__nmDesktop = { box: safeStorage, fetch: (u, o) => electronNet.fetch(u, o), masterKey: masterKey() };
  const mod = await import(pathToFileURL(path.join(ROOT, 'server', 'index.js')).href);
  serverMod = mod;
  server = await mod.startEmbedded(port);
}
const ping = () => new Promise((resolve) => { const r = http.get({ host: '127.0.0.1', port, path: '/api/state', timeout: 1000 }, (res) => { res.resume(); resolve(res.statusCode === 200); }); r.on('error', () => resolve(false)); r.on('timeout', () => { r.destroy(); resolve(false); }); });
const api = (method, p, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { try { const j = JSON.parse(s); res.statusCode < 400 ? resolve(j) : reject(new Error(j.error || s)); } catch { resolve(s); } });
  });
  r.on('error', reject); if (data) r.write(data); r.end();
});

function stopServer() {
  if (!server) return;
  try { server.closeAllConnections?.(); server.close(); } catch { /* already closed */ }
  server = null;
  serverMod?.shutdown?.().catch(() => {});
}

// ---------------------------------------------------------------- desktop notifications for new items (when the window is hidden)
function listenEvents() {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/events' }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk; let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = block.split('\n').find((l) => l.startsWith('data: ')); if (!line) continue;
        let evs; try { evs = JSON.parse(line.slice(6)); } catch { continue; }
        for (const e of evs) if (e.type === 'notification') onNotice(e.data);
      }
    });
    res.on('end', () => { if (!quitting) setTimeout(listenEvents, 3000); });
  });
  req.on('error', () => { if (!quitting) setTimeout(listenEvents, 3000); });
}
function onNotice(n) {
  updateTray();
  const visible = win && win.isVisible() && win.isFocused();
  if (visible || !Notification.isSupported() || !['新动态', '页面更新', '基线建立', '检查'].includes(n.category)) return;
  const note = new Notification({ title: `${APP_NAME} · ${n.category}`, body: n.message, icon: path.join(ROOT, 'build', 'icon.png') });
  note.on('click', () => { showWindow(); if (n.target?.view) win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('nm-open-target', { detail: ${JSON.stringify(n.target)} }))`).catch(() => {}); });
  note.show();
}

// ---------------------------------------------------------------- window
function createWindow() {
  const b = prefs().bounds || { width: 1440, height: 900 };
  win = new BrowserWindow({
    ...b, minWidth: 980, minHeight: 640, show: false, title: APP_NAME, backgroundColor: '#f4f6f9',
    icon: path.join(ROOT, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  if (prefs().maximized) win.maximize();
  Menu.setApplicationMenu(null);
  win.loadURL(`http://127.0.0.1:${port}/`);
  win.once('ready-to-show', () => { if (!START_HIDDEN) win.show(); });
  const origin = `http://127.0.0.1:${port}`;
  // files the UI links to: open with the default app; other links: system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(origin + '/data/')) { const rel = decodeURIComponent(url.slice((origin + '/data/').length)); shell.openPath(path.join(dataDir(), rel)); }
    else if (url.startsWith(origin + '/ws/')) { // task workspace file → open with its default program
      const ref = 'ws:' + url.slice((origin + '/ws/').length).split('/').map(decodeURIComponent).join('/');
      api('GET', `/api/files/resolve?ref=${encodeURIComponent(ref)}`).then((r) => r.path && shell.openPath(r.path)).catch((e) => mainLog('warn', `打开文件失败 ${ref}`, e));
    }
    else if (url.startsWith(origin + '/api/')) win.webContents.downloadURL(url);
    else if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => { if (code !== -3) mainLog('error', `页面加载失败 ${url}：${desc}（${code}）`); });
  win.on('unresponsive', () => mainLog('warn', '窗口无响应'));
  win.webContents.on('before-input-event', (e, input) => { if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools(); if (input.type === 'keyDown' && input.key === 'F5') win.reload(); });
  let boundsTimer = null;
  const saveBounds = () => { clearTimeout(boundsTimer); boundsTimer = setTimeout(() => { if (win.isDestroyed()) return; if (!win.isMaximized() && !win.isMinimized()) setPref('bounds', win.getBounds()); setPref('maximized', win.isMaximized()); }, 500); };
  win.on('resize', saveBounds); win.on('move', saveBounds);
  win.on('close', async (e) => {
    if (quitting) return;
    e.preventDefault();
    let action = prefs().closeAction;
    if (!action) {
      const r = await dialog.showMessageBox(win, {
        type: 'question', title: APP_NAME, message: '关闭窗口时：', detail: '最小化到托盘（右下角图标栏）后，每日定时检查会继续运行。',
        buttons: ['最小化到托盘', '退出应用', '取消'], defaultId: 0, cancelId: 2, checkboxLabel: '记住我的选择（可在托盘菜单中修改）', noLink: true,
      });
      if (r.response === 2) return;
      action = r.response === 0 ? 'tray' : 'quit';
      if (r.checkboxChecked) setPref('closeAction', action);
    }
    if (action === 'tray') { win.hide(); trayHint(); } else quit();
  });
}
function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
let hinted = false;
function trayHint() { if (hinted || !tray || process.platform !== 'win32') return; hinted = true; tray.displayBalloon?.({ title: APP_NAME, content: '应用仍在托盘中运行，每日检查不会中断。单击托盘图标重新打开。', iconType: 'info' }); }

// ---------------------------------------------------------------- tray
function trayImage() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'tray.png'));
  img.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(path.join(__dirname, 'tray@2x.png')) });
  return img;
}
async function updateTray() {
  if (!tray) return;
  let unread = 0; try { unread = (await api('GET', '/api/state')).unread; } catch { /* service restarting */ }
  tray.setToolTip(`${APP_NAME}${unread ? ` · ${unread} 条未读通知` : ''}`);
  const login = app.getLoginItemSettings(loginItem(true)).openAtLogin; const close = prefs().closeAction || 'ask';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: showWindow },
    { label: unread ? `通知（${unread} 条未读）` : '通知', click: () => { showWindow(); win.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('nm-open-target', { detail: { view: 'notifications' } }))").catch(() => {}); } },
    { type: 'separator' },
    { label: '立即检查全部', click: async () => { try { await api('POST', '/api/runs', { type: 'check' }); } catch (e) { dialog.showMessageBox({ type: 'info', title: APP_NAME, message: e.message }); } } },
    { label: '打开数据目录', click: () => shell.openPath(dataDir()) },
    { label: '打开日志文件位置', click: () => shell.showItemInFolder(LOG) },
    { label: '打开设置文件位置', click: () => shell.showItemInFolder(gs.location().file) },
    { type: 'separator' },
    { label: '开机自动启动（在托盘中运行）', type: 'checkbox', checked: login, click: (m) => { app.setLoginItemSettings(loginItem(m.checked)); updateTray(); } },
    { label: '关闭窗口时', submenu: [
      { label: '每次询问', type: 'radio', checked: close === 'ask', click: () => { setPref('closeAction', undefined); updateTray(); } },
      { label: '最小化到托盘', type: 'radio', checked: close === 'tray', click: () => { setPref('closeAction', 'tray'); updateTray(); } },
      { label: '退出应用', type: 'radio', checked: close === 'quit', click: () => { setPref('closeAction', 'quit'); updateTray(); } },
    ] },
    { type: 'separator' },
    { label: '退出', click: quit },
  ]));
}
function createTray() {
  tray = new Tray(trayImage());
  tray.on('click', () => (win.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  updateTray();
  setInterval(updateTray, 60000).unref?.();
}

function quit() { quitting = true; stopServer(); app.quit(); }
/** restart once so the service opens the newly chosen data folder */
// single-file green exe: the login item must start the exe itself (it sets up the green environment), not the unpacked copy
function loginItem(on) { const exe = process.env.NM_SINGLE_EXE; return exe ? { openAtLogin: on, path: exe, args: ['--hidden'] } : { openAtLogin: on, args: ['--hidden'] }; }
function relaunch(why = '重新启动以使用新的数据目录') { mainLog('info', why); quitting = true; stopServer(); app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--hidden') }); app.exit(0); }
dd.registerIpc({ relaunch });

ipcMain.handle('desktop:info', () => ({ portable: PORTABLE, appDir: EXE_DIR, userDir: USER_DIR, migratedFrom, settingsFile: gs.location().file, dataDir: dataDir(), version: app.getVersion(), closeAction: prefs().closeAction || 'ask', openAtLogin: app.getLoginItemSettings(loginItem(true)).openAtLogin }));
ipcMain.handle('desktop:set-close-action', (_e, v) => { setPref('closeAction', v === 'ask' ? undefined : v); updateTray(); });
ipcMain.handle('desktop:set-open-at-login', (_e, v) => { app.setLoginItemSettings(loginItem(!!v)); updateTray(); });
ipcMain.handle('desktop:open-data-dir', () => shell.openPath(dataDir()));
ipcMain.handle('desktop:reveal-log', () => shell.showItemInFolder(LOG));

// ---------------------------------------------------------------- open a task space (double-clicked .nmtask / .nmpack)
const spaceArgs = (argv) => argv.filter((a) => /\.(nmtask|nmpack)$/i.test(a) && fs.existsSync(a));
let pendingOpen = spaceArgs(process.argv.slice(1));
async function openSpaces(files) {
  for (const f of files) {
    try {
      const r = await api('POST', '/api/workspaces/open', { path: f });
      const msg = { same: '已打开任务空间', existed: '这个任务已在列表中', 'existed-elsewhere': '这个任务已在列表中（使用的是另一个位置的任务空间）', imported: '已打开任务空间', linked: '已在原位置关联并打开任务空间', unpacked: '已从任务包导入任务' }[r.how] || '已打开任务空间';
      mainLog('info', `${msg}：${f}`);
      showWindow();
      win?.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('nm-open-target', { detail: ${JSON.stringify({ view: 'topic', topicId: r.topicId })} }))`).catch(() => {});
      new Notification({ title: APP_NAME, body: `${msg}：${path.basename(f)}` }).show();
    } catch (e) { mainLog('error', `打开任务空间失败：${f}`, e); dialog.showErrorBox(APP_NAME, `无法打开任务空间：${f}\n\n${e.message || e}`); }
  }
}
app.on('second-instance', (_e, argv) => { showWindow(); const f = spaceArgs(argv); if (f.length) { if (server) openSpaces(f); else pendingOpen.push(...f); } });
app.on('open-file', (e, f) => { e.preventDefault(); if (server) openSpaces([f]); else pendingOpen.push(f); }); // macOS
/** Windows: let .nmtask / .nmpack files open with this exe (per user, no admin rights) */
ipcMain.handle('desktop:relaunch', () => relaunch('重新启动以使用新的设置'));
ipcMain.handle('desktop:associate-files', async () => {
  if (process.platform !== 'win32') return { ok: false, reason: '只有 Windows 需要关联文件类型' };
  const { execFileSync } = require('node:child_process');
  const exe = process.execPath; const reg = (...a) => execFileSync('reg', ['add', ...a, '/f'], { windowsHide: true });
  try {
    for (const [ext, id, label] of [['.nmtask', 'NewsMonitor.TaskSpace', '业界动态监测 任务空间'], ['.nmpack', 'NewsMonitor.TaskPack', '业界动态监测 任务包']]) {
      reg(`HKCU\\Software\\Classes\\${ext}`, '/ve', '/d', id);
      reg(`HKCU\\Software\\Classes\\${id}`, '/ve', '/d', label);
      reg(`HKCU\\Software\\Classes\\${id}\\DefaultIcon`, '/ve', '/d', `"${exe}",0`);
      reg(`HKCU\\Software\\Classes\\${id}\\shell\\open\\command`, '/ve', '/d', `"${exe}" "%1"`);
    }
    mainLog('info', `已把 .nmtask / .nmpack 文件关联到 ${exe}`);
    return { ok: true, exe };
  } catch (e) { mainLog('error', '关联文件类型失败', e); return { ok: false, reason: e.message }; }
});
app.on('before-quit', () => { quitting = true; stopServer(); });
app.on('window-all-closed', () => { /* stay in tray */ });
process.on('exit', stopServer);

// Windows toasts need the Start-menu shortcut to carry the app's AppUserModelID
function stampShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged || PORTABLE) return; // green version: no traces outside its folder
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${APP_NAME}.lnk`);
  try { shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'update' : 'create', { target: process.execPath, appUserModelId: 'com.newsmonitor.desktop', icon: process.execPath, iconIndex: 0 }); } catch { /* shortcut not writable */ }
}

process.on('uncaughtException', (e) => { console.error('[main] uncaught', e); mainLog('error', '主进程未捕获的异常', e); });
process.on('unhandledRejection', (e) => { console.error('[main] unhandled', e); mainLog('error', '主进程未处理的 Promise 拒绝', e); });
app.on('render-process-gone', (_e, _wc, d) => mainLog('error', `界面进程退出：${d.reason}（代码 ${d.exitCode}）`));
app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') mainLog('error', `${d.type} 进程退出：${d.reason}（代码 ${d.exitCode}）`); });

app.whenReady().then(async () => {
  stampShortcut();
  mainLog('info', `桌面版 v${app.getVersion()} 启动${PORTABLE ? `（绿色版：程序与默认数据在 ${EXE_DIR}，设置在 ${USER_DIR}）` : ''}（日志 ${LOG}）`);
  if (PORTABLE_ASKED && !PORTABLE) mainLog('warn', `绿色版的应用目录不可写（${EXE_DIR}），数据改存到 ${userData()}`);
  if (migratedFrom) mainLog('info', `已把旧版本的设置文件迁移到用户文件夹：${migratedFrom} → ${process.env.NM_SETTINGS_FILE}`);
  if (process.env.NM_SETTINGS_MIGRATE_ERROR) mainLog('error', `迁移旧版本设置失败：${process.env.NM_SETTINGS_MIGRATE_ERROR}`);
  await dd.runPendingMove();
  // UI conventions: ask which data folder to use before anything is opened (when there is a real choice)
  if (!START_HIDDEN && dd.askOnStart() && dd.history().length >= 2) {
    const chosen = await dd.choose(path.join(__dirname, 'chooser-preload.cjs'), path.join(__dirname, 'chooser.html'));
    if (!chosen) { mainLog('info', '未选择数据目录，退出'); app.exit(0); return; }
    setPrefSafe('dataDir', chosen);
  }
  try { await startServer(); dd.markUsed(dataDir()); } catch (e) { mainLog('error', '后台服务启动失败', e); dialog.showErrorBox(APP_NAME, `${String(e.message || e)}\n\n详细信息见日志：${LOG}`); quitting = true; stopServer(); app.exit(1); return; }
  createWindow(); createTray(); listenEvents();
  if (pendingOpen.length) { const f = pendingOpen; pendingOpen = []; win.webContents.once('did-finish-load', () => setTimeout(() => openSpaces(f), 500)); }
}).catch((e) => { mainLog('error', '启动失败', e); dialog.showErrorBox(APP_NAME, `${String(e)}\n\n详细信息见日志：${LOG}`); app.exit(1); });
