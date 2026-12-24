'use strict';
// PPT 排版检查与修正（v3.38，翻译后使用）：按字宽估算每个文本框 / 表格 / SmartArt 图形需要的高度，与同一位置的原稿比较，
// 比原稿更“满”、放不下、或长单词被截断的算排版错乱。修正顺序：略超 → 缩小字号；超得多 → 大模型精简表达 → 再缩小字号（不低于下限）。
// 仍放不下的列在检查结果中，由用户处理。只依赖文件内容，没有安装 Office 也能检查。
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { openZip } = require('../base/zip');
const { saveEdited } = require('../base/zipwriter');
const { kids, all, Deck, partsOf, phOf, samePh, drawn, TITLE_PH, FOOT_PH, NS_A } = require('./fontunify');
const { encode, bare } = require('./ppttrans');

const EMU = 12700;
const num = (el, a, d = null) => (el && el.hasAttribute(a) && el.getAttribute(a) !== '' ? Number(el.getAttribute(a)) : d);

// ---------- 字宽 ----------
const AR = {}; // Arial 字宽（千分之一字号）
for (const [w, cs] of Object.entries({ 222: 'ijl', 278: 'ftI ./,:;!|[]\\', 333: 'r()-“”', 191: '\'’', 355: '"', 389: '*', 500: 'cksvxyzJ', 556: 'abdeghnopquL0123456789$?#_', 584: '+=<>~', 611: 'FTZ', 667: 'ABEKPSVXY&', 722: 'wCDHNRU', 778: 'GOQ', 833: 'mM', 889: '%', 944: 'W', 1015: '@' })) for (const c of cs) AR[c] = w / 1000;
const WIDE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u2460-\u24ff\u25a0-\u25ff\u2190-\u21ff\u2014\u2026]/;
const chW = (c) => AR[c] || (WIDE.test(c) ? 1 : /[\u0400-\u04ff]/.test(c) ? 0.6 : /[\u0600-\u06ff]/.test(c) ? 0.45 : /[\u0300-\u036f\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/.test(c) ? 0 : /\p{Lu}/u.test(c) ? 0.68 : /\p{Extended_Pictographic}/u.test(c) ? 1.2 : 0.54);
const CJK = /[\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff]/;
const NOSTART = /[，。、；：！？）】》”’%,.;:!?)\]]/;

/** 一段排几行：segs = [{ t, sz(磅), b }]，宽度 w（磅） → { lines, h, wide: 最长单词是否超宽, max: 最宽一行 } */
function measure(para, w, k = 1) {
  const toks = [];
  for (const s of para.segs) for (const m of s.t.matchAll(/\n|[^\s\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uff60\u3000]+|\s|[^]/gu)) {
    const pt = s.sz * k; let x = 0; for (const c of m[0]) x += chW(c); x *= pt * (s.b ? 1.07 : 1.02);
    const last = toks[toks.length - 1];
    if (last && last.word && !/\s/.test(m[0]) && !CJK.test(m[0]) && m[0] !== '\n' && !/[\uff00-\uff60\u3000-\u303f]/.test(m[0]) && last.glue) { last.w += x; last.pt = Math.max(last.pt, pt); } else toks.push({ nl: m[0] === '\n', sp: /^\s$/.test(m[0]) && m[0] !== '\n', w: x, pt, word: !CJK.test(m[0]) && m[0] !== '\n' && !/^\s$/.test(m[0]), glue: true, ns: NOSTART.test(m[0]) });
  }
  const first = para.segs.length ? Math.max(...para.segs.map((s) => s.sz)) * k : para.sz * k;
  let lines = 1, cur = 0, max = 0, wide = 0; const hs = [0];
  for (const t of toks) {
    if (t.nl) { max = Math.max(max, cur); lines++; cur = 0; hs.push(0); continue; }
    if (t.word && t.w > w) wide = Math.max(wide, t.w);
    if (cur > 0 && cur + t.w > w + 0.5 && !t.sp && !t.ns) { max = Math.max(max, cur); lines++; cur = 0; hs.push(0); if (t.w > w) { const n = Math.floor(t.w / w); lines += n; for (let i = 0; i < n; i++) { hs[hs.length - 1] = t.pt; hs.push(0); } cur = t.w % w; hs[hs.length - 1] = t.pt; continue; } }
    if (t.sp && !cur) continue;
    cur += t.w; hs[hs.length - 1] = Math.max(hs[hs.length - 1], t.pt);
  }
  max = Math.max(max, cur);
  const lh = (pt) => (para.pts ? para.pts : (pt || first) * para.lh * para.pct);
  return { lines, h: hs.reduce((n, x) => n + lh(x), 0) + (para.bef + para.aft) * (para.fix ? 1 : k), wide, max };
}
const total = (paras, w, k = 1) => { let h = 0, wide = 0, max = 0, lines = 0; paras.forEach((p, i) => { const m = measure(p, Math.max(4, w - p.ind), k); h += m.h - (i ? 0 : p.bef * (p.fix ? 1 : k)); if (m.wide) wide = Math.max(wide, m.wide / Math.max(4, w - p.ind)); max = Math.max(max, m.max + p.ind); lines += m.lines; }); return { h, wide, max, lines }; };

