'use strict';
// 右下角图标栏：单击 / 双击恢复窗口，右键菜单可以彻底退出；关闭窗口时可以最小化到这里继续运行
const path = require('path');
const { BrowserWindow, Menu, Tray, nativeImage } = require('electron');
const ctx = require('./ctx');
const startup = require('./startup');

let tray = null;
let hinted = false; // 第一次最小化时提示一下窗口去哪了

function showWindow() {
  const w = ctx.win || BrowserWindow.getAllWindows()[0]; // 启动时还在“选择数据目录”窗口
  if (!w) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}

function create() {
  if (tray) return;
  try {
    let img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray.png'));
    if (process.platform === 'win32') img = img.resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('PPT智能体');
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
    updateMenu();
  } catch (e) { ctx.log().warn('创建系统托盘图标失败', e); }
}

function updateMenu() {
  if (!tray) return;
  const { service } = ctx;
  const running = service && service.running ? service.store.getTaskLite(service.running) : null;
  const attempt = (what, f) => { try { f(); } catch (e) { ctx.log().warn(`${what}失败`, e); } };
  const auto = startup.autoStartInfo();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主窗口', click: showWindow },
    ...(running ? [{ label: `正在解析：${running.name}`, enabled: false }] : []),
    { type: 'separator' },
    ...(auto.supported ? [{ label: '开机时自动启动', type: 'checkbox', checked: auto.enabled, click: (mi) => attempt('开机启动设置', () => startup.autoStartSet({ enabled: mi.checked })) }, { type: 'separator' }] : []),
    { label: '使用图形加速（界面黑屏时取消勾选，重启后生效）', type: 'checkbox', checked: startup.gpuInfo().on, click: (mi) => attempt('保存图形加速设置', () => startup.gpuSet(mi.checked)) },
    { label: '完全退出', click: () => { showWindow(); require('./window').confirmQuit(); } },
  ]));
  tray.setToolTip(running ? `PPT智能体 · 正在解析：${running.name}` : 'PPT智能体');
}
startup.onChange(updateMenu);

/** 最小化到图标栏：隐藏窗口，程序与解析任务继续在后台运行 */
function hideWindow() {
  create();
  if (!tray) { ctx.win.minimize(); return; }
  ctx.win.hide();
  if (!hinted && process.platform === 'win32') {
    hinted = true;
    try { tray.displayBalloon({ title: 'PPT智能体 仍在运行', content: '已最小化到右下角图标栏。单击图标恢复窗口，右击图标可完全退出。' }); } catch { /* ignore */ }
  }
}

module.exports = { create, updateMenu, showWindow, hideWindow, exists: () => !!tray, destroy: () => { if (tray) { tray.destroy(); tray = null; } } };
