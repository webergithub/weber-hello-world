'use strict';
// 崩溃与异常记录（v3.25）：程序运行时在 exe 同级目录写唯一的一份运行日志（ppt-agent.log），
// 主进程未捕获的异常、未处理的 Promise 拒绝、界面进程 / 子进程（GPU、网络、工具进程）意外退出、窗口无响应、
// 以及上次运行没有正常退出（原生崩溃、内存耗尽、被强制结束、断电）都写成一段“崩溃报告”：
// 原因、完整堆栈、版本与系统、内存、运行时长、当时在做什么（页面、任务、后台作业）、最近的操作记录。
const fs = require('fs');
const path = require('path');
const os = require('os');

const CRUMBS_MAX = 40;
const MARKER = 'ppt-agent.running.json';

const st = {
  logger: null, dir: null, marker: null, startedAt: Date.now(), version: '', crumbs: [], context: () => ({}), notify: null, beat: null, reported: 0,
};

const canWrite = (dir) => {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const t = path.join(dir, `.ppta-w-${process.pid}`);
    fs.writeFileSync(t, '');
    fs.unlinkSync(t);
    return true;
  } catch { return false; }
};

/** 日志目录：便携版 exe 所在目录（不是解压出来的临时目录）→ 安装版 exe 所在目录 → 用户目录；开发 / 测试用 PPTA_LOG_DIR 或 fallback */
function logDirFor({ app, fallback }) {
  const cands = [];
  if (process.env.PPTA_LOG_DIR) cands.push({ dir: process.env.PPTA_LOG_DIR, why: '环境变量 PPTA_LOG_DIR' });
  if (process.env.PORTABLE_EXECUTABLE_DIR) cands.push({ dir: process.env.PORTABLE_EXECUTABLE_DIR, why: '程序所在目录（便携版）' });
  if (app && app.isPackaged) cands.push({ dir: path.dirname(process.execPath), why: '程序所在目录' });
  if (fallback) cands.push({ dir: fallback, why: '数据目录（开发运行）' });
  if (app) cands.push({ dir: app.getPath('userData'), why: '用户目录（程序目录不可写）' });
  const tried = [];
  for (const c of cands) { if (canWrite(c.dir)) return { ...c, tried }; tried.push(c.dir); }
  return { dir: os.tmpdir(), why: '临时目录（其他位置都不可写）', tried };
}

const mb = (n) => Math.round((n || 0) / 1048576);
const dur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`; };
const fmtT = (t) => { const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

function snapshot() {
  const u = process.memoryUsage();
  let ctx = {};
  try { ctx = st.context() || {}; } catch (e) { ctx = { 取上下文出错: e.message }; }
  return {
    version: st.version, electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    os: `${os.type()} ${os.release()} ${process.arch}`, cpus: (os.cpus() || []).length, sysMemMB: mb(os.totalmem()), sysFreeMB: mb(os.freemem()),
    heapMB: mb(u.heapUsed), heapTotalMB: mb(u.heapTotal), rssMB: mb(u.rss), externalMB: mb(u.external), arrayBuffersMB: mb(u.arrayBuffers),
    uptime: Date.now() - st.startedAt, startedAt: st.startedAt, portable: !!process.env.PORTABLE_EXECUTABLE_DIR, pid: process.pid, ctx,
  };
}

function errText(err) {
  if (!err) return '（无详细信息）';
  if (err instanceof Error) return `${err.name}: ${err.message}${err.code ? `（code ${err.code}）` : ''}\n堆栈：\n${(err.stack || '').split('\n').slice(1).join('\n') || '（无堆栈）'}`;
  if (typeof err === 'object') { try { return JSON.stringify(err, null, 1).slice(0, 4000); } catch { return String(err); } }
  return String(err);
}

function ctxLines(snap) {
  const c = snap.ctx || {};
  return Object.entries(c).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `  ${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`);
}

/** 写一段崩溃报告（同步写入，进程随后退出也不会丢） */
function report(title, err, extra = {}) {
  st.reported += 1;
  const s = snapshot();
  const lines = [
    `==== 崩溃报告：${title} ====`,
    `原因：${errText(err)}`,
    ...Object.entries(extra).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`),
    `程序：PPT智能体 v${s.version}（Electron ${s.electron} / Chrome ${s.chrome} / Node ${s.node}${s.portable ? '，便携版' : ''}，进程 ${s.pid}）`,
    `系统：${s.os}，${s.cpus} 核，内存 ${s.sysMemMB}MB（剩余 ${s.sysFreeMB}MB）`,
    `主进程内存：JS 堆 ${s.heapMB}/${s.heapTotalMB}MB，RSS ${s.rssMB}MB，外部 ${s.externalMB}MB，ArrayBuffer ${s.arrayBuffersMB}MB`,
    `运行时长：${dur(s.uptime)}（启动于 ${fmtT(s.startedAt)}）`,
    '当时状态：', ...(ctxLines(s).length ? ctxLines(s) : ['  （无）']),
    `最近操作（最近 ${Math.min(st.crumbs.length, 20)} 条，旧 → 新）：`, ...(st.crumbs.slice(-20).map((c) => `  ${fmtT(c.at)} [${c.kind}] ${c.text}`)),
    '==== 报告结束 ====',
  ];
  const text = lines.join('\n');
  if (st.logger) st.logger.write('ERROR', 'crash', text);
  else try { fs.appendFileSync(path.join(st.dir || os.tmpdir(), 'ppt-agent.log'), text + '\n'); } catch { /* ignore */ }
  writeMarker({ lastReport: title });
  return text;
}