// ---------- 继承的段落 / 文本框属性 ----------
const lvlOf = (holder, lvl) => (holder && kids(holder, `a:lvl${lvl}pPr`)[0]) || null;
class Ctx {
  constructor(ch) { this.ch = ch; this.memo = new Map(); }
  /** 占位符在版式 / 母版中对应的形状 */
  bases(sp) {
    const ph = phOf(sp); if (!ph) return [];
    const k = `${ph.getAttribute('type')}|${ph.getAttribute('idx')}`;
    if (!this.memo.has(k)) {
      const typeOnly = { getAttribute: (a) => (a === 'type' ? ph.getAttribute('type') : ''), hasAttribute: () => false };
      const find = (d, q) => d && all(d, 'p:sp').find((x) => { const y = phOf(x); return y && samePh(q, y); });
      this.memo.set(k, [find(this.ch.layout, ph), find(this.ch.master, ph) || find(this.ch.master, typeOnly)].filter(Boolean));
    }
    return this.memo.get(k);
  }
  /** 段落属性的来源，从近到远 */
  levels(sp, tb, lvl) {
    const out = [lvlOf(kids(tb, 'a:lstStyle')[0], lvl)];
    if (sp) {
      for (const b of this.bases(sp)) { const t = kids(b, 'p:txBody')[0]; out.push(lvlOf(t && kids(t, 'a:lstStyle')[0], lvl)); }
      const ph = phOf(sp), st = ph && this.ch.master && all(this.ch.master, 'p:txStyles')[0];
      if (st) { const type = ph.getAttribute('type') || 'body'; out.push(lvlOf(kids(st, TITLE_PH.has(type) ? 'p:titleStyle' : FOOT_PH.has(type) ? 'p:otherStyle' : 'p:bodyStyle')[0], lvl)); }
    }
    out.push(lvlOf(this.ch.pres && all(this.ch.pres, 'p:defaultTextStyle')[0], lvl));
    return out.filter(Boolean);
  }
  body(sp, tb) { return [kids(tb, 'a:bodyPr')[0], ...(sp ? this.bases(sp).map((b) => { const t = kids(b, 'p:txBody')[0]; return t && kids(t, 'a:bodyPr')[0]; }) : [])].filter(Boolean); }
}
/** 读一个文字主体 → 可测量的段落；dsz = 没有写字号时的默认（百分之一磅） */
function parasOf(ctx, sp, tb, dsz = 1800) {
  const bps = ctx.body(sp, tb);
  const auto = bps.map((b) => kids(b).find((c) => /^a:(noAutofit|normAutofit|spAutoFit)$/.test(c.nodeName))).find(Boolean);
  const fs = auto && auto.nodeName === 'a:normAutofit' ? (num(auto, 'fontScale', 100000) || 100000) / 100000 : 1;
  const ls = auto && auto.nodeName === 'a:normAutofit' ? (num(auto, 'lnSpcReduction', 0) || 0) / 100000 : 0;
  const paras = kids(tb, 'a:p').map((p) => {
    const pPr = kids(p, 'a:pPr')[0]; const lvl = Math.min(9, (num(pPr, 'lvl', 0) || 0) + 1);
    const lv = ctx.levels(sp, tb, lvl); const src = [pPr, ...lv].filter(Boolean);
    const defs = lv.map((x) => kids(x, 'a:defRPr')[0]).filter(Boolean);
    const isz = (defs.map((d) => num(d, 'sz')).find((x) => x) || dsz) / 100, ib = /^(1|true)$/.test((defs.find((d) => d.hasAttribute('b')) || { getAttribute: () => '' }).getAttribute('b'));
    const segs = [];
    for (const c of kids(p)) {
      if (c.nodeName === 'a:br') { segs.push({ t: '\n', sz: isz * fs, b: false }); continue; }
      if (c.nodeName !== 'a:r' && c.nodeName !== 'a:fld') continue;
      const pr = kids(c, 'a:rPr')[0]; const t = (kids(c, 'a:t')[0] || {}).textContent || '';
      if (t) segs.push({ t, sz: ((num(pr, 'sz') || isz * 100) / 100) * fs, b: pr && pr.hasAttribute('b') ? /^(1|true)$/.test(pr.getAttribute('b')) : ib });
    }
    const end = kids(p, 'a:endParaRPr')[0]; const sz = segs.length ? Math.max(...segs.map((s) => s.sz)) : ((num(end, 'sz') || isz * 100) / 100) * fs;
    const gap = (tag) => { for (const s of src) { const g = kids(s, tag)[0]; if (g) { const a = kids(g, 'a:spcPts')[0], b = kids(g, 'a:spcPct')[0]; return a ? num(a, 'val', 0) / 100 : b ? (num(b, 'val', 0) / 100000) * sz * 1.2 : 0; } } return 0; };
    let pct = 1, pts = 0; for (const s of src) { const g = kids(s, 'a:lnSpc')[0]; if (g) { const a = kids(g, 'a:spcPts')[0], b = kids(g, 'a:spcPct')[0]; if (a) pts = num(a, 'val', 0) / 100; else if (b) pct = num(b, 'val', 100000) / 100000; break; } }
    const attr = (n) => { for (const s of src) if (s.hasAttribute(n)) return num(s, n, 0); return 0; };
    const text = segs.map((s) => s.t).join('');
    return { p, segs, sz, text: text.trim(), pct: Math.max(0.5, pct - ls), pts, lh: CJK.test(text) ? 1.3 : 1.22, bef: gap('a:spcBef'), aft: gap('a:spcAft'), ind: Math.max(0, attr('marL')) / EMU, isz };
  });
  return { paras, bps, auto: auto ? auto.nodeName : '', fs };
}

