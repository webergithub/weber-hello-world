'use strict';
// v3.22 LLMWiki 工作模式：按上传的 PPT 文档或模板生成新 PPT。
// - analyzeTemplate(file)：版式（类型 / 名称 / 占位符）、原有页面（每个文字形状的 id / 占位符类型 / 文字 / 备注）。
// - buildDeck(file, spec, outPath)：只读打开模板，按 spec 生成新的 .pptx（原文件不改）：
//   slides[i] = { layout: 'title'|'section'|'content'|'twoContent'|'comparison'|'titleOnly'|'blank'|'end'|<版式名>|<版式序号>,
//                 title, subtitle, bullets[], bullets2[], table: { header[], rows[][] }, notes }
//            或 { from: <模板页码>, title?, subtitle?, bullets?, set: { <形状 id>: 文字 | [行] }, replace: [{ find, with }], notes }
//   bullets 的每项可以是字符串（行首每两个空格 = 下一级）或 { text, level }。
//   新文件 = 模板中从演示文稿可达的部件（母版 / 版式 / 主题 / 媒体…，不含原有页面与备注）+ 新页面。
const fs = require('fs');
const path = require('path');
const posix = path.posix;
const crypto = require('crypto');
const { ZipWriter } = require('../base/zipwriter');
const { openZip } = require('../base/zip');
const pv = require('./pptvisual');
const pc = require('./pptchart');
const pf = require('./pptfill');

const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const RT = {
  slide: `${NS_R}/slide`, slideLayout: `${NS_R}/slideLayout`, notesSlide: `${NS_R}/notesSlide`, notesMaster: `${NS_R}/notesMaster`,
};
const CT_PRES = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
const CT_SLIDE = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
const CT_CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const CT_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CT_NOTES = 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml';
const DROP_REL = /\/(slide|notesSlide|comments|commentAuthors|authors|vbaProject|printerSettings)$|\/relationships\/comments$/i;
const SHAREABLE = /^ppt\/(slideLayouts|slideMasters|theme|notesMasters|handoutMasters|media|fonts)\//;
const BINARY_STORE = /\.(mp4|m4v|mov|wmv|avi|mkv|webm|mp3|wav|m4a|wma|png|jpe?g|gif|emf|wmf|tiff?)$/i;

