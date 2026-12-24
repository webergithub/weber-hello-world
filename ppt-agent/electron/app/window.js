'use strict';
// 主窗口：创建、关闭与退出、界面显示不出来时的处理
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } = require('electron');
const crashlog = require('../core/base/crashlog');
const ctx = require('./ctx');
const boot = require('./bootstrap');
const startup = require('./startup');
const tray = require('./tray');

const PREFS = { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true };
const BG = (dark) => (dark ? '#0f1115' : '#f5f6f8');
const alive = () => !!ctx.win && !ctx.win.isDestroyed();
/** 打开界面；hash 用于启动时的“选择数据目录”窗口 */
const loadUi = (w, hash) => {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) w.loadURL(devUrl + (hash ? `#${hash}` : '')); else w.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), hash ? { hash } : undefined);
};

function create(hidden = false, dataDir = ctx.service && ctx.service.dataDir) {
  // 底色跟随主题（以前固定为近黑色，内容没出来时看起来就是黑屏）；画出第一屏后再显示窗口，最多等 1.5 秒
  let theme = 'system'; try { theme = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).uiTheme || 'system'; } catch { /* 新的数据目录 */ }
  const dark = theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors);
  const w = new BrowserWindow({
    width: 1480, height: 920, minWidth: 1100, minHeight: 680, show: false,
    title: 'PPT智能体', backgroundColor: BG(dark), autoHideMenuBar: true,
    // 数据目录的标识：界面保存的清单 / 数字按数据目录区分（v3.34）
    webPreferences: { ...PREFS, additionalArguments: [`--ppta-data=${dataDir ? crypto.createHash('sha1').update(path.resolve(dataDir)).digest('hex').slice(0, 10) : ''}`] },
  });
  ctx.win = w;
  const showNow = () => { if (!hidden && !w.isDestroyed() && !w.isVisible()) w.show(); };
  w.once('ready-to-show', showNow); setTimeout(showNow, 1500);
  loadUi(w);
  w.webContents.on('did-fail-load', (_e, code, desc, url, main) => { if (main && code !== -3) ctx.log().error(`界面加载失败：${desc}（${code}）${url}`); });
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.on('closed', () => { ctx.win = null; });
  // 关闭窗口：询问“完全退出”还是“最小化到系统托盘”，可记住选择
  w.on('close', (e) => {
    if (ctx.quitting || !ctx.service) return;
    e.preventDefault();
    askClose();
  });
}

