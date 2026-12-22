'use strict';
// PPT 字体统一（v3.13）：导入一个 PPT，统一标题与正文的字体（西文 / 中文）和字号，另存为新文件（不改原文件）。
// 处理范围：每页的标题占位符（title / ctrTitle）与其余文字（正文、文本框、可选表格）；可选同时修改母版 / 版式的
// 文字样式与主题字体（major = 标题、minor = 正文），让继承主题 / 母版的文字也一起统一。
// v3.35：文字分四类——title 标题 / sub 小标题 / body 内容 / diagram 图示里的文字（形状、组合、SmartArt、图表），各自设置字体与字号；
// 可只处理所选页面（pages），也可按段落手工改归类（roles）。页脚 / 日期 / 页码只统一字体、不改字号。
const fs = require('fs');
const { ticker, jobCtx } = require('./yieldy');
const path = require('path');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { openZip } = require('./zip');
const { ZipWriter } = require('./zipwriter');

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const TITLE_PH = new Set(['title', 'ctrTitle']);
// a:rPr 子元素中必须排在 latin / ea / cs 之后的元素（DrawingML 顺序：… latin, ea, cs, sym, hlinkClick, hlinkMouseOver, rtl, extLst）
const AFTER_FONTS = new Set(['a:sym', 'a:hlinkClick', 'a:hlinkMouseOver', 'a:rtl', 'a:extLst']);

const kids = (el, name) => { const out = []; for (let c = el && el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.nodeName === name)) out.push(c); return out; };
const all = (el, name) => Array.from(el.getElementsByTagName(name));

/** 形状是否为标题占位符 */
function isTitleShape(sp) {
  const nv = kids(sp, 'p:nvSpPr')[0];
  const nvPr = nv && kids(nv, 'p:nvPr')[0];
  const ph = nvPr && kids(nvPr, 'p:ph')[0];
  return !!(ph && TITLE_PH.has(ph.getAttribute('type')));
}

/** 字体名：主题引用（+mj-lt 等）显示为“主题字体” */
const fontName = (v) => (!v ? '' : v.startsWith('+mj') ? '（主题标题字体）' : v.startsWith('+mn') ? '（主题正文字体）' : v);

/** 设置一个 rPr / defRPr / endParaRPr 的字体与字号 */
function applyRun(doc, rPr, { latin, ea, size }, stats) {
  let changed = false;
  if (size) { const v = String(Math.round(size * 100)); if (rPr.getAttribute('sz') !== v) { rPr.setAttribute('sz', v); changed = true; } }
  for (const [tag, face] of [['a:latin', latin], ['a:ea', ea], ['a:cs', latin]]) {
    if (!face) continue;
    let el = kids(rPr, tag)[0];
    if (!el) {
      el = doc.createElementNS(NS_A, tag);
      const before = kids(rPr).find((c) => AFTER_FONTS.has(c.nodeName) || (tag === 'a:latin' && (c.nodeName === 'a:ea' || c.nodeName === 'a:cs')) || (tag === 'a:ea' && c.nodeName === 'a:cs'));
      if (before) rPr.insertBefore(el, before); else rPr.appendChild(el);
    }
    if (el.getAttribute('typeface') !== face) { el.setAttribute('typeface', face); changed = true; }
    for (const a of ['panose', 'pitchFamily', 'charset']) if (el.hasAttribute(a)) el.removeAttribute(a);
  }
  if (changed && stats) stats.runs++;
  return changed;
}

/** 一个段落中的全部文字（a:r、a:fld、段落结束标记）统一字体字号 */
function applyPara(doc, p, spec, stats) {
  for (const r of [...kids(p, 'a:r'), ...kids(p, 'a:fld')]) {
    let rPr = kids(r, 'a:rPr')[0];
    if (!rPr) { rPr = doc.createElementNS(NS_A, 'a:rPr'); r.insertBefore(rPr, r.firstChild); }
    applyRun(doc, rPr, spec, stats);
  }
  const end = kids(p, 'a:endParaRPr')[0];
  if (end) applyRun(doc, end, spec, null);
}
const applyTxBody = (doc, txBody, spec, stats) => { for (const p of all(txBody, 'a:p')) applyPara(doc, p, spec, stats); };

