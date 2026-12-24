'use strict';
// Electron 主进程：窗口、IPC、本地资源协议（ppta://）、日志推送。
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu, nativeTheme, Tray, nativeImage, safeStorage, clipboard } = require('electron');
const { pathToFileURL } = require('url');

process.env.NODE_NO_WARNINGS = '1';
const MEDIA_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
protocol.registerSchemesAsPrivileged([{ scheme: 'ppta', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

let win = null;
let service = null;
let logger = null;
let tray = null;
let trayHinted = false;

// 图形加速（v3.40.1）：显卡驱动异常会让窗口一直黑屏。GPU 进程反复退出时自动关闭（写在 bootstrap.json 的 gpuOff），也可在设置或右下角图标菜单中切换，重启后生效
const T0 = Date.now();
let gpuOff = false; try { gpuOff = !!JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'bootstrap.json'), 'utf8')).gpuOff; } catch { /* 第一次运行 */ }
if (gpuOff) app.disableHardwareAcceleration();
function gpuSet(on) {
  const b = readBootstrap(); if (on) delete b.gpuOff; else b.gpuOff = true; writeBootstrap(b);
  if (logger) logger.child('app').info(`图形加速：${on ? '开启' : '关闭'}（重启后生效）`);
  updateTrayMenu();
  return gpuInfo();
}
const gpuInfo = () => ({ on: !readBootstrap().gpuOff, active: !gpuOff });

// 主进程接口在资料库打开后才可用；界面先显示，先到的调用在这里等（v3.40.1）
let apiReadyResolve; const apiReady = new Promise((r) => { apiReadyResolve = r; });

// 只允许运行一个实例：再次启动时恢复已有窗口（包括已最小化到系统托盘的窗口）
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', () => showWindow());

// v3.25：唯一的运行日志放在程序（exe）同级目录，程序一启动就打开，崩溃 / 异常 / 上次没有正常退出都写成崩溃报告
const crashlog = require('./core/base/crashlog');
let uiView = ''; // 界面当前页面（崩溃报告用）
if (gotLock) {
  logger = require('./core/base/logger');
  let fb = null; try { fb = app.isPackaged ? null : resolveDataDirEarly(); } catch { /* ignore */ }
  const where = crashlog.logDirFor({ app, fallback: fb });
  logger.init(where.dir);
  logger.child('app').info(`运行日志：${logger.file}（${where.why}${where.tried.length ? `；不可写：${where.tried.join('、')}` : ''}）`);
  crashlog.install({
    app, logger, dir: where.dir, version: app.getVersion(), crashReporter: require('electron').crashReporter,
    getContext: () => {
      const c = { 界面页面: uiView };
      if (!service) return { ...c, 阶段: '启动中（资料库尚未打开）' };
      try {
        c.数据目录 = service.dataDir;
        const run = [...service.runningSet]; if (run.length) c.正在解析的任务 = run.map((id) => { const t = service.store.getTaskLite(id); return t ? `#${id} ${t.name}（${t.done || 0}/${t.total || 0}）` : `#${id}`; }).join('，');
        if (service.queue && service.queue.length) c.排队任务 = service.queue.join('，');
        const wj = service.wiki && service.wiki.job; if (wj) c.LLMWiki炼丹 = `${wj.label || '进行中'} ${wj.done || 0}/${wj.total || 0}`;
        const w = service.work && service.work.job; if (w) c.工作模式 = `#${w.runId} ${w.label || '进行中'}`;
        const pj = service.pano && service.pano.job; if (pj) c.全景图 = `${pj.topic || ''} ${pj.label || ''}`;
        const ng = service.notesGen && service.notesGen.job; if (ng) c.讲解词生成 = `${ng.done || 0}/${ng.total || 0}`;
        if (service.summary && service.summary.state) { const ss = service.summary.state(); if (ss && ss.running) c.PPT_Agent总结 = `${ss.current ? ss.current.name || '' : ''}`; }
        c.检索缓存 = service.search && service.search.cache ? '已加载' : '无';
        try { c.全部进程内存MB = Math.round(service.totalMemMB ? service.totalMemMB() : 0); } catch { /* ignore */ }
      } catch (e) { c.取状态出错 = e.message; }
      return c;
    },
    notify: (msg) => send('appNotice', { msg, kind: 'error', label: '查看日志', link: { type: 'view', view: { type: 'logs' } }, cat: '系统' }),
  });
  let gpuGone = 0; const uiGone = [];
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU' || d.reason === 'clean-exit' || quitting || gpuOff) return;
    if (++gpuGone < 2 || readBootstrap().gpuOff) return;
    gpuSet(false);
    send('appNotice', { msg: '显卡图形加速反复出错，已改为下次启动时关闭，避免界面黑屏', kind: 'warn', label: '查看设置', link: { type: 'view', view: { type: 'settings', focus: 'startup' } }, cat: '系统' });
  });
  // 界面进程意外退出（崩溃 / 内存耗尽 / 被结束）：记录后自动重新加载，不让窗口停在白屏
  app.on('render-process-gone', (_e, wc, d) => {
    if (d.reason === 'clean-exit' || !win || win.isDestroyed() || wc !== win.webContents) return;
    // 1 分钟内第 3 次退出：不再反复重新加载（窗口会一直黑着），让用户选择怎么处理
    uiGone.push(Date.now()); while (uiGone.length && Date.now() - uiGone[0] > 60000) uiGone.shift();
    if (uiGone.length >= 3) { uiGone.length = 0; uiStuck(`界面在 1 分钟内反复退出（${d.reason}）`); return; }
    setTimeout(() => { try { if (win && !win.isDestroyed()) win.reload(); } catch (e) { logger.child('app').error('重新加载界面失败', e); } }, 1000);
  });
}

function showWindow() {
  const w = win || BrowserWindow.getAllWindows()[0]; // 启动时还在“选择数据目录”窗口
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

/** 系统托盘图标（右下角图标栏）：单击 / 双击恢复窗口，右键菜单可彻底退出 */
function createTray() {
  if (tray) return;
  try {
    let img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
    if (process.platform === 'win32') img = img.resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('PPT智能体');
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
    updateTrayMenu();
  } catch (e) { if (logger) logger.child('app').warn('创建系统托盘图标失败', e); }
}
function updateTrayMenu() {
  if (!tray) return;
  const running = service && service.running ? service.store.getTaskLite(service.running) : null;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: showWindow },
    ...(running ? [{ label: `正在解析：${running.name}`, enabled: false }] : []),
    { type: 'separator' },
    ...(autoStartSupported() ? [{ label: '开机时自动启动', type: 'checkbox', checked: loginItemOn(), click: (mi) => { try { autoStartSet({ enabled: mi.checked }); } catch (e) { if (logger) logger.child('app').warn('开机启动设置失败', e); } } }, { type: 'separator' }] : []),
    { label: '使用图形加速（界面黑屏时取消勾选，重启后生效）', type: 'checkbox', checked: gpuInfo().on, click: (mi) => { try { gpuSet(mi.checked); } catch (e) { if (logger) logger.child('app').warn('保存图形加速设置失败', e); } } },
    { label: '完全退出', click: () => { showWindow(); confirmQuit(); } },
  ]));
  tray.setToolTip(running ? `PPT智能体 · 正在解析：${running.name}` : 'PPT智能体');
}
/** 最小化到系统托盘：隐藏窗口，程序与解析任务继续在后台运行 */
function hideToTray() {
  createTray();
  if (!tray) { win.minimize(); return; }
  win.hide();
  if (!trayHinted && process.platform === 'win32') {
    trayHinted = true;
    try { tray.displayBalloon({ title: 'PPT智能体 仍在运行', content: '已最小化到右下角图标栏。单击图标恢复窗口，右击图标可完全退出。' }); } catch { /* ignore */ }
  }
}

const bootstrapFile = () => path.join(app.getPath('userData'), 'bootstrap.json');
function readBootstrap() { try { return JSON.parse(fs.readFileSync(bootstrapFile(), 'utf8')); } catch { return {}; } }
function writeBootstrap(b) { fs.mkdirSync(path.dirname(bootstrapFile()), { recursive: true }); fs.writeFileSync(bootstrapFile(), JSON.stringify(b, null, 2)); }

// 开发运行（未打包）时日志放在数据目录；只用于启动前确定日志位置
function resolveDataDirEarly() { return process.env.PPTA_DATA_DIR || readBootstrap().dataDir || path.join(app.getPath('userData'), 'data'); }

