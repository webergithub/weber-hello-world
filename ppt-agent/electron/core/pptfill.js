'use strict';
// v3.35 按模板填充（用户要求）：模板里用蓝色文字写了“这里要查什么、写什么”的提示词，其余文字是固定栏目名或案例内容。
// - scanSlides(list)：识别蓝色提示词、案例内容，并把每页拆成可填充的槽位（文字框的一段 / 表格 / 图表）；
// - fillSlide(xml, fill, ctx)：把写好的内容填回原页（保留位置、边框、表格样式与固定栏目名，去掉蓝色与案例文字，字号放不下时缩小）。
// 只处理 XML 文本，不读写文件；颜色解析器 / 占位符样式由 pptbuild 提供（ctx.style(ph) → { color, sz, box }）。
const { fitSize, lineCount } = require('./pptvisual');
const { chartOf } = require('./pptchart');

const PT = 12700;
const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const attr = (tag, k) => { const m = new RegExp(`\\b${k}="([^"]*)"`).exec(tag || ''); return m ? unesc(m[1]) : null; };
const flat = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

// ---------- 颜色 ----------
function hsl(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(String(hex).slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}
/** '' 不是蓝色 | 'bright' 常用来写提示的蓝（0000FF / 0070C0 / 主题蓝）| 'dark' 深蓝（多半是设计用色，要像提示语才算） */
function blueOf(hex) {
  if (!/^[0-9a-f]{6}$/i.test(hex || '')) return '';
  const { h, s, l } = hsl(hex);
  if (h < 185 || h > 262 || s < 0.35 || l < 0.12 || l > 0.8) return '';
  return l >= 0.27 && s >= 0.4 ? 'bright' : 'dark';
}

// ---------- 提示语 ----------
const INSTR = /请|需要?(?!求)|说明|描述|填写|填入|分析|列出|列举|搜索|检索|查找|查询|收集|搜集|调研|参考|参照|提示|示例|例如|比如|如[：:]|包括|包含|建议|结合|概括|总结|归纳|提炼|介绍|梳理|对比|比较|统计|整理|撰写|补充|替换|应当?|突出|注意|字以内|不超过|左右|来源|数据口径|XX|xx|××|[?？…]$|^[（(\[【<＜].*[)）\]】>＞]$|\b(describe|explain|list|search|summari[sz]e|analy[sz]e|insert|provide|include|compare|identify|please|e\.g\.)\b/;
const STRONG = /^(?:[-•*·\d.、)）]\s*)*(?:请|提示|填写|此处|这里|【?(?:提示|要求|说明|写作|填写)|[（(]?(?:请|此处|填写)|搜索|检索|查找|搜集|收集|列出|说明|描述|分析|概括|总结|提炼|梳理|对比)|请.{2,}|XX|××|\b(?:please|insert|describe|summari[sz]e|search)\b/i;
const MARK = /^\s*[【\[<＜(（]\s*(?:提示词?|填写说明|填写要求|写作要求|写作提示|撰写要求|检索要求|搜索)\s*[】\]>＞:：)）]?/;

// ---------- 段落 ----------
const PARA_RE = /<a:p\/>|<a:p>[\s\S]*?<\/a:p>|<a:p\s[^>]*?\/>|<a:p\s[^>]*>[\s\S]*?<\/a:p>/g;
const RUN_RE = /<a:(r|fld)\b[^>]*>[\s\S]*?<\/a:\1>|<a:br\b[^>]*\/>|<a:br\b[^>]*>[\s\S]*?<\/a:br>/g;
const rPrOf = (x) => (/<a:rPr\b[^>]*\/>|<a:rPr\b[^>]*>[\s\S]*?<\/a:rPr>/.exec(x) || [''])[0];
const pPrOf = (x) => (/<a:pPr\b[^>]*\/>|<a:pPr\b[^>]*>[\s\S]*?<\/a:pPr>/.exec(x) || [''])[0];
/** rPr 里直接写的文字颜色（跳过描边 a:ln 里的颜色） */
const solidIn = (x) => (/<a:solidFill>([\s\S]*?)<\/a:solidFill>/.exec(String(x || '').replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, '')) || [])[1] || '';
function parseParas(inner, base, resolve) {
  const out = [];
  for (const m of String(inner || '').matchAll(PARA_RE)) {
    const runs = [];
    for (const r of m[0].matchAll(RUN_RE)) {
      if (!r[1]) { runs.push({ text: '\n', color: null, xml: r[0], rPr: '' }); continue; }
      const t = [...r[0].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((x) => unesc(x[1])).join('');
      if (!t) continue;
      const rPr = rPrOf(r[0]);
      const c = solidIn(rPr);
      runs.push({ text: t, rPr, xml: r[0], own: !!c, color: (c && resolve(c)) || base.color || null, b: attr((/<a:rPr\b[^>]*>/.exec(rPr) || [''])[0], 'b') === '1', sz: Number(attr((/<a:rPr\b[^>]*>/.exec(rPr) || [''])[0], 'sz')) / 100 || null });
    }
    const pPr = pPrOf(m[0]);
    out.push({ xml: m[0], pPr, level: Number(attr((/<a:pPr\b[^>]*>/.exec(pPr) || [''])[0], 'lvl')) || 0, runs, text: runs.map((r) => r.text).join('').replace(/\s*\n\s*/g, ' ').trim() });
  }
  return out;
}
/** 一段里蓝色的部分：{ hex, tone, chars, ratio, lead（蓝色前面的非蓝文字）, text } */
function bluePart(p) {
  const total = p.runs.reduce((n, r) => n + r.text.trim().length, 0);
  const bl = p.runs.filter((r) => r.text.trim() && blueOf(r.color));
  if (!total || !bl.length) return null;
  const chars = bl.reduce((n, r) => n + r.text.trim().length, 0);
  const k = p.runs.indexOf(bl[0]);
  let lead = p.runs.slice(0, k).map((r) => r.text).join('').trim();
  // v3.36 句中填空（“优先从〔蓝色〕切入，联合集成商。”）：蓝色后面还有正文时整句重写，只保留冒号前的栏目名
  const tail = p.runs.slice(p.runs.indexOf(bl[bl.length - 1]) + 1).map((r) => r.text).join('').replace(/[\s，。；、,.;:：）)]/g, '');
  const inline = tail.length >= 2;
  if (inline) lead = (/^.{2,20}?[：:]/.exec(lead) || [''])[0];
  return { hex: String(bl[0].color).toUpperCase(), tone: blueOf(bl[0].color), chars, ratio: chars / total, lead, inline, text: bl.map((r) => r.text).join('').trim() };
}