// ---------- 文字归类（v3.35） ----------
const ROLES = ['title', 'sub', 'body', 'diagram'];
const FOOT_PH = new Set(['ftr', 'dt', 'sldNum', 'hdr']);
const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const paraText = (p) => one([...kids(p)].filter((c) => /^a:(r|fld|br)$/.test(c.nodeName)).map((c) => (c.nodeName === 'a:br' ? ' ' : (kids(c, 'a:t')[0] || {}).textContent || '')).join(''));
const phOf = (sp) => { const nv = kids(sp, 'p:nvSpPr')[0]; const pr = nv && kids(nv, 'p:nvPr')[0]; return (pr && kids(pr, 'p:ph')[0]) || null; };
const num = (el, a) => (el && el.hasAttribute(a) ? Number(el.getAttribute(a)) : null);
const relsOf = (part) => path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels');
const absOf = (part, t) => (t.startsWith('/') ? t.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(part), t)));

/** 读取部件与关系（缓存 DOM；只用于分析，不修改） */
class Deck {
  constructor(zip) { this.zip = zip; this.docs = new Map(); this.relC = new Map(); }
  async doc(part) { if (!this.docs.has(part)) this.docs.set(part, new DOMParser().parseFromString(await this.zip.text(part), 'text/xml')); return this.docs.get(part); }
  async rels(part) {
    if (this.relC.has(part)) return this.relC.get(part);
    const r = relsOf(part);
    const l = this.zip.has(r) ? all(new DOMParser().parseFromString(await this.zip.text(r), 'text/xml'), 'Relationship').filter((x) => x.getAttribute('TargetMode') !== 'External')
      .map((x) => ({ id: x.getAttribute('Id'), type: String(x.getAttribute('Type')).split('/').pop(), abs: absOf(part, x.getAttribute('Target')) })) : [];
    this.relC.set(part, l);
    return l;
  }
  /** 一页的版式 / 母版（用来取继承的字号、加粗） */
  async chain(slide) {
    const lay = (await this.rels(slide)).find((r) => r.type === 'slideLayout');
    const mas = lay && (await this.rels(lay.abs)).find((r) => r.type === 'slideMaster');
    return { layout: lay ? await this.doc(lay.abs) : null, master: mas ? await this.doc(mas.abs) : null, pres: await this.doc('ppt/presentation.xml') };
  }
}

const lvlDef = (holder, lvl) => { const l = holder && kids(holder, `a:lvl${lvl}pPr`)[0]; return (l && kids(l, 'a:defRPr')[0]) || null; };
const lstOf = (sp) => { const tb = kids(sp, 'p:txBody')[0]; return tb && kids(tb, 'a:lstStyle')[0]; };
const samePh = (a, b) => { const t = (x) => x.getAttribute('type') || 'body'; const n = (x) => ({ ctrTitle: 'title', obj: 'body', subTitle: 'body' }[t(x)] || t(x)); return a.getAttribute('idx') && a.getAttribute('idx') === b.getAttribute('idx') ? true : n(a) === n(b) && !a.getAttribute('idx'); };

