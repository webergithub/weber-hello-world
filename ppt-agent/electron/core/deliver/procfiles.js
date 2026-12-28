'use strict';
// PPT 处理中用过的文件（v4.8，用户要求“对于历史已经上传的文件做罗列和呈现，可以点击复用”）。
// 只记位置，不另存副本：文件移走或删除后不能复用。从列表移除不影响原文件。
const fs = require('fs');
const path = require('path');
const { J } = require('../base/util');

const MAX = 1000, STAT_MS = 1500;
/** 文件信息；网络位置长时间没有响应时返回 undefined（不当作不存在） */
const statOf = (p) => Promise.race([fs.promises.stat(p).catch((e) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : undefined)), new Promise((r) => { const t = setTimeout(r, STAT_MS); if (t.unref) t.unref(); })]);

class ProcFiles {
  constructor(svc) {
    this.svc = svc; const has = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'proc_files'").get();
    this.db.exec('CREATE TABLE IF NOT EXISTS proc_files (path TEXT PRIMARY KEY, name TEXT, size INTEGER, slides INTEGER, first_at INTEGER, last_at INTEGER)');
    if (!has) this.backfill();
  }
  get db() { return this.svc.store.db; }
  /** 升级后第一次打开：从以前的任务与处理历史中补出用过的文件 */
  backfill() {
    const seen = new Map(); const add = (p, at) => { if (!p) return; const x = seen.get(p); if (!x) seen.set(p, [at, at]); else { x[0] = Math.min(x[0], at); x[1] = Math.max(x[1], at); } };
    for (const r of this.db.prepare('SELECT at, opts FROM proc_tasks').all()) for (const x of J(r.opts, {}).items || []) add(x.path, r.at);
    for (const r of this.db.prepare('SELECT at, sources FROM convert_history').all()) for (const x of J(r.sources, []) || []) add(x.path, r.at);
    const ins = this.db.prepare('INSERT OR IGNORE INTO proc_files(path, name, first_at, last_at) VALUES (?, ?, ?, ?)');
    this.svc.store.tx(() => { for (const [p, [a, b]] of seen) ins.run(p, path.basename(p), a, b); });
  }
  /** 加入“处理”时记一次 */
  use({ path: p, size = null, slides = null }) {
    p = path.resolve(p); const now = Date.now();
    this.db.prepare('INSERT INTO proc_files(path, name, size, slides, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, slides = excluded.slides, last_at = excluded.last_at').run(p, path.basename(p), size, slides, now, now);
    return true;
  }
  async list() {
    const times = new Map(); // 处理过几次
    for (const r of this.db.prepare("SELECT opts FROM proc_tasks WHERE status = 'done'").all()) for (const p of new Set((J(r.opts, {}).items || []).map((x) => x.path))) times.set(p, (times.get(p) || 0) + 1);
    const rows = this.db.prepare('SELECT * FROM proc_files ORDER BY last_at DESC LIMIT ?').all(MAX);
    return Promise.all(rows.map(async (r) => { const st = await statOf(r.path); return { ...r, dir: path.dirname(r.path), size: st ? st.size : r.size, times: times.get(r.path) || 0, exists: st !== null }; }));
  }
  remove(paths = []) {
    const q = paths.map(() => '?').join(','); if (!q) return true;
    const snap = this.svc.trash.snap('proc_files', `path IN (${q})`, paths); if (!snap.rows.length) return true;
    this.svc.trash.put({ kind: 'procFiles', title: snap.rows.length === 1 ? `上传过的文件：${snap.rows[0].name}` : `${snap.rows.length} 个上传过的文件`, detail: '只是列表中的记录，不含原文件', rows: [snap] });
    this.db.prepare(`DELETE FROM proc_files WHERE path IN (${q})`).run(...paths); return true;
  }
}

module.exports = { ProcFiles };
