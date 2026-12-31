'use strict';
// PPT 处理任务每一步的进展与详情（v4.7，用户要求“展开看到具体的每一个步骤和进展，以及处理详情”）。
// 一行 = { k: prep | translate | convert | font | fix | save, status: wait | running | choose | done | failed | stopped, start, end, pct, label, lines: [[时间, 正在做什么]], facts: [处理结果], out: { path, name }, error }
// 每步开始、结束时写库；进行中的进度只发事件（TICK_MS 一次），不写库。
// 逐页（v4.9，用户要求“处理详情中展示每一页的处理进度”）：pages = [{ no, src（原页码，和 no 不同时）, title, cells: { 步骤: { s: wait | running | done | part | failed | choose | stopped, a, b, label, note, error } } }]，
// 每一步那一行的状态、进度由各页汇总得出；SAVE_MS 写一次库。
const { langOf } = require('./ppttrans');

const TICK_MS = 400, SAVE_MS = 1500, MAX_LINES = 40;
const ROLE = { title: '标题', sub: '小标题', body: '内容', diagram: '图示' };
const fresh = (k) => ({ k, status: 'wait', start: null, end: null, pct: 0, label: '', lines: [], facts: [], out: null, error: '' });
const phase = (s) => String(s).replace(/\d+/g, '#').split('：')[0];

/** 这一步用的设置 */
function settingOf(k, o) {
  if (k === 'translate' && o.translate) return [`译为${langOf(o.translate.to).name}`, o.translate.fix !== false && '检查排版', o.translate.notes && '含讲解词', o.translate.fresh ? '全部重新翻译' : '沿用以前译过的句子', String(o.translate.terms || '').trim() && '有术语对照'].filter(Boolean).join('，');
  if (k === 'convert' && o.convert) return { toLight: '统一白底', toDark: '统一黑底' }[o.convert.direction] || '黑白互换';
  if (k === 'font' && o.font) return Object.keys(ROLE).map((r) => { const f = o.font[r] || {}; const t = [f.ea, f.latin, Number(f.size) > 0 && `${Number(f.size)} 磅`].filter(Boolean).join(' / '); return t && `${ROLE[r]} ${t}`; }).filter(Boolean).join('；');
  if (k === 'fix' && o.fix) return [[o.fix.font !== false && '字体与字号', o.fix.layout !== false && '排版'].filter(Boolean).join('、'), o.fix.note && `要求：${o.fix.note}`].filter(Boolean).join('；');
  return '';
}

/** 没有记录的任务（以前版本做的）：按做到第几步补一份 */
function logOf(r) {
  if (r.log) return r.log;
  const st = (i) => (r.status === 'done' || i < r.step ? 'done' : i > r.step || r.status === 'queued' ? 'wait' : ['failed', 'stopped', 'choose'].includes(r.status) ? r.status : 'running');
  return r.steps.map((k, i) => ({ ...fresh(k), status: st(i), error: st(i) === 'failed' ? r.error || '' : '' }));
}