/** 继承来的字符属性：形状自己的列表样式 → 版式占位符 → 母版占位符 → 母版文字样式 → 演示文稿默认 */
function inherited(sp, lvl, ch, attr) {
  const ph = phOf(sp);
  const from = [lvlDef(lstOf(sp), lvl)];
  if (ph) {
    for (const d of [ch.layout, ch.master]) {
      if (!d) continue;
      const m = all(d, 'p:sp').find((x) => { const q = phOf(x); return q && (samePh(ph, q) || (d === ch.master && samePh({ getAttribute: (k) => (k === 'type' ? ph.getAttribute('type') : ''), hasAttribute: () => false }, q))); });
      if (m) from.push(lvlDef(lstOf(m), lvl));
    }
    const st = ch.master && all(ch.master, 'p:txStyles')[0];
    const type = ph.getAttribute('type') || 'body';
    const tag = TITLE_PH.has(type) ? 'p:titleStyle' : FOOT_PH.has(type) ? 'p:otherStyle' : 'p:bodyStyle';
    if (st) from.push(lvlDef(kids(st, tag)[0], lvl));
  }
  from.push(lvlDef(ch.pres && all(ch.pres, 'p:defaultTextStyle')[0], lvl));
  for (const d of from) if (d && d.hasAttribute(attr)) return d.getAttribute(attr);
  return null;
}

/** 形状是否画出了图形（有填充 / 线框 / 非矩形），用来区分“文本框”和“图示中的形状” */
function drawn(sp) {
  const pr = kids(sp, 'p:spPr')[0];
  const geom = pr && kids(pr, 'a:prstGeom')[0];
  if (geom && !/^(rect|)$/.test(geom.getAttribute('prst') || '')) return true;
  if (pr && kids(pr, 'a:custGeom')[0]) return true;
  if (pr && ['a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill'].some((t) => kids(pr, t)[0])) return true;
  const ln = pr && kids(pr, 'a:ln')[0];
  if (ln && !kids(ln, 'a:noFill')[0] && kids(ln).length) return true;
  const style = kids(sp, 'p:style')[0];
  const nofill = pr && kids(pr, 'a:noFill')[0];
  if (style && !nofill) { const f = kids(style, 'a:fillRef')[0]; if (f && Number(f.getAttribute('idx')) > 0) return true; }
  return false;
}
const inGroup = (el) => { for (let p = el.parentNode; p; p = p.parentNode) if (p.nodeName === 'p:grpSp') return true; return false; };
const yOf = (sp) => { const pr = kids(sp, 'p:spPr')[0]; const x = pr && kids(pr, 'a:xfrm')[0]; const o = x && kids(x, 'a:off')[0]; return o ? Number(o.getAttribute('y')) : null; };

/** 段落的有效字号 / 是否整段加粗 */
function paraLook(sp, p, ch) {
  const pPr = kids(p, 'a:pPr')[0];
  const lvl = Math.min(9, (num(pPr, 'lvl') || 0) + 1);
  const runs = [...kids(p, 'a:r'), ...kids(p, 'a:fld')].map((r) => ({ n: ((kids(r, 'a:t')[0] || {}).textContent || '').trim().length, pr: kids(r, 'a:rPr')[0] })).filter((r) => r.n);
  const iSz = Number(sp ? inherited(sp, lvl, ch, 'sz') : 0) || 1800;
  const iB = sp ? /^(1|true)$/.test(inherited(sp, lvl, ch, 'b') || '') : false;
  let sz = iSz, best = 0;
  for (const r of runs) if (r.n > best) { best = r.n; sz = num(r.pr, 'sz') || iSz; }
  const bold = runs.length > 0 && runs.every((r) => (r.pr && r.pr.hasAttribute('b') ? /^(1|true)$/.test(r.pr.getAttribute('b')) : iB));
  return { size: sz / 100, bold };
}