/** 记录一条操作（接口调用、打开页面、开始任务等），崩溃时一起写出 */
function crumb(kind, text) {
  st.crumbs.push({ at: Date.now(), kind, text: String(text).slice(0, 200) });
  if (st.crumbs.length > CRUMBS_MAX) st.crumbs.splice(0, st.crumbs.length - CRUMBS_MAX);
}

function writeMarker(more = {}) {
  if (!st.marker) return;
  try {
    const s = snapshot();
    fs.writeFileSync(st.marker, JSON.stringify({ pid: s.pid, version: s.version, startedAt: s.startedAt, beatAt: Date.now(), heapMB: s.heapMB, rssMB: s.rssMB, sysFreeMB: s.sysFreeMB, ctx: s.ctx, crumbs: st.crumbs.slice(-12), ...more }, null, 1));
  } catch { /* ignore */ }
}

/** 上次运行没有正常退出：根据上次留下的运行标记写报告（原生崩溃、内存耗尽、被结束进程、断电时 JS 来不及记录） */
function checkLastRun() {
  if (!st.marker || !fs.existsSync(st.marker)) return null;
  let m = null;
  try { m = JSON.parse(fs.readFileSync(st.marker, 'utf8')); } catch { m = {}; }
  const lines = [
    '==== 上次运行没有正常退出 ====',
    '可能原因：程序崩溃（原生错误 / 内存耗尽）、被任务管理器结束、系统关机或断电。',
    `上次运行：v${m.version || '?'}，进程 ${m.pid || '?'}，启动于 ${m.startedAt ? fmtT(m.startedAt) : '?'}，最后一次记录 ${m.beatAt ? fmtT(m.beatAt) : '?'}（运行约 ${m.startedAt && m.beatAt ? dur(m.beatAt - m.startedAt) : '?'}）`,
    `最后记录的内存：JS 堆 ${m.heapMB ?? '?'}MB，RSS ${m.rssMB ?? '?'}MB，系统剩余 ${m.sysFreeMB ?? '?'}MB`,
    m.lastReport ? `退出前的最后一次报告：${m.lastReport}` : '',
    '当时状态：', ...Object.entries(m.ctx || {}).map(([k, v]) => `  ${k}：${typeof v === 'string' ? v : JSON.stringify(v)}`),
    '最后的操作：', ...((m.crumbs || []).map((c) => `  ${fmtT(c.at)} [${c.kind}] ${c.text}`)),
    '==== 报告结束 ====',
  ].filter((x) => x !== '');
  if (st.logger) st.logger.write('ERROR', 'crash', lines.join('\n'));
  return m;
}

/**
 * 安装崩溃记录。
 * app：Electron app；logger：唯一的运行日志；dir：日志目录；getContext()：当时状态；notify(msg)：通知界面
 */
function configure({ logger, dir, version, getContext, notify }) {
  st.logger = logger; st.dir = dir; st.version = version || ''; st.notify = notify || null;
  if (getContext) st.context = getContext;
  st.marker = path.join(dir, MARKER);
}

function install({ app, logger, dir, version, getContext, notify, crashReporter }) {
  configure({ logger, dir, version, getContext, notify });
  const last = checkLastRun();
  writeMarker();
  st.beat = setInterval(() => writeMarker(), 30000);
  if (st.beat.unref) st.beat.unref();

  process.on('uncaughtException', (e, origin) => {
    report(origin === 'unhandledRejection' ? '主进程未处理的异步错误' : '主进程未捕获的异常', e);
    if (st.notify) try { st.notify(`程序内部出错：${(e && e.message) || e}（已记录到运行日志）`); } catch { /* ignore */ }
  });
  process.on('unhandledRejection', (reason) => {
    report('主进程未处理的 Promise 拒绝', reason);
  });
  process.on('exit', (code) => {
    if (st.logger) st.logger.write(code ? 'ERROR' : 'INFO', 'app', `进程退出（退出码 ${code}，运行 ${dur(Date.now() - st.startedAt)}）`);
    try { fs.unlinkSync(st.marker); } catch { /* ignore */ }
  });
  if (app) {
    app.on('render-process-gone', (_e, wc, d) => {
      report('界面进程意外退出', null, { 原因: d.reason, 退出码: d.exitCode, 页面: (() => { try { return wc.getURL().split('#')[1] || wc.getURL().split('/').pop(); } catch { return ''; } })() });
      if (d.reason !== 'clean-exit' && st.notify) try { st.notify('界面进程意外退出，已自动重新加载（原因已记录到运行日志）'); } catch { /* ignore */ }
    });
    app.on('child-process-gone', (_e, d) => {
      if (d.reason === 'clean-exit') return;
      report(`子进程意外退出（${d.type}）`, null, { 原因: d.reason, 退出码: d.exitCode, 服务: d.serviceName || d.name || '' });
    });
    app.on('browser-window-created', (_e, w) => {
      w.on('unresponsive', () => report('窗口无响应（界面卡住）', null, { 说明: '界面进程超过数秒没有响应' }));
      w.on('responsive', () => { if (st.logger) st.logger.write('INFO', 'crash', '窗口恢复响应'); });
    });
  }
  if (crashReporter) {
    try { crashReporter.start({ uploadToServer: false, compress: false }); } catch { /* ignore */ }
  }
  return { last };
}

module.exports = { install, configure, checkLastRun, report, crumb, logDirFor, snapshot, writeMarker, MARKER };
