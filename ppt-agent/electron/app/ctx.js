'use strict';
// 主进程各部分共用的状态：窗口、业务服务、日志；其余状态由各模块自己保存
const NO_LOG = { debug() {}, info() {}, warn() {}, error() {} };

const ctx = {
  win: null, // 主窗口
  service: null, // 业务服务（AgentService），资料库打开后才有
  logger: null, // 运行日志；没有取得单实例锁的进程不打开日志
  quitting: false, // 正在退出：关闭窗口不再询问
  booting: false, // 正在显示“选择数据目录”窗口：它关闭后程序不退出
  uiView: '', // 界面当前页面（崩溃报告用）
  lastCall: '', // 最近开始执行的接口（停顿记录用）
  log: (tag = 'app') => (ctx.logger ? ctx.logger.child(tag) : NO_LOG),
  /** 发给界面 */
  send: (channel, data) => { if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(channel, data); },
  /** 界面右下角的提示 + 通知管理 */
  notice: (msg, o = {}) => ctx.send('appNotice', { msg, kind: 'warn', cat: '系统', ...o }),
};

module.exports = ctx;