/** 一页中的全部文字段落：[{ key, role, text, size, bold, p, sp }]；key = 形状序号.段落序号；表格为 t<表序号> */
function classify(doc, ch, over = {}) {
  const items = [];
  const sps = all(doc, 'p:sp');
  const sldH = num(ch.pres && all(ch.pres, 'p:sldSz')[0], 'cy') || 6858000;
  sps.forEach((sp, i) => {
    const tb = kids(sp, 'p:txBody')[0];
    if (!tb) return;
    const ph = phOf(sp);
    const type = ph ? ph.getAttribute('type') || 'body' : '';
    const ps = kids(tb, 'a:p');
    const texts = ps.map(paraText);
    const chars = texts.join('').length, many = texts.filter(Boolean).length;
    let base = 'body';
    if (TITLE_PH.has(type)) base = 'title';
    else if (type === 'subTitle') base = 'sub';
    else if (FOOT_PH.has(type)) base = 'foot';
    else if (!ph && (inGroup(sp) || drawn(sp)) && !(chars > 60 || (many >= 3 && chars > 40))) base = 'diagram';
    ps.forEach((p, k) => { const look = texts[k] ? paraLook(sp, p, ch) : { size: 0, bold: false }; items.push({ key: `${i}.${k}`, base, role: base, text: texts[k], ...look, p, sp, i, alone: many === 1, ph: !!ph }); });
  });
  // 没有标题占位符文字：最上方、字号最大的单段文本框当标题
  if (!items.some((x) => x.role === 'title' && x.text)) {
    const cand = items.filter((x) => x.text && x.base === 'body' && !x.ph && x.alone && x.text.length <= 60 && x.size >= 18 && yOf(x.sp) != null && yOf(x.sp) < sldH * 0.2 && !inGroup(x.sp)).sort((a, b) => b.size - a.size || yOf(a.sp) - yOf(b.sp))[0];
    const max = Math.max(0, ...items.filter((x) => x.text && x.base === 'body').map((x) => x.size));
    if (cand && cand.size >= max) cand.role = 'title';
  }
  // 小标题：内容文字中，明显大于本页主要字号、或整段加粗的短段落
  const body = items.filter((x) => x.role === 'body' && x.text);
  const bySize = new Map();
  for (const x of body) bySize.set(x.size, (bySize.get(x.size) || 0) + x.text.length);
  const main = [...bySize].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => k)[0] || 0;
  for (const x of body) {
    if (x.text.length > 40 || /[。；;！!]$/.test(x.text) || !/[\p{L}\p{N}]/u.test(x.text)) continue;
    if (x.size >= main + 1.5 || (x.bold && x.size >= main && x.text.length <= 30 && (body.length > 1))) x.role = 'sub';
  }
  for (const x of items) if (over && ROLES.includes(over[x.key])) x.role = over[x.key];
  const tables = all(doc, 'a:tbl').map((el, i) => ({ key: `t${i}`, role: over && ROLES.includes(over[`t${i}`]) ? over[`t${i}`] : 'body', el, text: one(all(el, 'a:t').map((t) => t.textContent).join(' ')) }));
  return { items, tables };
}

/** 统计一个段落出现的字体与字号（用于“分析”）；字号没有写明时用继承来的 */
function collect(p, bucket, size) {
  for (const r of [...kids(p, 'a:r'), ...kids(p, 'a:fld')]) {
    const t = kids(r, 'a:t')[0];
    const text = t ? t.textContent || '' : '';
    if (!text.trim()) continue;
    const rPr = kids(r, 'a:rPr')[0];
    const latin = rPr && kids(rPr, 'a:latin')[0], ea = rPr && kids(rPr, 'a:ea')[0];
    const face = fontName((ea && ea.getAttribute('typeface')) || (latin && latin.getAttribute('typeface'))) || '（继承母版 / 主题）';
    const n = rPr && rPr.getAttribute('sz') ? Number(rPr.getAttribute('sz')) / 100 : size;
    const sz = n ? `${n} 磅` : '（继承）';
    bucket.fonts[face] = (bucket.fonts[face] || 0) + text.length;
    bucket.sizes[sz] = (bucket.sizes[sz] || 0) + text.length;
    bucket.runs++;
  }
}