class ProcLog {
  /** from = 从第几步接着做（前面的记录保留）；null = 从头 */
  constructor({ steps, old = null, from = null, pages = null, save, tick, savePages = () => {} }) {
    this.steps = steps; this.savePages = savePages; this.saved = 0; this.cur = null; this.pages = (from != null && pages) || [];
    if (this.pages.length) for (const p of this.pages) for (const k of steps.slice(from - 1)) p.cells[k] = { s: 'wait' };
    this.save = save; this.tickOut = tick; this.now = null; this.last = 0;
    const keep = from != null && old && old.length === steps.length + 2;
    this.rows = keep ? old.map((x, i) => (i <= from ? x : fresh(x.k))) : ['prep', ...steps, 'save'].map(fresh);
  }
  begin(k) { const x = this.rows.find((q) => q.k === k); Object.assign(x, fresh(k), { status: 'running', start: Date.now() }); this.now = x; this.save(this.rows); }
  tick(pct, label) {
    const x = this.now; if (!x) return; const t = Date.now();
    x.pct = Math.max(0, Math.min(1, pct || 0));
    if (label) { x.label = label; const l = x.lines[x.lines.length - 1]; if (l && phase(l[1]) === phase(label)) l[1] = label; else { x.lines.push([t, label]); if (x.lines.length > MAX_LINES) x.lines.shift(); } }
    if (t - this.last >= TICK_MS) { this.last = t; this.tickOut(this.rows); }
  }
  done(facts = [], out = null) { const x = this.now; if (!x) return; Object.assign(x, { status: 'done', end: Date.now(), pct: 1, facts: facts.filter(Boolean), out }); this.now = null; this.save(this.rows); }
  // ---------- 逐页 ----------
  setPages(l) { this.pages = l.map((p) => ({ ...p, cells: Object.fromEntries(this.steps.map((k) => [k, { s: 'wait' }])) })); this.keepPages(true); }
  keepPages(force = false) { const t = Date.now(); if (force || t - this.saved > SAVE_MS) { this.saved = t; this.savePages(this.pages, this.rows); } }
  cell(no, k) {
    const p = this.pages.find((x) => x.no === no), x = this.rows.find((q) => q.k === k); this.cur = { p, k, x };
    p.cells[k] = { s: 'running', a: Date.now() }; if (x.status !== 'running') Object.assign(x, { status: 'running', start: x.start || Date.now(), end: null }); this.sum(k, `第 ${no} 页`); this.push(true);
  }
  cellTick(label) { const c = this.cur; if (!c) return; c.p.cells[c.k].label = label; c.x.label = `第 ${c.p.no} 页 · ${label}`; this.push(); }
  cellEnd(s, note = '', error = '') {
    const c = this.cur; if (!c) return; const a = c.p.cells[c.k].a; c.p.cells[c.k] = { s, a, b: Date.now(), note, ...(error ? { error } : {}) };
    if (error) { c.x.lines.push([Date.now(), `第 ${c.p.no} 页：${error}`]); if (c.x.lines.length > MAX_LINES) c.x.lines.shift(); }
    this.cur = null; this.sum(c.k, c.x.label); this.push(true, c.p); this.keepPages();
  }
  /** 各页 → 这一步的进度与没完成的页数 */
  sum(k, label) { const x = this.rows.find((q) => q.k === k), l = this.pages.map((p) => p.cells[k].s); const done = l.filter((s) => !['wait', 'running'].includes(s)).length; x.pct = done / Math.max(1, l.length); x.label = label; x.ms = this.pages.reduce((t, p) => t + (p.cells[k].b ? p.cells[k].b - p.cells[k].a : 0), 0); x.bad = l.filter((s) => s === 'failed' || s === 'part').length; }
  /** 这一步各页都轮到了 */
  stepEnd(k, status, facts = [], out = null) { const x = this.rows.find((q) => q.k === k); Object.assign(x, { status, start: x.start || Date.now(), end: Date.now(), pct: 1, facts: facts.filter(Boolean), ...(out ? { out } : {}) }); this.keepPages(true); this.save(this.rows); }
  push(now = false, p = this.cur && this.cur.p) { const t = Date.now(); if (now || t - this.last >= TICK_MS) { this.last = t; clearTimeout(this.late); this.late = null; this.tickOut(this.rows, p); } else if (!this.late) { this.late = setTimeout(() => { this.late = null; if (this.cur) this.push(true); }, TICK_MS); if (this.late.unref) this.late.unref(); } } // 太密的合并成一次，最后一次不丢

  /** 停在这一步：choose 等用户选用 / failed / stopped */
  halt(status, error = '', facts = []) {
    if (this.cur) this.cellEnd(status, '', error);
    const live = this.rows.filter((r) => r !== this.now && r.status === 'running'), who = live.find((x) => x.bad) || live[live.length - 1]; // 有页没做成的那一步
    for (const x of live) Object.assign(x, { status: x === who || status !== 'failed' ? status : 'stopped', end: Date.now(), error: x === who ? error : '' });
    if (this.pages.length) this.keepPages(true);
    const x = this.now; if (x) Object.assign(x, { status, end: Date.now(), error, facts: facts.filter(Boolean) }); this.now = null; this.save(this.rows);
  }
}

module.exports = { ProcLog, logOf, settingOf };