// ---------- 位置 ----------
const xf = (el, tag = 'a:xfrm') => { const x = el && kids(el, tag)[0]; const o = x && kids(x, 'a:off')[0], e = x && kids(x, 'a:ext')[0]; return e ? { x: num(o, 'x', 0), y: num(o, 'y', 0), w: num(e, 'cx', 0), h: num(e, 'cy', 0), el: x } : null; };
function rectOf(ctx, sp) {
  let r = xf(kids(sp, 'p:spPr')[0]); const own = !!r;
  if (!r) for (const b of ctx.bases(sp)) { r = xf(kids(b, 'p:spPr')[0]); if (r) break; }
  return r && { ...r, own };
}
/** 组合内坐标 → 页面坐标 */
function toPage(el, r) {
  let { x, y, w, h } = r, k = 1;
  for (let g = el.parentNode; g; g = g.parentNode) {
    if (g.nodeName !== 'p:grpSp') continue;
    const pr = kids(g, 'p:grpSpPr')[0], t = xf(pr); const m = t && t.el; const co = m && kids(m, 'a:chOff')[0], ce = m && kids(m, 'a:chExt')[0];
    if (!ce || !num(ce, 'cx') || !num(ce, 'cy')) continue;
    const sx = t.w / num(ce, 'cx'), sy = t.h / num(ce, 'cy');
    x = t.x + (x - num(co, 'x', 0)) * sx; y = t.y + (y - num(co, 'y', 0)) * sy; w *= sx; h *= sy; k *= sx;
  }
  return { x, y, w, h, inGroup: k };
}
// 图形内能写字的区域占比（宽, 高）
const INNER = { ellipse: [0.71, 0.71], diamond: [0.5, 0.5], triangle: [0.5, 0.5], flowChartDecision: [0.5, 0.5], flowChartConnector: [0.71, 0.71], chevron: [0.66, 1], homePlate: [0.86, 1], hexagon: [0.8, 0.8], octagon: [0.88, 0.88], rightArrow: [0.8, 0.5], leftArrow: [0.8, 0.5], upArrow: [0.5, 0.8], downArrow: [0.5, 0.8], cloud: [0.7, 0.6], donut: [0.71, 0.71], parallelogram: [0.75, 0.9], can: [1, 0.75] };
const PIC = new Set(['p:pic', 'p:graphicFrame', 'p:sp', 'p:cxnSp']);

