'use strict';
// 异步任务中心（v3.34，运行日志 → ⏱ 异步任务）：后台进行的一切工作都登记在这里，可以暂停 / 继续 / 强制关闭 / 重新启动。
// 两类：
//   1. 各模块自己执行的任务：开始时 track(kind, {...}) 取得句柄 h，循环中 await h.gate()（暂停时停在这里，返回 false = 已被关闭），
//      h.update(done, total, label) 报告进度，结束时 h.finish(status, { error, note })；run(kind, opts, fn) 是它的包装。
//   2. 排队执行的任务：register(kind, { run, max }) 后 enqueue(kind, { title, args, key })。每种任务各排各的队（v4.4），同一种最多同时执行 max 个（默认 1）；
//      暂停着的不占名额——某个任务慢、卡住或暂停时，其他任务照常进行。
// 每个任务存一行（表 bg_jobs）；程序退出时没做完的，下次启动标为“上次未完成”，由用户点“重新启动”（启动时不自动处理）。
// 解析任务与 PPT_Agent 总结有自己的队列，由 adapter 提供它们的行与操作，界面上同样列出。

const { jobCtx } = require('./yieldy');
const { J, clip } = require('./util');

const LIVE = ['queued', 'running', 'pausing', 'paused', 'stopping'];
const KEEP = 1000;            // 最多保留的历史行数
const QUIET_MS = 1000;        // quiet 任务（重新统计等）不到 1 秒就做完的不记

const KINDS = {
  parse: { label: '解析文档', icon: '📂' },
  summary: { label: 'PPT_Agent 总结', icon: '🤖', view: { type: 'plugins' } },
  wikiIngest: { label: 'LLMWiki 炼丹', icon: '⚗', view: { type: 'llmwiki' } },
  craft: { label: '提炼写作经验', icon: '✍', view: { type: 'llmwiki', tab: 'craft' } },
  wikiLint: { label: 'LLMWiki 体检', icon: '⚗', view: { type: 'llmwiki' } },
  panoBuild: { label: '全景图生成', icon: '🗺', view: { type: 'panorama' } },
  pptImport: { label: 'PPT 处理结果加入资料库', icon: '🗂', view: { type: 'pptproc' } },
  pptFix: { label: 'AI 校验字体和排版', icon: '🪄', view: { type: 'pptproc', op: 'tasks' } },
  pptShots: { label: 'PPT 处理结果截图', icon: '🖼', view: { type: 'pptproc' } },
  panoTranslate: { label: '全景图翻译', icon: '🌐', view: { type: 'panorama' } },
  notesGen: { label: '讲解词生成', icon: '✍', view: { type: 'notesreview' } },
  deckPlan: { label: '挑选现有页面：规划大纲', icon: '✨', view: { type: 'work', way: 'pick' } },
  work: { label: '工作模式', icon: '💼', view: { type: 'work' } },
  wikiAsk: { label: 'LLMWiki 问答', icon: '💬', view: { type: 'ask' } },
  mcp: { label: '连接 MCP 服务', icon: '🔌', view: { type: 'ask', mcp: true } },
  library: { label: '标签、分组与关联计算', icon: '🧮', view: { type: 'groups' } },
  mdExport: { label: '导出 Markdown', icon: '📝', view: { type: 'mdexport' } },
  pptProc: { label: 'PPT 处理', icon: '🎛', view: { type: 'pptproc', op: 'tasks' } },
  convert: { label: '黑白底互转', icon: '🌓', view: { type: 'pptproc' } }, // 以前版本的记录（现在都是 PPT 处理）
  fontUnify: { label: '字体统一', icon: '🔤', view: { type: 'pptproc' } }, // 同上
  textFix: { label: '修复乱码文字', icon: '🔧', view: { type: 'settings' } },
  snap: { label: '重新统计', icon: '📊' },
};

class StopError extends Error { constructor() { super('已强制关闭'); this.stopped = true; } }