// ---------- 关闭与退出 ----------
let asking = false;
async function askClose() {
  if (asking) return;
  const { service } = ctx;
  const action = service.getConfig().closeAction || 'ask';
  if (action === 'minimize') { tray.hideWindow(); return; }
  if (action === 'quit') { await confirmQuit(); return; }
  asking = true;
  try {
    const running = service.running ? '\n\n当前有解析任务正在运行；完全退出后，下次启动可点击“继续”从断点继续。' : '';
    const r = await dialog.showMessageBox(ctx.win, {
      type: 'question', title: '退出 PPT智能体', message: '要完全关闭程序，还是最小化到右下角图标栏？',
      detail: '最小化后程序继续在后台运行（解析任务不中断）：单击右下角图标栏中的 PPT智能体 图标即可恢复，右击图标可完全退出。' + running,
      buttons: ['最小化到图标栏', '完全退出', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      checkboxLabel: '记住我的选择（可在“设置”中修改）', checkboxChecked: false,
    });
    if (r.response === 2) return;
    const choice = r.response === 0 ? 'minimize' : 'quit';
    if (r.checkboxChecked) service.setConfig({ closeAction: choice });
    ctx.log().info(`关闭窗口：用户选择${choice === 'minimize' ? '最小化到系统托盘' : '完全退出'}${r.checkboxChecked ? '（已记住）' : ''}`);
    if (choice === 'minimize') tray.hideWindow(); else await confirmQuit(true);
  } finally { asking = false; }
}

const pauseRunning = () => { for (const id of [...ctx.service.runningSet]) try { ctx.service.pauseTask(id); } catch { /* ignore */ } };
async function confirmQuit(skipAsk = false) {
  const { service } = ctx;
  if (service && service.running && !skipAsk) {
    const r = await dialog.showMessageBox(ctx.win, { type: 'warning', title: '退出', message: '有解析任务正在运行，确定退出？', detail: '退出后任务会中断，下次启动可点击“继续”从断点继续。', buttons: ['退出', '取消'], defaultId: 1, cancelId: 1, noLink: true });
    if (r.response !== 0) return;
  }
  if (service && service.running) { pauseRunning(); ctx.log().info('退出前中断正在运行的任务（可继续）'); }
  ctx.quitting = true;
  tray.destroy();
  app.quit();
}
function relaunch() {
  if (ctx.service) pauseRunning();
  ctx.quitting = true; app.relaunch(); app.quit();
}

// ---------- 界面显示不出来（v3.40.1） ----------
/** 用系统对话框（不依赖网页绘制）说明，并给出办法，不停在黑屏 */
let stuck = false;
async function uiStuck(why) {
  if (stuck || ctx.quitting || !alive()) return;
  stuck = true;
  const gpuOff = startup.gpuIsOff();
  crashlog.report('界面显示不出来', null, { 原因: why, 图形加速: gpuOff ? '已关闭' : '开启' });
  const off = { label: '关闭图形加速并重启', run: () => { startup.gpuSet(false); relaunch(); } }, again = { label: '重新启动程序', run: relaunch };
  const reload = { label: '重新加载界面', run: () => alive() && ctx.win.reload() }, wait = { label: '继续等待', run: () => {} };
  const list = [gpuOff ? again : off, reload, wait];
  const running = ctx.service && ctx.service.running ? '\n\n重启会中断正在执行的任务，之后可点击“继续”从断点继续。' : '';
  try {
    const r = await dialog.showMessageBox({ type: 'warning', title: 'PPT智能体', message: '界面没有显示出来', detail: `${why}${running}\n\n运行日志：${ctx.logger.file}`, buttons: list.map((x) => x.label), defaultId: 0, cancelId: list.length - 1, noLink: true });
    list[r.response].run();
  } finally { stuck = false; }
}
/** 窗口在最前面、20 秒还没有画出第一帧 → 界面卡住或显卡驱动异常 */
function watchPaint() {
  let painted = false, n = 0; const t0 = Date.now();
  ipcMain.on('ui-painted', () => { painted = true; });
  const t = setInterval(() => {
    if (painted || ctx.quitting || !alive()) { clearInterval(t); return; }
    if (!ctx.win.isVisible() || ctx.win.isMinimized() || !ctx.win.isFocused()) { n = 0; return; } // 看不见的窗口本来就不绘制
    if (++n >= 10) { clearInterval(t); uiStuck(`窗口打开 ${Math.round((Date.now() - t0) / 1000)} 秒仍没有画出内容`); }
  }, 2000); // 按次数计，主进程自己停顿的时间不算在内
}
/** 资料库打不开：说明原因，可以重试或换一个数据目录，不再停在没有反应的窗口 */
async function openFailed(e, dataDir) {
  crashlog.report('打开资料库失败', e, { 数据目录: dataDir });
  const r = await dialog.showMessageBox(alive() ? ctx.win : undefined, { type: 'error', title: 'PPT智能体', message: '资料库打不开', detail: `${dataDir}\n\n${(e && e.message) || e}\n\n详细原因已写入运行日志：${ctx.logger.file}`, buttons: ['重试', '选择其他数据目录', '退出'], defaultId: 0, cancelId: 2, noLink: true });
  if (r.response === 1) boot.update((b) => { delete b.askDataDir; delete b.skipAskOnce; });
  if (r.response !== 2) app.relaunch();
  app.exit(0);
}

module.exports = { PREFS, BG, loadUi, alive, create, confirmQuit, uiStuck, watchPaint, openFailed };
