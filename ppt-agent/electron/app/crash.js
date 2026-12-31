'use strict';
// 运行日志与崩溃报告（v3.25）：唯一的日志放在程序（exe）同级目录，程序一启动就打开；崩溃 / 异常 / 上次没有正常退出都写成崩溃报告
const { app, crashReporter } = require('electron');
const crashlog = require('../core/base/crashlog');
const ctx = require('./ctx');
const boot = require('./bootstrap');
const startup = require('./startup');
const win = require('./window');

/** 崩溃报告里写明当时在做什么 */
function context() {
  const c = { 界面页面: ctx.uiView }, s = ctx.service;
  if (!s) return { ...c, 阶段: '启动中（资料库尚未打开）' };
  try {
    c.数据目录 = s.dataDir;
    const run = [...s.runningSet]; if (run.length) c.正在解析的任务 = run.map((id) => { const t = s.store.getTaskLite(id); return t ? `#${id} ${t.name}（${t.done || 0}/${t.total || 0}）` : `#${id}`; }).join('，');
    if (s.queue && s.queue.length) c.排队任务 = s.queue.join('，');
    const wj = s.wiki && s.wiki.job; if (wj) c.LLMWiki炼丹 = `${wj.label || '进行中'} ${wj.done || 0}/${wj.total || 0}`;
    const w = s.work && s.work.job; if (w) c.工作模式 = `#${w.runId} ${w.label || '进行中'}`;
    const pj = s.pano && s.pano.job; if (pj) c.全景图 = `${pj.topic || ''} ${pj.label || ''}`;
    const ng = s.notesGen && s.notesGen.job; if (ng) c.讲解词生成 = `${ng.done || 0}/${ng.total || 0}`;
    if (s.summary && s.summary.state) { const ss = s.summary.state(); if (ss && ss.running) c.PPT_Agent总结 = `${ss.current ? ss.current.name || '' : ''}`; }
    c.检索缓存 = s.search && s.search.cache ? '已加载' : '无';
    try { c.全部进程内存MB = Math.round(s.totalMemMB ? s.totalMemMB() : 0); } catch { /* ignore */ }
  } catch (e) { c.取状态出错 = e.message; }
  return c;
}

function install() {
  ctx.logger = require('../core/base/logger');
  let fb = null; try { fb = app.isPackaged ? null : boot.earlyDir(); } catch { /* ignore */ }
  const where = crashlog.logDirFor({ app, fallback: fb });
  ctx.logger.init(where.dir);
  ctx.log().info(`运行日志：${ctx.logger.file}（${where.why}${where.tried.length ? `；不可写：${where.tried.join('、')}` : ''}）`);
  crashlog.install({
    app, logger: ctx.logger, dir: where.dir, version: require('../core/base/version').label.slice(1), crashReporter, getContext: context,
    notify: (msg) => ctx.notice(msg, { kind: 'error', label: '查看日志', link: { type: 'view', view: { type: 'logs' } } }),
  });
  let gpuGone = 0; const uiGone = [];
  app.on('child-process-gone', (_e, d) => {
    if (d.type !== 'GPU' || d.reason === 'clean-exit' || ctx.quitting || startup.gpuIsOff()) return;
    if (++gpuGone < 2 || boot.read().gpuOff) return;
    startup.gpuSet(false);
    ctx.notice('显卡图形加速反复出错，已改为下次启动时关闭，避免界面黑屏', { label: '查看设置', link: { type: 'view', view: { type: 'settings', focus: 'startup' } } });
  });
  // 界面进程意外退出（崩溃 / 内存耗尽 / 被结束）：记录后自动重新加载，不让窗口停在白屏
  app.on('render-process-gone', (_e, wc, d) => {
    if (d.reason === 'clean-exit' || !win.alive() || wc !== ctx.win.webContents) return;
    // 1 分钟内第 3 次退出：不再反复重新加载（窗口会一直黑着），让用户选择怎么处理
    uiGone.push(Date.now()); while (uiGone.length && Date.now() - uiGone[0] > 60000) uiGone.shift();
    if (uiGone.length >= 3) { uiGone.length = 0; win.uiStuck(`界面在 1 分钟内反复退出（${d.reason}）`); return; }
    setTimeout(() => { try { if (win.alive()) ctx.win.reload(); } catch (e) { ctx.log().error('重新加载界面失败', e); } }, 1000);
  });
}

module.exports = { install };