/** 一页（或 SmartArt 图形）中可检查的文字块 */
function blocksOf(doc, ctx, size, type) {
  const out = [];
  if (type === 'diagram') {
    all(doc, 'dsp:sp').forEach((sp, i) => {
      const tb = kids(sp, 'dsp:txBody')[0]; if (!tb) return;
      const r = xf(sp, 'dsp:txXfrm') || xf(kids(sp, 'dsp:spPr')[0]); if (!r || !r.w || !r.h) return;
      const x = parasOf(ctx, null, tb); if (!x.paras.some((p) => p.text)) return;
      out.push({ key: `g${i}`, kind: 'SmartArt', role: 'diagram', tb, ...x, ...inner(x.bps, r.w, r.h, null), room: null, sig: `${Math.round(r.w / 20000)}x${Math.round(r.h / 20000)}` });
    });
    return out;
  }
  // 全部对象的位置，用来判断文本框下方还有多少空白
  const solid = [];
  for (const el of all(doc, '*')) {
    if (!PIC.has(el.nodeName) || el.nodeName === 'p:cxnSp') continue;
    const r0 = el.nodeName === 'p:sp' ? rectOf(ctx, el) : el.nodeName === 'p:graphicFrame' ? xf(el, 'p:xfrm') : xf(kids(el, 'p:spPr')[0]);
    if (r0 && r0.w && r0.h) solid.push({ el, ...toPage(el, r0) });
  }
  const roomBelow = (me, el) => {
    let lim = size.h * 0.985; const bottom = me.y + me.h;
    for (const o of solid) {
      if (o.el === el || Math.min(me.x + me.w, o.x + o.w) - Math.max(me.x, o.x) < Math.min(me.w, o.w) * 0.08) continue;
      if (o.el.nodeName === 'p:sp' && !drawn(o.el) && !all(o.el, 'a:t').some((t) => t.textContent.trim())) continue;
      if (o.x <= me.x + 9e3 && o.y <= me.y + 9e3 && o.x + o.w >= me.x + me.w - 9e3 && o.y + o.h >= bottom - 9e3) lim = Math.min(lim, o.y + o.h); // 外框
      else if (o.y >= bottom - me.h * 0.25 && o.y > me.y) lim = Math.min(lim, o.y);
    }
    return Math.max(me.h, lim - me.y);
  };
  const roomRight = (me, el) => { let lim = size.w * 0.985; for (const o of solid) { if (o.el === el || Math.min(me.y + me.h, o.y + o.h) - Math.max(me.y, o.y) < me.h * 0.1) continue; if (o.x <= me.x + 9e3 && o.x + o.w >= me.x + me.w - 9e3) lim = Math.min(lim, o.x + o.w); else if (o.x >= me.x + me.w * 0.7) lim = Math.min(lim, o.x); } return Math.max(me.w, lim - me.x); };
  all(doc, 'p:sp').forEach((sp, i) => {
    const tb = kids(sp, 'p:txBody')[0]; if (!tb) return;
    const ph = phOf(sp), pt = ph ? ph.getAttribute('type') || 'body' : '';
    if (FOOT_PH.has(pt)) return;
    const r = rectOf(ctx, sp); if (!r || !r.w) return;
    const x = parasOf(ctx, sp, tb); if (!x.paras.some((p) => p.text)) return;
    const page = toPage(sp, r), k = page.inGroup || 1;
    const attr = (n, d) => { for (const b of x.bps) if (b.hasAttribute(n)) return b.getAttribute(n); return d; };
    const geom = kids(sp, 'p:spPr')[0] && kids(kids(sp, 'p:spPr')[0], 'a:prstGeom')[0];
    const box = inner(x.bps, page.w, page.h, geom && geom.getAttribute('prst')); // 组合缩放时字号不变，按页面上的实际大小算
    const vert = /vert|eaVert|270/i.test(attr('vert', 'horz')) && attr('vert', 'horz') !== 'horz';
    const isDrawn = drawn(sp), top = attr('anchor', 't') === 't';
    const b = { key: String(i), kind: TITLE_PH.has(pt) ? '标题' : '文字', role: TITLE_PH.has(pt) ? 'title' : 'body', sp, tb, ...x, ...box, vert, wrap: attr('wrap', 'square') !== 'none', rect: r, k };
    if (vert) [b.w, b.h] = [b.h, b.w];
    b.room = !vert && !isDrawn && top ? b.h + (roomBelow(page, sp) - page.h) / EMU : null; // 没有边框底色、顶端对齐的文本框：下方空白也可以用
    b.grow = x.auto === 'a:spAutoFit' && r.own && k === 1 && !vert ? b.h + (roomBelow(page, sp) - page.h) / EMU : null;
    const al = b.paras.map((p) => { const pr = kids(p.p, 'a:pPr')[0]; return pr && pr.getAttribute('algn'); }).find(Boolean) || 'l';
    if (!b.wrap) b.wide = !isDrawn && al === 'l' ? b.w + (roomRight(page, sp) - page.w) / EMU : b.w;
    b.sig = `${Math.round(page.w / 60000)}x${Math.round(page.h / 60000)}`;
    out.push(b);
  });
  all(doc, 'a:tbl').forEach((t, i) => {
    let fr = t; while (fr && fr.nodeName !== 'p:graphicFrame') fr = fr.parentNode;
    const r = fr && xf(fr, 'p:xfrm'); if (!r) return;
    const page = toPage(fr, r);
    const cols = all(t, 'a:gridCol').map((c) => num(c, 'w', 0) / EMU);
    const rows = kids(t, 'a:tr').map((tr, ri) => {
      let c = 0; const cells = [];
      for (const tc of kids(tr, 'a:tc')) {
        const span = num(tc, 'gridSpan', 1) || 1, at = c++;
        if (/^(1|true)$/.test(tc.getAttribute('hMerge') || '') || /^(1|true)$/.test(tc.getAttribute('vMerge') || '')) continue;
        const tb = kids(tc, 'a:txBody')[0]; if (!tb) continue;
        const pr = kids(tc, 'a:tcPr')[0];
        cells.push({ key: `${ri}.${at}`, tb, ...parasOf(ctx, null, tb), rs: num(tc, 'rowSpan', 1) || 1, w: cols.slice(at, at + span).reduce((a, b) => a + b, 0) - (num(pr, 'marL', 91440) + num(pr, 'marR', 91440)) / EMU, pad: (num(pr, 'marT', 45720) + num(pr, 'marB', 45720)) / EMU });
      }
      return { h: num(tr, 'h', 0) / EMU, cells };
    });
    out.push({ key: `t${i}`, kind: '表格', role: 'table', rows, h: rows.reduce((n, x) => n + x.h, 0), max: Math.max(roomBelow(page, fr)) / EMU, sig: '' });
  });
  return out;
}
function inner(bps, w, h, geom) {
  const g = (n, d) => { for (const b of bps) if (b.hasAttribute(n)) return num(b, n, d); return d; };
  const f = INNER[geom] || [1, 1]; const cols = Math.max(1, g('numCol', 1));
  return { w: Math.max(6, (w * f[0] - g('lIns', 91440) - g('rIns', 91440)) / EMU / cols), h: Math.max(4, ((h * f[1] - g('tIns', 45720) - g('bIns', 45720)) / EMU) * cols) };
}