function resolveDataDir() {
  if (process.env.PPTA_DATA_DIR) return process.env.PPTA_DATA_DIR;
  const b = readBootstrap();
  if (b.dataDir) { try { fs.mkdirSync(b.dataDir, { recursive: true }); fs.accessSync(b.dataDir, fs.constants.W_OK); return b.dataDir; } catch { /* 指定目录不可用时退回默认 */ } }
  const portable = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portable) {
    const d = path.join(portable, 'PPT智能体数据');
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch { /* 不可写时退回用户目录 */ }
  }
  return path.join(app.getPath('userData'), 'data');
}

function createWindow(hidden = false, dataDir = service && service.dataDir) {
  // 底色跟随主题（以前固定为近黑色，内容没出来时看起来就是黑屏）；画出第一屏后再显示窗口，最多等 1.5 秒
  let theme = 'system'; try { theme = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).uiTheme || 'system'; } catch { /* 新的数据目录 */ }
  const dark = theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors);
  win = new BrowserWindow({
    width: 1480, height: 920, minWidth: 1100, minHeight: 680, show: false,
    title: 'PPT智能体', backgroundColor: dark ? '#0f1115' : '#f5f6f8', autoHideMenuBar: true,
    // 数据目录的标识：界面保存的清单 / 数字按数据目录区分（v3.34）
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, additionalArguments: [`--ppta-data=${dataDir ? crypto.createHash('sha1').update(path.resolve(dataDir)).digest('hex').slice(0, 10) : ''}`] },
  });
  const w = win, showNow = () => { if (!hidden && !w.isDestroyed() && !w.isVisible()) w.show(); };
  w.once('ready-to-show', showNow); setTimeout(showNow, 1500);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) win.loadURL(devUrl); else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.on('did-fail-load', (_e, code, desc, url, main) => { if (main && logger && code !== -3) logger.child('app').error(`界面加载失败：${desc}（${code}）${url}`); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
  // 关闭窗口：询问“完全退出”还是“最小化到系统托盘”，可记住选择
  win.on('close', (e) => {
    if (quitting || !service) return;
    e.preventDefault();
    handleClose();
  });
}

let quitting = false;
let closeDialogOpen = false;
async function handleClose() {
  if (closeDialogOpen) return;
  const action = service.getConfig().closeAction || 'ask';
  if (action === 'minimize') { hideToTray(); return; }
  if (action === 'quit') { await confirmQuit(); return; }
  closeDialogOpen = true;
  try {
    const running = service.running ? '\n\n当前有解析任务正在运行；完全退出后，下次启动可点击“继续”从断点继续。' : '';
    const r = await dialog.showMessageBox(win, {
      type: 'question', title: '退出 PPT智能体', message: '要完全关闭程序，还是最小化到右下角图标栏？',
      detail: '最小化后程序继续在后台运行（解析任务不中断）：单击右下角图标栏中的 PPT智能体 图标即可恢复，右击图标可完全退出。' + running,
      buttons: ['最小化到图标栏', '完全退出', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      checkboxLabel: '记住我的选择（可在“设置”中修改）', checkboxChecked: false,
    });
    if (r.response === 2) return;
    const choice = r.response === 0 ? 'minimize' : 'quit';
    if (r.checkboxChecked) service.setConfig({ closeAction: choice });
    logger.child('app').info(`关闭窗口：用户选择${choice === 'minimize' ? '最小化到系统托盘' : '完全退出'}${r.checkboxChecked ? '（已记住）' : ''}`);
    if (choice === 'minimize') hideToTray(); else await confirmQuit(true);
  } finally { closeDialogOpen = false; }
}

async function confirmQuit(skipAsk = false) {
  if (!service) { quitting = true; app.quit(); return; }
  if (service.running && !skipAsk) {
    const r = await dialog.showMessageBox(win, { type: 'warning', title: '退出', message: '有解析任务正在运行，确定退出？', detail: '退出后任务会中断，下次启动可点击“继续”从断点继续。', buttons: ['退出', '取消'], defaultId: 1, cancelId: 1, noLink: true });
    if (r.response !== 0) return;
  }
  if (service.running) { for (const id of [...service.runningSet]) service.pauseTask(id); logger.child('app').info('退出前中断正在运行的任务（可继续）'); }
  quitting = true;
  if (tray) { tray.destroy(); tray = null; }
  app.quit();
}

/**
 * 各进程内存（v3.11）：Electron 程序固定由多个进程组成——主进程（解析、数据库、检索都在这里）、界面（渲染进程）、
 * GPU 进程（界面绘制加速）、网络服务进程（Chromium 自带，单机版不联网也会存在）；解析时另有 PowerShell / LibreOffice 等外部进程。
 */
const PROC_LABEL = { Browser: '主进程（解析 / 数据库 / 检索）', Tab: '界面（窗口内容）', GPU: 'GPU 进程（界面绘制加速）', Utility: '辅助进程', Zygote: '进程孵化器（Linux）' };
function memInfo() {
  const rows = app.getAppMetrics().map((m) => ({
    pid: m.pid, type: m.type, name: m.serviceName || m.name || '',
    label: m.type === 'Utility' && /network/i.test(m.serviceName || m.name || '') ? '网络服务进程（Chromium 自带）' : PROC_LABEL[m.type] || m.type,
    mb: Math.round(((m.memory && m.memory.workingSetSize) || 0) / 1024), cpu: Math.round(((m.cpu && m.cpu.percentCPUUsage) || 0) * 10) / 10,
  }));
  const ext = require('./core/base/procs').state().children.map((c) => ({ pid: c.pid, type: 'External', name: c.name, label: `外部程序：${c.name}`, mb: null, cpu: null }));
  return { rows: [...rows, ...ext], totalMB: rows.reduce((a, r) => a + r.mb, 0), main: process.memoryUsage() };
}

const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

// 记录使用过的数据目录（最多 10 个）；去掉“刚刚主动切换目录、本次不询问”的一次性标记
function noteDataDir(dir) {
  const b = readBootstrap();
  const hist = [path.resolve(dir), ...(b.dataDirHistory || []).filter((d) => path.resolve(d) !== path.resolve(dir))].slice(0, 10);
  const { skipAskOnce, ...rest } = b; // eslint-disable-line no-unused-vars
  try { writeBootstrap({ ...rest, dataDirHistory: hist }); } catch { /* ignore */ }
}

// 目录所在磁盘的剩余空间（目录还不存在时取最近的上级目录）
function freeOf(d) {
  let p = path.resolve(d);
  for (let i = 0; i < 30; i++) {
    try { const s = fs.statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { const up = path.dirname(p); if (up === p) return null; p = up; }
  }
  return null;
}
// 存储空间预估（v3.11）：任务第一次执行时估算的需要空间记在 bootstrap.json 的 estimates[数据目录].tasks 中，选择数据目录时提示
function spaceNeed(d) {
  const e = (readBootstrap().estimates || {})[path.resolve(d)];
  const list = e && e.tasks ? Object.values(e.tasks) : [];
  return list.length ? { need: list.reduce((a, t) => a + (t.need || 0), 0), tasks: list.length } : null;
}
const dirInfo = (d) => ({ dir: d, exists: fs.existsSync(d), hasData: fs.existsSync(path.join(d, 'ppt-agent.db')), free: freeOf(d), space: spaceNeed(d) });
function lastEstimate() {
  let best = null;
  for (const e of Object.values(readBootstrap().estimates || {})) for (const t of Object.values(e.tasks || {})) if (!best || t.at > best.at) best = t;
  return best;
}

// 开机启动（v3.28）：Windows 写当前用户的“启动”登记项（便携版登记 exe 本身的位置 PORTABLE_EXECUTABLE_FILE），带 --autostart 参数；
// 意愿记在 bootstrap.json 的 autoStart / autoStartHidden；程序位置变了（便携版移动了文件夹）启动时重新登记。测试用 PPTA_FAKE_LOGIN_ITEM=1
const AUTOSTART_ARG = '--autostart';
const launchedAtLogin = process.argv.includes(AUTOSTART_ARG);
const autoStartExe = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
const fakeLoginItem = () => process.env.PPTA_FAKE_LOGIN_ITEM === '1';
const autoStartSupported = () => fakeLoginItem() || (app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin'));
function loginItemOn() {
  if (fakeLoginItem()) { const f = readBootstrap().fakeLoginItem; return !!(f && f.on && f.path === autoStartExe()); }
  try { return !!app.getLoginItemSettings({ path: autoStartExe(), args: [AUTOSTART_ARG] }).openAtLogin; } catch { return false; }
}
function setLoginItem(on) {
  if (fakeLoginItem()) { const b = readBootstrap(); b.fakeLoginItem = { on: !!on, path: autoStartExe(), args: [AUTOSTART_ARG] }; writeBootstrap(b); return; }
  app.setLoginItemSettings({ openAtLogin: !!on, path: autoStartExe(), args: [AUTOSTART_ARG] });
}
function autoStartInfo() {
  const b = readBootstrap();
  return { supported: autoStartSupported(), enabled: autoStartSupported() && loginItemOn(), wanted: !!b.autoStart, hidden: b.autoStartHidden !== false, exe: autoStartExe(), launchedAtLogin, portable: !!process.env.PORTABLE_EXECUTABLE_FILE };
}
function autoStartSet(opts = {}) {
  if (!autoStartSupported()) throw new Error('当前运行方式不支持开机启动');
  const b = readBootstrap();
  if (opts.hidden !== undefined) b.autoStartHidden = !!opts.hidden;
  if (opts.enabled !== undefined) {
    b.autoStart = !!opts.enabled;
    setLoginItem(b.autoStart);
    if (logger) logger.child('app').info(`开机启动：${b.autoStart ? '已开启' : '已关闭'}（${autoStartExe()}）`);
  }
  writeBootstrap({ ...readBootstrap(), autoStart: b.autoStart, autoStartHidden: b.autoStartHidden });
  updateTrayMenu();
  return autoStartInfo();
}
// 启动时核对：想要开机启动但登记的不是当前位置（便携版换了文件夹）→ 重新登记
function autoStartRefresh() {
  try {
    const b = readBootstrap();
    if (!b.autoStart || !autoStartSupported() || loginItemOn()) return;
    setLoginItem(true);
    if (logger) logger.child('app').info(`开机启动：程序位置已变化，已重新登记为 ${autoStartExe()}`);
  } catch (e) { if (logger) logger.child('app').warn('开机启动登记失败', e); }
}

// 启动时是否先选择数据目录：未勾选“记住选择”、不是刚刚主动切换目录后的重启；使用环境变量 PPTA_DATA_DIR 时不询问（PPTA_ASK_DIR=1 强制询问）
// v3.4 起选择在加载资料库之前进行；旧版本勾选过“记住选择”的，升级后重新询问一次
function shouldAskDataDir() {
  if (process.env.PPTA_DATA_DIR && process.env.PPTA_ASK_DIR !== '1') return false;
  if (launchedAtLogin) return false; // 开机启动时不弹窗询问，直接用上次的数据目录
  const b = readBootstrap();
  if (!b.askReset34) {
    b.askReset34 = true;
    if (b.askDataDir === false) delete b.askDataDir;
    try { writeBootstrap(b); } catch { /* ignore */ }
  }
  return b.askDataDir !== false && !b.skipAskOnce;
}

// 启动选择窗口：在创建资料库服务之前选定数据目录，选完直接进入主界面（不需要重启）；关闭窗口 = 退出程序
let booting = false;
function chooseDataDirAtStartup(current) {
  booting = true;
  return new Promise((resolve) => {
    let done = false;
    const bw = new BrowserWindow({
      width: 760, height: 580, minWidth: 600, minHeight: 460, title: 'PPT智能体 · 选择数据目录', backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f5f6f8', autoHideMenuBar: true, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    bw.setMenu(null);
    const finish = (dir) => {
      if (done) return;
      done = true;
      ipcMain.removeHandler('boot');
      resolve(dir);
      if (!bw.isDestroyed()) bw.destroy(); // 立即消失（close 要等主进程空下来，期间是一个没有内容的框）
    };
    ipcMain.handle('boot', async (_e, method, args = []) => {
      if (method === 'info') {
        const b = readBootstrap();
        const hist = (b.dataDirHistory || []).filter((d) => path.resolve(d) !== path.resolve(current));
        return { version: app.getVersion(), current: { ...dirInfo(current), current: true }, history: hist.map(dirInfo), defaultDir: path.join(app.getPath('userData'), 'data'), lastEstimate: lastEstimate() };
      }
      if (method === 'selectDir') {
        const r = await dialog.showOpenDialog(bw, { title: '选择保存解析数据的目录', properties: ['openDirectory', 'createDirectory'] });
        return r.canceled || !r.filePaths[0] ? null : dirInfo(r.filePaths[0]);
      }
      if (method === 'choose') {
        const [dir, remember] = args;
        if (!dir) throw new Error('请选择数据目录');
        try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); } catch { throw new Error('该目录无法写入，请选择其他目录'); }
        const b = readBootstrap();
        if (!process.env.PPTA_DATA_DIR) b.dataDir = dir;
        if (remember) b.askDataDir = false;
        writeBootstrap(b);
        finish(dir);
        return true;
      }
      if (method === 'quit') { finish(null); return true; }
      throw new Error('未知接口 ' + method);
    });
    bw.once('ready-to-show', () => bw.show());
    bw.on('closed', () => finish(null));
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) bw.loadURL(devUrl + '#boot-datadir'); else bw.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash: 'boot-datadir' });
  });
}

/** 界面显示不出来（v3.40.1）：用系统对话框（不依赖网页绘制）说明，并给出办法，不停在黑屏 */
let uiAsking = false;
async function uiStuck(why) {
  if (uiAsking || quitting || !win || win.isDestroyed()) return;
  uiAsking = true;
  crashlog.report('界面显示不出来', null, { 原因: why, 图形加速: gpuOff ? '已关闭' : '开启' });
  const off = { label: '关闭图形加速并重启', run: () => { gpuSet(false); relaunch(); } }, again = { label: '重新启动程序', run: relaunch };
  const reload = { label: '重新加载界面', run: () => win && !win.isDestroyed() && win.reload() }, wait = { label: '继续等待', run: () => {} };
  const list = [...(gpuOff ? [again] : [off]), reload, wait];
  const running = service && service.running ? '\n\n重启会中断正在执行的任务，之后可点击“继续”从断点继续。' : '';
  try {
    const r = await dialog.showMessageBox({ type: 'warning', title: 'PPT智能体', message: '界面没有显示出来', detail: `${why}${running}\n\n运行日志：${logger.file}`, buttons: list.map((x) => x.label), defaultId: 0, cancelId: list.length - 1, noLink: true });
    list[r.response].run();
  } finally { uiAsking = false; }
}
function relaunch() {
  if (service) for (const id of [...service.runningSet]) try { service.pauseTask(id); } catch { /* ignore */ }
  quitting = true; app.relaunch(); app.quit();
}
/** 窗口在最前面、20 秒还没有画出第一帧 → 界面卡住或显卡驱动异常 */
function watchPaint() {
  let painted = false, n = 0; const t0 = Date.now();
  ipcMain.on('ui-painted', () => { painted = true; });
  const t = setInterval(() => {
    if (painted || quitting || !win || win.isDestroyed()) { clearInterval(t); return; }
    if (!win.isVisible() || win.isMinimized() || !win.isFocused()) { n = 0; return; } // 看不见的窗口本来就不绘制
    if (++n >= 10) { clearInterval(t); uiStuck(`窗口打开 ${Math.round((Date.now() - t0) / 1000)} 秒仍没有画出内容`); }
  }, 2000); // 按次数计，主进程自己停顿的时间不算在内
}

let lastCall = ''; // 最近开始执行的接口（停顿记录用）
/** 资料库打不开：说明原因，可以重试或换一个数据目录，不再停在没有反应的窗口 */
async function openFailed(e, dataDir) {
  crashlog.report('打开资料库失败', e, { 数据目录: dataDir });
  const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'error', title: 'PPT智能体', message: '资料库打不开', detail: `${dataDir}\n\n${(e && e.message) || e}\n\n详细原因已写入运行日志：${logger.file}`, buttons: ['重试', '选择其他数据目录', '退出'], defaultId: 0, cancelId: 2, noLink: true });
  if (r.response === 1) { const b = readBootstrap(); delete b.askDataDir; delete b.skipAskOnce; writeBootstrap(b); }
  if (r.response !== 2) app.relaunch();
  app.exit(0);
}