/** 幻灯片部件列表（按演示顺序，v3.35 起与界面页码一致）与母版 / 版式 / 主题部件 */
async function partsOf(zip, deck = new Deck(zip)) {
  const names = zip.names();
  const rel = new Map((await deck.rels('ppt/presentation.xml')).map((r) => [r.id, r.abs]));
  const slides = all(await deck.doc('ppt/presentation.xml'), 'p:sldId').map((s) => rel.get(s.getAttribute('r:id'))).filter((n) => n && zip.has(n));
  return {
    slides,
    masters: names.filter((n) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/i.test(n)),
    layouts: names.filter((n) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/i.test(n)),
    themes: names.filter((n) => /^ppt\/theme\/theme\d+\.xml$/i.test(n)),
  };
}
const NEW = () => ({ fonts: {}, sizes: {}, runs: 0 });
const pageSet = (pages, n) => (Array.isArray(pages) && pages.length ? new Set(pages.map(Number).filter((x) => x >= 1 && x <= n)) : null);

/** 分析：标题 / 小标题 / 内容 / 图示分别用了哪些字体、字号（按字符数统计）以及主题字体 */
async function analyzeFonts(file, { pages = null, roles = null } = {}) {
  const zip = await openZip(file);
  try {
    const deck = new Deck(zip);
    const parts = await partsOf(zip, deck);
    const want = pageSet(pages, parts.slides.length);
    const out = { title: NEW(), sub: NEW(), body: NEW(), diagram: NEW() };
    const tk = ticker();
    for (let i = 0; i < parts.slides.length; i++) {
      if (want && !want.has(i + 1)) continue;
      { const w = tk(); if (w) await w; }
      const part = parts.slides[i];
      const doc = new DOMParser().parseFromString(await zip.text(part), 'text/xml');
      const { items, tables } = classify(doc, await deck.chain(part), roles && roles[i + 1]);
      for (const x of items) if (out[x.role]) collect(x.p, out[x.role], x.size);
      for (const t of tables) for (const p of all(t.el, 'a:p')) collect(p, out[t.role], 0);
      for (const r of await deck.rels(part)) if (r.type === 'diagramDrawing' && zip.has(r.abs)) for (const p of all(new DOMParser().parseFromString(await zip.text(r.abs), 'text/xml'), 'a:p')) collect(p, out.diagram, 0);
    }
    const theme = {};
    if (parts.themes[0]) {
      const t = await deck.doc(parts.themes[0]);
      const pick = (name) => { const f = all(t, name)[0]; if (!f) return {}; const l = kids(f, 'a:latin')[0], e = kids(f, 'a:ea')[0]; return { latin: l ? l.getAttribute('typeface') : '', ea: e ? e.getAttribute('typeface') : '' }; };
      theme.major = pick('a:majorFont'); theme.minor = pick('a:minorFont');
    }
    return { slides: parts.slides.length, ...out, theme };
  } finally { zip.close(); }
}

/** 一页中每段文字的归类（界面查看 / 手工更改用） */
async function pageTexts(file, no, over = {}) {
  const zip = await openZip(file);
  try {
    const deck = new Deck(zip);
    const parts = await partsOf(zip, deck);
    const part = parts.slides[Number(no) - 1];
    if (!part) throw new Error(`没有第 ${no} 页`);
    const { items, tables } = classify(await deck.doc(part), await deck.chain(part), {});
    const row = (key, auto, text, more) => ({ key, auto, role: ROLES.includes(over[key]) ? over[key] : auto, text: text.slice(0, 200), ...more });
    const out = items.filter((x) => x.text).map((x) => row(x.key, x.role, x.text, { size: x.size, bold: x.bold }));
    for (const t of tables) if (t.text) out.push(row(t.key, 'body', t.text, { table: true }));
    for (const r of await deck.rels(part)) {
      if (!zip.has(r.abs) || !['chart', 'diagramDrawing'].includes(r.type)) continue;
      const d = await deck.doc(r.abs);
      const text = one(all(d, 'a:t').map((t) => t.textContent).join(' '));
      out.push({ key: r.type === 'chart' ? '图表' : 'SmartArt', auto: 'diagram', role: 'diagram', text: (text || '图表文字').slice(0, 200), fixed: true });
    }
    return out;
  } finally { zip.close(); }
}

