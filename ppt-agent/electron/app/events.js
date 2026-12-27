'use strict';
// 主进程 → 界面：日志、任务进度合并后分批推送，其余事件原样转发
const { nativeTheme } = require('electron');
const ctx = require('./ctx');
const boot = require('./bootstrap');
const tray = require('./tray');

const FORWARD = 'library searchProgress wiki appIndex wikiAsk wikiLint deck pptProc pptFix mdExport pano panoLang jobs work mcp notesGen trash trashRestore watch'.split(' ');

const applyTheme = (t) => { nativeTheme.themeSource = t === 'dark' || t === 'light' ? t : 'system'; };

function forward(service) {
  const { send } = ctx;
  // 日志批量推送
  let pending = [];
  ctx.logger.on('line', (l) => { pending.push(l); });
  setInterval(() => { if (pending.length) { send('log', pending); pending = []; } }, 400);

  // 任务 / 进度事件合并后每 120ms 推送一次：上万个文件时逐个推送会让界面来不及处理而假死。
  // 同一任务只推最新状态；逐页预览事件（slide）每批每个任务最多保留最近 12 条，其余事件全部保留。
  let taskBuf = new Map(), progBuf = [], timer = null, running;
  const flush = () => {
    timer = null;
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
  const soon = () => { if (!timer) timer = setTimeout(flush, 120); };
  service.on('task', (t) => { taskBuf.set(t.id, t); soon(); if (service.running !== running) { running = service.running; tray.updateMenu(); } });
  service.on('progress', (p) => { progBuf.push(p); soon(); });

  for (const e of FORWARD) service.on(e, (d) => send(e, d));
  service.on('notice', (n) => send('appNotice', n)); // 解析任务的提示（空间不足等，v3.11）
  service.on('spaceEstimate', boot.saveEstimate);
  service.summary.on('update', (st) => { send('plugin', st); service.jobs.touch(true); });
  service.summary.on('notice', (n) => send('pluginNotice', n));

  applyTheme(service.getConfig().uiTheme);
  nativeTheme.on('updated', () => send('systemTheme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light'));
}

module.exports = { forward, applyTheme };