class Handle {
  constructor(jobs, row, o) {
    Object.assign(this, { jobs, id: row.id, kind: row.kind, title: row.title, args: o.args || null, ref: row.ref || '', done: 0, total: Number(o.total) || 0, label: o.label || '', status: 'running',
      started: Date.now(), pausedMs: 0, pausedAt: 0, breaks: new Set(), cancelled: false, wantPause: false, waiters: [], quiet: !!o.quiet, saved: !o.quiet, onStop: o.onStop || null, onPause: o.onPause || null, canPause: o.canPause !== false, canStop: o.canStop !== false, ended: false });
  }
  get paused() { return this.wantPause; }
  /** 已经停下来的总时长（含正在进行的这次暂停）：用时与剩余时间都不算它 */
  idleMs() { return this.pausedMs + (this.pausedAt ? Date.now() - this.pausedAt : 0); }
  told(on) { if (this.onPause) { try { this.onPause(on); } catch { /* 界面提示失败不影响任务 */ } } }
  update(done, total, label) {
    if (done != null) this.done = done;
    if (total != null) this.total = total;
    if (label != null) this.label = label;
    this.jobs.touch();
  }
  /** 检查点：已暂停时停在这里，直到继续（返回 true）或被关闭（返回 false） */
  async gate() {
    if (this.cancelled) return false;
    if (!this.wantPause) return true;
    if (!this.pausedAt) this.pausedAt = Date.now(); // 几个请求同时停下时只计一次
    this.status = 'paused'; this.jobs.persist(this); this.jobs.touch(true);
    this.told(true);
    await new Promise((r) => this.waiters.push(r));
    if (this.pausedAt) { this.pausedMs += Date.now() - this.pausedAt; this.pausedAt = 0; }
    if (!this.cancelled) this.status = 'running';
    this.jobs.persist(this); this.jobs.touch(true);
    this.told(false);
    return !this.cancelled;
  }
  /** 同 gate，被关闭时抛出（用于 run 包装的函数） */
  async check() { if (!(await this.gate())) throw new StopError(); }
  release() { const w = this.waiters; this.waiters = []; for (const f of w) f(); }
  pause() { if (this.ended || this.cancelled || !this.canPause || this.wantPause) return false; this.wantPause = true; this.status = 'pausing'; for (const f of [...this.breaks]) f(); this.jobs.persist(this); this.jobs.touch(true); this.told(true); if (this.queued) setImmediate(() => this.jobs.pump()); return true; }
  resume() { if (this.ended || !this.wantPause) return false; this.wantPause = false; if (this.status !== 'stopping') this.status = 'running'; this.release(); this.jobs.persist(this); this.jobs.touch(true); this.told(false); return true; }
  stop() {
    if (this.ended || this.cancelled) return false;
    this.cancelled = true; this.wantPause = false; this.status = 'stopping';
    if (this.onStop) { try { this.onStop(); } catch (e) { this.jobs.log.warn(`[异步任务] 关闭「${this.title}」时出错：${e.message}`); } }
    this.release();
    this.jobs.persist(this); this.jobs.touch(true);
    return true;
  }
  finish(status = 'done', { error = '', note = '' } = {}) {
    if (this.ended) return;
    this.ended = true; this.status = status; this.error = error; this.note = note;
    if (this.waiters.length) this.release();
    this.jobs.ended(this);
  }
}

/** 没有任务中心时（单独使用某个模块）的空句柄 */
const NOOP = { id: 0, cancelled: false, paused: false, breaks: new Set(), idleMs: () => 0, pause: () => false, resume: () => false, stop: () => false, update() {}, gate: async () => true, check: async () => {}, finish() {} };

/**
 * 一次可以暂停的长请求（大模型回答）：暂停时立刻中断请求并停下，继续后重新发出同一个请求；
 * 中止（signal）时返回 { ok: false, aborted: true }。fn(signal) → { ok, … }；fn 抛出的错误原样抛出。
 */