// ---------- 判断 ----------
const TOL = 1.02;
const rowH = (row, k) => row.cells.reduce((m, c) => (c.rs > 1 ? m : Math.max(m, total(c.paras, c.w, k).h + c.pad)), row.h);
const tableH = (b, k = 1) => b.rows.reduce((n, r) => n + rowH(r, k), 0);
const cellWide = (b, k = 1) => Math.max(0, ...b.rows.flatMap((r) => r.cells.map((c) => total(c.paras, c.w, k).wide)));
/** 原稿中同一块的占用，作为“允许多满”的基准 */
function baseOf(b) {
  if (!b) return {};
  if (b.rows) return { h: tableH(b), wide: cellWide(b) };
  const m = total(b.paras, b.wrap === false ? 1e6 : b.w); return { h: m.h, wide: m.wide, max: m.max };
}
/** 缩放 k 时是否放得下 → null 或 { why, need, have } */
function check(b, base, k = 1) {
  if (b.rows) {
    const h = tableH(b, k), have = Math.max(b.max, Math.min(base.h || 0, b.max * 1.1));
    if (h > have * 1.01) return { why: '表格超出页面或压住下方内容', need: h, have };
    if (cellWide(b, k) > Math.max(1.01, base.wide || 0)) return { why: '单词比单元格宽', word: true };
    return null;
  }
  const w = b.wrap === false ? 1e6 : b.w; const m = total(b.paras, w, k);
  if (b.wrap === false) { const have = Math.max(b.wide, Math.min(base.max || 0, b.wide * 1.25)); if (m.max > have * TOL) return { why: '文字超出宽度', need: m.max, have, width: true }; }
  const have = Math.max(b.h, b.room || 0, b.grow || 0, Math.min(base.h || 0, b.h * 1.35));
  if (m.h > have * TOL && m.h > have + 1) return { why: '文字超出文本框', need: m.h, have };
  if (b.wrap !== false && m.wide > Math.max(1.01, base.wide || 0)) return { why: '单词比文本框宽', word: true };
  return null;
}
const cellsOf = (b) => (b.rows ? b.rows.flatMap((r) => r.cells) : [b]);
const parasIn = (b) => cellsOf(b).flatMap((c) => c.paras);
const mainSz = (b) => { const m = new Map(); for (const p of parasIn(b)) for (const s of p.segs) m.set(s.sz, (m.get(s.sz) || 0) + s.t.length); return [...m].sort((x, y) => y[1] - x[1])[0]?.[0] || 18; };
/** 最多缩到多少：不低于可读下限，也不超过三成 */
function floorOf(b, word) { const s = mainSz(b); const min = b.role === 'title' ? 16 : b.role === 'table' || b.role === 'diagram' ? 8 : 9; return Math.min(1, Math.max(word ? 0.5 : 0.68, s <= min ? 0.9 : min / s)); }
function fitScale(b, base, floor) { for (let k = 0.975; k >= floor - 1e-6; k -= 0.025) if (!check(b, base, k)) return k; return null; }

