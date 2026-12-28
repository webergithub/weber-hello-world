'use strict';
// PPT 处理的任务（v4.5，用户要求）：每个 PPT 各是一个任务，互不影响；一个任务里勾选的几步按用户拖好的顺序串行执行，前一步的结果交给下一步。
//   steps = ['translate' | 'convert' | 'font' | 'fix'] 的一个排列；step = 正在做第几步。
//   一页一页来，每一页走完全部步骤（v4.9）。做到 AI 校验时把校验前的文件和前几步的结果记在 chain 里：等用户选用（choose）、改选后重新生成，都从这里接着往下做，不重做前面的步骤。
//   中止后继续（retry）从第一页走一遍：译文（ppt_tm）和校验过的页（fix_pages）都有记录，不再请求大模型。
// 执行在 pptproc.js（runNow），这里只管任务的登记、状态与操作。状态以任务中心（bg_jobs）为准，程序退出时没做完的显示“已中止”，可以继续。
const fs = require('fs');
const path = require('path');
const { J } = require('../base/util');
const { ProcLog, logOf, settingOf } = require('./proclog');

const NAME = { translate: '翻译', convert: '黑白底互转', font: '字体统一', fix: 'AI 校验' };
const LIVE = ['queued', 'running', 'pausing', 'paused', 'stopping'];

class ProcTasks {
  constructor(svc) {
    this.svc = svc;
    this.db.exec(`CREATE TABLE IF NOT EXISTS proc_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, title TEXT, opts TEXT, steps TEXT, status TEXT, step INTEGER DEFAULT 0, chain TEXT, fix INTEGER, history INTEGER, out TEXT, note TEXT, error TEXT, job INTEGER, ended INTEGER)`);
    // v4.7：draft = 翻译稿 { path, name, size, mtime }；log = 每一步的进展与详情（proclog.js）
    const has = this.db.prepare('PRAGMA table_info(proc_tasks)').all().map((c) => c.name); for (const c of ['draft', 'log']) if (!has.includes(c)) this.db.exec(`ALTER TABLE proc_tasks ADD COLUMN ${c} TEXT`);
    if (!has.includes('archived')) this.db.exec('ALTER TABLE proc_tasks ADD COLUMN archived INTEGER'); // 归档时间（v4.8）
    if (!has.includes('pages')) this.db.exec('ALTER TABLE proc_tasks ADD COLUMN pages TEXT'); // 每一页每一步的进度（v4.9，proclog.js）
    this.logs = new Map(); this.pgs = new Map(); // 正在做的任务：最新的进展（库里只存每步开始、结束时的）
    // 4.4.0 单独做的 AI 校验（没有任务）：补一条任务，仍可查看、选用
    for (const r of this.db.prepare('SELECT f.id, f.at, f.title FROM fix_runs f WHERE NOT EXISTS (SELECT 1 FROM proc_tasks t WHERE t.fix = f.id)').all()) this.db.prepare("INSERT INTO proc_tasks(at, title, opts, steps, status, fix) VALUES (?, ?, '{}', '[\"fix\"]', 'choose', ?)").run(r.at, r.title, r.id);
  }
  get db() { return this.svc.store.db; }
  emit(id) { this.svc.emit('pptProc', { task: Number(id) || -1 }); } // -1 = 不止一个任务变了
  row(id) { const r = this.db.prepare('SELECT * FROM proc_tasks WHERE id = ?').get(Number(id)); if (!r) throw new Error('任务不存在'); delete r.pages; return { ...r, opts: J(r.opts, {}), steps: J(r.steps, []), chain: J(r.chain, null), draft: J(r.draft, null), log: this.logs.get(r.id) || J(r.log, null), status: this.status(r) }; }
  set(id, o) { const k = Object.keys(o); this.db.prepare(`UPDATE proc_tasks SET ${k.map((x) => `${x} = ?`).join(', ')} WHERE id = ?`).run(...k.map((x) => (o[x] === undefined ? null : o[x])), Number(id)); this.emit(id); }
  /** 排队 / 执行中的以任务中心为准：从任务中心暂停、关闭，或程序退出，这里都一致 */
  status(r) {
    if (r.status !== 'queued' && r.status !== 'running') return r.status;
    const h = this.svc.jobs.live.get(r.job); if (h) return h.status;
    const j = this.db.prepare('SELECT status FROM bg_jobs WHERE id = ?').get(Number(r.job) || 0);
    return j && LIVE.includes(j.status) ? j.status : 'stopped';
  }