// ---------- 扫描 ----------
const SP_RE = /<p:sp>[\s\S]*?<\/p:sp>|<p:sp\s[^>]*>[\s\S]*?<\/p:sp>/g;
const GF_RE = /<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g;
const SKIP_PH = new Set(['dt', 'ftr', 'sldNum', 'hdr', 'sldImg']);
const phType = (sp) => { const m = /<p:ph\b[^>]*>/.exec(sp); return m ? { type: attr(m[0], 'type') || 'obj', idx: attr(m[0], 'idx') } : null; };
const isTitle = (ph) => !!ph && (ph.type === 'title' || ph.type === 'ctrTitle');
const idOf = (x) => { const m = /<p:cNvPr\b[^>]*>/.exec(x); return { id: m ? attr(m[0], 'id') : null, name: m ? attr(m[0], 'name') || '' : '' }; };
const bodyOf = (sp) => (/<p:txBody>([\s\S]*?)<\/p:txBody>/.exec(sp) || [])[1] ?? null;
const boxOf = (x) => { const m = /<(?:a|p):xfrm\b[^>]*>\s*<a:off\b([^>]*)\/>\s*<a:ext\b([^>]*)\/>/.exec(x); return m ? { x: +attr(m[1], 'x'), y: +attr(m[1], 'y'), cx: +attr(m[2], 'cx'), cy: +attr(m[2], 'cy') } : null; };
/** 形状里没有直接写颜色 / 字号的文字用什么：lstStyle → 占位符（版式 / 母版）→ p:style 的字体颜色 */
function baseStyle(sp, ph, ctx) {
  const lst = (/<a:lstStyle>[\s\S]*?<\/a:lstStyle>/.exec(sp) || [''])[0];
  const l1 = (/<a:lvl1pPr\b[\s\S]*?<\/a:lvl1pPr>/.exec(lst) || [''])[0];
  const d = (/<a:defRPr\b[^>]*>/.exec(l1) || [''])[0];
  const up = ph && ctx.style ? ctx.style(ph) || {} : {};
  const fr = (/<a:fontRef\b[^>]*>([\s\S]*?)<\/a:fontRef>/.exec(sp) || [])[1];
  const own = solidIn(l1);
  return { color: (own && ctx.resolve(own)) || up.color || (fr && ctx.resolve(fr)) || ctx.text || null, sz: Number(attr(d, 'sz')) / 100 || up.sz || (ph ? null : 18), box: boxOf(sp) || up.box || null };
}
function tableRows(gf, ctx) {
  const tbl = (/<a:tbl>[\s\S]*?<\/a:tbl>/.exec(gf) || [])[0];
  if (!tbl) return null;
  return (tbl.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) || []).map((tr) => (tr.match(/<a:tc\b[^>]*\/>|<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g) || []).map((tc) => {
    const head = (/<a:tc\b[^>]*>/.exec(tc) || [''])[0];
    const paras = parseParas((/<a:txBody>([\s\S]*?)<\/a:txBody>/.exec(tc) || [])[1], { color: null }, ctx.resolve);
    return { xml: tc, paras, text: paras.map((p) => p.text).filter(Boolean).join('\n'), merged: /\b(gridSpan|rowSpan|hMerge|vMerge)="/.test(head), hidden: /\b(hMerge|vMerge)="(1|true)"/.test(head) };
  }));
}
function rawSlide(s, ctx) {
  const shapes = [];
  const tables = [];
  for (const m of s.xml.matchAll(SP_RE)) {
    const ph = phType(m[0]);
    if (ph && SKIP_PH.has(ph.type)) continue;
    const inner = bodyOf(m[0]);
    if (inner == null) continue;
    const base = baseStyle(m[0], ph, ctx);
    const paras = parseParas(inner, base, ctx.resolve);
    if (!paras.some((p) => p.text) && !isTitle(ph)) continue;
    shapes.push({ ...idOf(m[0]), ph, title: isTitle(ph), base, paras, at: m.index });
  }
  for (const m of s.xml.matchAll(GF_RE)) {
    const rows = tableRows(m[0], ctx);
    if (rows && rows.length) tables.push({ ...idOf(m[0]), rows, box: boxOf(m[0]), at: m.index });
  }
  const notes = s.notesXml ? [...s.notesXml.matchAll(SP_RE)].filter((m) => (phType(m[0]) || {}).type === 'body').flatMap((m) => parseParas(bodyOf(m[0]), { color: null }, ctx.resolve)) : [];
  return { shapes, tables, notes };
}
/**
 * marks = Map(页码 → { on, off })：original.md 中带 / 不带 🔵 的文字（归一化）。
 * list = [{ no, xml, notesXml, ctx, charts: [{ id, name, text, box }] }] → Map(no → { prompts, caseText, slots, labels, pics })
 * 先统计整份文件里每种蓝色的用法：多数像提示语的颜色才算“提示词颜色”，把蓝色当设计用色的模板不会被误判。
 */