/** 改字号：把有效字号写到每个字符属性上（原来继承的也写明） */
function applyScale(b, k) {
  for (const c of cellsOf(b)) for (const p of c.paras) {
    const doc = p.p.ownerDocument;
    const set = (pr) => { const cur = num(pr, 'sz') || Math.round(p.isz * 100); pr.setAttribute('sz', String(Math.max(100, Math.floor((cur * k) / 50) * 50))); };
    for (const r of [...kids(p.p, 'a:r'), ...kids(p.p, 'a:fld')]) { let pr = kids(r, 'a:rPr')[0]; if (!pr) { pr = doc.createElementNS(NS_A, 'a:rPr'); r.insertBefore(pr, r.firstChild); } set(pr); }
    const end = kids(p.p, 'a:endParaRPr')[0]; if (end) set(end);
  }
}
/** 精简到多少字：每段按同一比例缩短，在 0.92 倍字号时放得下 */
function limits(b, base) {
  const texts = parasIn(b).filter((p) => p.text);
  const cut = (f) => ({ ...b, ...(b.rows ? { rows: b.rows.map((r) => ({ ...r, cells: r.cells.map((c) => ({ ...c, paras: c.paras.map((p) => short(p, f)) })) })) } : { paras: b.paras.map((p) => short(p, f)) }) });
  let f = 0.9; for (; f > 0.35; f -= 0.05) if (!check(cut(f), base, 0.92)) break;
  let list = texts.filter((p) => p.text.length >= 8);
  if (b.rows) { const grown = new Set(b.rows.filter((r) => rowH(r, 1) > r.h * 1.02).flatMap((r) => r.cells.flatMap((c) => c.paras))); list = list.filter((p) => grown.has(p)); }
  return list.map((p) => ({ para: p, max: Math.max(4, Math.floor(p.text.length * f)) }));
}
const short = (p, f) => { if (p.text.length < 8) return p; let n = Math.floor(p.text.length * f); return { ...p, segs: p.segs.map((s) => { const t = s.t.slice(0, Math.max(0, n)); n -= s.t.length; return { ...s, t }; }).filter((s) => s.t) }; };

