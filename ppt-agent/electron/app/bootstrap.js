'use strict';
// 启动配置 bootstrap.json（用户目录下，与数据目录无关）：当前数据目录与用过的目录、存储空间预估、图形加速、开机启动、各类文件上次保存的位置
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const ctx = require('./ctx');

const file = () => path.join(app.getPath('userData'), 'bootstrap.json');
function read() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } }
function write(b) { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(b, null, 2)); }
/** 读出来改一改再写回去 */
function update(change) { const b = read(); write(change(b) || b); }

const same = (a, b) => path.resolve(a) === path.resolve(b);
const defaultDir = () => path.join(app.getPath('userData'), 'data');
const mustWrite = (d) => { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); };

// ---------- 数据目录 ----------
// 开发运行（未打包）时日志放在数据目录；只用于启动前确定日志位置
const earlyDir = () => process.env.PPTA_DATA_DIR || read().dataDir || defaultDir();

function resolveDataDir() {
  if (process.env.PPTA_DATA_DIR) return process.env.PPTA_DATA_DIR;
  const b = read();
  if (b.dataDir) { try { mustWrite(b.dataDir); return b.dataDir; } catch { /* 指定目录不可用时退回默认 */ } }
  const portable = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portable) {
    const d = path.join(portable, 'PPT智能体数据');
    try { mustWrite(d); return d; } catch { /* 不可写时退回用户目录 */ }
  }
  return defaultDir();
}

// 启动时是否先选择数据目录：未勾选“记住选择”、不是刚刚主动切换目录后的重启；使用环境变量 PPTA_DATA_DIR 时不询问（PPTA_ASK_DIR=1 强制询问）
// v3.4 起选择在加载资料库之前进行；旧版本勾选过“记住选择”的，升级后重新询问一次
function shouldAsk(launchedAtLogin) {
  if (process.env.PPTA_DATA_DIR && process.env.PPTA_ASK_DIR !== '1') return false;
  if (launchedAtLogin) return false; // 开机启动时不弹窗询问，直接用上次的数据目录
  const b = read();
  if (!b.askReset34) {
    b.askReset34 = true;
    if (b.askDataDir === false) delete b.askDataDir;
    try { write(b); } catch { /* ignore */ }
  }
  return b.askDataDir !== false && !b.skipAskOnce;
}

// 记录使用过的数据目录（最多 10 个）；去掉“刚刚主动切换目录、本次不询问”的一次性标记
function noteDataDir(dir) {
  try {
    update((b) => { b.dataDirHistory = [path.resolve(dir), ...(b.dataDirHistory || []).filter((d) => !same(d, dir))].slice(0, 10); delete b.skipAskOnce; });
  } catch { /* ignore */ }
}

// 目录所在磁盘的剩余空间（目录还不存在时取最近的上级目录）
function freeOf(d) {
  let p = path.resolve(d);
  for (let i = 0; i < 30; i++) {
    try { const s = fs.statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { const up = path.dirname(p); if (up === p) return null; p = up; }
  }
  return null;
}
// 存储空间预估（v3.11）：任务第一次执行时估算的需要空间记在 estimates[数据目录].tasks 中，选择数据目录时提示
function spaceNeed(d) {
  const e = (read().estimates || {})[path.resolve(d)];
  const list = e && e.tasks ? Object.values(e.tasks) : [];
  return list.length ? { need: list.reduce((a, t) => a + (t.need || 0), 0), tasks: list.length } : null;
}
function saveEstimate(e) {
  try {
    update((b) => {
      const est = (b.estimates = b.estimates || {}), key = path.resolve(e.dataDir);
      est[key] = est[key] || { tasks: {} };
      est[key].tasks[e.taskId] = { need: e.need, name: e.name, bytesTotal: e.bytesTotal, at: e.at };
    });
  } catch { /* ignore */ }
}
function lastEstimate() {
  let best = null;
  for (const e of Object.values(read().estimates || {})) for (const t of Object.values(e.tasks || {})) if (!best || t.at > best.at) best = t;
  return best;
}
const hasData = (d) => fs.existsSync(path.join(d, 'ppt-agent.db'));
const dirInfo = (d) => ({ dir: d, exists: fs.existsSync(d), hasData: hasData(d), free: freeOf(d), space: spaceNeed(d) });

/** 设置 → 数据目录 */
function info() {
  const b = read(), cur = ctx.service.dataDir;
  const history = (b.dataDirHistory || []).map((d) => ({ dir: d, exists: fs.existsSync(d), hasData: hasData(d), current: same(d, cur) }));
  return { current: cur, free: freeOf(cur), space: spaceNeed(cur), bootstrap: b.dataDir || null, env: process.env.PPTA_DATA_DIR || null, defaultDir: defaultDir(), portable: process.env.PORTABLE_EXECUTABLE_DIR || null, history, ask: b.askDataDir !== false };
}
const restart = () => setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
/** 切换数据目录后重启。mode: 'migrate' 迁移现有数据 | 'use' 直接使用目标目录（已有数据则沿用） */
function change(dir, mode) {
  if (!dir) throw new Error('请选择目录');
  dir = path.resolve(dir);
  mustWrite(dir);
  const cur = path.resolve(ctx.service.dataDir);
  if (dir === cur) return { changed: false };
  if (dir.startsWith(cur + path.sep)) throw new Error('新目录不能位于当前数据目录内部');
  ctx.service.assertIdle('切换目录');
  ctx.log().info(`数据目录切换：${cur} → ${dir}（${mode === 'migrate' ? '迁移数据' : '使用目标目录'}）`);
  if (mode === 'migrate') {
    if (hasData(dir)) throw new Error('目标目录已有数据库，请选择“直接使用该目录”或换一个空目录');
    ctx.service.close();
    for (const f of fs.readdirSync(cur)) fs.cpSync(path.join(cur, f), path.join(dir, f), { recursive: true });
  }
  update((b) => { b.dataDir = dir; b.skipAskOnce = true; });
  restart();
  return { changed: true, restarting: true };
}
function reset() {
  ctx.service.assertIdle('切换目录');
  update((b) => { delete b.dataDir; b.skipAskOnce = true; });
  restart();
  return true;
}
function setAsk(ask) { update((b) => { b.askDataDir = !!ask; }); return true; }
function forget(dir) { update((b) => { b.dataDirHistory = (b.dataDirHistory || []).filter((d) => !same(d, dir)); }); return true; }

module.exports = { read, write, update, same, defaultDir, mustWrite, earlyDir, resolveDataDir, shouldAsk, noteDataDir, saveEstimate, lastEstimate, dirInfo, info, change, reset, setAsk, forget };