const relsPathOf = (part) => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
const resolveTarget = (part, target) => (target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(posix.dirname(part), target)));
const relTarget = (from, to) => posix.relative(posix.dirname(from), to);
const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const attrs = (tag) => { const o = {}; for (const m of String(tag).matchAll(/([\w:]+)="([^"]*)"/g)) o[m[1]] = unesc(m[2]); return o; };
const SP_RE = /<p:sp(?:\s[^>]*)?>[\s\S]*?<\/p:sp>/g;

function parseRels(xml, part) {
  if (!xml) return [];
  return [...xml.matchAll(/<Relationship\b[^>]*\/?>/g)].map((m) => {
    const a = attrs(m[0]);
    const external = a.TargetMode === 'External';
    return { id: a.Id, type: a.Type, target: a.Target, external, abs: external ? null : resolveTarget(part, a.Target) };
  });
}

class Pkg {
  constructor(zip) { this.zip = zip; this.relCache = new Map(); this.textCache = new Map(); }
  async text(part) { if (!this.textCache.has(part)) this.textCache.set(part, await this.zip.text(part)); return this.textCache.get(part); }
  has(part) { return this.zip.has(part); }
  async rels(part) {
    if (this.relCache.has(part)) return this.relCache.get(part);
    const p = relsPathOf(part);
    const list = this.zip.has(p) ? parseRels(await this.zip.text(p), part) : [];
    this.relCache.set(part, list);
    return list;
  }
  async init() {
    const ct = await this.zip.text('[Content_Types].xml');
    this.defaults = new Map([...ct.matchAll(/<Default\b[^>]*>/g)].map((m) => { const a = attrs(m[0]); return [String(a.Extension).toLowerCase(), a.ContentType]; }));
    this.overrides = new Map([...ct.matchAll(/<Override\b[^>]*>/g)].map((m) => { const a = attrs(m[0]); return [String(a.PartName).replace(/^\//, '').toLowerCase(), a.ContentType]; }));
    const root = parseRels(this.zip.has('_rels/.rels') ? await this.zip.text('_rels/.rels') : '', '');
    const main = root.find((r) => /\/officeDocument$/.test(r.type));
    this.presPart = main ? main.abs : 'ppt/presentation.xml';
    if (this.presPart !== 'ppt/presentation.xml') throw new Error('不支持的演示文稿结构（主部件不在 ppt/presentation.xml）');
    this.rootRels = root;
    this.presXml = await this.text(this.presPart);
    this.presRels = await this.rels(this.presPart);
    const byId = new Map(this.presRels.map((r) => [r.id, r]));
    this.slides = [...this.presXml.matchAll(/<p:sldId\b[^>]*>/g)].map((m) => (byId.get(attrs(m[0])['r:id']) || {}).abs).filter(Boolean);
    this.masters = [...this.presXml.matchAll(/<p:sldMasterId\b[^>]*>/g)].map((m) => (byId.get(attrs(m[0])['r:id']) || {}).abs).filter(Boolean);
    const sz = /<p:sldSz\b[^>]*>/.exec(this.presXml);
    const a = sz ? attrs(sz[0]) : {};
    this.size = { cx: +a.cx || 12192000, cy: +a.cy || 6858000 };
    return this;
  }
  contentType(part) { return this.overrides.get(part.toLowerCase()) || this.defaults.get(posix.extname(part).slice(1).toLowerCase()) || 'application/octet-stream'; }
}

// ---------- 形状 / 占位符 ----------
function phOf(spXml) {
  const m = /<p:ph\b[^>]*\/?>/.exec(spXml);
  if (!m) return null;
  const a = attrs(m[0]);
  return { tag: m[0].replace(/>$/, '').replace(/\/$/, '').trim() + '/>', type: a.type || 'obj', idx: a.idx != null ? String(a.idx) : null };
}
function paragraphsOf(spXml) {
  const body = /<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(spXml);
  if (!body) return [];
  return [...body[1].matchAll(/<a:p>[\s\S]*?<\/a:p>|<a:p\b[^>]*>[\s\S]*?<\/a:p>|<a:p\/>/g)].map((m) => {
    const lvl = /<a:pPr\b[^>]*\blvl="(\d+)"/.exec(m[0]);
    return { level: lvl ? +lvl[1] : 0, text: unesc([...m[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:t\s[^>]*>([\s\S]*?)<\/a:t>/g)].map((t) => t[1] ?? t[2] ?? '').join('')) };
  });
}
function shapeInfo(spXml) {
  const c = /<p:cNvPr\b[^>]*>/.exec(spXml);
  const a = c ? attrs(c[0]) : {};
  const ph = phOf(spXml);
  const paras = paragraphsOf(spXml);
  return { id: a.id ? String(a.id) : null, name: a.name || '', ph: ph ? ph.type : null, idx: ph ? ph.idx : null, text: paras.map((p) => p.text).join('\n').trim(), hasText: /<p:txBody>/.test(spXml) };
}
const xfrmOf = (spXml) => { const m = /<a:xfrm\b[^>]*>\s*<a:off\b([^>]*)\/>\s*<a:ext\b([^>]*)\/>/.exec(spXml); if (!m) return null; const o = attrs(m[1]), e = attrs(m[2]); return { x: +o.x, y: +o.y, cx: +e.cx, cy: +e.cy }; };
const NON_CONTENT_PH = new Set(['dt', 'ftr', 'sldNum', 'hdr', 'sldImg']);

// ---------- 版式 ----------
const LAYOUT_KINDS = {
  title: ['title', 'ctrTitle'], section: ['secHead'], content: ['obj', 'tx', 'objOnly', 'txOnly'], twoContent: ['twoObj', 'twoTxTwoObj', 'objTx', 'txAndObj'],
  comparison: ['twoTxTwoObj', 'twoObj'], titleOnly: ['titleOnly'], blank: ['blank'], end: ['titleOnly', 'title', 'secHead'],
};
const KIND_LABEL = { title: '封面', section: '章节页', content: '标题和内容', twoContent: '两栏内容', comparison: '对比', titleOnly: '仅标题', blank: '空白', end: '结束页' };

async function readLayouts(pkg) {
  const out = [];
  for (const m of pkg.masters) {
    const rels = await pkg.rels(m);
    for (const r of rels.filter((x) => x.type === RT.slideLayout && !x.external)) {
      if (!pkg.has(r.abs) || out.some((l) => l.part === r.abs)) continue;
      const xml = await pkg.text(r.abs);
      const root = /<p:sldLayout\b[^>]*>/.exec(xml);
      const a = root ? attrs(root[0]) : {};
      const nm = /<p:cSld\b[^>]*\bname="([^"]*)"/.exec(xml);
      const phs = [];
      for (const sp of xml.match(SP_RE) || []) {
        const ph = phOf(sp);
        if (!ph || NON_CONTENT_PH.has(ph.type)) continue;
        phs.push({ ...ph, name: (attrs((/<p:cNvPr\b[^>]*>/.exec(sp) || [''])[0]).name) || '', xfrm: xfrmOf(sp) });
      }
      out.push({ no: out.length + 1, part: r.abs, master: m, type: a.type || 'cust', name: nm ? unesc(nm[1]) : '', placeholders: phs });
    }
  }
  return out;
}
const isTitlePh = (p) => p.type === 'title' || p.type === 'ctrTitle';
const isBodyPh = (p) => ['body', 'obj', 'subTitle', 'tbl', 'chart', 'dgm', 'media', 'clipArt', 'pic'].includes(p.type) && p.type !== 'subTitle';

function chooseLayout(layouts, want) {
  if (want == null || want === '') want = 'content';
  if (typeof want === 'number' || /^\d+$/.test(String(want))) { const l = layouts[+want - 1]; if (l) return l; }
  const w = String(want).trim();
  const byName = layouts.find((l) => l.name && l.name.toLowerCase() === w.toLowerCase());
  if (byName) return byName;
  const kinds = LAYOUT_KINDS[w] || LAYOUT_KINDS.content;
  for (const k of kinds) { const l = layouts.find((x) => x.type === k); if (l) return l; }
  const bodies = (l) => l.placeholders.filter(isBodyPh).length;
  const hasTitle = (l) => l.placeholders.some(isTitlePh);
  if (w === 'twoContent' || w === 'comparison') { const l = layouts.find((x) => hasTitle(x) && bodies(x) >= 2); if (l) return l; }
  if (w === 'blank') { const l = layouts.find((x) => !x.placeholders.length); if (l) return l; }
  if (w === 'title' || w === 'end' || w === 'section' || w === 'titleOnly') { const l = layouts.find((x) => hasTitle(x) && !bodies(x)); if (l) return l; }
  return layouts.find((x) => hasTitle(x) && bodies(x) >= 1) || layouts.find(hasTitle) || layouts[0];
}

/** 图表部件 → 文字表（第一行为系列名）；数字按格式补上 % */
function chartDataText(xml) {
  const pts = (frag) => { const o = []; for (const m of String(frag || '').matchAll(/<c:pt\b[^>]*\bidx="(\d+)"[^>]*>[\s\S]*?<c:v>([\s\S]*?)<\/c:v>/g)) o[+m[1]] = unesc(m[2]); return o; };
  const block = (x, t) => (new RegExp(`<c:${t}>([\\s\\S]*?)</c:${t}>`).exec(x) || [])[1] || '';
  const sers = (xml.match(/<c:ser>[\s\S]*?<\/c:ser>/g) || []).slice(0, 12).map((x) => {
    const val = block(x, 'val') || block(x, 'yVal');
    const fmt = unesc((/<c:dLbls>[\s\S]*?<c:numFmt\b[^>]*formatCode="([^"]*)"/.exec(x) || [])[1] || '') + unesc((/<c:formatCode>([\s\S]*?)<\/c:formatCode>/.exec(val) || [])[1] || '');
    const show = (v) => { if (v == null) return ''; const n = Number(v); if (!Number.isFinite(n)) return v; const r = (z) => String(Math.round(z * 1e4) / 1e4); if (/"%"/.test(fmt)) return `${r(n)}%`; return /%/.test(fmt) ? `${r(n * 100)}%` : r(n); };
    return { name: pts(block(x, 'tx'))[0] || '', cats: pts(block(x, 'cat') || block(x, 'xVal')), vals: pts(val).map(show) };
  });
  const n = Math.min(200, Math.max(0, ...sers.map((x) => x.vals.length)));
  if (!n) return '';
  const cats = (sers.find((x) => x.cats.length) || { cats: [] }).cats;
  const rows = [['', ...sers.map((x) => x.name)].join(' | ')];
  for (let i = 0; i < n; i++) rows.push([cats[i] || String(i + 1), ...sers.map((x) => x.vals[i] || '')].join(' | '));
  return rows.join('\n').trim();
}

/** v3.35 某个版式下的颜色解析（主题色 + 亮度调整）与占位符默认样式（颜色 / 字号 / 位置），给提示词识别与按模板填充用 */
async function styleCtx(pkg, layoutPart, cache = new Map()) {
  if (cache.has(layoutPart)) return cache.get(layoutPart);
  let lx = '', mx = '', tx = '';
  try {
    lx = layoutPart && pkg.has(layoutPart) ? await pkg.text(layoutPart) : '';
    const m = layoutPart ? (await pkg.rels(layoutPart)).find((r) => /\/slideMaster$/.test(r.type)) : null;
    if (m && pkg.has(m.abs)) { mx = await pkg.text(m.abs); const th = (await pkg.rels(m.abs)).find((r) => /\/theme$/.test(r.type)); if (th && pkg.has(th.abs)) tx = await pkg.text(th.abs); }
  } catch { /* 缺部件时只认直接写的颜色 */ }
  const map = attrs((/<p:clrMap\b[^>]*>/.exec(mx) || [''])[0]);
  const ov = /<p:clrMapOvr>\s*<a:overrideClrMapping\b[^>]*>/.exec(lx); if (ov) Object.assign(map, attrs(ov[0]));
  const scheme = (n) => { const m = new RegExp(`<a:${n}>\\s*<a:(?:srgbClr val="([0-9A-Fa-f]{6})"|sysClr\\b[^>]*lastClr="([0-9A-Fa-f]{6})")`).exec(tx); return m ? (m[1] || m[2]) : null; };
  const NAMED = { blue: '0000FF', dkBlue: '00008B', darkBlue: '00008B', navy: '000080', royalBlue: '4169E1', dodgerBlue: '1E90FF', black: '000000', white: 'FFFFFF', red: 'FF0000' };
  const resolve = (frag) => {
    const f = String(frag || '');
    let m = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(f), hex = m ? m[1] : null;
    if (!hex && (m = /<a:sysClr\b[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(f))) hex = m[1];
    if (!hex && (m = /<a:schemeClr val="(\w+)"/.exec(f))) hex = scheme(map[m[1]] || m[1]);
    if (!hex && (m = /<a:prstClr val="(\w+)"/.exec(f))) hex = NAMED[m[1]] || null;
    if (!hex) return null;
    const mod = (/<a:lumMod val="(\d+)"/.exec(f) || [])[1], off = (/<a:lumOff val="(\d+)"/.exec(f) || [])[1];
    if (!mod && !off) return hex.toUpperCase();
    // 亮度调整按比例近似：够判断色相与深浅
    const k = mod ? mod / 100000 : 1, o = off ? off / 100000 : 0;
    return [0, 2, 4].map((i) => Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * k + 255 * o))).toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  const phs = [lx, mx].map((x) => (x.match(SP_RE) || []).map((sp) => ({ ph: phOf(sp), sp })).filter((x2) => x2.ph));
  const style = (ph) => {
    const out = { color: null, sz: null, box: null };
    const title = isTitlePh(ph);
    const take = (l1) => { if (!l1) return; const d = (/<a:defRPr\b[^>]*\/>|<a:defRPr\b[^>]*>[\s\S]*?<\/a:defRPr>/.exec(l1) || [''])[0]; const c = pf.solidIn(d); if (!out.color && c) out.color = resolve(c); const sz = attrs((/<a:defRPr\b[^>]*>/.exec(d) || [''])[0]).sz; if (!out.sz && sz) out.sz = +sz / 100; };
    phs.forEach((list, k) => {
      const hit = (!k && ph.idx != null && list.find((x) => x.ph.idx === ph.idx)) || list.find((x) => (title ? isTitlePh(x.ph) : x.ph.type === ph.type)) || (!title && list.find((x) => x.ph.type === 'body' || x.ph.type === 'obj'));
      if (!hit) return;
      if (!out.box) out.box = xfrmOf(hit.sp);
      take((/<a:lvl1pPr\b[\s\S]*?<\/a:lvl1pPr>/.exec((/<a:lstStyle>[\s\S]*?<\/a:lstStyle>/.exec(hit.sp) || [''])[0]) || [''])[0]);
    });
    const st = (new RegExp(`<p:${title ? 'titleStyle' : 'bodyStyle'}>[\\s\\S]*?</p:${title ? 'titleStyle' : 'bodyStyle'}>`).exec(mx) || [''])[0];
    take((/<a:lvl1pPr\b[\s\S]*?<\/a:lvl1pPr>/.exec(st) || [''])[0]);
    return out;
  };
  const ctx = { resolve, style, text: scheme(map.tx1 || 'dk1'), size: pkg.size };
  cache.set(layoutPart, ctx);
  return ctx;
}

/** 模板分析：给 Agent 的 template_info 与界面使用。marks 见 pptfill.scanSlides（original.md 中的 🔵 标记） */
async function analyzeTemplate(file, { maxSlides = 60, marks = null } = {}) {
  const zip = await openZip(file);
  try {
    const pkg = await new Pkg(zip).init();
    const layouts = await readLayouts(pkg);
    const slides = [];
    const scan = [], ctxs = new Map();
    for (let i = 0; i < pkg.slides.length; i++) {
      if (i >= maxSlides) break;
      const part = pkg.slides[i];
      if (!pkg.has(part)) continue;
      const xml = await pkg.text(part);
      const rels = await pkg.rels(part);
      const lay = rels.find((r) => r.type === RT.slideLayout);
      const shapes = (xml.match(SP_RE) || []).map(shapeInfo).filter((s) => s.hasText && (s.text || s.ph) && !NON_CONTENT_PH.has(s.ph));
      // 表格的文字（每行一行，单元格用“ | ”分隔）
      for (const gf of xml.match(/<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g) || []) {
        if (!/<a:tbl>/.test(gf)) continue;
        const c = /<p:cNvPr\b[^>]*>/.exec(gf); const a = c ? attrs(c[0]) : {};
        const rowsT = (gf.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) || []).map((tr) => (tr.match(/<a:tc\b[\s\S]*?<\/a:tc>/g) || []).map((tc) => unesc([...tc.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join(''))).join(' | '));
        shapes.push({ id: a.id ? String(a.id) : null, name: a.name || '表格', ph: null, idx: null, text: rowsT.join('\n').trim(), table: true });
      }
      const chartsT = [];
      // 图表的数据（v3.32）：缓存值按“类别 | 系列…”逐行给出，拆解 / 撰写 / 检查都能看到原图表的数字
      for (const gf of xml.match(/<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g) || []) {
        const rid = (/<c:chart\b[^>]*\br:id="([^"]+)"/.exec(gf) || [])[1];
        const cr = rid && rels.find((r) => r.id === rid && !r.external);
        if (!cr || !pkg.has(cr.abs)) continue;
        const a = attrs((/<p:cNvPr\b[^>]*>/.exec(gf) || [''])[0]);
        const text = chartDataText(await pkg.text(cr.abs));
        if (text) { shapes.push({ id: a.id ? String(a.id) : null, name: a.name || '图表', ph: null, idx: null, text, table: true, chart: true }); chartsT.push({ id: a.id, name: a.name || '图表', text }); }
      }
      const notesRel = rels.find((r) => r.type === RT.notesSlide);
      scan.push({ no: i + 1, xml, notesXml: notesRel && pkg.has(notesRel.abs) ? await pkg.text(notesRel.abs) : '', ctx: await styleCtx(pkg, lay ? lay.abs : null, ctxs), charts: chartsT });
      let notes = '';
      if (notesRel && pkg.has(notesRel.abs)) {
        const nx = await pkg.text(notesRel.abs);
        notes = (nx.match(SP_RE) || []).filter((sp) => (phOf(sp) || {}).type === 'body').map((sp) => paragraphsOf(sp).map((p) => p.text).join('\n')).join('\n').trim();
      }
      const titleShape = shapes.find((s) => s.ph === 'title' || s.ph === 'ctrTitle');
      const pics = (xml.match(/<p:pic\b/g) || []).length, charts = (xml.match(/\/chart"/g) || []).length, tables = (xml.match(/<a:tbl>/g) || []).length;
      slides.push({ no: i + 1, layout: lay ? (layouts.find((l) => l.part === lay.abs) || {}).no || null : null, title: titleShape ? titleShape.text : (shapes[0] ? shapes[0].text.split('\n')[0] : ''), shapes: shapes.map(({ hasText, ...s }) => s), notes, pics, charts, tables });
    }
    // v3.35 蓝色提示词 / 案例内容 / 可填充的槽位
    const found = pf.scanSlides(scan, { marks });
    for (const s of slides) { const f = found.get(s.no) || {}; Object.assign(s, { prompts: f.prompts || [], slots: f.slots || [], labels: f.labels || [], caseText: f.caseText || '', promptKeys: f.keys || [] }); }
    return {
      file, name: path.basename(file), size: pkg.size, promptCount: slides.reduce((n, s) => n + s.prompts.length, 0), promptPages: slides.filter((s) => s.prompts.length).length, slideCount: pkg.slides.length, masters: pkg.masters.length,
      layouts: layouts.map((l) => ({ no: l.no, type: l.type, name: l.name, kind: Object.keys(LAYOUT_KINDS).find((k) => LAYOUT_KINDS[k][0] === l.type) || null, placeholders: l.placeholders.map((p) => ({ type: p.type, idx: p.idx, name: p.name })) })),
      slides,
    };
  } finally { zip.close(); }
}

/** 给模型看的简要文字版。 */
function describeTemplate(info, { maxSlides = 40, maxChars = 12000 } = {}) {
  const lines = [`文件：${info.name}；页面尺寸 ${(info.size.cx / 914400 * 2.54).toFixed(1)}×${(info.size.cy / 914400 * 2.54).toFixed(1)} cm；原有 ${info.slideCount} 页；母版 ${info.masters} 个`, '', '版式（layout 可写序号、名称或类别 title/section/content/twoContent/comparison/titleOnly/blank/end）：'];
  for (const l of info.layouts) lines.push(`  ${l.no}. ${l.name || '(未命名)'} [type=${l.type}${l.kind ? `，类别 ${l.kind}` : ''}] 占位符：${l.placeholders.map((p) => p.type + (p.idx ? `#${p.idx}` : '')).join('、') || '无'}`);
  if (info.slides.length) {
    lines.push('', '原有页面（可用 from=页码 复用该页的版面并替换文字；set 的键是形状 id）：');
    for (const s of info.slides.slice(0, maxSlides)) {
      lines.push(`  第 ${s.no} 页（版式 ${s.layout ?? '-'}${s.pics ? `，图片 ${s.pics}` : ''}${s.charts ? `，图表 ${s.charts}` : ''}${s.tables ? `，表格 ${s.tables}` : ''}）：${s.title || '(无标题)'}`);
      for (const sh of s.shapes.slice(0, 12)) lines.push(`     - 形状 id=${sh.id}${sh.ph ? ` [${sh.ph}]` : ''}：${sh.text.replace(/\n/g, ' / ').slice(0, 120)}`);
      for (const p of (s.prompts || []).slice(0, 12)) lines.push(`     - 🔵 提示词${p.label ? `（${p.label}）` : ''}：${p.text.replace(/\n/g, ' ').slice(0, 160)}`);
      if (s.notes) lines.push(`     备注：${s.notes.replace(/\n/g, ' ').slice(0, 160)}`);
    }
  }
  const t = lines.join('\n');
  return t.length > maxChars ? t.slice(0, maxChars) + '\n…' : t;
}

// ---------- 文字生成 ----------
function normItems(list) {
  if (list == null) return [];
  const arr = Array.isArray(list) ? list : String(list).split(/\r?\n/);
  const out = [];
  for (const it of arr) {
    if (it == null) continue;
    if (typeof it === 'object') { const t = String(it.text ?? '').trim(); if (t) out.push({ text: t, level: Math.max(0, Math.min(4, +it.level || 0)) }); continue; }
    const s = String(it);
    if (!s.trim()) continue;
    const lead = (/^(\s*)/.exec(s)[1] || '').replace(/\t/g, '  ').length;
    out.push({ text: s.trim().replace(/^[-•*·]\s+/, ''), level: Math.min(4, Math.floor(lead / 2)) });
  }
  return out;
}
const runXml = (text, rPr) => `<a:r>${rPr || '<a:rPr lang="zh-CN" altLang="en-US" dirty="0"/>'}<a:t>${esc(text)}</a:t></a:r>`;
function parasXml(items, { pPr = '', rPr = '', endRPr = '' } = {}) {
  if (!items.length) return `<a:p>${endRPr || '<a:endParaRPr lang="zh-CN" altLang="en-US" dirty="0"/>'}</a:p>`;
  return items.map((it) => {
    let pp = pPr;
    if (it.level) pp = pp ? (/\blvl="/.test(pp) ? pp.replace(/\blvl="\d+"/, `lvl="${it.level}"`) : pp.replace(/^<a:pPr\b/, `<a:pPr lvl="${it.level}"`)) : `<a:pPr lvl="${it.level}"/>`;
    else if (pp) pp = pp.replace(/\s?\blvl="\d+"/, '');
    return `<a:p>${pp}${runXml(it.text, rPr)}</a:p>`;
  }).join('');
}

/** 替换一个形状的文字：保留 bodyPr / lstStyle、第一段的段落格式与第一个文字段的字符格式。 */
function setShapeText(spXml, items) {
  const body = /<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(spXml);
  if (!body) return spXml;
  const inner = body[1];
  const bodyPr = (/<a:bodyPr\b[^>]*\/>|<a:bodyPr\b[^>]*>[\s\S]*?<\/a:bodyPr>/.exec(inner) || ['<a:bodyPr/>'])[0];
  const lst = (/<a:lstStyle\/>|<a:lstStyle>[\s\S]*?<\/a:lstStyle>/.exec(inner) || ['<a:lstStyle/>'])[0];
  const firstP = (/<a:p>[\s\S]*?<\/a:p>|<a:p\b[^>]*>[\s\S]*?<\/a:p>/.exec(inner) || [''])[0];
  const pPr = (/<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>/.exec(firstP) || [''])[0];
  const rPr = (/<a:r>\s*(<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>)/.exec(firstP) || [])[1] || (/<a:endParaRPr\b([^>]*?)(\/>|>[\s\S]*?<\/a:endParaRPr>)/.exec(firstP) || [''])[0].replace(/^<a:endParaRPr/, '<a:rPr').replace(/<\/a:endParaRPr>$/, '</a:rPr>') || '';
  const newBody = `<p:txBody>${bodyPr}${lst}${parasXml(items, { pPr, rPr })}</p:txBody>`;
  return spXml.slice(0, body.index) + newBody + spXml.slice(body.index + body[0].length);
}

function placeholderSp(id, ph, items, { autofit = false } = {}) {
  const nm = isTitlePh(ph) ? `标题 ${id}` : ph.type === 'subTitle' ? `副标题 ${id}` : `内容占位符 ${id}`;
  const bodyPr = autofit ? '<a:bodyPr><a:normAutofit/></a:bodyPr>' : '<a:bodyPr/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(nm)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph.tag}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody>${bodyPr}<a:lstStyle/>${parasXml(items)}</p:txBody></p:sp>`;
}

function tableFrame(id, table, box) {
  const header = (table.header || []).map((x) => String(x ?? ''));
  const rows = (table.rows || []).map((r) => (Array.isArray(r) ? r : [r]).map((x) => String(x ?? '')));
  const cols = Math.max(1, header.length, ...rows.map((r) => r.length));
  const all = header.length ? [header, ...rows] : rows;
  const nRows = Math.max(1, all.length);
  const colW = Math.floor(box.cx / cols);
  const rowH = Math.min(Math.floor(box.cy / nRows), 600000);
  const sz = nRows > 10 || cols > 5 ? 1000 : 1200;
  const cell = (t, head) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${sz}"${head ? ' b="1"' : ''} dirty="0"/><a:t>${esc(t)}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  const grid = Array.from({ length: cols }, () => `<a:gridCol w="${colW}"/>`).join('');
  const trs = all.map((r, i) => `<a:tr h="${rowH}">${Array.from({ length: cols }, (_, k) => cell(r[k] ?? '', i === 0 && header.length)).join('')}</a:tr>`).join('');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="表格 ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${colW * cols}" cy="${rowH * nRows}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="${header.length ? 1 : 0}" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

const SLIDE_OPEN = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">`;
const TREE_OPEN = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const TREE_CLOSE = '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

async function masterBox(pkg, layout, type) {
  // 占位符位置：版式中的 → 母版中同类型的 → 页面边距
  const own = layout.placeholders.find((p) => p.type === type && p.xfrm);
  if (own) return own.xfrm;
  try {
    const mx = await pkg.text(layout.master);
    for (const sp of mx.match(SP_RE) || []) { const ph = phOf(sp); if (ph && (ph.type === type || (type === 'obj' && ph.type === 'body'))) { const x = xfrmOf(sp); if (x) return x; } }
  } catch (_noMaster) { /* 用默认边距 */ }
  const { cx, cy } = pkg.size;
  return { x: Math.round(cx * 0.06), y: Math.round(cy * 0.2), cx: Math.round(cx * 0.88), cy: Math.round(cy * 0.7) };
}

/** 用版式生成一页：标题 / 副标题 / 要点 / 第二栏 / 表格。返回 { xml, warn[] } */
async function slideFromLayout(pkg, layout, s) {
  const warn = [];
  let id = 2;
  const parts = [];
  const phs = layout.placeholders;
  const title = phs.find(isTitlePh);
  const sub = phs.find((p) => p.type === 'subTitle');
  const bodies = phs.filter(isBodyPh);
  const items1 = normItems(s.bullets), items2 = normItems(s.bullets2);
  if (title) parts.push(placeholderSp(id++, title, normItems(s.title ? [String(s.title)] : [])));
  else if (s.title) warn.push(`版式“${layout.name}”没有标题占位符，标题未放入`);
  let bodyIdx = 0;
  const subText = s.subtitle ? [String(s.subtitle)] : [];
  if (sub) parts.push(placeholderSp(id++, sub, normItems(subText)));
  else if (subText.length) {
    if (bodies.length && !items1.length && !s.table) { parts.push(placeholderSp(id++, bodies[bodyIdx++], normItems(subText))); }
    else items1.unshift({ text: subText[0], level: 0 });
  }
  if (s.table && (s.table.rows || s.table.header)) {
    const target = bodies[bodyIdx];
    const box = target && target.xfrm ? target.xfrm : await masterBox(pkg, layout, target ? target.type : 'body');
    if (items1.length && target) {
      // 要点放在表格上方的一小段：用占位符放要点，表格放在占位符下半部分
      const top = { ...box, cy: Math.round(box.cy * 0.3) };
      parts.push(placeholderSp(id++, target, items1, { autofit: true }).replace('<p:spPr/>', `<p:spPr><a:xfrm><a:off x="${top.x}" y="${top.y}"/><a:ext cx="${top.cx}" cy="${top.cy}"/></a:xfrm></p:spPr>`));
      parts.push(tableFrame(id++, s.table, { x: box.x, y: box.y + top.cy, cx: box.cx, cy: box.cy - top.cy }));
    } else parts.push(tableFrame(id++, s.table, box));
    bodyIdx++;
  } else if (items1.length) {
    if (bodies[bodyIdx]) parts.push(placeholderSp(id++, bodies[bodyIdx++], items1, { autofit: true }));
    else warn.push(`版式“${layout.name}”没有内容占位符，要点未放入`);
  }
  if (items2.length) {
    if (bodies[bodyIdx]) parts.push(placeholderSp(id++, bodies[bodyIdx++], items2, { autofit: true }));
    else if (bodies.length && bodyIdx > 0) warn.push(`版式“${layout.name}”只有 ${bodies.length} 个内容占位符，第二栏未放入`);
  }
  return { xml: SLIDE_OPEN + TREE_OPEN + parts.join('') + TREE_CLOSE, warn };
}

/** 复用模板中的一页：替换标题 / 副标题 / 要点（按占位符）、set（按形状 id）、replace（按文字）。 */
function slideFromCopy(xml, s) {
  const warn = [];
  const used = new Set();
  const setBy = (pred, items, label) => {
    let done = false;
    xml = xml.replace(SP_RE, (sp) => {
      if (done) return sp;
      const info = shapeInfo(sp);
      if (used.has(info.id) || !pred(info) || !info.hasText) return sp;
      done = true; used.add(info.id);
      return setShapeText(sp, items);
    });
    if (!done && items.length) warn.push(`第 ${s.from} 页没有${label}，未替换`);
  };
  if (s.set && typeof s.set === 'object') {
    for (const [sid, val] of Object.entries(s.set)) {
      let hit = false;
      xml = xml.replace(SP_RE, (sp) => { const info = shapeInfo(sp); if (info.id !== String(sid)) return sp; hit = true; used.add(info.id); return setShapeText(sp, normItems(Array.isArray(val) ? val : [String(val ?? '')])); });
      if (!hit) warn.push(`第 ${s.from} 页没有 id=${sid} 的形状`);
    }
  }
  if (s.title != null) setBy((i) => i.ph === 'title' || i.ph === 'ctrTitle', normItems([String(s.title)]), '标题占位符');
  if (s.subtitle != null) setBy((i) => i.ph === 'subTitle', normItems([String(s.subtitle)]), '副标题占位符');
  if (s.bullets != null) setBy((i) => i.ph === 'body' || i.ph === 'obj', normItems(s.bullets), '内容占位符');
  if (s.bullets2 != null) setBy((i) => i.ph === 'body' || i.ph === 'obj', normItems(s.bullets2), '第二个内容占位符');
  for (const r of Array.isArray(s.replace) ? s.replace : []) {
    if (!r || !r.find) continue;
    const f = esc(r.find), w = esc(r.with ?? '');
    let n = 0;
    xml = xml.replace(/(<a:t(?:\s[^>]*)?>)([\s\S]*?)(<\/a:t>)/g, (all, a, t, b) => { if (!t.includes(f)) return all; n++; return a + t.split(f).join(w) + b; });
    if (!n) warn.push(`第 ${s.from} 页没有找到文字“${r.find}”`);
  }
  return { xml, warn };
}

function notesXml(id, text) {
  const items = normItems(String(text || '').split(/\r?\n/).map((x) => x.trim()));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="幻灯片图像占位符 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="备注占位符 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${parasXml(items)}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

/** 不覆盖已有文件：同名时加序号。 */
function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(p), stem = p.slice(0, -ext.length);
  for (let i = 2; ; i++) { const q = `${stem}(${i})${ext}`; if (!fs.existsSync(q)) return q; }
}


// ---------- 背景明暗（v3.31：版面组件的文字颜色）----------
const lumOf = (hex) => { const h = String(hex || '').replace('#', ''); if (!/^[0-9a-f]{6}$/i.test(h)) return null; const c = [0, 2, 4].map((i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
// ---------- 模板自带的装饰（v3.32）：标题线 / 色条 / Logo / 页脚 / 整幅图片，版面避开它们 ----------
function topShapes(xml) {
  const out = [];
  let depth = 0, start = -1;
  for (const m of String(xml || '').matchAll(/<(\/?)p:(sp|pic|grpSp|cxnSp|graphicFrame)(?=[\s>/])[^>]*>/g)) {
    if (!m[1]) { if (depth === 0) start = m.index; if (!/\/>$/.test(m[0])) depth++; } else { depth--; if (depth === 0 && start >= 0) { out.push({ kind: m[2], xml: xml.slice(start, m.index + m[0].length) }); start = -1; } }
  }
  return out;
}
const solidOf = (x) => (/<a:solidFill>([\s\S]*?)<\/a:solidFill>/.exec(x || '') || [])[1] || null;
/**
 * 返回 { art, bgFill, title, sub, titleColor, subColor, titleAlgn, titleAnchor, top, bottom, left, right, logos[], num } 或 null；
 * 位置单位为 EMU。top 有值 = 标题区下方有通栏线 / 色条，标题放在模板的标题位置（title）。
 */
async function decoOf(pkg, layout, cache) {
  const key = `deco|${layout.part}`;
  if (cache.has(key)) return cache.get(key);
  let d = null;
  try {
    const { cx: W, cy: H } = pkg.size;
    const lx = await pkg.text(layout.part), mx = await pkg.text(layout.master);
    const hideMaster = /<p:sldLayout\b[^>]*\bshowMasterSp="(?:0|false)"/.test(lx);
    const ls = topShapes(lx), ms = topShapes(mx);
    const deco = [...(hideMaster ? [] : ms.map((s) => ({ ...s, from: 'm' }))), ...ls.map((s) => ({ ...s, from: 'l' }))].filter((s) => !phOf(s.xml));
    d = { art: false, bgFill: null, title: null, sub: null, top: 0, bottom: 0, left: 0, right: 0, logos: [], num: null };
    if (/<p:bg>[\s\S]*?<a:blipFill[\s\S]*?<\/p:bg>/.test(lx)) d.art = true;
    let own = 0;
    const heads = [];
    for (const s of deco) {
      const b = xfrmOf(s.xml); if (!b) continue;
      const spPr = (/<p:spPr\b[\s\S]*?<\/p:spPr>/.exec(s.xml) || [''])[0];
      const text = paragraphsOf(s.xml).some((p) => p.text.trim());
      if (s.kind === 'sp' && !text && !/<p:style>/.test(s.xml) && (/<a:noFill\/>/.test(spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/, '')) || !/Fill>|<a:blipFill/.test(spPr))) continue; // 看不见的形状
      const x0 = Math.max(0, b.x), y0 = Math.max(0, b.y), x1 = Math.min(W, b.x + b.cx), y1 = Math.min(H, b.y + b.cy);
      if (x1 < x0 || y1 < y0) continue; // 页面外
      const w = x1 - x0, h = y1 - y0, area = w * h / (W * H);
      const pic = s.kind === 'pic' || /<a:blipFill/.test(spPr);
      if (area > 0.85) { if (pic) d.art = true; else { const f = solidOf(spPr); if (f) d.bgFill = f; } continue; }
      if (s.from === 'l') own += area;
      if (pic && area > 0.35) { d.art = true; continue; }
      if (w > W * 0.5 && y1 < H * 0.32) { if (y1 > H * 0.05) { d.top = Math.max(d.top, y1); heads.push({ y0, y1, fill: h > H * 0.05 }); } continue; }
      if (y0 > H * 0.84) { d.bottom = d.bottom ? Math.min(d.bottom, y0) : y0; continue; }
      if (h > H * 0.55 && x1 < W * 0.22) { d.left = Math.max(d.left, x1); continue; }
      if (h > H * 0.55 && x0 > W * 0.78) { d.right = d.right ? Math.min(d.right, x0) : x0; continue; }
      if (y1 < H * 0.4) d.logos.push({ x: x0, y: y0, cx: w, cy: h });
    }
    const kind = ['title', 'ctrTitle', 'secHead'].includes(layout.type) || layout.placeholders.some((p) => p.type === 'ctrTitle');
    if (kind && own > 0.12) d.art = true; // 封面 / 章节版式自己画了色块：用模板的设计
    const find = (list, types) => list.map((s) => ({ s, ph: phOf(s.xml) })).find((x) => x.ph && types.includes(x.ph.type));
    const lt = find(ls, ['title', 'ctrTitle']), mt = find(ms, ['title']);
    const lsub = find(ls, ['subTitle']);
    const titleStyle = (/<p:titleStyle>[\s\S]*?<\/p:titleStyle>/.exec(mx) || [''])[0];
    let box = (lt && xfrmOf(lt.s.xml)) || (mt && xfrmOf(mt.s.xml));
    // 同一母版的内容版式标题位置略有偏差时统一用母版的位置，翻页时标题不跳动
    const mb = mt && xfrmOf(mt.s.xml);
    if (box && mb && !kind && Math.abs(box.x - mb.x) < W * 0.03 && Math.abs(box.y - mb.y) < H * 0.05) box = mb;
    const onPage = (b) => b && b.x >= 0 && b.y >= 0 && b.x + b.cx <= W * 1.001 && b.y + b.cy <= H * 1.001 && b.cx > W * 0.2 && b.cy > H * 0.03;
    const at = (x, re) => (re.exec((x && x.s.xml) || '') || [])[1];
    if (!lt) d.titleColor = solidOf(titleStyle);
    if (lt) { d.titleColor = solidOf((/<p:txBody>[\s\S]*/.exec(lt.s.xml) || [''])[0]) || solidOf(titleStyle); d.ownColor = !!solidOf((/<p:txBody>[\s\S]*/.exec(lt.s.xml) || [''])[0]); }
    d.titleAlgn = at(lt, /<a:lvl1pPr\b[^>]*\balgn="(\w+)"/) || (/<a:lvl1pPr\b[^>]*\balgn="(\w+)"/.exec(titleStyle) || [])[1] || 'l';
    d.titleAnchor = at(lt, /<a:bodyPr\b[^>]*\banchor="(\w+)"/) || at(mt, /<a:bodyPr\b[^>]*\banchor="(\w+)"/) || 'ctr';
    if (lsub) { d.subColor = solidOf((/<p:txBody>[\s\S]*/.exec(lsub.s.xml) || [''])[0]); const b = xfrmOf(lsub.s.xml); if (onPage(b)) d.sub = b; }
    if (d.art) { if (onPage(box)) d.title = box; } else if (d.top) {
      // 标题与通栏线不相交、且在页面上部：用模板的标题位置；否则标题放在线的上方 / 下方
      if (onPage(box) && box.y + box.cy <= H * 0.36) {
        const inBar = heads.some((h) => h.fill && box.y + box.cy / 2 > h.y0 && box.y + box.cy / 2 < h.y1);
        const line = heads.find((h) => !h.fill && h.y0 > box.y && h.y0 < box.y + box.cy);
        d.title = line ? { ...box, cy: Math.max(H * 0.05, line.y0 - box.y - H * 0.008) } : { ...box };
        d.titleInherit = inBar;
      } else if (d.top > H * 0.12) d.title = { x: W * 0.05, y: d.top * 0.25, cx: W * 0.78, cy: d.top * 0.68 };
      else d.title = { x: W * 0.05, y: d.top + H * 0.02, cx: W * 0.9, cy: H * 0.1 };
    }
    const ln = find(ls, ['sldNum']);
    if (ln) { const mn = find(ms, ['sldNum']); const b = xfrmOf(ln.s.xml) || (mn && xfrmOf(mn.s.xml)); const ok = b && b.x >= 0 && b.y >= 0 && b.x + b.cx <= W * 1.001 && b.y + b.cy <= H * 1.001 && b.y > H * 0.85; d.num = { tag: ln.ph.tag, box: ok ? b : null }; }
  } catch (_e) { d = null; }
  cache.set(key, d);
  return d;
}
async function toneOf(pkg, layout, cache) {
  if (cache.has(layout.part)) return cache.get(layout.part);
  let tone = null;
  try {
    const mx = await pkg.text(layout.master);
    const lx = await pkg.text(layout.part);
    const map = attrs((/<p:clrMap\b[^>]*>/.exec(mx) || [''])[0]);
    const ov = /<p:clrMapOvr>\s*<a:overrideClrMapping\b[^>]*>/.exec(lx); if (ov) Object.assign(map, attrs(ov[0]));
    const mrels = await pkg.rels(layout.master);
    const th = mrels.find((r) => /\/theme$/.test(r.type));
    const tx = th && pkg.has(th.abs) ? await pkg.text(th.abs) : '';
    const scheme = (name) => { const m = new RegExp(`<a:${name}>\\s*<a:(?:srgbClr val="([0-9A-Fa-f]{6})"|sysClr\\b[^>]*lastClr="([0-9A-Fa-f]{6})")`).exec(tx); return m ? (m[1] || m[2]) : null; };
    const resolve = (fragment) => {
      let m = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(fragment); if (m) return m[1];
      m = /<a:sysClr\b[^>]*lastClr="([0-9A-Fa-f]{6})"/.exec(fragment); if (m) return m[1];
      m = /<a:schemeClr val="(\w+)"/.exec(fragment); if (m) { const k = map[m[1]] || m[1]; return scheme(k); }
      return null;
    };
    const deco = await decoOf(pkg, layout, cache);
    const accentLum = lumOf(scheme(map.accent1 || 'accent1'));
    const bgXml = (/<p:bg>[\s\S]*?<\/p:bg>/.exec(lx) || /<p:bg>[\s\S]*?<\/p:bg>/.exec(mx) || [''])[0];
    let bg = null;
    if (deco && deco.bgFill) bg = resolve(deco.bgFill); // 整页色块当背景
    else if (/<a:blipFill/.test(bgXml)) bg = null; // 图片背景：不判断
    else if (bgXml) bg = resolve((/<a:solidFill>[\s\S]*?<\/a:solidFill>|<a:gs\b[\s\S]*?<\/a:gs>|<p:bgRef\b[\s\S]*?<\/p:bgRef>/.exec(bgXml) || [''])[0]);
    else bg = scheme(map.bg1 || 'lt1');
    const text = scheme(map.tx1 || 'dk1');
    const lb = lumOf(bg), lt = lumOf(text);
    // 模板的标题颜色（常见：标题条上的白字）放在页面底色上看不清时，不沿用
    const lh = lumOf(resolve((deco && deco.titleColor) || ''));
    tone = lb != null ? { dark: lb < 0.25, fix: lt == null || Math.abs(lb - lt) < 0.35, bg, accentLum, titleFix: lh != null && Math.abs(lb - lh) < 0.3 } : { dark: false, fix: false, bg: null, accentLum };
  } catch (_e) { tone = null; }
  cache.set(layout.part, tone);
  return tone;
}

/**
 * 生成新 PPT。spec = { title, slides[], sections? }；返回 { path, slides, warnings[], layoutsUsed }
 */
async function buildDeck(templatePath, spec, outPath, opts = {}) {
  const log = opts.log || { info() {}, warn() {} };
  const list = Array.isArray(spec && spec.slides) ? spec.slides.filter(Boolean) : [];
  if (!list.length) throw new Error('没有要生成的页面（slides 为空）');
  if (list.length > 200) throw new Error('页面太多（最多 200 页）');
  if (path.resolve(outPath) === path.resolve(templatePath)) throw new Error('输出文件不能与模板相同');
  const zip = await openZip(templatePath);
  try {
    const pkg = await new Pkg(zip).init();
    const layouts = await readLayouts(pkg);
    if (!layouts.length) throw new Error('模板中没有可用的版式');
    const parts = new Map(); // name -> { data } | { src part }
    const used = new Set(['[content_types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels']);
    const memo = new Map();
    const counters = new Map();
    const alloc = (part) => {
      const dir = posix.dirname(part), ext = posix.extname(part), stem = posix.basename(part, ext).replace(/\d+$/, '') || 'part';
      const key = `${dir}/${stem}${ext}`;
      let n = counters.get(key) || 0, name;
      do { n++; name = `${dir}/${stem}${n}${ext}`; } while (used.has(name.toLowerCase()));
      counters.set(key, n); used.add(name.toLowerCase());
      return name;
    };
    // 共享部件（母版 / 版式 / 主题 / 媒体）保留原名；页内部件（图表、嵌入对象等）每页复制一份
    async function importPart(part, occ) {
      const shared = SHAREABLE.test(part) || occ == null;
      const key = shared ? part : `${part}|${occ}`;
      if (memo.has(key)) return memo.get(key);
      if (!pkg.has(part)) return null;
      let name = part;
      if (!shared || used.has(part.toLowerCase())) name = alloc(part); else used.add(part.toLowerCase());
      memo.set(key, name);
      const entry = { src: part, ct: pkg.contentType(part) };
      parts.set(name, entry);
      const rels = await pkg.rels(part);
      if (rels.length) {
        const out = [];
        for (const r of rels) {
          if (r.external) { out.push(r); continue; }
          if (DROP_REL.test(r.type)) continue;
          const t = await importPart(r.abs, SHAREABLE.test(r.abs) ? null : occ);
          if (t) out.push({ ...r, target: relTarget(name, t) });
        }
        entry.rels = out;
      }
      return name;
    }
    // 演示文稿级部件（除原有页面）
    const presRels = [];
    let notesMaster = null;
    for (const r of pkg.presRels) {
      if (r.external) { presRels.push(r); continue; }
      if (DROP_REL.test(r.type)) continue;
      const t = await importPart(r.abs, null);
      if (!t) continue;
      presRels.push({ ...r, target: relTarget('ppt/presentation.xml', t) });
      if (r.type === RT.notesMaster) notesMaster = t;
    }
    const rootRels = [];
    for (const r of pkg.rootRels) {
      if (r.external || /\/officeDocument$/.test(r.type)) { if (!r.external) rootRels.push({ ...r, target: 'ppt/presentation.xml' }); else rootRels.push(r); continue; }
      if (/thumbnail$/.test(r.type)) continue;
      const t = await importPart(r.abs, null);
      if (t) rootRels.push({ ...r, target: t });
    }
    // 新页面
    const warnings = [];
    const notesOut = []; // 版面说明（不算问题）
    const slideNames = [];
    const layoutsUsed = new Map();
    const design = opts.design !== false && !(spec && spec.design === false);
    const visuals = [];
    const tones = new Map(), fctx = new Map();
    let sectionNo = 0;
    // v3.33 视觉风格（opts.style = pptstyle.styleOf 的结果）：整份统一字号——先按正文字号试排，有任何一页放不下就整份改用小字号
    const style = design && opts.style ? opts.style : null;
    const norm = (s) => ({ ...s, bullets: normItems(s.bullets), bullets2: normItems(s.bullets2), cases: normItems(s.cases) });
    let sctx = null;
    if (style) {
      const own = list.filter((s) => (s.from == null || s.from === '') && s.design !== false);
      const zh = /[一-鿿]/.test(own.map((s) => `${s.title || ''}${JSON.stringify(s.bullets || '')}`).join(''));
      const T = (s) => String(s.title || '').trim();
      const isAgenda = (s) => /^.{0,4}(目录|提纲|议程|agenda|contents|outline)$/i.test(T(s));
      const body = (s) => !['title', 'section', 'end'].includes(s.layout) && !isAgenda(s) && T(s);
      const secs = own.filter((s) => s.layout === 'section');
      const ag = own.find((s) => isAgenda(s) && normItems(s.bullets).filter((b) => b.level === 0).length >= 2);
      // 封面 / 章节页右侧的“主要内容”：章节名 → 目录页的条目 → 各页标题；只有一个章节时，章节页列出它后面的页
      const outline = (secs.length >= 2 ? secs.map(T) : ag ? normItems(ag.bullets).filter((b) => b.level === 0).map((b) => b.text) : own.filter(body).map(T)).map((t) => ({ t }));
      const secList = secs.length === 1 ? own.slice(own.indexOf(secs[0]) + 1).filter(body).map((s) => ({ t: T(s) })) : outline;
      sctx = { style, zh, outline, secList, body: style.bodySize };
      const over = [];
      list.forEach((s, i) => { if (own.includes(s) && pv.renderSlide(pkg.size, [], norm(s), { ...sctx, no: i + 1, sectionNo: 1 }).over) over.push(i + 1); });
      if (over.length && style.smallSize < style.bodySize) { sctx.body = style.smallSize; notesOut.push(`第 ${over.join('、')} 页用 ${style.bodySize} 磅放不下，整份正文统一用 ${style.smallSize} 磅`); }
    }
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const name = `ppt/slides/slide${i + 1}.xml`;
      used.add(name.toLowerCase());
      slideNames.push(name);
      let xml, rels;
      if (s.from != null && s.from !== '') {
        const src = pkg.slides[+s.from - 1];
        if (!src || !pkg.has(src)) throw new Error(`第 ${i + 1} 页：模板没有第 ${s.from} 页`);
        const srels = await pkg.rels(src);
        let r0;
        const charts = [];
        if (s.fill) {
          // v3.35 按模板填充：替换提示词与案例内容，图表换成新数据
          const lay = srels.find((r) => r.type === RT.slideLayout);
          const sc = await styleCtx(pkg, lay ? lay.abs : null, fctx);
          if (!fctx.has('#fills')) { // 整份模板里正文文字的常用颜色
            const all = new Map();
            for (const p of pkg.slides.slice(0, 60)) { if (!pkg.has(p)) continue; for (const f of pf.bodyFills(await pkg.text(p), sc)) { const e = all.get(f.frag) || { ...f, n: 0 }; e.n += f.n; all.set(f.frag, e); } }
            fctx.set('#fills', [...all.values()].sort((a, b) => b.n - a.n));
          }
          const layO = lay && layouts.find((l) => l.part === lay.abs);
          const own = /<p:bg>[\s\S]*?<\/p:bg>/.exec(await pkg.text(src));
          const tone = own ? null : layO ? await toneOf(pkg, layO, tones) : null;
          const oldCharts = new Map(); for (const r of srels) if (/\/chart$/.test(r.type) && pkg.has(r.abs)) oldCharts.set(r.id, await pkg.text(r.abs));
          r0 = pf.fillSlide(await pkg.text(src), s, { ...sc, fills: fctx.get('#fills'), bg: own ? sc.resolve(pf.solidIn(own[0])) : tone && tone.bg, prompts: new Set(s.promptKeys || []), rename: s.rename || [],
            chart: (id, nm, data, box, rid) => { const ox = oldCharts.get(rid) || ''; const kind = /<c:lineChart>/.test(ox) ? 'line' : /<c:barDir val="bar"/.test(ox) ? 'bar' : /<c:barChart>/.test(ox) ? 'col' : null; if (kind) data.type = kind; // 沿用模板图表的类型与标题
              const h = data.series.length === 1 && data.type === 'bar' ? data.series[0].values.indexOf(Math.max(...data.series[0].values)) : null; charts.push({ data, xml: pc.chartXml(data, { title: data.series.length === 1 && (/<c:title\b/.test(ox) || (ox && !/<c:autoTitleDeleted val="(1|true)"/.test(ox))) ? data.series[0].name : '', colors: ['accent1', 'accent2', 'accent3', 'accent4'].map((c) => `<a:schemeClr val="${c}"/>`), hi: h, hiColor: '<a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr>', tx: '<a:schemeClr val="tx1"/>', muted: '<a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr>', line: '<a:schemeClr val="bg1"><a:lumMod val="85000"/></a:schemeClr>', sz: 12 }) }); return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${esc(nm || '图表')}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.cx}" cy="${box.cy}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="@chart${charts.length - 1}@"/></a:graphicData></a:graphic></p:graphicFrame>`; },
            table: (id, t, box) => tableFrame(id, t, box) });
        } else r0 = slideFromCopy(await pkg.text(src), s);
        xml = r0.xml;
        r0.warn.forEach((w) => warnings.push(`第 ${i + 1} 页：${w}`));
        rels = [];
        for (const [k, c] of charts.entries()) {
          let n = k + 1; while (srels.some((r) => r.id === `rIdF${n}`) || rels.some((r) => r.id === `rIdF${n}`)) n++;
          const cn = alloc('ppt/charts/chart.xml'), en = alloc('ppt/embeddings/Microsoft_Excel_Sheet.xlsx');
          parts.set(en, { data: pc.workbook(c.data), ct: CT_XLSX });
          parts.set(cn, { data: c.xml, ct: CT_CHART, rels: [{ id: 'rId1', type: `${NS_R}/package`, target: relTarget(cn, en) }] });
          rels.push({ id: `rIdF${n}`, type: `${NS_R}/chart`, target: relTarget(name, cn) });
          xml = xml.replace(`@chart${k}@`, `rIdF${n}`);
        }
        for (const r of srels) {
          if (r.external) { rels.push(r); continue; }
          if (DROP_REL.test(r.type) || (r0.dropRids || []).includes(r.id)) continue;
          const t = await importPart(r.abs, SHAREABLE.test(r.abs) ? null : i);
          if (t) rels.push({ ...r, target: relTarget(name, t) });
        }
        layoutsUsed.set(`复用第 ${s.from} 页`, (layoutsUsed.get(`复用第 ${s.from} 页`) || 0) + 1);
        visuals.push(s.fill ? 'fill' : 'copy');
      } else {
        let layout = chooseLayout(layouts, s.layout);
        let r0;
        const extra = []; // 图表等页内部件的关系
        if (design && s.design !== false) {
          // v3.31 版面组件：按页面尺寸重新排版，按内容画卡片 / 数字 / 流程 / 时间线 / 分层 / 案例 / 表格等
          if (s.layout === 'section') sectionNo++;
          const sn = norm(s);
          if (s.layout === 'end') { // 结束页：模板有专门的结束版式用它，否则封面版式有整幅图片时与封面呼应
            const byName = layouts.find((l) => /结束|致谢|谢谢|封底|thank|closing|\bend\b/i.test(l.name));
            const tl = chooseLayout(layouts, 'title');
            if (byName) layout = byName; else if (!sctx && ((await decoOf(pkg, tl, tones)) || {}).art) layout = tl;
          }
          const deco = sctx ? null : await decoOf(pkg, layout, tones);
          const v = pv.renderSlide(pkg.size, layout.placeholders, sn, sctx ? { ...sctx, sectionNo: sectionNo || 1, no: i + 1 } : { sectionNo: sectionNo || 1, no: i + 1, tone: await toneOf(pkg, layout, tones), deco });
          (v.charts || []).forEach((c, k) => {
            const cn = alloc('ppt/charts/chart.xml'), en = alloc('ppt/embeddings/Microsoft_Excel_Sheet.xlsx');
            parts.set(en, { data: pc.workbook(c.data), ct: CT_XLSX });
            parts.set(cn, { data: c.xml, ct: CT_CHART, rels: [{ id: 'rId1', type: `${NS_R}/package`, target: relTarget(cn, en) }] });
            extra.push({ id: `rId${k + 2}`, type: `${NS_R}/chart`, target: relTarget(name, cn) });
            v.parts = v.parts.map((x) => x.replace(`@chart${k}@`, `rId${k + 2}`));
          });
          // 自己画整页色块的封面 / 章节 / 结束页：不显示母版的线条与页脚，避免叠在一起
          const own = ['cover', 'section', 'end'].includes(v.visual) && deco && !deco.art && (deco.top || deco.bottom || deco.left || deco.right || deco.logos.length);
          const bgXml = sctx ? `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${style.background}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` : '<p:cSld>';
          r0 = { xml: (own || sctx ? SLIDE_OPEN.replace('<p:sld ', '<p:sld showMasterSp="0" ') : SLIDE_OPEN) + TREE_OPEN.replace('<p:cSld>', bgXml) + v.parts.join('') + TREE_CLOSE, warn: v.warn };
          visuals.push(v.visual);
        } else { r0 = await slideFromLayout(pkg, layout, s); visuals.push('plain'); }
        xml = r0.xml;
        r0.warn.forEach((w) => warnings.push(`第 ${i + 1} 页：${w}`));
        const lt = await importPart(layout.part, null);
        rels = [{ id: 'rId1', type: RT.slideLayout, target: relTarget(name, lt) }, ...extra];
        const ln = layout.name || layout.type;
        layoutsUsed.set(ln, (layoutsUsed.get(ln) || 0) + 1);
      }
      if (s.notes && String(s.notes).trim()) {
        if (notesMaster) {
          const nn = alloc('ppt/notesSlides/notesSlide.xml');
          parts.set(nn, { data: notesXml(i, s.notes), ct: CT_NOTES, rels: [{ id: 'rId1', type: RT.notesMaster, target: relTarget(nn, notesMaster) }, { id: 'rId2', type: RT.slide, target: relTarget(nn, name) }] });
          let k = rels.length + 1; while (rels.some((r) => r.id === `rId${k}`)) k++;
          rels.push({ id: `rId${k}`, type: RT.notesSlide, target: relTarget(name, nn) });
        } else if (i === 0) warnings.push('模板没有备注母版，讲解词写在生成说明中');
      }
      parts.set(name, { data: xml, ct: CT_SLIDE, rels });
    }
    // presentation.xml
    let rid = 1;
    const takenIds = new Set(presRels.map((r) => r.id));
    const newRid = () => { while (takenIds.has(`rId${rid}`)) rid++; takenIds.add(`rId${rid}`); return `rId${rid}`; };
    const slideEntries = slideNames.map((n, i) => { const id = newRid(); presRels.push({ id, type: RT.slide, target: relTarget('ppt/presentation.xml', n) }); return `<p:sldId id="${256 + i}" r:id="${id}"/>`; });
    let pres = pkg.presXml;
    pres = pres.replace(/<p:custShowLst>[\s\S]*?<\/p:custShowLst>|<p:custShowLst\/>/, '');
    pres = pres.replace(/<p:ext\b[^>]*uri="\{521415D9-36F7-43E2-AB2F-B90AF26B5E84\}"[^>]*>[\s\S]*?<\/p:ext>/, '');
    pres = pres.replace(/<p:extLst>\s*<\/p:extLst>/, '');
    // 宏工程等已丢弃的关系在 presentation.xml 中不再引用
    const keep = new Set(presRels.map((r) => r.id));
    pres = pres.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>|<p:sldIdLst\/>/, '');
    const anchor = /<\/p:handoutMasterIdLst>|<\/p:notesMasterIdLst>|<\/p:sldMasterIdLst>/g;
    let last = null; for (const m of pres.matchAll(anchor)) last = m;
    if (!last) throw new Error('模板的 presentation.xml 缺少母版列表');
    pres = pres.slice(0, last.index + last[0].length) + `<p:sldIdLst>${slideEntries.join('')}</p:sldIdLst>` + pres.slice(last.index + last[0].length);
    for (const m of pres.matchAll(/\br:id="([^"]+)"/g)) if (!keep.has(m[1])) log.warn(`[工作] presentation.xml 引用了已移除的关系 ${m[1]}`);
    if (list.some((s) => s.section)) {
      const guid = (k) => { const h = crypto.createHash('md5').update(`${outPath}|${k}`).digest('hex').toUpperCase(); return `{${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}}`; };
      const secs = [];
      list.forEach((s, i) => { const nm = String(s.section || '').trim() || (secs.length ? secs[secs.length - 1].name : '默认节'); const lastSec = secs[secs.length - 1]; if (lastSec && lastSec.name === nm) lastSec.ids.push(256 + i); else secs.push({ name: nm, ids: [256 + i] }); });
      const ext = `<p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">${secs.map((x, k) => `<p14:section name="${esc(x.name)}" id="${guid(k)}"><p14:sldIdLst>${x.ids.map((id) => `<p14:sldId id="${id}"/>`).join('')}</p14:sldIdLst></p14:section>`).join('')}</p14:sectionLst></p:ext>`;
      if (/<p:extLst>/.test(pres)) pres = pres.replace(/<p:extLst>/, `<p:extLst>${ext}`);
      else pres = pres.replace(/<\/p:presentation>\s*$/, `<p:extLst>${ext}</p:extLst></p:presentation>`);
    }
    // [Content_Types].xml
    const ctDefaults = new Map([['rels', 'application/vnd.openxmlformats-package.relationships+xml'], ['xml', 'application/xml']]);
    for (const [ext, c] of pkg.defaults) if (!ctDefaults.has(ext)) ctDefaults.set(ext, c);
    const ctOverrides = new Map([['/ppt/presentation.xml', CT_PRES]]);
    for (const [name, e] of parts) {
      const ext = posix.extname(name).slice(1).toLowerCase();
      if (/xml$/.test(e.ct) && e.ct !== 'application/xml') ctOverrides.set('/' + name, e.ct);
      else if (!ctDefaults.has(ext)) ctDefaults.set(ext, e.ct);
      else if (ctDefaults.get(ext) !== e.ct) ctOverrides.set('/' + name, e.ct);
    }
    const relsXml = (rs) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rs.map((r) => `<Relationship Id="${esc(r.id)}" Type="${esc(r.type)}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmp = outPath + '.part';
    const zw = new ZipWriter(tmp);
    try {
      zw.addBuffer('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${[...ctDefaults].map(([e, c]) => `<Default Extension="${esc(e)}" ContentType="${esc(c)}"/>`).join('')}${[...ctOverrides].map(([p, c]) => `<Override PartName="${esc(p)}" ContentType="${esc(c)}"/>`).join('')}</Types>`);
      zw.addBuffer('_rels/.rels', relsXml(rootRels));
      zw.addBuffer('ppt/presentation.xml', pres);
      zw.addBuffer('ppt/_rels/presentation.xml.rels', relsXml(presRels));
      for (const [name, e] of parts) {
        if (e.data != null) zw.addBuffer(name, e.data);
        else if (/^docProps\/app\.xml$/i.test(name)) zw.addBuffer(name, (await pkg.text(e.src)).replace(/<Slides>\d+<\/Slides>/, `<Slides>${list.length}</Slides>`).replace(/<Notes>\d+<\/Notes>/, '<Notes>0</Notes>').replace(/<HeadingPairs>[\s\S]*?<\/HeadingPairs>|<TitlesOfParts>[\s\S]*?<\/TitlesOfParts>/g, ''));
        else if (/^docProps\/core\.xml$/i.test(name) && spec.title) zw.addBuffer(name, (await pkg.text(e.src)).replace(/<dc:title>[\s\S]*?<\/dc:title>|<dc:title\/>/, `<dc:title>${esc(spec.title)}</dc:title>`));
        else zw.addBuffer(name, await zip.buffer(e.src), { store: BINARY_STORE.test(name) });
        if (e.rels && e.rels.length) zw.addBuffer(relsPathOf(name), relsXml(e.rels));
      }
      zw.finish();
    } catch (err) { zw.abort(); fs.rmSync(tmp, { force: true }); throw err; }
    fs.renameSync(tmp, outPath);
    const size = fs.statSync(outPath).size;
    log.info(`[工作] 生成 PPT：${outPath}（${list.length} 页，${(size / 1024 / 1024).toFixed(2)} MB，模板 ${path.basename(templatePath)}${warnings.length ? `，提示 ${warnings.length} 条` : ''}）`);
    return { path: outPath, slides: list.length, size, warnings, layoutsUsed: [...layoutsUsed].map(([name, n]) => ({ name, n })), visuals, info: notesOut, bodySize: sctx ? sctx.body : null };
  } finally { zip.close(); }
}

/** 读取生成结果（或任意 pptx）的每页文字，供界面预览与 Agent 自检。 */
async function outline(file) {
  const info = await analyzeTemplate(file, { maxSlides: 400 });
  return info.slides.map((s) => ({ no: s.no, title: s.title, text: s.shapes.filter((x) => !(x.ph === 'title' || x.ph === 'ctrTitle')).map((x) => x.text).filter(Boolean).join('\n'), notes: s.notes }));
}

module.exports = { analyzeTemplate, describeTemplate, buildDeck, outline, uniquePath, chooseLayout, normItems, LAYOUT_KINDS, KIND_LABEL };