async function pausable(h, signal, fn) {
  const gone = { ok: false, error: '已中止', aborted: true };
  for (;;) {
    if (!(await h.gate()) || (signal && signal.aborted)) return gone;
    const ac = new AbortController();
    const brk = () => ac.abort();
    h.breaks.add(brk);
    const all = signal ? AbortSignal.any([signal, ac.signal]) : ac.signal;
    let off;
    const cut = new Promise((r) => { off = () => r(null); all.addEventListener('abort', off, { once: true }); });
    let r = null, err = null;
    const job = Promise.resolve().then(() => fn(all));
    try { r = await Promise.race([job, cut]); } catch (e) { err = e; } finally { h.breaks.delete(brk); all.removeEventListener('abort', off); }
    job.catch(() => {}); // 中断后才返回的结果不再使用
    if (r && r.ok !== false) return r;
    if (signal && signal.aborted) return gone;
    if (ac.signal.aborted) continue; // 暂停中断的：回到检查点等待继续，再重新发出
    if (err) throw err;
    return r;
  }
}
const track = (svc, kind, o) => (svc && svc.jobs ? svc.jobs.track(kind, o) : NOOP);

class Jobs {
  constructor(svc) {
    this.svc = svc;
    this.log = svc.log;
    this.live = new Map();   // id → Handle（正在执行）
    this.defs = {};          // kind → { run（排队执行）, restart }
    this.adapters = [];
    this.tmp = 0;
    this.db.exec(`CREATE TABLE IF NOT EXISTS bg_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, ref TEXT, title TEXT, args TEXT, status TEXT, done INTEGER DEFAULT 0, total INTEGER DEFAULT 0,
      label TEXT, error TEXT, note TEXT, created_at INTEGER, started_at INTEGER, finished_at INTEGER)`);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_bg_jobs_status ON bg_jobs(status)');
    const n = this.db.prepare(`UPDATE bg_jobs SET status = 'interrupted', finished_at = COALESCE(finished_at, ?) WHERE status IN (${LIVE.map((x) => `'${x}'`).join(',')})`).run(Date.now()).changes;
    if (n) this.log.info(`[异步任务] 上次退出时有 ${n} 个任务没有做完，可在“运行日志 → 异步任务”中重新启动`);
    this.db.prepare('DELETE FROM bg_jobs WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM bg_jobs) - ?').run(KEEP);
    if (svc.trash) svc.trash.register('jobs', { label: '异步任务记录', restore: () => this.touch(true) });
  }
  get db() { return this.svc.store.db; }
  register(kind, def) { this.defs[kind] = { ...(this.defs[kind] || {}), ...def }; }
  /** a = { rows(), act(id, action) }：有自己队列的模块（解析任务、PPT_Agent） */
  adapter(a) { this.adapters.push(a); }