const xs = new XMLSerializer();
/**
 * 检查 file（翻译后）的所选页面，对照 before（翻译前、结构相同），修正后写到 outPath。
 * opts：pages 页码数组 | null；shorten(items) → 精简后的文字数组（没有时只缩小字号）；onProgress(阶段, done, total)；check() 暂停 / 关闭检查点；onText(页, key, 新文字)
 * → { pages: 检查的页数, issues: [{ page, key, kind, why, fix, left, text }], shortened, shrunk, left, fixed }
 */
async function repairLayout(file, before, outPath, { pages = null, shorten = null, onProgress = () => {}, check: gate = async () => {}, onText = () => {} } = {}) {
  const za = await openZip(file), zb = await openZip(before);
  try {
    const da = new Deck(za), dbk = new Deck(zb); const parts = await partsOf(za, da), partsB = await partsOf(zb, dbk);
    const want = pages ? new Set(pages) : null;
    const nos = parts.slides.map((_, i) => i + 1).filter((n) => !want || want.has(n));
    const docs = new Map(); const list = []; const issues = [];
    const parse = async (z, part) => new DOMParser().parseFromString(await z.text(part), 'text/xml');
    const load = async (part, partB, page, chain, chainB, type, dataPart = null) => {
      if (docs.has(part)) return;
      const doc = await parse(za, part); const old = partB && zb.has(partB) ? await parse(zb, partB) : null;
      const size = (() => { const s = all(chain.pres, 'p:sldSz')[0]; return { w: num(s, 'cx', 12192000), h: num(s, 'cy', 6858000) }; })();
      const ctx = new Ctx(chain); const read = () => blocksOf(doc, ctx, size, type);
      const olds = new Map((old ? blocksOf(old, new Ctx(chainB), size, type) : []).map((b) => [b.key, baseOf(b)]));
      docs.set(part, { doc, page, read, olds, dirty: false, type, dataPart, data: dataPart ? await parse(za, dataPart) : null });
      list.push(part);
    };
    let n = 0;
    for (const no of nos) {
      await gate(); onProgress('检查排版', ++n, nos.length);
      const part = parts.slides[no - 1], partB = partsB.slides[no - 1];
      const ch = await da.chain(part), chB = partB ? await dbk.chain(partB) : ch;
      await load(part, partB, no, ch, chB, 'slide');
      const dg = (await da.rels(part)).filter((r) => r.type === 'diagramDrawing' && za.has(r.abs)), dgB = partB ? (await dbk.rels(partB)).filter((r) => r.type === 'diagramDrawing') : [];
      const dd = (await da.rels(part)).filter((r) => r.type === 'diagramData' && za.has(r.abs));
      for (let i = 0; i < dg.length; i++) await load(dg[i].abs, dgB[i] && dgB[i].abs, no, ch, chB, 'diagram', dd[i] && dd[i].abs);
    }
    const scan = () => { const bad = []; for (const part of list) { const d = docs.get(part); for (const b of d.read()) { const base = d.olds.get(b.key) || {}; const c = check(b, base); if (c) bad.push({ part, d, b, base, c }); } } return bad; };
    const rec = new Map(); // 位置 → 问题记录
    const note = (x) => { const k = `${x.part}|${x.b.key}`; if (!rec.has(k)) { const r = { page: x.d.page, key: x.b.key, kind: x.b.kind, why: x.c.why, fix: [], left: false, text: parasIn(x.b).map((p) => p.text).filter(Boolean).join(' / ').slice(0, 120) }; rec.set(k, r); issues.push(r); } return rec.get(k); };
    let bad = scan(); bad.forEach(note);
    // ① 精简表达：缩小一点字号（≥ 0.88）放得下的不改文字
    let shortened = 0;
    for (let round = 0; shorten && round < 2; round++) {
      const need = bad.filter((x) => { const k = fitScale(x.b, x.base, Math.max(0.88, floorOf(x.b))); return k == null && !x.c.word; });
      const items = need.flatMap((x) => limits(x.b, x.base).map((l) => ({ x, ...l })));
      if (!items.length) break;
      await gate(); onProgress('精简表达', 0, items.length);
      const encs = items.map((it) => encode(it.para.p));
      const got = await shorten(items.map((it, i) => ({ page: it.x.d.page, text: encs[i].text, max: it.max })), (d, t) => onProgress('精简表达', d, t));
      const hit = new Map();
      items.forEach((it, i) => {
        if (!got[i]) return;
        encs[i].write(got[i], null); it.x.d.dirty = true; shortened++;
        if (it.x.d.data) for (const p of all(it.x.d.data, 'a:p')) { const e = encode(p); if (e && e.plain === encs[i].plain) e.write(got[i], null); } // SmartArt 的数据也同步，再次编辑时不变回长句
        const r = note(it.x); if (!hit.has(r)) hit.set(r, 0); hit.set(r, hit.get(r) + 1);
        onText(it.x.d.page, encs[i].plain, bare(got[i]).replace(/\s+/g, ' '));
      });
      for (const r of hit.keys()) if (!r.fix.includes('精简表达')) r.fix.push('精简表达');
      if (!hit.size) break;
      bad = scan();
    }
    // ② 缩小字号；同一页大小、字号相同的一组文本框一起缩，保持整齐
    let shrunk = 0;
    for (const part of list) {
      await gate();
      const d = docs.get(part); const blocks = d.read(); const plan = new Map();
      for (const b of blocks) { const base = d.olds.get(b.key) || {}; const c = check(b, base); if (!c) continue; const fl = floorOf(b, c.word); plan.set(b, { k: fitScale(b, base, fl) || fl, own: true, r: note({ part, d, b, c }) }); }
      if (!plan.size) continue;
      for (const [b, p] of [...plan]) if (!b.rows && b.role !== 'title') { const s = mainSz(b); for (const o of blocks) if (o !== b && !o.rows && o.sig === b.sig && o.kind === b.kind && mainSz(o) === s) { const q = plan.get(o); if (!q) plan.set(o, { k: p.k }); else q.k = Math.min(q.k, p.k); } }
      for (const [b, p] of plan) { const s = mainSz(b); applyScale(b, p.k); d.dirty = true; shrunk++; if (p.r) p.r.fix.push(`字号 ${+s.toFixed(1)}→${Math.floor(s * p.k * 2) / 2}`); }
    }
    // ③ 随文字伸缩的文本框：把高度改成实际需要的（PowerPoint 打开时不会自己重算）；不换行的文字同样把宽度改成实际需要的
    for (const part of list) { const d = docs.get(part); if (d.type !== 'slide') continue; for (const b of d.read()) {
      if (b.wrap === false && b.wide > b.w + 1 && b.rect.own && b.k === 1) { const add = Math.round((Math.min(b.wide, total(b.paras, 1e6).max) - b.w) * EMU); if (add > EMU) { kids(b.rect.el, 'a:ext')[0].setAttribute('cx', String(b.rect.w + add)); d.dirty = true; } }
      if (b.grow && b.rect && b.rect.el) { const m = total(b.paras, b.wrap === false ? 1e6 : b.w); const add = Math.round((m.h - b.h) * EMU); if (add > EMU * 2) { const e = kids(b.rect.el, 'a:ext')[0]; e.setAttribute('cy', String(b.rect.h + add)); d.dirty = true; } }
    } }
    // ④ 复查：仍放不下的留给用户处理
    let left = 0; for (const x of scan()) { const r = note(x); r.left = true; r.why = x.c.why; left++; }
    onProgress('检查排版', nos.length, nos.length);
    const edits = new Map(); for (const part of list) { const d = docs.get(part); if (!d.dirty) continue; edits.set(part, xs.serializeToString(d.doc)); if (d.data) edits.set(d.dataPart, xs.serializeToString(d.data)); }
    await saveEdited(za, edits, outPath);
    issues.sort((a, b) => a.page - b.page);
    return { pages: nos.length, issues, shortened, shrunk, left, fixed: issues.filter((x) => !x.left).length };
  } finally { za.close(); zb.close(); }
}

module.exports = { repairLayout, measure, total, blocksOf, Ctx, check, baseOf, chW };
