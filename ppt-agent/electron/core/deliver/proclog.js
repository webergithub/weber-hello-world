'use strict';
// PPT 处理任务每一步的进展与详情（v4.7，用户要求“展开看到具体的每一个步骤和进展，以及处理详情”）。
// 一行 = { k: prep | translate | convert | font | fix | save, status: wait | running | choose | done | failed | stopped, start, end, pct, label, lines: [[时间, 正在做什么]], facts: [处理结果], out: { path, name }, error }
// 每步开始、结束时写库；进行中的进度只发事件（TICK_MS 一次），不写库。
const { langOf } = require('./ppttrans');

const TICK_MS = 400, MAX_LINES = 40;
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
  constructor({ steps, old = null, from = null, save, tick }) {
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
  /** 停在这一步：choose 等用户选用 / failed / stopped */
  halt(status, error = '', facts = []) { const x = this.now; if (x) Object.assign(x, { status, end: Date.now(), error, facts: facts.filter(Boolean) }); this.now = null; this.save(this.rows); }
}

module.exports = { ProcLog, logOf, settingOf };