  /** o 同 PptProc.run，另有 steps（执行顺序）。每个文件一个任务；合并为一个 PPT 时合起来是一个任务。相同内容的任务已经有了就不重复做（force 除外）→ [{ id, again }] */
  submit(o = {}, { force = false } = {}) {
    const items = (o.items || []).filter((x) => x && x.path); if (!items.length) throw new Error('请先选择 PPT 页面');
    if (o.translate) o = { ...o, steps: ['translate', ...this.svc.proc.stepsOf(o).filter((k) => k !== 'translate')] }; // 先翻译，其他步骤都在翻译稿上做（v4.7）
    const one = this.svc.proc.normalize(o); // 先检查设置，有问题马上提示，不生成任务
    if ((one.translate || one.fix) && !this.svc.ai.engine().ok) throw new Error(`${one.translate ? '翻译' : 'AI 校验字体和排版'}需要大模型：${this.svc.ai.engine().reason || ''}`);
    const base = { steps: one.steps, translate: o.translate || null, convert: o.convert || null, font: o.font || null, fix: o.fix || null, out: o.out || {} };
    const list = (o.out || {}).mode === 'merge' ? [{ ...base, items, seq: o.seq || [] }] : items.map((x) => ({ ...base, items: [x] }));
    return list.map((x) => {
      const old = !force && this.svc.last.find('proc', x);
      if (old) { if (this.row(old.data.task).archived) this.archive({ tasks: [old.data.task] }, false); return { id: old.data.task, again: true }; }
      const n = path.basename(items[0].path); const title = x.items.length > 1 ? `${n} 等 ${x.items.length} 个文件` : path.basename(x.items[0].path);
      const id = Number(this.db.prepare("INSERT INTO proc_tasks(at, title, opts, steps, status) VALUES (?, ?, ?, ?, 'queued')").run(Date.now(), title, JSON.stringify(x), JSON.stringify(one.steps)).lastInsertRowid);
      this.svc.last.save('proc', x, { task: id });
      this.enqueue(id, ''); return { id, again: false };
    });
  }
  enqueue(id, cont) {
    const r = this.row(id);
    const job = this.svc.jobs.enqueue('pptProc', { title: `${this.svc.proc.opsText(r.opts, r.steps)}：${r.title}`, args: { task: r.id, cont }, key: `task-${r.id}` });
    this.set(r.id, { job, status: 'queued', error: null, ended: null, archived: null }); // 又开始做了：不再算归档
  }
  /** 上次的结果还能不能直接用（LastRun） */
  usable(id) { let r; try { r = this.row(id); } catch { return false; } return LIVE.includes(r.status) || r.status === 'choose' || (r.status === 'done' && !!r.out && fs.existsSync(r.out) && (!r.steps.includes('translate') || r.steps.length === 1 || (!!r.draft && fs.existsSync(r.draft.path)))); }