function scanSlides(list, { marks = null } = {}) {
  const raw = new Map(list.map((s) => [s.no, rawSlide(s, s.ctx)]));
  const groups = new Map();
  const each = (fn) => { for (const [no, r] of raw) { for (const sh of r.shapes) for (const p of sh.paras) fn(p, { no, title: sh.title }); for (const t of r.tables) for (const row of t.rows) for (const c of row) for (const p of c.paras) fn(p, { no }); for (const p of r.notes) fn(p, { no, notes: true }); } };
  let allChars = 0;
  each((p, w) => {
    if (!w.title) allChars += p.text.length;
    const b = bluePart(p); p.blue = b;
    if (!b || w.title) return;
    const g = groups.get(b.hex) || { n: 0, instr: 0, chars: 0, long: 0 };
    g.n++; g.chars += b.chars; if (INSTR.test(b.text)) g.instr++; if (b.text.length >= 10) g.long++;
    groups.set(b.hex, g);
  });
  const accepted = new Set();
  for (const [hex, g] of groups) {
    const r = g.instr / g.n, bright = blueOf(hex) === 'bright';
    if (r >= (bright ? 0.4 : 0.6) || (bright && r >= 0.2 && g.long / g.n >= 0.5 && g.chars < allChars * 0.45)) accepted.add(hex);
  }
  each((p, w) => {
    const t = p.text;
    p.prompt = false;
    if (!t) return;
    if (marks && marks.has(w.no) && !w.notes && !w.title) {
      // 用户在 original.md 中加上 / 去掉了 🔵：以它为准；文字对不上的（改过措辞）仍用自动识别
      const mk = marks.get(w.no), b = p.blue, f = flat(t), bf = b && b.text.length > 3 ? flat(b.text) : '';
      if (mk.on.has(f) || (bf && mk.on.has(bf))) { p.prompt = true; p.lead = b && b.ratio < 0.98 && b.lead && b.lead.length <= 24 ? b.lead : ''; p.ptext = p.lead || !b || b.inline || b.ratio > 0.7 ? t : b.text; return; }
      if (mk.off.has(f)) return;
    }
    if (MARK.test(t)) { p.prompt = true; p.ptext = t; return; }
    const b = p.blue;
    if (!b || b.chars < 2) return;
    const bold = p.runs.filter((r) => r.text.trim()).every((r) => r.b);
    const label = b.text.length <= 8 && !INSTR.test(b.text) && (bold || /[：:]$/.test(b.text));
    if (w.title ? STRONG.test(b.text) : (accepted.has(b.hex) && !label) || STRONG.test(b.text) && b.text.length >= 6) {
      p.prompt = true;
      p.lead = b.ratio < 0.98 && b.lead && b.lead.length <= 24 ? b.lead : '';
      p.ptext = p.lead || b.inline || b.ratio > 0.7 ? t : b.text; p.inline = b.inline;
    }
  });
  const out = new Map();
  for (const s of list) out.set(s.no, classify(raw.get(s.no), s));
  return out;
}
const chars = (paras) => paras.reduce((n, p) => n + p.text.length, 0);
const isLabel = (p) => p.text && p.text.length <= 18 && !/[。；;]$/.test(p.text);
function capacity(box, sz, share = 1) {
  if (!box || !box.cx) return null;
  const pt = Math.max(10, Math.min(sz || 14, 28) * 0.8);
  const perLine = Math.max(2, (box.cx / PT - 14) / pt), lines = Math.max(1, Math.floor((box.cy / PT - 6) / (pt * 1.25)));
  return Math.max(6, Math.min(800, Math.round(perLine * lines * 0.85 * share)));
}
/** 一个文字形状 → 若干段（固定栏目名 + 要填的内容） */
function segmentsOf(sh) {
  const ps = sh.paras;
  if (!ps.some((p) => p.prompt)) return [{ label: ps[0] && ps.filter((p) => p.text).length > 1 && isLabel(ps[0]) && (ps[0].runs.every((r) => !r.text.trim() || r.b) || /[：:]$/.test(ps[0].text)) && !ps[0].level ? ps[0].text : '', from: 0, to: ps.length, prompts: [], example: ps.filter((p) => p.text) }].map((g) => { if (g.label) { g.from = 1; g.example = g.example.slice(1); } return g; });
  const segs = [];
  let cur = null;
  ps.forEach((p, i) => {
    const next = ps.slice(i + 1).find((x) => x.text);
    if (!p.prompt && isLabel(p) && next && next.prompt && !/^[-•*·]/.test(p.text)) { cur = { label: p.text, from: i + 1, to: i + 1, prompts: [], example: [] }; segs.push(cur); return; }
    if (!cur) { cur = { label: '', from: i, to: i, prompts: [], example: [] }; segs.push(cur); }
    cur.to = i + 1;
    if (p.prompt) cur.prompts.push(p); else if (p.text) cur.example.push(p);
  });
  return segs;
}
function classify(r, s) {
  const keys = new Set();
  for (const p of [...r.shapes.flatMap((x) => x.paras), ...r.tables.flatMap((t) => t.rows.flat().flatMap((c) => c.paras))]) if (p.prompt) keys.add(flat(p.text));
  const prompts = [], slots = [], labels = [], cases = [];
  const title = r.shapes.find((x) => x.title);
  const titleText = title ? title.paras.map((p) => p.text).join(' ').trim() : '';
  if (title) for (const p of title.paras) if (p.prompt) prompts.push({ text: p.ptext, label: '标题', where: '标题', slot: null });
  for (const sh of r.shapes) {
    if (sh.title) continue;
    const segs = segmentsOf(sh);
    const total = chars(sh.paras) || 1;
    const szs = sh.paras.flatMap((p) => p.runs.map((x) => x.sz)).filter(Boolean);
    const sz = szs.length ? Math.max(...szs) : sh.base.sz || 16;
    segs.forEach((g, k) => {
      const id = segs.length > 1 ? `${sh.id}.${k + 1}` : String(sh.id);
      const ex = g.example.map((p) => `${'  '.repeat(p.level)}${p.text}`).join('\n');
      const share = segs.length > 1 ? Math.max(0.15, chars([...g.prompts, ...g.example]) / total) : 1;
      const slot = { id, kind: 'text', label: g.label, name: sh.name, leads: g.prompts.map((p) => p.lead || ''), prompts: g.prompts.map((p) => p.ptext), ...(g.prompts.some((p) => p.inline) ? { inline: true } : {}), example: ex, max: capacity(sh.base.box, sz, share) };
      if (g.prompts.length) { slots.push(slot); for (const p of g.prompts) prompts.push({ text: p.ptext, label: p.lead ? '' : g.label, where: '正文', slot: id }); if (ex) cases.push((g.label ? `${g.label}：` : '') + ex); }
      else if (chars(g.example) >= 24 || (g.example.length >= 3 && chars(g.example) >= 16)) { slots.push({ ...slot, kind: 'case' }); cases.push((g.label ? `${g.label}：` : '') + ex); }
      else if (chars(sh.paras)) labels.push({ id, text: sh.paras.map((p) => p.text).filter(Boolean).join(' '), max: slot.max });
    });
  }
  for (const t of r.tables) {
    const rows = t.rows.map((row) => row.map((c) => c.text));
    const ps = [];
    t.rows.forEach((row, i) => row.forEach((c, k) => { for (const p of c.paras) if (p.prompt) ps.push({ text: p.ptext, label: [i ? rows[i][0] !== c.text && rows[i][0] : '', i ? rows[0][k] !== c.text && rows[0][k] : ''].filter((x) => x && !flat(x).includes(flat(p.ptext))).map((x) => x.split('\n')[0].slice(0, 20)).join(' · '), where: '表格', slot: String(t.id) }); }));
    const promptText = ps.map((p) => flat(p.text));
    const body = rows.slice(1).flat().filter((x) => x && !promptText.some((q) => flat(x).includes(q)));
    prompts.push(...ps);
    if (rows.length < 2 && !ps.length) { labels.push({ id: String(t.id), text: rows.flat().filter(Boolean).join(' '), max: null }); continue; }
    slots.push({ id: String(t.id), kind: 'table', name: t.name, header: rows[0] || [], rows: rows.slice(1), merged: t.rows.some((row) => row.some((c) => c.merged)), prompts: ps.map((p) => p.text), example: '', max: t.box ? Math.max(6, Math.round((t.box.cx / PT / Math.max(1, (rows[0] || []).length) - 14) / 10) * 3) : 40 });
    if (body.length) cases.push(rows.map((x) => x.join(' | ')).join('\n'));
  }
  for (const c of s.charts || []) {
    const lines = c.text.split('\n').map((x) => x.split(' | '));
    slots.push({ id: String(c.id), kind: 'chart', name: c.name, header: lines[0], rows: lines.slice(1), prompts: [], example: '', max: null });
    cases.push(`图表：\n${c.text}`);
  }
  for (const p of r.notes) if (p.prompt) prompts.push({ text: p.ptext, label: '讲解词', where: '备注', slot: null });
  return { prompts, slots, labels, title: titleText, caseText: cases.join('\n').trim(), keys: [...keys] };
}

