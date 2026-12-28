'use strict';
// 底座：设置、数据目录、启动设置、异步任务、回收站、运行日志、意见反馈、打开文件
const fs = require('fs');
const path = require('path');
const { app, clipboard, nativeTheme, shell } = require('electron');
const crashlog = require('../core/base/crashlog');
const procs = require('../core/base/procs');
const ctx = require('../app/ctx');
const ver = require('../core/base/version');
const boot = require('../app/bootstrap');
const startup = require('../app/startup');
const { memInfo } = require('../app/monitor');
const { applyTheme } = require('../app/events');
const { forward } = require('./forward');
const { selectDir, selectFiles, saveFile } = require('./dialogs');

module.exports = (service) => ({
  ...forward(service, 'getConfig userActivity feedbackStatus testMail logClear trashPut'),
  // 大模型设置只能由 pptAgentSetConfig 修改：别的页面带来的旧设置不能盖掉它（v4.9）
  setConfig: (patch) => { const { pptAgent, llmAt, ai, ...rest } = patch || {}; return service.setConfig(rest); },
  ...forward(service.trash, 'list restore purge', 'trash'),
  ...forward(service.jobs, 'list remove', 'jobs'),
  jobsAct: (ids, action) => service.jobs.actAll([].concat(ids || []), action),
  engines: (force) => service.office.detect(force),
  sendFeedback: (fb) => service.sendFeedback(fb, { version: ver.label }),
  appVersion: () => ver.label,
  systemTheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
  setUiTheme: (t) => { applyTheme(t); return service.setConfig({ uiTheme: t }); },
  clipWrite: (text) => { clipboard.writeText(String(text == null ? '' : text)); return true; },
  // 数据目录与启动设置
  ...forward(boot, { dataDirInfo: 'info', setDataDir: 'change', resetDataDir: 'reset', setDataDirAsk: 'setAsk', removeDataDirHistory: 'forget' }),
  ...forward(startup, 'gpuInfo gpuSet autoStartInfo autoStartSet'),
  // 内存与后台 Office 进程
  memInfo: () => memInfo(),
  officeProcs: () => procs.findOrphans(),
  killOfficeProcs: (list) => procs.killOrphans(list),
  // 运行日志
  logTail: (n) => ctx.logger.tail(n),
  logPath: () => ctx.logger.file,
  /** 导出运行日志：lines 为界面上筛选后的行；不传时复制完整日志文件 */
  exportLog: (out, lines) => {
    if (Array.isArray(lines)) fs.writeFileSync(out, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
    else fs.copyFileSync(ctx.logger.file, out);
    return { path: out, size: fs.statSync(out).size };
  },
  clientLog: (level, msg) => {
    if (level === 'trace') { crashlog.crumb('界面', msg); const m = /^打开页面 (\S+)/.exec(msg); if (m) ctx.uiView = m[1]; return true; }
    if (level === 'error') crashlog.crumb('界面出错', String(msg).split('\n')[0]);
    return ctx.logger.write(level === 'error' ? 'ERROR' : level === 'warn' ? 'WARN' : 'INFO', 'ui', msg);
  },
  // 选择、保存、打开
  selectDir, selectFiles, saveFile,
  openPath: (p) => { service.recordOpenPath(p); return shell.openPath(p); },
  showItem: (p) => shell.showItemInFolder(p),
  openDataDir: () => shell.openPath(service.dataDir),
  /** 帮助 → 需求文档：把内置的需求文档（随版本打包）另存一份 */
  saveRequirementsDoc: async (kind = 'docx') => {
    const ext = kind === 'md' ? 'md' : 'docx';
    const src = path.join(__dirname, '..', '..', 'docs', `需求文档.${ext}`);
    if (!fs.existsSync(src)) throw new Error('未找到内置的需求文档');
    const out = await saveFile(`PPT智能体需求文档_${ver.release}_${ver.version}.${ext}`, ext, 'reqdoc');
    if (out) fs.copyFileSync(src, out);
    return out;
  },
});
