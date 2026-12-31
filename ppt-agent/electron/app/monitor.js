'use strict';
// 运行状况：各进程内存、主进程停顿、后台 Office 进程、程序文件的下载标记
const path = require('path');
const { app } = require('electron');
const procs = require('../core/base/procs');
const ctx = require('./ctx');

/**
 * 各进程内存（v3.11）：Electron 程序固定由多个进程组成——主进程（解析、数据库、检索都在这里）、界面（渲染进程）、
 * GPU 进程（界面绘制加速）、网络服务进程（Chromium 自带，单机版不联网也会存在）；解析时另有 PowerShell / LibreOffice 等外部进程。
 */
const PROC_LABEL = { Browser: '主进程（解析 / 数据库 / 检索）', Tab: '界面（窗口内容）', GPU: 'GPU 进程（界面绘制加速）', Utility: '辅助进程', Zygote: '进程孵化器（Linux）' };
const rss = (m) => ((m.memory && m.memory.workingSetSize) || 0) / 1024;
function memInfo() {
  const rows = app.getAppMetrics().map((m) => ({
    pid: m.pid, type: m.type, name: m.serviceName || m.name || '',
    label: m.type === 'Utility' && /network/i.test(m.serviceName || m.name || '') ? '网络服务进程（Chromium 自带）' : PROC_LABEL[m.type] || m.type,
    mb: Math.round(rss(m)), cpu: Math.round(((m.cpu && m.cpu.percentCPUUsage) || 0) * 10) / 10,
  }));
  const ext = procs.state().children.map((c) => ({ pid: c.pid, type: 'External', name: c.name, label: `外部程序：${c.name}`, mb: null, cpu: null }));
  return { rows: [...rows, ...ext], totalMB: rows.reduce((a, r) => a + r.mb, 0), main: process.memoryUsage() };
}
/** 全部进程合计（内存上限按它计算，v3.12） */
const totalMemMB = () => app.getAppMetrics().reduce((a, m) => a + rss(m), 0);

/** 主进程停顿记录：卡住超过 2 秒时写明当时最后在做什么，便于分析（电脑休眠造成的长时间停顿不算） */
function watchStall() {
  let beat = Date.now();
  setInterval(() => {
    const n = Date.now(), gap = n - beat - 500; beat = n;
    if (gap > 2000 && gap < 600000) ctx.log().warn(`主进程停顿 ${(gap / 1000).toFixed(1)} 秒${ctx.lastCall ? `（最近的接口：${ctx.lastCall}）` : ''}`);
  }, 500).unref();
}

/** 内存监控（v3.11）：每分钟检查一次，总内存超过 1.5GB 时把各进程占用写入运行日志，便于定位 */
function watchMemory() {
  const mb = (n) => Math.round(n / 1048576);
  setInterval(() => {
    try {
      const m = memInfo(), u = process.memoryUsage(), s = ctx.service;
      if (m.totalMB > 1536) ctx.log().warn(`内存占用较高：合计 ${m.totalMB}MB（${m.rows.filter((r) => r.mb).map((r) => `${r.label} ${r.mb}MB`).join('，')}）；主进程 JS 堆 ${mb(u.heapUsed)}MB / 外部 ${mb(u.external)}MB / ArrayBuffer ${mb(u.arrayBuffers)}MB；运行中任务 ${s.runningSet.size} 个，检索缓存 ${s.search.cache ? '已加载' : '无'}`);
    } catch { /* ignore */ }
  }, 60000).unref();
}

/** 外部进程登记（v3.10.1）：退出时结束全部外部进程；上次异常退出留下的 Word / PowerPoint 后台进程启动时清理 */
function watchProcs() {
  procs.configure({ file: path.join(app.getPath('userData'), 'office-procs.json'), logger: ctx.log('procs') });
  setTimeout(async () => {
    await procs.cleanupStale().catch(() => 0);
    const others = (await procs.findOrphans().catch(() => [])).filter((o) => !o.ours);
    if (!others.length) return;
    ctx.log('procs').warn(`发现 ${others.length} 个后台 Word / PowerPoint 进程（没有窗口）：${others.map((o) => `${o.image}#${o.pid} ${o.memMB}MB`).join('，')}`);
    ctx.notice(`发现 ${others.length} 个后台运行的 Word / PowerPoint 进程（没有窗口，约 ${others.reduce((a, o) => a + o.memMB, 0)} MB）`, { label: '查看并结束', link: { type: 'view', view: { type: 'settings', focus: 'procs' } } });
  }, 8000);
}
// 退出时结束程序启动的全部外部进程（PowerShell / Word / PowerPoint / LibreOffice / pdftoppm / ffmpeg / AI 脚本）
const killChildren = () => { try { procs.killAll(); } catch { /* ignore */ } };

/** 去掉程序 exe 的下载标记，以后启动不再每次弹出 SmartScreen（便携版为外层 exe） */
function clearDownloadMark() {
  const mark = require('../core/base/winmark').clearDownloadMark(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
  if (mark.result === 'cleared') ctx.log().info(`已去掉程序文件的下载标记（等同于“属性 → 解除锁定”），以后启动不再弹出 SmartScreen：${mark.file}`);
  else if (mark.result === 'failed') ctx.log().warn(`无法去掉程序文件的下载标记（SmartScreen 可能每次启动都会询问，可右键 exe → 属性 → 勾选“解除锁定”）：${mark.error}`);
}

module.exports = { memInfo, totalMemMB, watchStall, watchMemory, watchProcs, killChildren, clearDownloadMark };