  // ---------- 登记 ----------
  insert(kind, o, status) {
    let args = o.args == null ? null : JSON.stringify(o.args);
    if (args && args.length > 300000) args = null; // 参数太大的不能重新启动
    const now = Date.now();
    const r = this.db.prepare('INSERT INTO bg_jobs(kind, ref, title, args, status, total, label, created_at, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, String(o.ref || o.key || ''), clip(o.title, 200), args, status, Number(o.total) || 0, o.label || '', now, status === 'running' ? now : null);
    return Number(r.lastInsertRowid);
  }
  track(kind, o = {}) {
    const id = o.quiet ? `t${++this.tmp}` : this.insert(kind, o, 'running');
    const h = new Handle(this, { id, kind, title: clip(o.title, 200), ref: o.ref }, o);
    this.live.set(id, h);
    this.touch(true);
    return h;
  }
  async run(kind, o, fn) {
    const h = this.track(kind, o);
    try { const r = await jobCtx.run(h, () => fn(h)); h.finish(h.cancelled ? 'stopped' : 'done', { note: o.note ? o.note(r) : '' }); return r; } catch (e) { h.finish(h.cancelled || (e && e.stopped) ? 'stopped' : 'failed', { error: h.cancelled ? '' : String((e && e.message) || e) }); throw e; }
  }
  persist(h) {
    if (!h.saved) return;
    try { this.db.prepare('UPDATE bg_jobs SET status = ?, done = ?, total = ?, label = ? WHERE id = ?').run(h.status, h.done | 0, h.total | 0, clip(h.label, 200), h.id); } catch { /* 数据库已关闭 */ }
  }
  ended(h) {
    this.live.delete(h.id);
    const ms = Date.now() - h.started;
    try {
      if (!h.saved && !h.hide && (ms >= QUIET_MS || h.status !== 'done')) { h.id = this.insert(h.kind, { title: h.title, args: h.args, ref: h.ref, total: h.total }, 'running'); this.db.prepare('UPDATE bg_jobs SET started_at = ?, created_at = ? WHERE id = ?').run(h.started, h.started, h.id); h.saved = true; }
      if (h.saved) this.db.prepare('UPDATE bg_jobs SET status = ?, done = ?, total = ?, label = ?, error = ?, note = ?, finished_at = ? WHERE id = ?').run(h.status, h.done | 0, h.total | 0, clip(h.label, 200), clip(h.error, 1000), clip(h.note, 300), Date.now(), h.id);
    } catch { /* 程序退出时数据库可能已关闭 */ }
    this.touch(true);
  }

  // ---------- 排队执行 ----------
  /** key 相同且还没结束的不重复加入；返回任务 id */
  enqueue(kind, { title, args = null, key = '', front = false } = {}) {
    if (key) { const old = this.db.prepare("SELECT id FROM bg_jobs WHERE kind = ? AND ref = ? AND status IN ('queued', 'running', 'pausing', 'paused')").get(kind, key); if (old) return Number(old.id); }
    const id = this.insert(kind, { title, args, key }, 'queued');
    if (front) this.front = id;
    this.touch(true);
    setImmediate(() => this.pump());
    return id;
  }
  /** 某个 key 最近一次任务（不管状态） */
  last(kind, key) { return this.db.prepare('SELECT * FROM bg_jobs WHERE kind = ? AND ref = ? ORDER BY id DESC LIMIT 1').get(kind, key) || null; }
  pump() {
    if (this.closed) return;
    const front = this.front; this.front = null;
    const rows = this.db.prepare("SELECT * FROM bg_jobs WHERE status = 'queued' ORDER BY id").all();
    if (front) rows.sort((x, y) => (y.id === front) - (x.id === front));
    const used = {};
    for (const h of this.live.values()) if (h.queued && !h.wantPause) used[h.kind] = (used[h.kind] || 0) + 1;
    for (const r of rows) {
      const def = this.defs[r.kind];
      if (!def || !def.run) { this.db.prepare("UPDATE bg_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run('这个版本不支持这种任务', Date.now(), r.id); continue; }
      if ((used[r.kind] || 0) >= (def.max || 1)) continue;
      used[r.kind] = (used[r.kind] || 0) + 1;
      this.start(r, def);
    }
  }
  start(row, def) {
    const h = new Handle(this, row, { args: J(row.args, null) });
    h.queued = true;
    this.live.set(row.id, h);
    this.db.prepare("UPDATE bg_jobs SET status = 'running', started_at = ? WHERE id = ?").run(h.started, row.id);
    this.touch(true);
    Promise.resolve().then(() => jobCtx.run(h, () => def.run(h.args || {}, h))).then((note) => h.finish(h.cancelled ? 'stopped' : 'done', { note: typeof note === 'string' ? note : '' }))
      .catch((e) => { h.finish(h.cancelled ? 'stopped' : 'failed', { error: h.cancelled ? '' : String((e && e.message) || e) }); if (!h.cancelled) this.log.warn(`[异步任务] ${KINDS[row.kind].label}「${row.title}」失败：${e.message}`); })
      .finally(() => setImmediate(() => this.pump()));
  }
  /** 这种任务还有没有在排队或执行的 */
  pending(kind) { return !!this.db.prepare("SELECT 1 FROM bg_jobs WHERE kind = ? AND status IN ('queued', 'running') LIMIT 1").get(kind); }

  // ---------- 操作 ----------
  async act(id, action) {
    const a = this.adapters.find((x) => x.own(id));
    if (a) { const r = await a.act(id, action); this.touch(true); return r !== false; }
    const h = this.live.get(id) || this.live.get(Number(id));
    if (h) {
      const ok = action === 'pause' ? h.pause() : action === 'resume' ? h.resume() : action === 'stop' ? h.canStop && h.stop() : false;
      if (ok) this.log.info(`[异步任务] ${{ pause: '暂停', resume: '继续', stop: '强制关闭' }[action]}：${KINDS[h.kind].label}「${h.title}」`);
      if (action === 'restart') {
        if (!h.canStop) return false;
        h.stop();
        for (let i = 0; i < 100 && !h.ended; i++) await new Promise((r) => setTimeout(r, 100)); // eslint-disable-line no-await-in-loop
        if (!h.ended) throw new Error(`「${h.title}」还没有停下，请稍后再重新启动`);
        return this.restart(h.id);
      }
      return !!ok;
    }
    const r = this.db.prepare('SELECT * FROM bg_jobs WHERE id = ?').get(Number(id));
    if (!r) return false;
    if (action === 'restart') return this.restart(r.id);
    const set = (from, to, fin) => this.db.prepare(`UPDATE bg_jobs SET status = ?${fin ? `, finished_at = ${Date.now()}` : ''} WHERE id = ? AND status IN (${from.map((x) => `'${x}'`).join(',')})`).run(to, r.id).changes > 0;
    let ok = false;
    if (action === 'pause') ok = set(['queued'], 'paused');
    else if (action === 'resume') { ok = set(['paused'], 'queued'); if (ok) setImmediate(() => this.pump()); } else if (action === 'stop') ok = set(['queued', 'paused'], 'stopped', true);
    if (ok) this.log.info(`[异步任务] ${{ pause: '暂停', resume: '继续', stop: '强制关闭' }[action]}：${(KINDS[r.kind] || {}).label || r.kind}「${r.title}」（排队中）`);
    this.touch(true);
    return ok;
  }
  canRestart(kind, args) { const d = this.defs[kind]; return !!(d && (d.run || d.restart) && args); }
  async restart(id) {
    const r = this.db.prepare('SELECT * FROM bg_jobs WHERE id = ?').get(Number(id));
    if (!r) throw new Error('任务记录不存在');
    if (LIVE.includes(r.status)) throw new Error('任务还在进行中');
    if (!this.canRestart(r.kind, r.args)) throw new Error('这种任务需要回到对应的页面重新开始');
    const d = this.defs[r.kind], args = J(r.args, {});
    this.log.info(`[异步任务] 重新启动：${KINDS[r.kind].label}「${r.title}」`);
    if (d.run) this.enqueue(r.kind, { title: r.title, args, key: r.ref });
    else {
      // 模块自己执行的任务：在后台进行，不等它做完；一开始就出错的（如另一个正在进行）直接告诉用户
      const p = Promise.resolve().then(() => d.restart(args, r));
      p.catch(() => {});
      await Promise.race([p, new Promise((res) => setTimeout(res, 300))]);
    }
    this.db.prepare("UPDATE bg_jobs SET note = '已重新启动' WHERE id = ?").run(r.id);
    this.touch(true);
    return true;
  }
  async actAll(ids, action) {
    let ok = 0; const errors = [];
    for (const id of ids || []) { try { if (await this.act(id, action)) ok++; } catch (e) { errors.push(e.message); } } // eslint-disable-line no-await-in-loop
    return { ok, errors };
  }
  /** 清除已结束的记录 → 应用回收站 */
  remove(ids = []) {
    const want = [...new Set(ids.map(Number))].filter((x) => Number.isInteger(x));
    const rows = want.filter((id) => { const r = this.db.prepare('SELECT status FROM bg_jobs WHERE id = ?').get(id); return r && !LIVE.includes(r.status); });
    if (!rows.length) return { removed: 0 };
    const mark = rows.map(() => '?').join(',');
    this.svc.trash.put({ kind: 'jobs', title: rows.length === 1 ? `异步任务：${this.db.prepare('SELECT title FROM bg_jobs WHERE id = ?').get(rows[0]).title}` : `${rows.length} 条异步任务记录`, rows: [this.svc.trash.snap('bg_jobs', `id IN (${mark})`, rows)] });
    this.db.prepare(`DELETE FROM bg_jobs WHERE id IN (${mark})`).run(...rows);
    this.touch(true);
    return { removed: rows.length };
  }

  // ---------- 列表 ----------
  view(r, h) {
    const k = KINDS[r.kind] || { label: r.kind, icon: '⏱' };
    const status = h ? h.status : r.status;
    const done = h ? h.done : r.done, total = h ? h.total : r.total;
    const started = h ? h.started : r.started_at;
    const run = h ? Date.now() - h.started - h.idleMs() : 0;
    return { id: h ? h.id : r.id, kind: r.kind, kindLabel: k.label, icon: k.icon, view: k.view || null, title: r.title, status, done: done || 0, total: total || 0, label: (h ? h.label : r.label) || '', started: started || null, created: r.created_at || started || null,
      finished: h ? null : r.finished_at || null, ms: h ? run : r.started_at && r.finished_at ? r.finished_at - r.started_at : 0, eta: h && status === 'running' && done > 0 && total > done ? Math.round((run / done) * (total - done)) : null,
      error: (h ? '' : r.error) || '', note: (h ? '' : r.note) || '',
      can: { pause: (status === 'running' && (!h || h.canPause)) || status === 'queued', resume: status === 'paused' || status === 'pausing', stop: ['queued', 'running', 'pausing', 'paused'].includes(status) && (!h || h.canStop),
        restart: !LIVE.includes(status) ? this.canRestart(r.kind, r.args) : status === 'running' && !!h && h.canStop && h.saved && this.canRestart(r.kind, h.args), remove: !LIVE.includes(status) } };
  }
  liveRows() {
    const out = [];
    for (const h of this.live.values()) if (h.saved || Date.now() - h.started >= QUIET_MS) out.push(this.view({ id: h.id, kind: h.kind, title: h.title, created_at: h.started }, h));
    for (const r of this.db.prepare("SELECT * FROM bg_jobs WHERE status IN ('queued', 'paused')").all()) if (!this.live.has(r.id)) out.push(this.view(r));
    return out;
  }
  list(limit = 500) {
    const live = this.liveRows();
    const seen = new Set(live.map((x) => x.id));
    const rows = this.db.prepare('SELECT * FROM bg_jobs ORDER BY id DESC LIMIT ?').all(limit).filter((r) => !seen.has(r.id)).map((r) => this.view(r));
    const ext = this.adapters.flatMap((a) => { try { return a.rows(); } catch (e) { this.log.warn(`[异步任务] 读取任务失败：${e.message}`); return []; } });
    const all = [...live, ...ext, ...rows];
    return { rows: all, active: all.filter((x) => LIVE.includes(x.status)).length, at: Date.now() };
  }
  active() { return this.list(60).active; }

  // ---------- 通知界面（合并推送） ----------
  touch(changed = false) {
    this.changed = this.changed || changed;
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const c = this.changed; this.changed = false;
      if (this.closed) return;
      try { this.svc.emit('jobs', { changed: c, live: this.liveRows(), active: c ? this.active() : undefined }); } catch { /* 数据库已关闭 */ }
    }, 250);
    if (this.timer.unref) this.timer.unref();
  }
  /** 启动后自动继续（仅在设置允许时）：上次没做完的排队任务重新加入 */
  requeueInterrupted() {
    let n = 0;
    for (const r of this.db.prepare("SELECT * FROM bg_jobs WHERE status = 'interrupted' AND COALESCE(note, '') = '' ORDER BY id DESC LIMIT 50").all()) if ((this.defs[r.kind] || {}).run) { this.enqueue(r.kind, { title: r.title, args: J(r.args, {}), key: r.ref }); this.db.prepare("UPDATE bg_jobs SET note = '已重新启动' WHERE id = ?").run(r.id); n++; }
    return n;
  }
  close() { this.closed = true; clearTimeout(this.timer); for (const h of this.live.values()) { h.cancelled = true; } }
}

module.exports = { pausable, Jobs, track, StopError, KINDS, LIVE };