// ---------- 填充 ----------
const noBlue = (rPr, resolve) => { const c = solidIn(rPr); return c && blueOf(resolve(c)) ? rPr.replace(/<a:solidFill>[\s\S]*?<\/a:solidFill>/, '').replace(/<a:rPr\b([^>]*)>\s*<\/a:rPr>/, '<a:rPr$1/>') : rPr; };
const setAttr = (tag, k, v) => (new RegExp(`\\b${k}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`\\b${k}="[^"]*"`), v == null ? '' : `${k}="${v}"`) : v == null ? tag : tag.replace(/^<([\w:]+)/, `<$1 ${k}="${v}"`));
const rPrSet = (rPr, k, v) => { const x = rPr || '<a:rPr lang="zh-CN" altLang="en-US" dirty="0"/>'; const m = /<a:rPr\b[^>]*>/.exec(x)[0]; return x.replace(m, setAttr(m, k, v)); };
const lum = (hex) => { if (!hex || !/^[0-9A-Fa-f]{6}$/.test(hex)) return null; const c = [0, 2, 4].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const readable = (a, b) => { const x = lum(a), y = lum(b); return x == null || y == null ? true : (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) >= 4; };
/** 页面里正文文字的颜色用法（不含标题、粗体、蓝色提示词）：[{ frag, hex, n }] */
function bodyFills(xml, ctx) {
  const got = new Map();
  const add = (paras, n0 = 1) => { for (const p of paras) for (const r of p.runs) { if (!r.own || r.b || blueOf(r.color) || !r.text.trim()) continue; const f = solidIn(r.rPr); const e = got.get(f) || { frag: f, hex: r.color, n: 0 }; e.n += r.text.trim().length * n0; got.set(f, e); } };
  for (const m of xml.matchAll(SP_RE)) { const ph = phType(m[0]); if (isTitle(ph) || (ph && SKIP_PH.has(ph.type)) || bodyOf(m[0]) == null) continue; add(parseParas(bodyOf(m[0]), { color: null }, ctx.resolve)); }
  for (const m of xml.matchAll(GF_RE)) for (const [i, row] of (tableRows(m[0], ctx) || []).entries()) if (i) for (const c of row) add(c.paras);
  return [...got.values()];
}
/** 去掉蓝色后没有自己的颜色：用同一份模板里正文的颜色（与底色对比足够时），避免继承形状默认的白字 */
function withBody(rPr, base, ctx, bg) {
  if (solidIn(rPr)) return rPr;
  const back = bg || ctx.bg || 'FFFFFF';
  const f = (ctx.fills || []).find((x) => readable(x.hex, back));
  const frag = f ? f.frag : base && base.color && !blueOf(base.color) && readable(base.color, back) ? '' : `<a:schemeClr val="${lum(back) > 0.4 ? 'tx1' : 'bg1'}"/>`;
  if (!frag) return rPr;
  const fill = `<a:solidFill>${frag}</a:solidFill>`;
  return /<\/a:rPr>$/.test(rPr) ? rPr.replace(/(<a:rPr\b[^>]*>)((?:<a:ln\b[^>]*\/>|<a:ln\b[\s\S]*?<\/a:ln>)?)/, `$1$2${fill}`) : rPr.replace(/\/>$/, `>${fill}</a:rPr>`);
}
/** 形状自己的底色 */
const fillOf = (sp, ctx) => { const pr = (/<p:spPr\b[\s\S]*?<\/p:spPr>/.exec(sp) || [''])[0].replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, ''); if (/<a:noFill\/>/.test(pr)) return null; const c = solidIn(pr); if (c) return ctx.resolve(c); const ref = /<a:fillRef idx="([1-9]\d*)">([\s\S]*?)<\/a:fillRef>/.exec(sp); return ref ? ctx.resolve(ref[2]) : null; };
/** 填进去的文字用哪种字符格式：同一形状里没标蓝的正文 → 提示词自己的格式去掉蓝色；默认色也是蓝的就明确用正文色 */
function plainRun(paras, base, ctx, bg) {
  const { resolve } = ctx;
  const runs = paras.flatMap((p) => p.runs.filter((r) => r.text.trim()));
  const ex = paras.filter((p) => !p.prompt).flatMap((p) => p.runs).filter((r) => r.text.trim() && !blueOf(r.color));
  const src = ex.find((r) => !r.b) || runs.find((r) => blueOf(r.color)) || runs[0] || { rPr: '' };
  let x = noBlue(src.rPr || '<a:rPr lang="zh-CN" altLang="en-US" dirty="0"/>', resolve).replace(/<a:hlinkClick\b[^>]*\/>|<a:hlinkClick\b[^>]*>[\s\S]*?<\/a:hlinkClick>/g, '');
  x = rPrSet(rPrSet(rPrSet(x, 'i', null), 'u', null), 'b', (ex.length ? ex.every((r) => r.b) : src.b && !blueOf(src.color)) ? '1' : null);
  // 沿用同一形状里的正文格式时不改颜色；只有提示词（去掉蓝色）时补上正文色
  return ex.length && src === ex.find((r) => !r.b) ? x : withBody(x, base, ctx, bg);
}
const SUB = '<a:buFont typeface="Arial"/><a:buChar char="–"/>';
const paraXml = (text, pPr, rPr, { lead = null, level = 0, own = true } = {}) => {
  // 普通文本框没有下级样式：默认会缩进 1 英寸且没有符号，改成小缩进 + 短横
  const pp = level && !own ? `<a:pPr marL="${171450 * level}" indent="-171450"${/\balgn="\w+"/.exec(pPr || '') ? ' ' + /\balgn="\w+"/.exec(pPr)[0] : ''}>${(/<a:lnSpc>[\s\S]*?<\/a:lnSpc>/.exec(pPr || '') || [''])[0]}${(/<a:spcBef>[\s\S]*?<\/a:spcBef>/.exec(pPr || '') || [''])[0]}${(/<a:spcAft>[\s\S]*?<\/a:spcAft>/.exec(pPr || '') || [''])[0]}${SUB}</a:pPr>` : level ? (pPr ? setAttr((/<a:pPr\b[^>]*>/.exec(pPr))[0], 'lvl', level) + pPr.replace(/<a:pPr\b[^>]*>/, '') : `<a:pPr lvl="${level}"/>`) : pPr;
  const run = (t, r) => `<a:r>${r}<a:t>${esc(t)}</a:t></a:r>`;
  return `<a:p>${pp || ''}${lead ? run(lead.text, lead.rPr) : ''}${run(text, rPr)}</a:p>`;
};
const linesOf = (it) => (it.lines || []).map((l) => (typeof l === 'string' ? { text: l.trim(), level: Math.min(4, Math.floor((/^\s*/.exec(l)[0].length) / 2)) } : { text: String(l.text || '').trim(), level: l.level || 0 })).filter((l) => l.text);
function fillShape(sp, byId, ctx, warn) {
  const ph = phType(sp);
  const { id } = idOf(sp);
  const inner = bodyOf(sp);
  const base = baseStyle(sp, ph, ctx);
  const paras = ctx.mark(parseParas(inner, base, ctx.resolve), sp);
  const bg = fillOf(sp, ctx);
  const segs = segmentsOf({ paras });
  const out = [];
  let hit = false;
  const lab = (p) => p.xml; // 固定栏目名原样保留
  let pos = 0;
  segs.forEach((g, k) => {
    for (; pos < g.from; pos++) out.push({ xml: lab(paras[pos]), text: paras[pos].text, sz: null });
    const it = byId.get(segs.length > 1 ? `${id}.${k + 1}` : String(id)) || (segs.length > 1 && k === 0 ? byId.get(String(id)) : null);
    const lines = it ? linesOf(it) : [];
    if (!it || !lines.length) {
      // 没有写的槽位：提示词不能留在成品里
      const orig = paras.slice(g.from, g.to);
      if (g.prompts.length) { hit = true; const rp = plainRun(orig, base, ctx, bg); out.push({ xml: paraXml('待补充', (g.prompts[0] || {}).pPr || '', rp), text: '待补充' }); warn.push(`槽位 ${id}${g.label ? `（${g.label}）` : ''}没有内容，已写“待补充”`); } else for (const p of orig) out.push({ xml: p.xml, text: p.text, sz: null });
    } else {
      hit = true;
      const own = paras.slice(g.from, g.to).filter((p) => p.text);
      const rp = plainRun(own, base, ctx, bg);
      const tops = lines.filter((l) => !l.level).length;
      const leads = g.prompts.map((p) => (p.lead ? { text: p.lead, rPr: (p.runs.find((r) => r.text.trim()) || {}).rPr || rp } : null));
      let t = -1;
      const pat = own.filter((p) => !p.prompt).length ? own.filter((p) => !p.prompt) : own;
      for (const l of lines) {
        if (!l.level) t++;
        const src = pat.find((p) => p.level === l.level) || pat[0] || own[0] || { pPr: '' };
        let lead = null; let text = l.text;
        const ld = !l.level && leads.find((x) => x && flat(text).startsWith(flat(x.text).replace(/[：:]$/, '')));
        if (ld) { const m = new RegExp(`^\\s*${ld.text.replace(/[：:]\s*$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[：:]?\\s*`).exec(text); lead = ld; if (m) text = text.slice(m[0].length); } else if (!l.level && tops === leads.length && leads[t]) lead = leads[t];
        if (lead) lead = { ...lead, text: /[：:]\s*$/.test(lead.text) || !text ? lead.text : `${lead.text}：` };
        out.push({ xml: null, lead, text, pPr: src.pPr || '', rPr: rp, level: l.level, own: !!ph || src.level === l.level });
      }
    }
    pos = g.to;
  });
  for (; pos < paras.length; pos++) out.push({ xml: paras[pos].xml, text: paras[pos].text });
  if (!hit) return sp;
  // 字号：原字号放不下就整块缩小（下限 9 磅）
  const szs = paras.flatMap((p) => p.runs.map((r) => r.sz)).filter(Boolean);
  const sz0 = szs.length ? Math.max(...szs) : base.sz || 16;
  let sz = null;
  if (base.box && base.box.cx) {
    const f = fitSize(out.map((o) => ({ text: (o.lead ? o.lead.text : '') + o.text, indent: 1 + (o.level || 0), gap: 0.12 })), Math.max(base.box.cx - 180000, 100000), Math.max(base.box.cy - 90000, sz0 * PT * 1.25), sz0, 9);
    if (f < sz0) sz = Math.round(f * 100);
    if (f <= 9 && !fits(out, base.box)) warn.push(`“${(out.find((o) => o.text) || {}).text || ''}”所在的文本框文字偏多，请在 PPT 中检查`);
  }
  const rs = (r) => (sz ? rPrSet(r, 'sz', sz) : r);
  const body = out.map((o) => (o.xml != null ? (sz ? o.xml.replace(/<a:rPr\b[^>]*>/g, (x) => ((Number(attr(x, 'sz')) || 1e9) > sz ? setAttr(x, 'sz', sz) : x)) : o.xml) : paraXml(o.text, o.pPr, rs(o.rPr), { lead: o.lead && { ...o.lead, rPr: rs(o.lead.rPr) }, level: o.level, own: o.own }))).join('');
  const bp = ((/<a:bodyPr\b[^>]*\/>|<a:bodyPr\b[^>]*>[\s\S]*?<\/a:bodyPr>/.exec(inner) || ['<a:bodyPr/>'])[0]).replace(/<a:normAutofit\b[^>]*\/>/, '<a:normAutofit/>').replace(/<a:spAutoFit\/>/, '<a:normAutofit/>');
  const lst = (/<a:lstStyle\/>|<a:lstStyle>[\s\S]*?<\/a:lstStyle>/.exec(inner) || ['<a:lstStyle/>'])[0];
  return sp.replace(/<p:txBody>[\s\S]*?<\/p:txBody>/, () => `<p:txBody>${bp}${lst}${body}</p:txBody>`);
}
const fits = (out, box) => fitSize(out.map((o) => ({ text: (o.lead ? o.lead.text : '') + o.text, indent: 1 + (o.level || 0), gap: 0.12 })), Math.max(box.cx - 180000, 100000), box.cy * 1.05, 9, 8.5) >= 9;

/** 单元格写入文字：保留 tcPr 与对齐 / 字体，去掉蓝色 */
function setCell(tc, text, ctx, sz, body0 = false, dflt = null) {
  if (/<a:tc\b[^>]*\/>$/.test(tc)) return tc;
  const paras = parseParas((/<a:txBody>([\s\S]*?)<\/a:txBody>/.exec(tc) || [])[1], { color: null }, ctx.resolve);
  const first = paras.find((p) => p.text) || paras[0] || { pPr: '', runs: [], xml: '' };
  const end = (/<a:endParaRPr\b([^>]*?)(\/>|>[\s\S]*?<\/a:endParaRPr>)/.exec(first.xml) || [''])[0].replace(/^<a:endParaRPr/, '<a:rPr').replace(/<\/a:endParaRPr>$/, '</a:rPr>');
  let rp = first.runs.length ? noBlue((first.runs.find((r) => r.text.trim() && !blueOf(r.color)) || first.runs[0]).rPr, ctx.resolve) : noBlue(end, ctx.resolve);
  rp = rp || '<a:rPr lang="zh-CN" altLang="en-US" dirty="0"/>';
  const back = (() => { const c = solidIn((/<a:tcPr\b[\s\S]*?<\/a:tcPr>/.exec(tc) || [''])[0].replace(/<a:ln[LRTB]?\b[\s\S]*?<\/a:ln[LRTB]?>/g, '')); return c && ctx.resolve(c); })();
  if (body0 && paras.some((p) => p.runs.some((r) => r.own && blueOf(r.color)))) rp = withBody(rp, null, ctx, back);
  if (sz) rp = rPrSet(rp, 'sz', Math.round(sz * 100));
  else if (dflt && !/^<a:rPr\b[^>]*\bsz=/.test(rp)) rp = rPrSet(rp, 'sz', Math.round(dflt * 100)); // 空单元格没有字号（默认 18 磅）时与同表一致
  const body = String(text ?? '').split('\n').map((l) => (l.trim() ? paraXml(l.trim(), first.pPr, rp) : `<a:p>${first.pPr || ''}</a:p>`)).join('');
  const bp = (/<a:bodyPr\b[^>]*\/>|<a:bodyPr\b[^>]*>[\s\S]*?<\/a:bodyPr>/.exec(tc) || ['<a:bodyPr/>'])[0];
  return tc.replace(/<a:txBody>[\s\S]*?<\/a:txBody>/, () => `<a:txBody>${bp}<a:lstStyle/>${body}</a:txBody>`);
}
const TC_RE = /<a:tc\b[^>]*\/>|<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g;
function fillTable(gf, it, ctx, warn) {
  const rows = tableRows(gf, ctx);
  const want = it.table && Array.isArray(it.table.rows) ? it.table : null;
  const trs = gf.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) || [];
  const merged = rows.some((r) => r.some((c) => c.merged));
  const grid = [...((/<a:tblGrid>[\s\S]*?<\/a:tblGrid>/.exec(gf) || [''])[0]).matchAll(/<a:gridCol\b[^>]*\bw="(\d+)"/g)].map((m) => +m[1]);
  const box = boxOf(gf);
  const data = want ? want.rows.map((r) => (Array.isArray(r) ? r : [r]).map((x) => String(x ?? '').replace(/<br\s*\/?>/gi, '\n').trim())) : [];
  const bodySz = rows.slice(1).flatMap((r) => r.flatMap((c) => c.paras.flatMap((p) => p.runs.filter((x) => x.text.trim()).map((x) => x.sz)))).filter(Boolean);
  const cellSz = bodySz.length ? Math.min(...bodySz) : null; // 正文单元格已写明的字号
  let out;
  // 提示词单元格没有给内容时写“待补充”
  const clean = (tr, row) => { let k = -1; return tr.replace(TC_RE, (tc) => { k++; const c = row[k]; return c && c.paras.some((p) => ctx.isPrompt(p)) ? setCell(tc, '待补充', ctx, null, true, cellSz) : tc; }); };
  if (!want || !data.length) { out = trs.map((tr, i) => clean(tr, rows[i])); warn.push('表格没有内容，提示词处已写“待补充”'); } else {
    const all = [rows[0].map((c) => c.text), ...data];
    const szOf = (row) => { const v = row.flatMap((c) => c.paras.flatMap((p) => p.runs.map((r) => r.sz))).filter(Boolean); return v.length ? Math.min(...v) : 14; };
    const sz0 = szOf(rows[Math.min(1, rows.length - 1)]);
    // 字号：整张表估算高度，放不下就缩小
    const page = ctx.size || { cx: 12192000, cy: 6858000 };
    const orig = trs.reduce((n, tr) => n + (Number(attr((/<a:tr\b[^>]*>/.exec(tr))[0], 'h')) || 370000), 0);
    const avail = Math.max(orig, box ? Math.min(page.cy * 0.94 - box.y, Math.max(box.cy, orig)) : orig);
    const height = (sz) => all.reduce((n, r) => n + Math.max(...grid.map((w, k) => lineH(r[k], sz, w))), 0);
    let sz = sz0; while (sz > 9 && height(sz) > avail) sz -= 0.5;
    if (height(sz) > avail * 1.12) warn.push('表格内容偏多，可能超出页面，请检查');
    const use = sz < sz0 ? sz : null;
    const setRow = (tr, vals, row, isHead) => { let k = -1; return tr.replace(TC_RE, (tc) => { k++; const c = row[k]; if (c && c.hidden) return tc; const v = vals[k]; if (isHead && (v == null || v === '' || (c && c.text === v))) return tc; return setCell(tc, v == null || v === '' ? (c && (c.paras.some((p) => ctx.isPrompt(p)) || !isHead) ? '待补充' : c ? c.text : '') : v, ctx, isHead ? null : use, !isHead, isHead ? null : cellSz); }); };
    const head = setRow(trs[0], (want.header || []).map(String), rows[0], true);
    if (merged) out = [head, ...trs.slice(1).map((tr, i) => (data[i] ? setRow(tr, data[i], rows[i + 1]) : clean(tr, rows[i + 1])))];
    else {
      const src = trs.slice(1); const n = Math.max(1, src.length);
      const h = Math.floor(Math.max(avail - (Number(attr((/<a:tr\b[^>]*>/.exec(trs[0]))[0], 'h')) || 0), 0) / data.length);
      out = [head, ...data.map((d, i) => { const j = i < n ? i : n >= 2 ? n - 2 + ((i - n) % 2) : n - 1; const tr = src[j] || trs[0]; const r = setRow(tr, d, rows[j + 1] || rows[0]); const op = (/<a:tr\b[^>]*>/.exec(r))[0]; const h0 = Number(attr(op, 'h')) || 370000; return data.length > n || height(use || sz0) > orig ? r.replace(op, setAttr(op, 'h', Math.max(200000, Math.min(h0, h)))) : r; })];
      if (data.length !== n) out = out.map((r) => r.replace(/<a:extLst>[\s\S]*?<\/a:extLst>(?=<\/a:tr>)/, ''));
    }
  }
  const first = gf.indexOf(trs[0]), last = gf.lastIndexOf(trs[trs.length - 1]) + trs[trs.length - 1].length;
  return gf.slice(0, first) + out.join('') + gf.slice(last);
}
const lineH = (t, sz, w) => (String(t ?? '').split('\n').reduce((n, l) => n + lineCount(l || ' ', sz, w / PT - 14.4), 0) * sz * 1.22 + 7.2) * PT;

