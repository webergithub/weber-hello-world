// Desktop shell: runs the local service in a child process (Electron's own Node), shows it in a
// window, and keeps it alive in the system tray so the daily check keeps running.
const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, shell, safeStorage, Notification, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const APP_NAME = '业界动态监测';
const ROOT = path.join(__dirname, '..');
const START_HIDDEN = process.argv.includes('--hidden');
app.setName(APP_NAME);
// fixed location (%APPDATA%\业界动态监测 on Windows); the uninstaller offers to remove exactly this folder
app.setPath('userData', path.join(app.getPath('appData'), APP_NAME));
if (process.platform === 'win32') app.setAppUserModelId('com.newsmonitor.desktop');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null; let tray = null; let server = null; let port = 0; let quitting = false; let serverLog = '';
const userData = () => app.getPath('userData');
const prefsFile = () => path.join(userData(), 'desktop.json');
const prefs = () => { try { return JSON.parse(fs.readFileSync(prefsFile(), 'utf8')); } catch { return {}; } };
const setPref = (k, v) => fs.writeFileSync(prefsFile(), JSON.stringify({ ...prefs(), [k]: v }, null, 2));
const dataDir = () => prefs().dataDir || path.join(userData(), 'data');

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
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_USE_ENV_PROXY: '1', PORT: String(port), NM_DATA_DIR: dataDir(), NM_DESKTOP: '1' };
  const mk = masterKey(); if (mk) env.MC_MASTER_KEY = mk;
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (d) => { serverLog = (serverLog + d).slice(-8000); };
  server.stdout.on('data', keep); server.stderr.on('data', keep);
  server.on('exit', (code) => {
    server = null;
    if (!quitting) {
      dialog.showErrorBox(APP_NAME, `后台服务意外退出（代码 ${code}）。\n\n${serverLog.slice(-1500)}`);
      app.quit();
    }
  });
  for (let i = 0; i < 150; i++) {
    if (await ping()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`后台服务启动超时\n\n${serverLog.slice(-1500)}`);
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
  const pid = server.pid;
  try { if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }); else server.kill('SIGTERM'); } catch { /* already gone */ }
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
    else if (url.startsWith(origin + '/api/')) win.webContents.downloadURL(url);
    else if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('before-input-event', (e, input) => { if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools(); if (input.type === 'keyDown' && input.key === 'F5') win.reload(); });
  const saveBounds = () => { if (!win.isMaximized() && !win.isMinimized()) setPref('bounds', win.getBounds()); setPref('maximized', win.isMaximized()); };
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
  const login = app.getLoginItemSettings().openAtLogin; const close = prefs().closeAction || 'ask';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: showWindow },
    { label: unread ? `通知（${unread} 条未读）` : '通知', click: () => { showWindow(); win.webContents.executeJavaScript("window.dispatchEvent(new CustomEvent('nm-open-target', { detail: { view: 'notifications' } }))").catch(() => {}); } },
    { type: 'separator' },
    { label: '立即检查全部', click: async () => { try { await api('POST', '/api/runs', { type: 'check' }); } catch (e) { dialog.showMessageBox({ type: 'info', title: APP_NAME, message: e.message }); } } },
    { label: '打开数据目录', click: () => shell.openPath(dataDir()) },
    { type: 'separator' },
    { label: '开机自动启动（在托盘中运行）', type: 'checkbox', checked: login, click: (m) => { app.setLoginItemSettings({ openAtLogin: m.checked, args: ['--hidden'] }); updateTray(); } },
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

ipcMain.handle('desktop:info', () => ({ dataDir: dataDir(), version: app.getVersion(), closeAction: prefs().closeAction || 'ask', openAtLogin: app.getLoginItemSettings().openAtLogin }));
ipcMain.handle('desktop:set-close-action', (_e, v) => { setPref('closeAction', v === 'ask' ? undefined : v); updateTray(); });
ipcMain.handle('desktop:set-open-at-login', (_e, v) => { app.setLoginItemSettings({ openAtLogin: !!v, args: ['--hidden'] }); updateTray(); });
ipcMain.handle('desktop:open-data-dir', () => shell.openPath(dataDir()));

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; stopServer(); });
app.on('window-all-closed', () => { /* stay in tray */ });
process.on('exit', stopServer);

// Windows toasts need the Start-menu shortcut to carry the app's AppUserModelID
function stampShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${APP_NAME}.lnk`);
  try { shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'update' : 'create', { target: process.execPath, appUserModelId: 'com.newsmonitor.desktop', icon: process.execPath, iconIndex: 0 }); } catch { /* shortcut not writable */ }
}

app.whenReady().then(async () => {
  stampShortcut();
  try { await startServer(); } catch (e) { dialog.showErrorBox(APP_NAME, String(e.message || e)); quitting = true; stopServer(); app.exit(1); return; }
  createWindow(); createTray(); listenEvents();
}).catch((e) => { dialog.showErrorBox(APP_NAME, String(e)); app.exit(1); });