  /** 任务中心执行：cont = '' 从头；retry 从 AI 校验那一步接着做；choose 用户选好了，做后面的步骤 */
  async work({ task, cont = '' }, h) {
    let r; try { r = this.row(task); } catch { return '任务已删除'; }
    let chain = cont ? r.chain : null; if (chain && cont === 'choose') { chain = { ...chain, chosen: true }; this.set(r.id, { chain: JSON.stringify(chain) }); }
    const go = !!chain && chain.chosen; // 用户已经选好了：从 AI 校验接着做；否则从第一页走一遍（做过的有记录，不重复请求大模型）
    this.set(r.id, { status: 'running', job: h.id, error: null, ...(go ? {} : { step: 0, chain: null }) });
    const log = new ProcLog({ steps: r.steps, old: r.log, from: go ? chain.k + 1 : null, pages: go ? this.pages(r.id) : null, save: (l) => { this.logs.set(r.id, l); this.set(r.id, { log: JSON.stringify(l) }); },
      savePages: (p, l) => { this.pgs.set(r.id, p); this.db.prepare('UPDATE proc_tasks SET pages = ?, log = ? WHERE id = ?').run(JSON.stringify(p), JSON.stringify(l), r.id); },
      tick: (l, page) => { this.logs.set(r.id, l); this.svc.emit('pptProc', { tick: r.id, log: this.steps(r, l), ...(page ? { page } : {}) }); } });
    let step = -1;
    try {
      const got = await this.svc.proc.runNow({ ...r.opts, steps: r.steps }, h, { id: r.id, cont, log, chain, fix: r.fix, since: r.at, draft: r.draft, saveDraft: (d) => this.set(r.id, { draft: JSON.stringify(d) }), at: (k) => { if (k !== step) { step = k; this.db.prepare('UPDATE proc_tasks SET step = ? WHERE id = ?').run(k, r.id); } }, setFix: (fix) => this.set(r.id, { fix }), save: (c, fix) => this.set(r.id, { chain: JSON.stringify(c), fix }) });
      if (got.waiting) { this.set(r.id, { status: 'choose', ended: Date.now() }); this.told('choose', r); return '等待选用新版'; }
      const x = got.rows[0];
      this.set(r.id, { status: 'done', step: r.steps.length, out: x.path, history: x.historyId, ended: Date.now(), note: this.badText(log) });
      this.told('done', r, x.path); return x.path;
    } catch (e) { const stop = h.cancelled || (e && e.stopped); log.halt(stop ? 'stopped' : 'failed', stop ? '' : String((e && e.message) || e)); this.set(r.id, { status: stop ? 'stopped' : 'failed', error: stop ? '' : String((e && e.message) || e), ended: Date.now() }); this.told(stop ? 'stopped' : 'failed', r); throw e; } finally { this.logs.delete(r.id); this.pgs.delete(r.id); }
  }
  badText(log) { return log.steps.map((k) => { const l = log.pages.filter((p) => ['failed', 'part'].includes(p.cells[k].s)).map((p) => p.no); return l.length && `第 ${l.join('、')} 页的${NAME[k]}没有全部完成`; }).filter(Boolean).join('；'); }

  /** 这一批都做完了才提醒一次 */
  told(what, r, out = '') {
    const b = this.batch = this.batch || { done: 0, choose: 0, failed: 0, stopped: 0 }; b[what]++; if (out) b.out = out;
    if (this.db.prepare("SELECT * FROM proc_tasks WHERE status IN ('queued', 'running')").all().some((x) => LIVE.includes(this.status(x)))) return;
    this.batch = null; const n = b.done + b.choose + b.failed; if (!n) return;
    const msg = n === 1 ? `${b.done ? 'PPT 处理完成' : b.choose ? 'AI 校验完成，等你选用新版' : 'PPT 处理失败'}：${r.title}` : `PPT 处理：${[b.done && `完成 ${b.done} 个`, b.choose && `等你选用 ${b.choose} 个`, b.failed && `失败 ${b.failed} 个`].filter(Boolean).join('，')}`;
    this.svc.emit('notice', { kind: b.failed ? 'error' : 'info', cat: 'PPT 处理', msg, ...(b.done === 1 && n === 1 ? { label: '在资源管理器中显示', link: { type: 'reveal', path: b.out } } : { label: '查看任务', link: { type: 'view', view: { type: 'pptproc', op: 'tasks' } } }) });
  }

