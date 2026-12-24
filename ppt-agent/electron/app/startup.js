'use strict';
// 启动设置：图形加速、开机启动（设置 → 启动；右下角图标菜单也能切换）
const { app } = require('electron');
const ctx = require('./ctx');
const boot = require('./bootstrap');

let onChange = () => {}; // 状态变化后刷新托盘菜单

// ---------- 图形加速（v3.40.1）：显卡驱动异常会让窗口一直黑屏 ----------
// GPU 进程反复退出时自动关闭（写在 bootstrap.json 的 gpuOff），也可手动切换，重启后生效
let gpuOff = false; // 这次启动时的状态
/** 必须在程序就绪之前调用 */
function applyGpu() { gpuOff = !!boot.read().gpuOff; if (gpuOff) app.disableHardwareAcceleration(); }
const gpuInfo = () => ({ on: !boot.read().gpuOff, active: !gpuOff });
function gpuSet(on) {
  boot.update((b) => { if (on) delete b.gpuOff; else b.gpuOff = true; });
  ctx.log().info(`图形加速：${on ? '开启' : '关闭'}（重启后生效）`);
  onChange();
  return gpuInfo();
}

// ---------- 开机启动（v3.28） ----------
// Windows 写当前用户的“启动”登记项（便携版登记 exe 本身的位置 PORTABLE_EXECUTABLE_FILE），带 --autostart 参数；
// 意愿记在 bootstrap.json 的 autoStart / autoStartHidden；程序位置变了（便携版移动了文件夹）启动时重新登记。测试用 PPTA_FAKE_LOGIN_ITEM=1
const ARG = '--autostart';
const launchedAtLogin = process.argv.includes(ARG);
const exe = () => process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
const fake = () => process.env.PPTA_FAKE_LOGIN_ITEM === '1';
const supported = () => fake() || (app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin'));
function loginItemOn() {
  if (fake()) { const f = boot.read().fakeLoginItem; return !!(f && f.on && f.path === exe()); }
  try { return !!app.getLoginItemSettings({ path: exe(), args: [ARG] }).openAtLogin; } catch { return false; }
}
function setLoginItem(on) {
  if (fake()) boot.update((b) => { b.fakeLoginItem = { on: !!on, path: exe(), args: [ARG] }; });
  else app.setLoginItemSettings({ openAtLogin: !!on, path: exe(), args: [ARG] });
}
const hiddenAtLogin = () => boot.read().autoStartHidden !== false;
const autoStartInfo = () => ({ supported: supported(), enabled: supported() && loginItemOn(), wanted: !!boot.read().autoStart, hidden: hiddenAtLogin(), exe: exe(), launchedAtLogin, portable: !!process.env.PORTABLE_EXECUTABLE_FILE });
function autoStartSet({ enabled, hidden } = {}) {
  if (!supported()) throw new Error('当前运行方式不支持开机启动');
  if (enabled !== undefined) {
    setLoginItem(!!enabled);
    ctx.log().info(`开机启动：${enabled ? '已开启' : '已关闭'}（${exe()}）`);
  }
  boot.update((b) => { if (enabled !== undefined) b.autoStart = !!enabled; if (hidden !== undefined) b.autoStartHidden = !!hidden; });
  onChange();
  return autoStartInfo();
}
/** 启动时核对：想要开机启动但登记的不是当前位置（便携版换了文件夹）→ 重新登记 */
function autoStartRefresh() {
  try {
    if (!boot.read().autoStart || !supported() || loginItemOn()) return;
    setLoginItem(true);
    ctx.log().info(`开机启动：程序位置已变化，已重新登记为 ${exe()}`);
  } catch (e) { ctx.log().warn('开机启动登记失败', e); }
}

module.exports = {
  applyGpu, gpuInfo, gpuSet, gpuIsOff: () => gpuOff,
  launchedAtLogin, hiddenAtLogin, autoStartInfo, autoStartSet, autoStartRefresh,
  onChange: (f) => { onChange = f; },
};