/** 简单的待补充文本框（图表没有数据时） */
const noteBox = (id, name, box, text) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.cx}" cy="${box.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="9525"><a:solidFill><a:schemeClr val="bg1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill><a:prstDash val="dash"/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="zh-CN" altLang="en-US" sz="1400" dirty="0"/><a:t>${esc(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;

/**
 * 填一页：s = { title?, subtitle?, fill: [{ slot, lines | table }] }；ctx = { resolve, style, text, size, prompts:Set(归一化的提示词段落), chart(k, data, box) → 图表 frame 的 xml, table(id, table, box) }
 * 返回 { xml, warn[], dropRids[] }（被替换掉的原图表关系，案例数据不能留在成品里）
 */
function fillSlide(xml, s, ctx0) {
  const warn = [], dropRids = [];
  const isPrompt = (p) => !!p.text && ctx0.prompts.has(flat(p.text));
  const mine = bodyFills(xml, ctx0).sort((a, b) => b.n - a.n);
  const ctx = { ...ctx0, fills: [...mine, ...(ctx0.fills || [])], isPrompt, mark: (ps) => { for (const p of ps) { p.prompt = isPrompt(p); if (p.prompt) { const b = bluePart(p); p.ptext = p.text; p.lead = b && b.ratio < 0.98 && b.lead && b.lead.length <= 24 ? b.lead : ''; } } return ps; } };
  const byId = new Map((s.fill || []).map((f) => [String(f.slot), f]));
  const hasSub = s.subtitle != null && String(s.subtitle).trim();
  xml = xml.replace(SP_RE, (sp) => {
    const ph = phType(sp);
    if (ph && SKIP_PH.has(ph.type)) return sp;
    if (isTitle(ph)) return s.title != null && String(s.title).trim() ? fillWhole(sp, [String(s.title).trim()], ctx) : sp;
    if (bodyOf(sp) == null) return sp;
    if (ph && ph.type === 'subTitle' && hasSub && !byId.has(String(idOf(sp).id))) return fillWhole(sp, [String(s.subtitle).trim()], ctx);
    return fillShape(sp, byId, ctx, warn);
  });
  xml = xml.replace(GF_RE, (gf) => {
    const { id, name } = idOf(gf);
    const it = byId.get(String(id));
    if (/<a:tbl>/.test(gf)) {
      const need = it || tableRows(gf, ctx).some((r) => r.some((c) => c.paras.some(isPrompt)));
      return need ? fillTable(gf, it || {}, ctx, warn) : gf;
    }
    const rid = (/<c:chart\b[^>]*\br:id="([^"]+)"/.exec(gf) || [])[1];
    if (!rid || !it) return gf;
    dropRids.push(rid);
    const box = boxOf(gf) || { x: 900000, y: 1700000, cx: 7000000, cy: 3800000 };
    const t = it.table && (it.table.rows || []).length ? { header: (it.table.header || []).map(String), rows: it.table.rows } : null;
    const data = t && chartOf(t);
    if (data) return ctx.chart(id, name, data, box, rid);
    if (t) return ctx.table(id, t, box);
    warn.push('图表没有数据，已写“待补充”');
    return noteBox(id, name || '图表', box, '待补充：图表数据');
  });
  for (const [from, to] of ctx0.rename || []) if (from && to) xml = xml.split(esc(from)).join(esc(to));
  return { xml, warn, dropRids };
}
/** 整个形状换成给定的文字（标题 / 副标题），保留原格式 */
function fillWhole(sp, lines, ctx) {
  const ph = phType(sp), base = baseStyle(sp, ph, ctx), inner = bodyOf(sp);
  if (inner == null) return sp;
  const paras = parseParas(inner, base, ctx.resolve);
  const own = paras.filter((p) => p.text);
  const first = own[0] || paras[0] || { pPr: '', runs: [] };
  const run = first.runs && first.runs.find((r) => r.text.trim());
  const prompt = own.some((p) => ctx.prompts.has(flat(p.text)));
  let rp = run ? run.rPr || '<a:rPr lang="zh-CN" altLang="en-US" dirty="0"/>' : '<a:rPr lang="zh-CN" altLang="en-US" dirty="0"/>';
  if (prompt) rp = plainRun(own, base, ctx, fillOf(sp, ctx));
  const szs = own.flatMap((p) => p.runs.map((r) => r.sz)).filter(Boolean);
  const sz0 = szs.length ? Math.max(...szs) : base.sz;
  if (base.box && sz0) { const f = fitSize(lines.map((t) => ({ text: t })), Math.max(base.box.cx - 180000, 100000), Math.max(base.box.cy - 60000, sz0 * PT * 1.25), sz0, Math.max(12, sz0 * 0.55)); if (f < sz0) rp = rPrSet(rp, 'sz', Math.round(f * 100)); }
  const bp = (/<a:bodyPr\b[^>]*\/>|<a:bodyPr\b[^>]*>[\s\S]*?<\/a:bodyPr>/.exec(inner) || ['<a:bodyPr/>'])[0].replace(/<a:normAutofit\b[^>]*\/>/, '<a:normAutofit/>');
  const lst = (/<a:lstStyle\/>|<a:lstStyle>[\s\S]*?<\/a:lstStyle>/.exec(inner) || ['<a:lstStyle/>'])[0];
  return sp.replace(/<p:txBody>[\s\S]*?<\/p:txBody>/, () => `<p:txBody>${bp}${lst}${lines.map((t) => paraXml(t, first.pPr || '', rp)).join('')}</p:txBody>`);
}

module.exports = { bodyFills, blueOf, scanSlides, fillSlide, bluePart, INSTR, STRONG, flat, solidIn };