/** 本地资源协议 ppta://（截图、图片、PDF 原文件） */
function serveFiles() {
  protocol.handle('ppta', async (req) => {
    await apiReady;
    const u = new URL(req.url);
    // PDF 原文件（只读）：ppta://src/<文件 id>，只提供资料库中 PDF 类型的文件
    // pdf.js 的字符映射与标准字体（中文 PDF 需要 cMap）：ppta://pdfjs/cmaps/...、ppta://pdfjs/standard_fonts/...
    if (u.host === 'pdfjs') {
      const root = path.dirname(path.dirname(require.resolve('pdfjs-dist/build/pdf.mjs')));
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      const p = path.normalize(path.join(root, rel));
      if (!/^(cmaps|standard_fonts|wasm|iccs)[\\/]/.test(rel) || !p.startsWith(root) || !fs.existsSync(p)) return new Response('not found', { status: 404 });
      return new Response(fs.readFileSync(p), { headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } });
    }
    if (u.host === 'src') {
      const f = service.store.getFile(Number(decodeURIComponent(u.pathname).replace(/^\//, '')));
      if (!f || f.kind !== 'pdf' || !fs.existsSync(f.path)) return new Response('not found', { status: 404 });
      return net.fetch(pathToFileURL(f.path).toString());
    }
    const base = u.host === 'thumb' ? service.thumbDir : u.host === 'media' ? service.mediaDir : null;
    if (!base) return new Response('not found', { status: 404 });
    const rel = decodeURIComponent(u.pathname);
    const p = path.normalize(path.join(base, rel));
    if (!p.startsWith(base)) return new Response('not found', { status: 404 });
    if (fs.existsSync(p)) return net.fetch(pathToFileURL(p).toString());
    // 页面图片不再复制到数据目录：按“文件 key / 部件路径”直接从原 PPT / Word 中读取（只读）
    if (u.host === 'media') {
      const [, key, name] = rel.split('/');
      if (key && name) {
        return service.readMedia(key, name).then((buf) => (buf ? new Response(buf, { headers: { 'content-type': MEDIA_TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream', 'cache-control': 'max-age=3600' } })
          : new Response('not found', { status: 404 }))).catch(() => new Response('not found', { status: 404 }));
      }
    }
    return new Response('not found', { status: 404 });
  });
}

app.whenReady().then(async () => {
  if (!logger) return; // 已有一个实例在运行：本进程正在退出，不能再打开数据库
  let dataDir = resolveDataDir();
  if (shouldAskDataDir()) {
    dataDir = await chooseDataDirAtStartup(dataDir);
    if (!dataDir) { app.quit(); return; }
  }
  booting = false;
  noteDataDir(dataDir);
  const log = logger.child('app');
  // 主进程停顿记录：卡住超过 2 秒时写明当时最后在做什么，便于分析（电脑休眠造成的长时间停顿不算）
  let beat = Date.now();
  setInterval(() => { const n = Date.now(), gap = n - beat - 500; beat = n; if (gap > 2000 && gap < 600000) log.warn(`主进程停顿 ${(gap / 1000).toFixed(1)} 秒${lastCall ? `（最近的接口：${lastCall}）` : ''}`); }, 500).unref();
  // v3.40.1：先出界面再打开资料库。资料库很大时打开要几秒，以前这段时间窗口是黑的；现在界面框架与上次的数字先显示出来
  serveFiles(); ipcMain.handle('api', async (...a) => (await apiReady)(...a));
  const startHidden = launchedAtLogin && readBootstrap().autoStartHidden !== false;
  if (startHidden) createTray();
  const mounted = new Promise((r) => { ipcMain.once('ui-mounted', r); setTimeout(r, 6000); });
  createWindow(startHidden && !!tray, dataDir); watchPaint();
  win.once('closed', () => { if (!service) app.exit(0); });
  await mounted; const tUi = Date.now();
  try {
    const { AgentService } = require('./core/service');
    service = new AgentService(dataDir);
  } catch (e) { await openFailed(e, dataDir); return; }
  log.info(`启动耗时：界面显示 ${tUi - T0} 毫秒，打开资料库 ${Date.now() - tUi} 毫秒`);
  logger.adopt(path.join(dataDir, 'ppt-agent.log')); // 旧版本写在数据目录的日志合并进来，始终只有一份
  // PPT_Agent 大模型接入层（v3.11）：API Key 用系统加密保存（Windows DPAPI）；请求走 Electron 网络栈（使用系统代理）
  service.appVersion = app.getVersion();
  service.ai.llm.box = safeStorage;
  service.ai.llm.fetchImpl = (url, opts) => net.fetch(url, opts);
  // 内存上限按全部进程合计（v3.12）；超过时同时清理界面进程的缓存
  service.totalMemMB = () => app.getAppMetrics().reduce((a, m) => a + ((m.memory && m.memory.workingSetSize) || 0), 0) / 1024;
  service.onReleaseMemory = () => { if (win && !win.isDestroyed()) { win.webContents.session.clearCache().catch(() => {}); win.webContents.send('releaseMemory'); } };
  // 外部进程登记（v3.10.1）：退出时结束全部外部进程；上次异常退出留下的 Word / PowerPoint 后台进程启动时清理
  const procs = require('./core/base/procs');
  procs.configure({ file: path.join(app.getPath('userData'), 'office-procs.json'), logger: logger.child('procs') });
  setTimeout(async () => {
    await procs.cleanupStale().catch(() => 0);
    const others = (await procs.findOrphans().catch(() => [])).filter((o) => !o.ours);
    if (others.length) {
      logger.child('procs').warn(`发现 ${others.length} 个后台 Word / PowerPoint 进程（没有窗口）：${others.map((o) => `${o.image}#${o.pid} ${o.memMB}MB`).join('，')}`);
      send('appNotice', { msg: `发现 ${others.length} 个后台运行的 Word / PowerPoint 进程（没有窗口，约 ${others.reduce((a, o) => a + o.memMB, 0)} MB）`, kind: 'warn', label: '查看并结束', link: { type: 'view', view: { type: 'settings', focus: 'procs' } }, cat: '系统' });
    }
  }, 8000);
  logger.child('app').info(`PPT智能体 v${app.getVersion()} 启动（Electron ${process.versions.electron}，${process.platform}）`);
  // 去掉程序 exe 的下载标记，以后启动不再每次弹出 SmartScreen（便携版为外层 exe）
  const mark = require('./core/base/winmark').clearDownloadMark(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
  if (mark.result === 'cleared') logger.child('app').info(`已去掉程序文件的下载标记（等同于“属性 → 解除锁定”），以后启动不再弹出 SmartScreen：${mark.file}`);
  else if (mark.result === 'failed') logger.child('app').warn(`无法去掉程序文件的下载标记（SmartScreen 可能每次启动都会询问，可右键 exe → 属性 → 勾选“解除锁定”）：${mark.error}`);
  setTimeout(() => service.flushFeedback().catch(() => {}), 15000);
  // 内存监控（v3.11）：每分钟检查一次，总内存超过 1.5GB 时把各进程占用写入运行日志，便于定位
  setInterval(() => {
    try {
      const m = memInfo();
      const u = process.memoryUsage();
      if (m.totalMB > 1536) logger.child('app').warn(`内存占用较高：合计 ${m.totalMB}MB（${m.rows.filter((r) => r.mb).map((r) => `${r.label} ${r.mb}MB`).join('，')}）；主进程 JS 堆 ${Math.round(u.heapUsed / 1048576)}MB / 外部 ${Math.round(u.external / 1048576)}MB / ArrayBuffer ${Math.round(u.arrayBuffers / 1048576)}MB；运行中任务 ${service.runningSet.size} 个，检索缓存 ${service.search.cache ? '已加载' : '无'}`);
    } catch { /* ignore */ }
  }, 60000).unref();

  // 日志批量推送
  let pending = [];
  logger.on('line', (l) => { pending.push(l); });
  setInterval(() => { if (pending.length) { send('log', pending); pending = []; } }, 400);
  // 任务 / 进度事件合并后每 120ms 推送一次：上万个文件时逐个推送会让界面来不及处理而假死。
  // 同一任务只推最新状态；逐页预览事件（slide）每批每个任务最多保留最近 12 条，其余事件全部保留。
  let taskBuf = new Map(), progBuf = [], flushTimer = null, trayRunning;
  const flushEvents = () => {
    flushTimer = null;
    if (taskBuf.size) { send('taskBatch', [...taskBuf.values()]); taskBuf = new Map(); }
    if (progBuf.length) {
      const keep = new Map();
      for (let i = progBuf.length - 1; i >= 0; i--) {
        const e = progBuf[i];
        if (e.stage !== 'slide') continue;
        const n = keep.get(e.taskId) || 0;
        if (n >= 12) e.drop = true; else keep.set(e.taskId, n + 1);
      }
      send('progressBatch', progBuf.filter((e) => !e.drop));
      progBuf = [];
    }
  };
  const scheduleFlush = () => { if (!flushTimer) flushTimer = setTimeout(flushEvents, 120); };
  service.on('task', (t) => { taskBuf.set(t.id, t); scheduleFlush(); if (service.running !== trayRunning) { trayRunning = service.running; updateTrayMenu(); } });
  service.on('embedding', (e) => send('embedding', e));
  service.on('progress', (p) => { progBuf.push(p); scheduleFlush(); });
  service.on('library', (e) => send('library', e));
  service.on('searchProgress', (p) => send('searchProgress', p));
  service.on('wiki', (w) => send('wiki', w));
  service.on('appIndex', (e) => send('appIndex', e));
  service.on('wikiAsk', (w) => send('wikiAsk', w));
  service.on('wikiLint', (w) => send('wikiLint', w));
  service.on('deck', (d) => send('deck', d));
  service.on('pptProc', (d) => send('pptProc', d));
  service.on('mdExport', (d) => send('mdExport', d));
  service.on('pano', (d) => send('pano', d));
  service.on('panoLang', (d) => send('panoLang', d));
  service.on('jobs', (d) => send('jobs', d));
  service.on('work', (d) => send('work', d));
  service.on('mcp', (d) => send('mcp', d));
  service.on('notesGen', (d) => send('notesGen', d));
  service.on('trash', (d) => send('trash', d));
  service.on('trashRestore', (d) => send('trashRestore', d));
  service.on('notice', (n) => send('appNotice', n)); // 解析任务的提示（空间不足等，v3.11）
  service.on('spaceEstimate', (e) => {
    try {
      const b = readBootstrap();
      const key = path.resolve(e.dataDir);
      const est = (b.estimates = b.estimates || {});
      est[key] = est[key] || { tasks: {} };
      est[key].tasks[e.taskId] = { need: e.need, name: e.name, bytesTotal: e.bytesTotal, at: e.at };
      writeBootstrap(b);
    } catch { /* ignore */ }
  });
  service.summary.on('update', (st) => { send('plugin', st); service.jobs.touch(true); });
  service.summary.on('notice', (n) => send('pluginNotice', n));
  service.on('watch', (w) => send('watch', w));
  service.startScheduler();
  createTray();
  const applyTheme = (t) => { nativeTheme.themeSource = t === 'dark' || t === 'light' ? t : 'system'; };
  applyTheme(service.getConfig().uiTheme);
  nativeTheme.on('updated', () => send('systemTheme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light'));

  const api = {
    stats: () => service.stats(),
    officeProcs: () => require('./core/base/procs').findOrphans(),
    userActivity: () => service.userActivity(),
    memInfo: () => memInfo(),
    killOfficeProcs: (list) => require('./core/base/procs').killOrphans(list),
    tasks: () => service.tasks(),
    addTask: (dir, opts) => service.addTask(dir, opts),
    addAllLocalTask: (opts) => service.addAllLocalTask(opts),
    setTaskWatch: (id, on) => service.setTaskWatch(id, on),
    watchInfo: () => service.watchInfo(),
    runWatch: (ids) => service.runWatch('手动增量扫描', ids || null),
    startTask: (id, opts) => service.startTask(id, opts),
    subtaskFiles: (id) => service.subtaskFiles(id),
    // 插件：智能总结
    pluginState: () => service.summary.state(),
    summaryStart: (opts) => service.summaryStart(opts),
    summaryPause: () => service.summary.pause(),
    summaryResume: () => service.summary.resume(),
    summaryCancel: () => service.summary.cancel(),
    summaryClear: () => service.summary.clearFinished(),
    summaryList: () => service.summary.list(),
    pluginCheck: (cfg) => service.pluginCheck(cfg),
    pluginEnable: (on, cfg) => service.pluginEnable(on, cfg),
    pluginExample: () => service.pluginExample(),
    selectScript: async () => {
      const r = await dialog.showOpenDialog(win, { title: '选择智能总结脚本', properties: ['openFile'], filters: [{ name: '脚本 / 程序', extensions: ['js', 'cjs', 'mjs', 'py', 'ps1', 'bat', 'cmd', 'exe'] }, { name: '所有文件', extensions: ['*'] }] });
      return r.canceled ? null : r.filePaths[0];
    },
    resumeTask: (id) => service.resumeTask(id),
    pauseTask: (id) => service.pauseTask(id),
    startAll: () => service.startAll(),
    moveTask: (id, d) => service.moveTask(id, d),
    queueState: () => service.queueState(),
    reparseFiles: (paths, name) => service.reparseFiles(paths, name),
    history: (opts) => service.history(opts),
    overview: (opts) => service.overview(opts),
    docTypes: () => service.docTypes(),
    convertSlides: (items, out) => service.convertSlides(items, out),
    convertHistory: () => service.convertHistory(),
    procFile: (p) => service.proc.file(p),
    procPage: (p, no) => service.proc.page(p, no),
    procResolve: (ids) => service.proc.resolve(ids),
    procFonts: (p, o) => service.proc.fonts(p, o),
    procTexts: (p, no, over) => service.proc.texts(p, no, over),
    procRun: (o) => service.proc.run(o),
    procPairs: (id) => service.proc.pairs(id),
    listPptx: (paths) => service.listPptx(paths),
    convertFile: (src, opts) => service.convertFile(src, opts),
    fontAnalyze: (src) => service.fontAnalyze(src),
    fontUnify: (src, opts) => service.fontUnify(src, opts),
    tagFiles: (ids, c) => service.tagFiles(ids, c),
    tagCatalog: () => service.tagCatalog(),
    tagColors: () => service.tagColors(),
    tagSaveDef: (n, p) => service.tagSaveDef(n, p),
    tagRename: (f, t) => service.tagRename(f, t),
    tagEdit: (n, p) => service.tagEdit(n, p),
    tagBlock: (n) => service.tagBlock(n),
    tagRestore: (n) => service.tagRestore(n),
    tagOps: () => service.tagOps(),
    tagUndo: (id) => service.tagUndo(id),
    tagFileRows: (n) => service.tagFileRows(n),
    deckState: () => service.deckState(),
    deckPlan: (d, o) => service.deckPlan(d, o),
    deckCancel: () => service.deckCancel(),
    deckSkills: () => service.deckSkills(),
    deckSkillTemplate: () => service.deckSkillTemplate(),
    deckSaveSkill: (x) => service.deckSaveSkill(x),
    deckCopySkill: (id) => service.deckCopySkill(id),
    deckDeleteSkill: (id) => service.deckDeleteSkill(id),
    deckRestoreSkill: (id) => service.deckRestoreSkill(id),
    deckSetSkill: (id) => service.deckSetSkill(id),
    deckReport: (p, i) => service.deckReport(p, i),
    genHistorySave: (h) => service.genHistorySave(h),
    genHistory: () => service.genHistory(),
    genHistoryGet: (id) => service.genHistoryGet(id),
    genHistoryDelete: (ids) => service.genHistoryDelete(ids),
    deckImportSkill: async () => { const r = await dialog.showOpenDialog(win, { title: '导入 PPT Skill', properties: ['openFile'], filters: [{ name: 'PPT Skill', extensions: ['md', 'skill', 'zip'] }] }); return r.canceled || !r.filePaths[0] ? null : service.deckImportSkill(r.filePaths[0]); },
    wikiState: () => service.wikiState(),
    wikiSetConfig: (p) => service.wikiSetConfig(p),
    wikiIngest: (o) => service.wikiIngest(o),
    wikiCancel: () => service.wikiCancel(),
    wikiQueueAdd: (i) => service.wikiQueueAdd(i),
    wikiQueue: () => service.wikiQueue(),
    wikiQueueFiles: (k) => service.wikiQueueFiles(k),
    wikiQueueRemove: (k) => service.wikiQueueRemove(k),
    wikiQueueClear: () => service.wikiQueueClear(),
    // 词条（v3.21）
    glossaryList: () => service.glossaryList(),
    glossarySave: (row) => service.glossarySave(row),
    glossaryEnable: (ids, on) => service.glossaryEnable(ids, on),
    glossaryDelete: (ids) => service.glossaryDelete(ids),
    glossaryRestore: (ids) => service.glossaryRestore(ids),
    glossaryApply: () => service.glossaryApply(),
    glossaryExportFile: async (ids) => {
      const out = await api.saveFile(`PPT智能体_词条_${new Date().toISOString().slice(0, 10)}.txt`, 'txt', 'glossary');
      if (!out) return null;
      fs.writeFileSync(out, '\uFEFF分类|中文同义词|English synonyms\r\n' + service.glossaryExport(ids), 'utf8');
      return out;
    },
    glossaryImportFile: async () => {
      const r = await dialog.showOpenDialog(win, { title: '导入词条', properties: ['openFile'], filters: [{ name: '词条（文本 / CSV）', extensions: ['txt', 'csv', 'tsv'] }] });
      if (r.canceled || !r.filePaths[0]) return null;
      return { ...service.glossaryImport(fs.readFileSync(r.filePaths[0], 'utf8')), file: r.filePaths[0] };
    },
    computeRelationsNow: () => service.computeRelationsNow(),
    wikiIngestQueue: () => service.wikiIngestQueue(),
    wikiFileBrief: (id) => service.wikiFileBrief(id),
    wikiPendingFiles: () => service.wikiPendingFiles(),
    wikiPages: () => service.wikiPages(),
    wikiExplore: () => service.wikiExplore(),
    wikiPage: (s) => service.wikiPage(s),
    wikiQuery: (q, o) => service.wikiQuery(q, o),
    wikiAskState: () => service.wikiAskState(),
    wikiAskAct: (action) => service.wikiAskAct(action), // pause / resume / stop
    clipWrite: (text) => { clipboard.writeText(String(text == null ? '' : text)); return true; },
    wikiSaveQuery: (id) => service.wikiSaveQuery(id),
    wikiQueries: () => service.wikiQueries(),
    wikiThreads: (o) => service.wikiThreads(o),
    wikiThread: (id) => service.wikiThread(id),
    wikiArchive: (id, on) => service.wikiArchive(id, on),
    wikiDeleteThreads: (ids) => service.wikiDeleteThreads(ids),
    wikiProjects: () => service.wikiProjects(),
    wikiProjectSave: (p) => service.wikiProjectSave(p),
    wikiProjectDelete: (id) => service.wikiProjectDelete(id),
    wikiMoveToProject: (o) => service.wikiMoveToProject(o),
    workState: () => service.workState(),
    workStart: (o) => service.workStart(o),
    workCancel: () => service.workCancel(),
    workPause: () => service.workPause(),
    workResume: () => service.workResume(),
    workRuns: (o) => service.workRuns(o),
    workRun: (id) => service.workRun(id),
    workDeleteRuns: (ids) => service.workDeleteRuns(ids),
    workSetConfig: (p) => service.workSetConfig(p),
    workTemplateInfo: (f) => service.workTemplateInfo(f),
    workOutline: (f) => service.workOutline(f),
    workDoc: (id, kind) => service.work.doc(id, kind),
    workDocSave: (id, kind, text) => service.work.docSave(id, kind, text),
    workUploadSlides: (o) => service.work.uploadSlides(o || {}),
    workUploadSlide: (o) => service.work.uploadSlide(o || {}),
    workOriginal: (id, nos) => service.work.step('makeOriginal', id, nos),
    workAnalyze: (id) => service.work.step('pipeAnalyze', id),
    workResearch: (id, o) => service.work.step('pipeResearch', id, o || {}),
    workTemplatePrompts: (o) => service.work.templatePrompts(o || {}),
    workFileHistory: () => service.work.fileHistory(),
    workRefProbe: (o) => service.work.refProbe(o || {}),
    workRefAdd: (id, files) => service.work.step('refAdd', id, files),
    workRefSet: (id, src, p) => service.work.step('refSet', id, src, p || {}),
    workWrite: (id, o) => service.work.step('pipeWrite', id, o || {}),
    workBuild: (id, o) => service.work.step('pipeBuild', id, o || {}),
    workSkills: () => service.work.skillList(),
    workSkillGet: (n) => service.work.skillGet(n),
    workSkillTemplate: (k) => service.work.skillTemplate(k),
    workSkillSave: (a) => service.work.skillSave(a || {}),
    workSkillCopy: (n) => service.work.skillCopy(n),
    workSkillDelete: (n) => service.work.skillDelete(n),
    workSkillRestore: (n) => service.work.skillRestore(n),
    workSkillImport: async () => { const r = await dialog.showOpenDialog(win, { title: '导入技能', properties: ['openFile'], filters: [{ name: '技能', extensions: ['md', 'skill', 'zip'] }] }); return r.canceled || !r.filePaths[0] ? null : service.work.skillImport(r.filePaths[0]); },
    workSetStyle: (id, s) => service.work.setStyle(id, s),
    mcpList: () => service.mcp.list(),
    mcpSummary: () => service.mcp.summary(),
    mcpSave: (s) => service.mcp.save(s || {}),
    mcpPreview: (src) => service.mcp.preview(src || {}),
    mcpImport: (src, pick) => service.mcp.importFrom(src || {}, Array.isArray(pick) ? pick : null),
    mcpPickFile: async () => { const r = await dialog.showOpenDialog(win, { title: '导入 MCP 服务', properties: ['openFile'], filters: [{ name: 'MCP 配置', extensions: ['json', 'jsonc'] }, { name: '全部文件', extensions: ['*'] }] }); return r.canceled || !r.filePaths[0] ? null : service.mcp.offer(r.filePaths[0]); },
    mcpFind: () => service.mcp.find(),
    mcpExport: async (ids) => { const r = await dialog.showSaveDialog(win, { title: '导出 MCP 配置', defaultPath: 'mcp-servers.json', filters: [{ name: 'JSON', extensions: ['json'] }] }); if (r.canceled || !r.filePath) return null; require('fs').writeFileSync(r.filePath, service.mcp.exportJson(Array.isArray(ids) && ids.length ? ids : null), 'utf8'); return r.filePath; },
    mcpEnable: (id, on, seen) => service.mcp.setEnabled(id, !!on, seen),
    mcpTools: (id, names, on) => service.mcp.setTools(id, names || [], !!on),
    mcpTest: (id) => service.mcp.test(id),
    mcpRemove: (ids) => service.mcp.remove(ids),
    workSkillsDir: () => { const d = path.join(service.dataDir, 'work-skills'); require('fs').mkdirSync(d, { recursive: true }); return shell.openPath(d); },
    wikiFilterInfo: () => service.wikiFilterInfo(),
    wikiDeleteQueries: (ids) => service.wikiDeleteQueries(ids),
    wikiLint: () => service.wikiLint(),
    wikiLastLint: () => service.wikiLastLint(),
    wikiSources: () => service.wikiSources(),
    wikiSourceDetail: (id) => service.wikiSourceDetail(id),
    wikiRuns: () => service.wikiRuns(),
    wikiFix: (k) => service.wikiFix(k),
    wikiLogs: (o) => service.wikiLogs(o),
    wikiSchema: () => service.wikiSchema(),
    wikiSaveSchema: (t) => service.wikiSaveSchema(t),
    wikiOpenDir: () => shell.openPath(service.wiki.dir),
    workOpenDir: (id) => { const r = service.workRun(id); if (r && r.dir) shell.openPath(path.join(service.dataDir, r.dir)); },
    selectFiles: async (title, kind) => {
      // kind = 'docs'：PPT / Word / PDF 都可选（智能合成）；默认只选 PPT
      const filters = kind === 'refs' ? [{ name: 'PPT / Word / PDF / Markdown / 文本', extensions: ['pptx', 'pptm', 'potx', 'docx', 'pdf', 'md', 'markdown', 'txt'] }] : kind === 'docs' ? [{ name: 'PPT / Word / PDF', extensions: ['pptx', 'pptm', 'ppsx', 'potx', 'ppt', 'docx', 'docm', 'doc', 'pdf'] }] : [{ name: 'PowerPoint', extensions: ['pptx', 'pptm', 'ppsx', 'potx', 'ppt'] }];
      const r = await dialog.showOpenDialog(win, { title: title || '选择 PPT 文件', properties: ['openFile', 'multiSelections'], filters });
      return r.canceled ? [] : r.filePaths;
    },
    notesChanges: () => service.notesChanges(),
    notesWritebackHistory: () => service.notesWritebackHistory(),
    writeBackNotesBatch: (keys) => service.writeBackNotesBatch(keys),
    convertHistoryResult: (id) => service.convertHistoryResult(id),
    convertHistoryDelete: (ids) => service.convertHistoryDelete(ids),
    smartCandidates: (desc, opts) => service.smartCandidates(desc, opts),
    updateSlideText: (id, f) => service.updateSlideText(id, f),
    recycleFiles: (ids, opts) => service.recycleFiles(ids, opts),
    recycleList: () => service.recycleList(),
    restoreRecycled: (ids) => service.restoreRecycled(ids),
    purgeRecycled: (ids) => service.purgeRecycled(ids),
    snap: (name, args, mode) => service.snap(name, args, mode),
    snapInfo: (name, args) => service.snapInfo(name, args),
    trashList: () => service.trashList(),
    trashRestore: (ids) => service.trashRestore(ids),
    trashPurge: (ids) => service.trashPurge(ids),
    trashPut: (kind, title, data) => service.trashPut(kind, title, data),
    generateNotes: (id, opts) => service.generateNotes(id, opts),
    notesGenState: () => service.notesGenState(),
    notesGenSetConfig: (p) => service.notesGenSetConfig(p),
    notesSkillGet: (n) => service.notesSkillGet(n),
    notesSkillTemplate: (c) => service.notesSkillTemplate(c),
    notesSkillSave: (a) => service.notesSkillSave(a),
    notesSkillCopy: (n, c) => service.notesSkillCopy(n, c),
    notesSkillDelete: (n) => service.notesSkillDelete(n),
    notesSkillRestore: (n) => service.notesSkillRestore(n),
    notesSkillImport: async (c) => { const r = await dialog.showOpenDialog(win, { title: '导入讲解技能', properties: ['openFile'], filters: [{ name: '讲解技能', extensions: ['md', 'skill', 'zip'] }] }); return r.canceled || !r.filePaths[0] ? null : service.notesSkillImport(r.filePaths[0], c); },
    notesSkillDir: () => service.notesSkillDir(),
    notesGenHistory: (id) => service.notesGenHistory(id),
    notesGenFile: (id, opts) => service.notesGenFile(id, opts),
    notesGenCancel: () => service.notesGenCancel(),
    getConvertRules: () => service.getConvertRules(),
    unifyDeck: (p, ids, theme) => service.unifyDeck(p, ids, theme),
    defaultConvertRules: () => require('./core/deliver/converter').normalizeRules(null),
    setConvertRules: (r) => service.setConvertRules(r),
    resetConvertRules: () => service.resetConvertRules(),
    convertRulesFromText: (t) => service.convertRulesFromText(t),
    generateDeck: (ids, out, opts) => service.generateDeck(ids, out, opts),
    localRoots: () => require('./core/service').localRoots(),
    systemTheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
    setUiTheme: (t) => { applyTheme(t); return service.setConfig({ uiTheme: t }); },
    dataDirInfo: () => {
      const b = readBootstrap();
      const history = (b.dataDirHistory || []).map((d) => ({ dir: d, exists: fs.existsSync(d), hasData: fs.existsSync(path.join(d, 'ppt-agent.db')), current: path.resolve(d) === path.resolve(service.dataDir) }));
      return { current: service.dataDir, free: freeOf(service.dataDir), space: spaceNeed(service.dataDir), bootstrap: b.dataDir || null, env: process.env.PPTA_DATA_DIR || null, defaultDir: path.join(app.getPath('userData'), 'data'), portable: process.env.PORTABLE_EXECUTABLE_DIR || null, history, ask: b.askDataDir !== false };
    },
    gpuInfo: () => gpuInfo(),
    gpuSet: (on) => gpuSet(!!on),
    autoStartInfo: () => autoStartInfo(),
    autoStartSet: (opts) => autoStartSet(opts || {}),
    setDataDirAsk: (ask) => { writeBootstrap({ ...readBootstrap(), askDataDir: !!ask }); return true; },
    removeDataDirHistory: (dir) => { const b = readBootstrap(); writeBootstrap({ ...b, dataDirHistory: (b.dataDirHistory || []).filter((d) => path.resolve(d) !== path.resolve(dir)) }); return true; },
    sendFeedback: (fb) => service.sendFeedback(fb, { version: app.getVersion() }),
    feedbackStatus: () => service.feedbackStatus(),
    testMail: (mail) => service.testMail(mail),
    setDataDir: async (dir, mode) => {
      // mode: 'migrate' 迁移现有数据 | 'use' 直接使用目标目录（已有数据则沿用）
      if (!dir) throw new Error('请选择目录');
      dir = path.resolve(dir);
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      const cur = path.resolve(service.dataDir);
      if (dir === cur) return { changed: false };
      if (dir.startsWith(cur + path.sep)) throw new Error('新目录不能位于当前数据目录内部');
      service.assertIdle('切换目录');
      logger.child('app').info(`数据目录切换：${cur} → ${dir}（${mode === 'migrate' ? '迁移数据' : '使用目标目录'}）`);
      if (mode === 'migrate') {
        if (fs.existsSync(path.join(dir, 'ppt-agent.db'))) throw new Error('目标目录已有数据库，请选择“直接使用该目录”或换一个空目录');
        service.close();
        for (const f of fs.readdirSync(cur)) fs.cpSync(path.join(cur, f), path.join(dir, f), { recursive: true });
      }
      writeBootstrap({ ...readBootstrap(), dataDir: dir, skipAskOnce: true });
      setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
      return { changed: true, restarting: true };
    },
    resetDataDir: () => { service.assertIdle('切换目录'); const b = readBootstrap(); delete b.dataDir; b.skipAskOnce = true; writeBootstrap(b); setTimeout(() => { app.relaunch(); app.exit(0); }, 300); return true; },
    rerunTask: (id) => service.rerunTask(id),
    cancelTask: (id) => service.cancelTask(id),
    deleteTask: (id, removeFiles) => service.deleteTask(id, removeFiles),
    deleteTasks: (ids, removeFiles) => service.deleteTasks(ids, removeFiles),
    searchSuggestions: (opts) => service.searchSuggestions(opts),
    taskDetail: (id) => service.taskDetail(id),
    library: (opts) => service.library(opts),
    libraryPage: (a) => service.libraryPage(a),
    taskDetailPage: (a) => service.taskDetailPage(a),
    groupsPage: (a) => service.groupsPage(a),
    analyticsPage: (a) => service.analyticsPage(a),
    wikiSourcesPage: (a) => service.wikiSourcesPage(a),
    craftOverview: () => service.craftOverview(), craftPagesPage: (a) => service.craftPagesPage(a), craftDetail: (id) => service.craftDetail(id), craftToggle: (a) => service.craftToggle(a), craftProbe: (t) => service.craftProbe(t), craftBuild: () => service.craftBuild(),
    summaryListPage: (a) => service.summaryListPage(a),
    fileDetail: (id) => service.fileDetail(id),
    slideDetail: (id) => service.slideDetail(id),
    related: (id) => service.related(id),
    appVersion: () => app.getVersion(),
    notesI18n: (id) => service.notesI18n(id),
    translateNotes: (id, opts) => service.translateNotes(id, opts),
    writeBackNotes: (id, opts) => service.writeBackNotes(id, opts),
    categories: (opts) => service.categories(opts),
    groups: (opts) => service.groups(opts),
    rescanGroups: () => service.rescanGroups(),
    pptAgentTasks: () => service.pptAgentTasks(),
    taskTree: (id) => service.taskTree(id),
    dirFiles: (id, dir) => service.dirFiles(id, dir),
    pptAgentRun: (opts) => service.pptAgentRun(opts),
    pptAgentSetScopes: (ids) => service.pptAgentSetScopes(ids),
    pptAgentSetConfig: (patch) => service.pptAgentSetConfig(patch),
    pptAgentTest: (patch) => service.pptAgentTest(patch),
    pptAgentTaskFiles: (id, kind) => service.pptAgentTaskFiles(id, kind),
    search: (q, opts) => service.searchQuery(q, opts),
    searchHistory: (opts) => service.searchHistory(opts),
    searchHistoryResult: (id) => service.searchHistoryResult(id),
    searchHistoryDelete: (ids) => service.searchHistoryDelete(ids),
    searchHistoryClear: () => service.searchHistoryClear(),
    answer: (q, ids) => service.ragAnswer(q, ids),
    exportSlides: (ids, out, opts) => service.exportSlides(ids, out, opts),
    // 全景图（v3.29）
    panoList: () => service.pano.list(),
    panoGet: (id) => service.pano.get(id),
    panoState: () => service.pano.state(),
    panoBuild: (opts) => service.panoBuild(opts || {}),
    lastRun: (kind, o) => service.lastRun(kind, o),
    panoCancel: () => service.pano.cancel(),
    panoTranslate: (id, opts) => { service.pano.translateLater(id, opts || {}); return service.pano.trState(service.pano.load(id)); }, // 只加入后台队列，不等翻译完成（v3.34）
    // 异步任务中心（v3.34）
    jobsList: () => service.jobs.list(),
    gsSync: (push) => { service.gs.sync(push); return true; },
    gsSearch: (q, o) => service.gs.search(q, o || {}),
    gsOpen: (r) => service.gs.open(r || {}),
    jobsAct: (ids, action) => service.jobs.actAll([].concat(ids || []), action),
    jobsRemove: (ids) => service.jobs.remove(ids || []),
    dataRev: () => service.dataRev(),
    panoExport: (id, opts) => service.pano.export(id, opts || {}),
    panoDelete: (ids) => service.pano.remove(ids || []),
    panoRead: (id, nodeIds) => service.pano.markRead(id, nodeIds || null),
    panoArchSvg: (id, kind, lang, opts) => service.pano.archSvg(id, kind, lang, opts || {}),
    mdExportFiles: (ids) => service.mdExportFiles(ids),
    mdExportResolve: (ids) => service.mdExportResolve(ids),
    mdExport: (items, opts) => service.mdExport(items, opts),
    getConfig: () => service.getConfig(),
    setConfig: (patch) => service.setConfig(patch),
    engines: (force) => service.office.detect(force),
    buildEmbeddings: (force) => service.buildEmbeddings(force),
    rebuild: () => service.rebuildAll(),
    repairText: () => service.repairTextEncoding(),
    aiState: () => service.ai.state(),
    logTail: (n) => logger.tail(n),
    logClear: () => service.logClear(),
    logPath: () => logger.file,
    // 导出运行日志：lines 为界面上筛选后的行；不传时复制完整日志文件
    exportLog: (out, lines) => {
      if (Array.isArray(lines)) fs.writeFileSync(out, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
      else fs.copyFileSync(logger.file, out);
      return { path: out, size: fs.statSync(out).size };
    },
    clientLog: (level, msg) => {
      if (level === 'trace') { crashlog.crumb('界面', msg); const m = /^打开页面 (\S+)/.exec(msg); if (m) uiView = m[1]; return true; }
      if (level === 'error') crashlog.crumb('界面出错', String(msg).split('\n')[0]);
      return logger.write(level === 'error' ? 'ERROR' : level === 'warn' ? 'WARN' : 'INFO', 'ui', msg);
    },
    selectDir: async (title, single) => {
      const r = await dialog.showOpenDialog(win, { title: title || '选择要解析的 PPT / Word 目录', properties: single ? ['openDirectory', 'createDirectory'] : ['openDirectory', 'multiSelections'] });
      return r.canceled ? [] : r.filePaths;
    },
    // 保存对话框：按用途（key）记住上一次选择的目录
    saveFile: async (defaultName, kind = 'pptx', key = 'export') => {
      const filters = kind === 'md' ? [{ name: 'Markdown', extensions: ['md'] }] : kind === 'docx' ? [{ name: 'Word', extensions: ['docx'] }] : kind === 'html' ? [{ name: 'HTML', extensions: ['html'] }] : kind === 'svg' ? [{ name: 'SVG 图片', extensions: ['svg'] }] : kind === 'png' ? [{ name: 'PNG 图片', extensions: ['png'] }] : kind === 'log' ? [{ name: '日志', extensions: ['log', 'txt'] }] : kind === 'txt' ? [{ name: '文本', extensions: ['txt'] }] : [{ name: 'PowerPoint', extensions: ['pptx'] }];
      const b = readBootstrap();
      const last = (b.lastDirs || {})[key];
      const dir = last && fs.existsSync(last) ? last : app.getPath('documents');
      const r = await dialog.showSaveDialog(win, { title: key === 'convert' ? '保存处理结果' : '导出', defaultPath: path.join(dir, defaultName), filters });
      if (r.canceled) return null;
      writeBootstrap({ ...readBootstrap(), lastDirs: { ...(b.lastDirs || {}), [key]: path.dirname(r.filePath) } });
      return r.filePath;
    },
    // 帮助 → 需求文档：把内置的需求文档（随版本打包）另存一份
    saveRequirementsDoc: async (kind = 'docx') => {
      const ext = kind === 'md' ? 'md' : 'docx';
      const src = path.join(__dirname, '..', 'docs', `需求文档.${ext}`);
      if (!fs.existsSync(src)) throw new Error('未找到内置的需求文档');
      const out = await api.saveFile(`PPT智能体需求文档_v${app.getVersion()}.${ext}`, ext, 'reqdoc');
      if (!out) return null;
      fs.copyFileSync(src, out);
      return out;
    },
    openPath: (p) => { service.recordOpenPath(p); return shell.openPath(p); },
    analytics: (opts) => service.analytics(opts),
    showItem: (p) => shell.showItemInFolder(p),
    openDataDir: () => shell.openPath(service.dataDir),
  };

  const SLOW_IPC = Number(process.env.PPTA_SLOW_IPC) || 0; // 测试用：模拟主进程很慢（毫秒），检查界面不等数据也能打开
  const PERF = process.env.PPTA_PERF === '1' ? (global.__pptaPerf = []) : null;
  // 崩溃报告中的“最近操作”：轮询类接口不记
  const QUIET_IPC = new Set(['lastRun', 'userActivity', 'clientLog', 'memInfo', 'wikiState', 'workState', 'summaryState', 'notesGenState', 'trashCount', 'snapInfo', 'logTail', 'mcpSummary', 'mcpList', 'getConfig', 'jobsList', 'gsSync', 'gsSearch', 'gsOpen', 'dataRev', 'slideDetail', 'readMedia', 'thumb']);
  const SECRET_IPC = new Set(['pptAgentSetConfig', 'pptAgentTest', 'pptAgentModels', 'setConfig', 'mcpSave', 'mcpPreview', 'mcpImport', 'mcpEnable']); // 参数里可能有密钥：崩溃报告只记接口名
  const argBrief = (a) => { if (!a || !a.length) return ''; try { const t = JSON.stringify(a); return `(${t.length > 120 ? t.slice(0, 120) + '…' : t.slice(1, -1)})`; } catch { return ''; } };
  apiReadyResolve(async (_e, method, args) => {
    const fn = api[method];
    if (!fn) throw new Error('未知接口 ' + method);
    const t0 = Date.now(); lastCall = method;
    if (SLOW_IPC) await new Promise((r) => setTimeout(r, SLOW_IPC));
    if (!QUIET_IPC.has(method)) crashlog.crumb('接口', `${method}${SECRET_IPC.has(method) ? '' : argBrief(args)}`);
    try {
      const r = await fn(...(args || []));
      // 性能剖析（只在 PPTA_PERF=1 时）：记录每个接口的耗时与返回数据大小
      if (PERF) { let bytes = 0; try { bytes = r === undefined ? 0 : JSON.stringify(r).length; } catch { bytes = -1; } PERF.push({ method, ms: Date.now() - t0, bytes, at: t0 }); if (PERF.length > 5000) PERF.splice(0, 1000); }
      return r;
    } catch (e) {
      logger.child('ipc').error(`接口 ${method} 出错`, e);
      crashlog.crumb('出错', `${method}：${e && e.message}`);
      throw e;
    } finally {
      // 记录慢接口，便于定位“卡顿”（大批量文件时）
      const ms = Date.now() - t0;
      if (ms > 1000 && !['mcpTest', 'mcpPickFile', 'mcpExport', 'wikiQuery', 'selectDir', 'selectFiles', 'saveFile', 'confirm'].includes(method)) logger.child('ipc').warn(`接口 ${method} 耗时 ${ms}ms`);
    }
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [{ label: '打开数据目录', click: () => shell.openPath(service.dataDir) }, { type: 'separator' }, { role: 'quit', label: '退出' }] },
    { label: '视图', submenu: [{ role: 'reload', label: '刷新' }, { role: 'toggleDevTools', label: '开发者工具' }, { type: 'separator' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'togglefullscreen', label: '全屏' }] },
  ]));
  autoStartRefresh();
  if (launchedAtLogin) logger.child('app').info(`开机自动启动${startHidden && tray ? '（最小化到图标栏）' : ''}`);
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('before-quit', () => { quitting = true; });
// 右键菜单（v3.37）：选中的文字可以复制，输入框可以剪切 / 粘贴 / 全选；没有可做的事时不弹出
app.on('web-contents-created', (_e, wc) => wc.on('context-menu', (_ev, p) => {
  const f = p.editFlags || {}; const has = !!String(p.selectionText || '').trim();
  const items = p.isEditable
    ? [{ role: 'cut', label: '剪切', enabled: !!f.canCut && has }, { role: 'copy', label: '复制', enabled: has }, { role: 'paste', label: '粘贴', enabled: !!f.canPaste }, { type: 'separator' }, { role: 'selectAll', label: '全选' }]
    : has ? [{ role: 'copy', label: '复制' }] : [];
  if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || undefined });
}));
// 退出时结束程序启动的全部外部进程（PowerShell / Word / PowerPoint / LibreOffice / pdftoppm / ffmpeg / AI 脚本），
// app.exit()（切换数据目录后重启）不触发 will-quit，由 process 'exit' 兜底
const killChildren = () => { try { require('./core/base/procs').killAll(); } catch { /* ignore */ } };
app.on('will-quit', killChildren);
process.on('exit', killChildren);
app.on('window-all-closed', () => {
  if (booting) return; // 启动选择数据目录的窗口关闭后才创建主窗口
  if (logger) logger.child('app').info('程序退出（关闭窗口）');
  killChildren();
  if (service) service.close();
  app.quit();
});