/** 图表部件：标题、坐标轴、图例、数据标签；没有整体文字属性时补上，让继承的文字也统一 */
function applyChart(doc, spec, stats) {
  const root = doc.documentElement;
  if (!kids(root, 'c:txPr')[0]) {
    const NS_C = root.namespaceURI;
    const tx = doc.createElementNS(NS_C, 'c:txPr');
    const mk = (n) => doc.createElementNS(NS_A, n);
    const p = mk('a:p'), pPr = mk('a:pPr');
    pPr.appendChild(mk('a:defRPr')); p.appendChild(pPr); p.appendChild(mk('a:endParaRPr'));
    tx.appendChild(mk('a:bodyPr')); tx.appendChild(mk('a:lstStyle')); tx.appendChild(p);
    const after = kids(root, 'c:spPr')[0] || kids(root, 'c:chart')[0];
    if (after) root.insertBefore(tx, after.nextSibling);
  }
  for (const d of [...all(doc, 'a:defRPr'), ...all(doc, 'a:rPr'), ...all(doc, 'a:endParaRPr')]) applyRun(doc, d, spec, d.nodeName === 'a:endParaRPr' ? null : stats);
}

/**
 * 统一字体，另存为 outPath。opts：
 *   title / sub / body / diagram: { latin, ea, size }  标题 / 小标题 / 内容 / 图示的西文字体、中文字体、字号（磅；不填则不改）；没给 sub、diagram 时按 body
 *   pages   只处理这些页（1 起，按演示顺序）；不填 = 全部
 *   roles   { 页码: { 段落 key: 归类 } } 手工改的归类
 *   tables（默认 true）表格文字按内容处理；masters（默认 true）同时修改母版 / 版式文字样式与主题字体（只处理部分页时不改，避免影响其他页）
 */