  // ---------- 界面 ----------
  /** 每一步，带上这一步用的设置；程序中途退出的，正在做的那一步显示已中止 */
  steps(r, log) { const dead = !LIVE.includes(r.status); return logOf({ ...r, log }).map((x) => ({ ...x, set: settingOf(x.k, r.opts), ...(dead && x.status === 'running' ? { status: 'stopped' } : {}) })); }
  /** 每一页的进度（只给详情页和展开的任务用，清单里不带） */
  pages(id) { const l = this.pgs.get(Number(id)); if (l) return l; const r = this.db.prepare('SELECT pages FROM proc_tasks WHERE id = ?').get(Number(id)); return J(r && r.pages, []); }
  view(r) {
    const h = r.job && this.svc.jobs.live.get(r.job); const fix = r.fix ? this.svc.fix.brief(r.fix) : null;
    return { id: r.id, at: r.at, title: r.title, files: (r.opts.items || []).map((x) => x.path), pages: (r.opts.items || []).reduce((n, x) => n + (Array.isArray(x.pages) ? x.pages.length : 0), 0) || null, merge: (r.opts.out || {}).mode === 'merge', steps: r.steps, step: r.step, log: this.steps(r, r.log), status: r.status, job: LIVE.includes(r.status) ? r.job : null,
      done: h ? h.done : 0, total: h ? h.total : 0, label: h ? h.label : '', fix: r.fix, fixStat: fix, chain: !!r.chain, history: r.history, out: r.out, exists: !!r.out && fs.existsSync(r.out), draft: r.draft && fs.existsSync(r.draft.path) ? r.draft.path : '', note: r.note || '', error: r.error || '', ended: r.ended, archived: r.archived || null };
  }
  /** archived = 只列已归档的；否则只列没归档的 */
  list(archived = false) { return this.db.prepare(`SELECT id FROM proc_tasks WHERE archived IS ${archived ? 'NOT NULL' : 'NULL'} ORDER BY id DESC LIMIT ${archived ? 5000 : 500}`).all().map((x) => this.view(this.row(x.id))); }
  /**
   * 归档 / 取消归档（v4.8）：只是从当前清单移到“已归档”，记录和文件都不变。任务和它生成的处理历史一起归档。
   * 还在进行的、等选用的任务不归档。返回归档了几条（任务或历史）
   */
  archive({ tasks = [], history = [] } = {}, on = true) {
    const T = new Set(), H = new Set(history.map(Number)); const now = on ? Date.now() : null;
    for (const id of tasks) { const r = this.row(id); if (!on || ['done', 'failed', 'stopped'].includes(r.status)) { T.add(r.id); if (r.history) H.add(r.history); } }
    const byHist = this.db.prepare('SELECT id FROM proc_tasks WHERE history = ?');
    for (const h of history) for (const t of byHist.all(Number(h))) if (!on || ['done', 'failed', 'stopped'].includes(this.row(t.id).status)) T.add(t.id);
    const a = this.db.prepare('UPDATE proc_tasks SET archived = ? WHERE id = ?'), b = this.db.prepare('UPDATE convert_history SET archived = ? WHERE id = ?');
    this.svc.store.tx(() => { for (const x of T) a.run(now, x); for (const x of H) b.run(now, x); });
    this.emit(0); return tasks.length ? T.size : H.size;
  }
  /** 重新执行：同样的文件和设置再做一遍，另成一个任务 */
  redo(id) { const r = this.row(id); if (!r.opts.items) throw new Error('这条记录请在“处理”中重新选择文件'); return this.submit(r.opts, { force: true })[0]; }
  /** 继续：没做完 / 失败的，或者做完了但有几页没完成的。译过的句子、校验过的页直接沿用，等于从没做完的那一页接着做 */
  resume(id) { const r = this.row(id); if (!['stopped', 'failed'].includes(r.status) && !(r.status === 'done' && r.log.some((x) => x.bad))) throw new Error('这个任务不需要继续'); this.enqueue(r.id, 'retry'); return true; }
  /** AI 校验选好了：按选择生成，再做后面的步骤（做完之后改选，也可以再生成一份） */
  choose(id) { const r = this.row(id); if (LIVE.includes(r.status)) throw new Error('任务正在进行，请等它完成'); if (this.svc.fix.busy(r.fix)) throw new Error('还有页面正在校验，请等它完成'); if (!r.chain) throw new Error('没有可以接着做的 AI 校验结果'); this.enqueue(r.id, 'choose'); return true; }
  remove(ids = []) {
    const l = ids.map((x) => this.row(x)); if (l.some((r) => LIVE.includes(r.status))) throw new Error('正在进行的任务请先中止'); if (!l.length) return true;
    const S = this.svc, a = l.map((r) => r.id), f = l.map((r) => r.fix).filter(Boolean); const q = (x) => x.map(() => '?').join(',') || 'NULL';
    if (f.some((x) => S.fix.busy(x))) throw new Error('正在校验的任务请先中止');
    S.trash.put({ kind: 'pptTask', title: l.length === 1 ? `PPT 处理任务：${l[0].title}` : `${l.length} 个 PPT 处理任务`, rows: [S.trash.snap('proc_tasks', `id IN (${q(a)})`, a), S.trash.snap('fix_runs', `id IN (${q(f)})`, f), S.trash.snap('fix_pages', `run_id IN (${q(f)})`, f)], files: f.map((x) => S.fix.snapFile(x)) });
    S.store.tx(() => { this.db.prepare(`DELETE FROM fix_pages WHERE run_id IN (${q(f)})`).run(...f); this.db.prepare(`DELETE FROM fix_runs WHERE id IN (${q(f)})`).run(...f); this.db.prepare(`DELETE FROM proc_tasks WHERE id IN (${q(a)})`).run(...a); });
    return true;
  }
}

module.exports = { ProcTasks };
