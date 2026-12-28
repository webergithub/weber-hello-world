'use strict';
// Electron 主进程入口，只写启动顺序：
//   app/   窗口、图标栏、数据目录、启动设置、日志与崩溃报告、事件推送
//   ipc/   界面可以调用的接口（按使用故事线分文件）
//   core/  业务：收资料 → 整理 → 炼知识 → 找与问 → 做 PPT → 交付
process.env.NODE_NO_WARNINGS = '1';
const T0 = Date.now();
const path = require('path');
const { app, BrowserWindow, ipcMain, Menu, net, safeStorage, shell } = require('electron');
const ctx = require('./app/ctx');
const boot = require('./app/bootstrap');
const startup = require('./app/startup');
const tray = require('./app/tray');
const window = require('./app/window');
const monitor = require('./app/monitor');
const protocol = require('./app/protocol');

// 这几项必须在程序就绪之前
protocol.register();
startup.applyGpu();
// 只允许运行一个实例：再次启动时恢复已有窗口（包括已最小化到系统托盘的窗口）
if (!app.requestSingleInstanceLock()) app.quit();
else { app.on('second-instance', () => tray.showWindow()); require('./app/crash').install(); }

app.whenReady().then(async () => {
  if (!ctx.logger) return; // 已有一个实例在运行：本进程正在退出，不能再打开数据库
  let dataDir = boot.resolveDataDir();
  if (boot.shouldAsk(startup.launchedAtLogin)) {
    dataDir = await require('./app/choosedir').chooseDataDir(dataDir);
    if (!dataDir) { app.quit(); return; }
  }
  ctx.booting = false;
  boot.noteDataDir(dataDir);
  monitor.watchStall();

  // v3.40.1：先出界面再打开资料库。资料库很大时打开要几秒，以前这段时间窗口是黑的；现在界面框架与上次的数字先显示出来，先到的调用等着
  let opened; const ready = new Promise((r) => { opened = r; });
  protocol.serve(ready);
  ipcMain.handle('api', async (_e, method, args) => (await ready)(method, args));
  const hidden = startup.launchedAtLogin && startup.hiddenAtLogin();
  if (hidden) tray.create();
  const mounted = new Promise((r) => { ipcMain.once('ui-mounted', r); setTimeout(r, 6000); });
  window.create(hidden && tray.exists(), dataDir);
  window.watchPaint();
  ctx.win.once('closed', () => { if (!ctx.service) app.exit(0); });
  await mounted; const tUi = Date.now();
  try { ctx.service = openLibrary(dataDir); } catch (e) { await window.openFailed(e, dataDir); return; }
  ctx.log().info(`启动耗时：界面显示 ${tUi - T0} 毫秒，打开资料库 ${Date.now() - tUi} 毫秒`);
  ctx.logger.adopt(path.join(dataDir, 'ppt-agent.log')); // 旧版本写在数据目录的日志合并进来，始终只有一份
  ctx.log().info(`PPT智能体 ${require('./core/base/version').label} 启动（Electron ${process.versions.electron}，${process.platform}）`);

  monitor.watchProcs();
  const { buildApi, dispatcher } = require('./ipc');
  require('./app/events').forward(ctx.service);
  ctx.service.startScheduler();
  tray.create();
  opened(dispatcher(buildApi(ctx.service)));
  appMenu();

  monitor.watchMemory();
  monitor.clearDownloadMark();
  setTimeout(() => ctx.service.flushFeedback().catch(() => {}), 15000);
  startup.autoStartRefresh();
  if (startup.launchedAtLogin) ctx.log().info(`开机自动启动${hidden && tray.exists() ? '（最小化到图标栏）' : ''}`);
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) window.create(); });
});

/** 打开资料库，并接上只有主进程才有的能力 */
function openLibrary(dataDir) {
  const { AgentService } = require('./core/service');
  const service = new AgentService(dataDir, { userDir: process.env.PPTA_DATA_DIR ? process.env.PPTA_USER_DIR : app.getPath('userData') }); // 测试、开发用的目录不影响用户自己的大模型设置
  service.appVersion = app.getVersion();
  // 大模型接入层（v3.11）：API Key 用系统加密保存（Windows DPAPI）；请求走 Electron 网络栈（使用系统代理）
  service.ai.llm.box = safeStorage;
  service.ai.llm.fetchImpl = (url, opts) => net.fetch(url, opts);
  // 内存上限按全部进程合计（v3.12）；超过时同时清理界面进程的缓存
  service.totalMemMB = monitor.totalMemMB;
  service.onReleaseMemory = () => { if (window.alive()) { ctx.win.webContents.session.clearCache().catch(() => {}); ctx.send('releaseMemory'); } };
  return service;
}

function appMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [{ label: '打开数据目录', click: () => shell.openPath(ctx.service.dataDir) }, { type: 'separator' }, { role: 'quit', label: '退出' }] },
    { label: '视图', submenu: [{ role: 'reload', label: '刷新' }, { role: 'toggleDevTools', label: '开发者工具' }, { type: 'separator' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'togglefullscreen', label: '全屏' }] },
  ]));
}
// 右键菜单（v3.37）：选中的文字可以复制，输入框可以剪切 / 粘贴 / 全选；没有可做的事时不弹出
app.on('web-contents-created', (_e, wc) => wc.on('context-menu', (_ev, p) => {
  const f = p.editFlags || {}; const has = !!String(p.selectionText || '').trim();
  const items = p.isEditable
    ? [{ role: 'cut', label: '剪切', enabled: !!f.canCut && has }, { role: 'copy', label: '复制', enabled: has }, { role: 'paste', label: '粘贴', enabled: !!f.canPaste }, { type: 'separator' }, { role: 'selectAll', label: '全选' }]
    : has ? [{ role: 'copy', label: '复制' }] : [];
  if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || undefined });
}));

// ---------- 退出：结束程序启动的全部外部进程 ----------
app.on('before-quit', () => { ctx.quitting = true; });
app.on('will-quit', monitor.killChildren);
process.on('exit', monitor.killChildren); // app.exit()（切换数据目录后重启）不触发 will-quit，由它兜底
app.on('window-all-closed', () => {
  if (ctx.booting) return; // 启动选择数据目录的窗口关闭后才创建主窗口
  ctx.log().info('程序退出（关闭窗口）');
  monitor.killChildren();
  if (ctx.service) ctx.service.close();
  app.quit();
});