async function unifyFonts(inPath, outPath, opts = {}) {
  const title = opts.title || {}, body = opts.body || {};
  const spec = { title, body, sub: opts.sub || body, diagram: opts.diagram || body };
  spec.foot = { latin: body.latin, ea: body.ea };
  const zip = await openZip(inPath);
  const stats = { slides: 0, runs: 0, parts: 0, titleShapes: 0, bodyShapes: 0, tables: 0, charts: 0, smartArt: 0, byRole: { title: 0, sub: 0, body: 0, diagram: 0 } };
  try {
    const deck = new Deck(zip);
    const parts = await partsOf(zip, deck);
    const want = pageSet(opts.pages, parts.slides.length);
    const whole = !want || want.size === parts.slides.length;
    const out = new Map();
    const edit = async (part, fn) => {
      const doc = new DOMParser().parseFromString(await zip.text(part), 'text/xml');
      if (fn(doc) !== false) { out.set(part, new XMLSerializer().serializeToString(doc)); stats.parts++; }
    };
    const add = (role, f) => { const n = stats.runs; f(); stats.byRole[role] += stats.runs - n; };
    const tk = ticker(); const job = opts.job || jobCtx.getStore();
    for (let i = 0; i < parts.slides.length; i++) {
      if (want && !want.has(i + 1)) continue;
      const part = parts.slides[i];
      { const w = tk(); if (w) await w; }
      if (job) job.update(stats.slides, want ? want.size : parts.slides.length, '改写字体');
      const ch = await deck.chain(part);
      await edit(part, (doc) => {
        stats.slides++;
        const { items, tables } = classify(doc, ch, opts.roles && opts.roles[i + 1]);
        const seen = new Set();
        for (const x of items) {
          if (!seen.has(x.i)) { seen.add(x.i); if (x.base === 'title') stats.titleShapes++; else stats.bodyShapes++; }
          if (x.role === 'foot') applyPara(doc, x.p, spec.foot, null); else add(x.role, () => applyPara(doc, x.p, spec[x.role], stats));
        }
        if (opts.tables !== false) for (const t of tables) { stats.tables++; add(t.role, () => { for (const tb of all(t.el, 'a:txBody')) applyTxBody(doc, tb, spec[t.role], stats); }); }
      });
      for (const r of await deck.rels(part)) {
        if (!zip.has(r.abs) || out.has(r.abs)) continue;
        if (r.type === 'chart') { stats.charts++; await edit(r.abs, (doc) => { add('diagram', () => applyChart(doc, spec.diagram, stats)); }); }
        else if (r.type === 'diagramDrawing' || r.type === 'diagramData') {
          if (r.type === 'diagramDrawing') stats.smartArt++;
          await edit(r.abs, (doc) => { add('diagram', () => { for (const p of all(doc, 'a:p')) applyPara(doc, p, spec.diagram, r.type === 'diagramDrawing' ? stats : null); }); });
        }
      }
    }
    if (opts.masters !== false && whole) {
      const roleOf = (sp) => { const ph = phOf(sp); const t = ph ? ph.getAttribute('type') || 'body' : ''; return TITLE_PH.has(t) ? title : t === 'subTitle' ? spec.sub : FOOT_PH.has(t) ? spec.foot : body; };
      // 母版文字样式：titleStyle → 标题，bodyStyle / otherStyle → 内容
      for (const part of parts.masters) {
        await edit(part, (doc) => {
          const styles = all(doc, 'p:txStyles')[0];
          if (!styles) return false;
          for (const [tag, sp] of [['p:titleStyle', title], ['p:bodyStyle', body], ['p:otherStyle', body]]) {
            const st = kids(styles, tag)[0];
            if (st) for (const d of all(st, 'a:defRPr')) applyRun(doc, d, sp, null);
          }
          for (const sp of all(doc, 'p:sp')) { const ls = all(sp, 'a:lstStyle')[0]; if (ls) for (const d of all(ls, 'a:defRPr')) applyRun(doc, d, roleOf(sp), null); }
          return true;
        });
      }
      // 版式中占位符自带的列表样式
      for (const part of parts.layouts) {
        await edit(part, (doc) => {
          let any = false;
          for (const sp of all(doc, 'p:sp')) {
            const ls = lstOf(sp);
            if (ls) for (const d of all(ls, 'a:defRPr')) { applyRun(doc, d, roleOf(sp), null); any = true; }
          }
          return any;
        });
      }
      // 主题字体：major（标题）/ minor（正文）
      for (const part of parts.themes) {
        await edit(part, (doc) => {
          let any = false;
          for (const [tag, spec] of [['a:majorFont', title], ['a:minorFont', body]]) {
            const f = all(doc, tag)[0];
            if (!f) continue;
            for (const [k, face] of [['a:latin', spec.latin], ['a:ea', spec.ea]]) {
              const el = kids(f, k)[0];
              if (el && face) { el.setAttribute('typeface', face); for (const a of ['panose', 'pitchFamily', 'charset']) if (el.hasAttribute(a)) el.removeAttribute(a); any = true; }
            }
          }
          return any;
        });
      }
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmp = outPath + '.part';
    const zw = new ZipWriter(tmp);
    try {
      const names = zip.names().filter((n) => !n.endsWith('/'));
      names.sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0));
      for (const n of names) {
        if (out.has(n)) { zw.addBuffer(n, Buffer.from(out.get(n), 'utf8')); continue; }
        const e = zip.entries.get(n);
        if (e.uncompressedSize > 16 * 1024 * 1024) await zw.addStream(n, await zip.stream(n), e.uncompressedSize, e.crc32);
        else zw.addBuffer(n, await zip.buffer(n), { store: e.compressionMethod === 0 });
      }
      zw.finish();
    } catch (err) { zw.abort(); fs.rmSync(tmp, { force: true }); throw err; }
    fs.renameSync(tmp, outPath);
    return { path: outPath, stats };
  } finally { zip.close(); }
}

module.exports = { analyzeFonts, unifyFonts, pageTexts, isTitleShape, ROLES };
