'use strict';
// v3.31 工作模式 PPT 的版面组件（“呈现”）：把 content.md 的一页画成有结构的版面，而不是只把要点塞进占位符。
// 原则（来自与手工制作的基准 PPT 的对比）：
//   ① 版面按页面尺寸重新计算（模板的占位符常是 4:3 的位置，放到 16:9 页面会溢出页面）；
//   ② 字号按文字量与区域估算（中文 1em、西文约 0.55em），不依赖 normAutofit（LibreOffice / WPS 不会重算）；
//   ③ 颜色只用主题色（schemeClr accent1 / tx1 / bg1），跟随模板；文字颜色一律显式写出、不用形状样式（避免白字 / 阴影）；
//   ④ 标题左对齐 + 主题色短线；正文区域 = 标题下方到页面底部留白；
//   ⑤ v3.32：版面按 720×405 磅的“设计页面”计算，写出时整体乘以 K（宽屏 13.33 英寸 = 1.33 倍），字号与间距随页面放大；
//   ⑥ v3.32：避开模板自带的装饰（标题线 / 色条 / Logo / 页脚，见 pptbuild.decoOf）；版式自带整幅图片时用模板自己的标题位置与颜色。
// 版面：cover / section / end / bullets / cards / kpi / flow / timeline / layers / agenda / compare / case / chart / table / statement。
const pc = require('./pptchart');
const ps = require('./pptstyle'); // v3.33 视觉风格（hwppt 等）

const PT = 12700; // 1 磅 = 12700 EMU
const VISUALS = ['auto', 'bullets', 'cards', 'kpi', 'flow', 'timeline', 'layers', 'agenda', 'compare', 'case', 'chart', 'table', 'statement'];
const VISUAL_NAMES = { auto: '自动', bullets: '要点', cards: '卡片', kpi: '数字', flow: '流程', timeline: '时间线', layers: '分层', agenda: '目录', compare: '对比', case: '案例', chart: '图表', table: '表格', statement: '金句' };
const VISUAL_ALIAS = {
  自动: 'auto', 要点: 'bullets', 列表: 'bullets', 卡片: 'cards', 并列: 'cards', 数字: 'kpi', 指标: 'kpi', 数据: 'kpi', kpi: 'kpi', 流程: 'flow', 步骤: 'flow', 链路: 'flow',
  时间线: 'timeline', 里程碑: 'timeline', 路线图: 'timeline', 阶段: 'timeline', 分层: 'layers', 架构: 'layers', 层级: 'layers', 目录: 'agenda', 提纲: 'agenda', 议程: 'agenda',
  对比: 'compare', 两栏: 'compare', 案例: 'case', 图表: 'chart', 柱状图: 'chart', 柱形图: 'chart', 条形图: 'chart', 折线图: 'chart', 趋势图: 'chart', 趋势: 'chart', 表格: 'table', 金句: 'statement', 观点: 'statement', 强调: 'statement',
};
/** “卡片（cards）”“cards”“卡片” → 'cards'；无法识别 → '' */
function normVisual(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  const m = /[（(]\s*([a-z]+)\s*[)）]/i.exec(s);
  if (m && VISUALS.includes(m[1].toLowerCase())) return m[1].toLowerCase();
  if (VISUALS.includes(s.toLowerCase())) return s.toLowerCase();
  const head = s.replace(/[（(].*$/, '').trim();
  return VISUAL_ALIAS[head] || VISUAL_ALIAS[head.toLowerCase()] || '';
}
const visualText = (v) => (v && VISUAL_NAMES[v] ? `${VISUAL_NAMES[v]}（${v}）` : '');

// ---------- 文字量估算 ----------
const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const WIDE = /[⺀-鿿豈-﫿＀-￯　-〿—…→←●]/;
const charW = (ch) => (WIDE.test(ch) ? 1 : /[A-Z0-9%@#&]/.test(ch) ? 0.62 : ch === ' ' ? 0.3 : /[il.,:;'|!()[\]]/.test(ch) ? 0.3 : 0.52);
const textW = (s, pt) => [...String(s)].reduce((w, ch) => w + charW(ch), 0) * pt;
/** 在宽度 wPt 内需要几行（按字符折行，英文单词尽量不断） */
function lineCount(s, pt, wPt) {
  const str = String(s || '');
  if (!str) return 1;
  if (wPt <= pt) return Math.max(1, [...str].length);
  let n = 1, cur = 0;
  for (const tok of str.match(/[A-Za-z0-9.%/+-]+\s*|./gu) || []) {
    const w = textW(tok, pt);
    if (cur + w > wPt && cur > 0) { n++; cur = w > wPt ? w % wPt : w; if (w > wPt) n += Math.floor(w / wPt); } else cur += w;
  }
  return n;
}
/**
 * 估算合适的字号：paras = [{ text, k(相对字号，默认 1), gap(段前，倍数) }]；box 为 EMU；返回磅值。
 * 从 max 往下试，直到总高度放得下；最小 min（仍放不下时返回 min，由检查提示文字偏多）。
 */
function fitSize(paras, wEmu, hEmu, max = 20, min = 10, lh = 1.22) {
  const wPt = wEmu / PT, hPt = hEmu / PT;
  for (let pt = max; pt >= min; pt -= 0.5) {
    let h = 0;
    for (const p of paras) { const s = pt * (p.k || 1); h += lineCount(p.text, s, wPt - (p.indent || 0) * s) * s * lh + (p.gap || 0) * s; }
    if (h <= hPt) return pt;
  }
  return min;
}
const fitsAt = (paras, wEmu, hEmu, pt, lh = 1.22) => { const wPt = wEmu / PT; let h = 0; for (const p of paras) { const s = pt * (p.k || 1); h += lineCount(p.text, s, wPt - (p.indent || 0) * s) * s * lh + (p.gap || 0) * s; } return h <= hEmu / PT; };

// ---------- 颜色（主题色） ----------
const BASE_C = {
  accent: '<a:schemeClr val="accent1"/>',
  accentDark: '<a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr>',
  accentLight: '<a:schemeClr val="accent1"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr>',
  tint: (a = 12) => `<a:schemeClr val="accent1"><a:alpha val="${a * 1000}"/></a:schemeClr>`,
  tx: '<a:schemeClr val="tx1"/>',
  muted: '<a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr>',
  line: '<a:schemeClr val="bg1"><a:lumMod val="85000"/></a:schemeClr>',
  ref: '<a:schemeClr val="bg1"><a:lumMod val="65000"/></a:schemeClr>', // 对照系列（目标 / 均值 / 去年）用灰色
  accentTx: '<a:schemeClr val="accent1"/>', // 主题色文字（浅色主题色时加深）
  white: '<a:srgbClr val="FFFFFF"/>', // 主题色块上的文字（浅色主题色时改为深色）
  bg: '<a:schemeClr val="bg1"/>',
  title: null, // 标题占位符默认沿用模板颜色
};
let C = BASE_C;
/** 背景与模板文字色对比不足（如母版把背景画成深色、文字仍是 dk1）时改用明确的文字色 */
function paletteFor(tone) {
  if (!tone) return BASE_C;
  const extra = {};
  if (tone.titleFix) extra.title = tone.dark ? '<a:srgbClr val="FFFFFF"/>' : BASE_C.tx;
  if (tone.accentLum != null && tone.accentLum > 0.42) { extra.white = '<a:srgbClr val="1F2937"/>'; if (!tone.dark) extra.accentTx = '<a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr>'; }
  if (tone.dark) { extra.line = '<a:srgbClr val="5B6472"/>'; extra.ref = '<a:srgbClr val="8B95A5"/>'; if (tone.accentLum != null && tone.accentLum < 0.12) extra.accentTx = '<a:schemeClr val="accent1"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr>'; }
  if (!tone.fix) return { ...BASE_C, ...extra };
  const srgb = (v, a) => `<a:srgbClr val="${v}">${a ? `<a:alpha val="${a * 1000}"/>` : ''}</a:srgbClr>`;
  return tone.dark
    ? { ...BASE_C, tx: srgb('F3F5F9'), muted: srgb('B6BFCC'), ...extra, bg: tone.bg ? srgb(tone.bg) : srgb('111111'), title: srgb('FFFFFF') }
    : { ...BASE_C, tx: srgb('1F2937'), muted: srgb('6B7280'), line: srgb('D9DDE3'), ref: srgb('9CA3AF'), ...extra, bg: tone.bg ? srgb(tone.bg) : srgb('FFFFFF'), title: srgb('111827') };
}
let FT = ''; // v3.33 视觉风格指定的字体（空 = 沿用模板字体）
let K = 1; // 设计页面 → 实际页面的比例
const Z = (v) => Math.round(v * K);
const fillXml = (f) => (f ? `<a:solidFill>${f}</a:solidFill>` : '<a:noFill/>');

// ---------- 形状 ----------
/** run = { t, sz, b, i, color } */
function runXml(r, lang) {
  return `<a:r><a:rPr lang="${lang}" altLang="en-US" sz="${Z(r.sz * 100)}"${r.b ? ' b="1"' : ' b="0"'}${r.i ? ' i="1"' : ''} dirty="0"><a:solidFill>${r.color || C.tx}</a:solidFill>${FT}</a:rPr><a:t>${esc(r.t)}</a:t></a:r>`;
}
/** para = { runs: [run], algn, bullet: '•' | '–' | null, lvl, before(pt), lh(%) } */
function paraXml(p, lang) {
  const sz0 = (p.runs[0] && p.runs[0].sz) || 14;
  const ind = p.bullet ? Math.round(sz0 * 1.1 * PT) : 0;
  const marL = (p.marL || 0) + ind;
  const pPr = `<a:pPr marL="${Z(marL)}" indent="${-Z(ind)}" algn="${p.algn || 'l'}"${p.lvl ? ` lvl="${p.lvl}"` : ''}><a:lnSpc><a:spcPct val="${(p.lh || 110) * 1000}"/></a:lnSpc><a:spcBef><a:spcPts val="${Z((p.before || 0) * 100)}"/></a:spcBef>${p.bullet ? `<a:buClr>${p.buColor || C.accent}</a:buClr><a:buFont typeface="Arial"/><a:buChar char="${p.bullet}"/>` : '<a:buNone/>'}</a:pPr>`;
  const runs = p.runs.filter((r) => r.t != null && r.t !== '');
  if (!runs.length) return `<a:p>${pPr}<a:endParaRPr lang="${lang}" sz="${Z(sz0 * 100)}" dirty="0"/></a:p>`;
  return `<a:p>${pPr}${runs.map((r) => runXml(r, lang)).join('')}</a:p>`;
}

class Canvas {
  constructor(size, lang = 'zh-CN') { this.W = size.cx / K; this.H = size.cy / K; this.charts = []; this.lang = lang; this.parts = []; this.id = 2; }
  /** o = { x, y, w, h, geom, adj, fill, line, lineW, dash, paras, anchor, ins, name, rot, flipH } */
  shape(o) {
    const id = this.id++;
    const geom = o.geom || 'rect';
    const av = o.adj != null ? `<a:gd name="adj" fmla="val ${o.adj}"/>` : '';
    const ln = o.line ? `<a:ln w="${Z((o.lineW || 0.75) * PT)}"><a:solidFill>${o.line}</a:solidFill>${o.dash ? '<a:prstDash val="dash"/>' : ''}</a:ln>` : '<a:ln><a:noFill/></a:ln>';
    const ins = o.ins || [6, 4, 6, 4];
    const tx = o.paras ? `<p:txBody><a:bodyPr wrap="square" lIns="${Z(ins[0] * PT)}" tIns="${Z(ins[1] * PT)}" rIns="${Z(ins[2] * PT)}" bIns="${Z(ins[3] * PT)}" anchor="${o.anchor || 't'}" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>${o.paras.map((p) => paraXml(p, this.lang)).join('')}</p:txBody>` : '';
    const nm = o.name || (o.paras ? `文本 ${id}` : `形状 ${id}`);
    this.parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(nm)}"/><p:cNvSpPr${o.paras && !o.fill && !o.line ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${o.flipH ? ' flipH="1"' : ''}><a:off x="${Math.floor(o.x * K)}" y="${Math.floor(o.y * K)}"/><a:ext cx="${Math.max(1, Math.floor(o.w * K))}" cy="${Math.max(1, Math.floor(o.h * K))}"/></a:xfrm><a:prstGeom prst="${geom}"><a:avLst>${av}</a:avLst></a:prstGeom>${fillXml(o.fill)}${ln}</p:spPr>${tx}</p:sp>`);
    return id;
  }
  text(x, y, w, h, paras, o = {}) { return this.shape({ x, y, w, h, paras, ins: o.ins || [0, 0, 0, 0], anchor: o.anchor || 't', name: o.name, fill: o.fill, line: o.line }); }
  /** 占位符（标题 / 副标题）：保留模板的字体与颜色，位置与字号由版面决定 */
  placeholder(ph, x, y, w, h, paras, o = {}) {
    const id = this.id++;
    const nm = ph.type === 'ctrTitle' || ph.type === 'title' ? `标题 ${id}` : `副标题 ${id}`;
    const body = paras.map((p) => {
      const pPr = `<a:pPr algn="${p.algn || 'l'}"><a:lnSpc><a:spcPct val="${(p.lh || 100) * 1000}"/></a:lnSpc><a:buNone/></a:pPr>`;
      return `<a:p>${pPr}${p.runs.map((r) => `<a:r><a:rPr lang="${this.lang}" altLang="en-US" sz="${Z(r.sz * 100)}"${r.b ? ' b="1"' : FT ? ' b="0"' : ''}${FT ? ' i="0" u="none" cap="none"' : ''} dirty="0">${r.color ? `<a:solidFill>${r.color}</a:solidFill>` : ''}${FT}</a:rPr><a:t>${esc(r.t)}</a:t></a:r>`).join('')}</a:p>`;
    }).join('');
    this.parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph.tag}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.floor(x * K)}" y="${Math.floor(y * K)}"/><a:ext cx="${Math.floor(w * K)}" cy="${Math.floor(h * K)}"/></a:xfrm>${FT ? '<a:noFill/><a:ln><a:noFill/></a:ln>' : ''}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${o.anchor || 'ctr'}"${FT ? ' vert="horz"' : ''}><a:noAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`);
    return id;
  }
  table(x, y, w, h, t, o = {}) {
    const id = this.id++;
    const header = (t.header || []).map((v) => String(v ?? ''));
    const rows = (t.rows || []).map((r) => (Array.isArray(r) ? r : [r]).map((v) => String(v ?? '')));
    const cols = Math.max(1, header.length, ...rows.map((r) => r.length));
    const all = header.length ? [header, ...rows] : rows;
    // 列宽：短列按内容给足不折行，余下的给长列；字号先保证高度放得下，再看短列是否折行
    const nat = (sz) => Array.from({ length: cols }, (_, k) => Math.max(3 * sz, ...all.map((r, i) => textW(r[k] || '', sz) * (i === 0 || k === 0 ? 1.06 : 1))) + 22);
    const widths = (sz) => {
      const W0 = w / PT, ns = nat(sz), sum = ns.reduce((a, b) => a + b, 0);
      if (sum <= W0) return ns.map((v) => (v + (W0 - sum) * (0.5 / cols + 0.5 * v / sum)) * PT);
      const order = ns.map((v, k) => [v, k]).sort((a, b) => a[0] - b[0]);
      const out = []; let left = W0, n = cols;
      for (const [v, k] of order) { const g = Math.min(v, left / n); out[k] = g * PT; left -= g; n--; }
      return out;
    };
    let sz = 16, ws = widths(sz);
    for (; sz > 9; sz -= 0.5) {
      ws = widths(sz);
      const hh = all.reduce((acc, r) => acc + Math.max(...ws.map((cw, k) => lineCount(r[k] || '', sz, cw / PT - 18))) * sz * 1.25 + 12, 0);
      const broken = sz > 12 && ws.some((cw, k) => all.some((r) => (r[k] || '').length <= 10 && lineCount(r[k] || '', sz, cw / PT - 18) > 1));
      if (hh <= h / PT && !broken) break;
    }
    ws = ws.map(Math.floor);
    const rowH = Math.round(Math.min(h / Math.max(1, all.length), (sz * (all.length <= 5 ? 3.4 : 2.8)) * PT));
    const no = (t) => `<a:${t} w="0"><a:noFill/></a:${t}>`;
    const border = `${no('lnL')}${no('lnR')}${no('lnT')}<a:lnB w="${Z(9525)}"><a:solidFill>${C.line}</a:solidFill></a:lnB>`; // 只留横线
    const cell = (txt, ri, k) => {
      const head = header.length && ri === 0;
      const first = k === 0 && !head;
      const fill = head ? C.accent : ri % 2 === (header.length ? 0 : 1) ? C.tint(8) : null;
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="l"><a:buNone/></a:pPr><a:r><a:rPr lang="${this.lang}" altLang="en-US" sz="${Z(sz * 100)}"${head || first ? ' b="1"' : ' b="0"'} dirty="0"><a:solidFill>${head ? C.white : C.tx}</a:solidFill></a:rPr><a:t>${esc(txt)}</a:t></a:r></a:p></a:txBody><a:tcPr marL="${Z(8 * PT)}" marR="${Z(8 * PT)}" marT="${Z(4 * PT)}" marB="${Z(4 * PT)}" anchor="ctr">${border}${fill ? `<a:solidFill>${fill}</a:solidFill>` : '<a:noFill/>'}</a:tcPr></a:tc>`;
    };
    const grid = ws.map((cw) => `<a:gridCol w="${Z(cw)}"/>`).join('');
    const trs = all.map((r, ri) => `<a:tr h="${Z(rowH)}">${Array.from({ length: cols }, (_, k) => cell(r[k] ?? '', ri, k)).join('')}</a:tr>`).join('');
    this.parts.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="表格 ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Z(x)}" y="${Z(y)}"/><a:ext cx="${ws.reduce((a, b) => a + Z(b), 0)}" cy="${Z(rowH) * all.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="${header.length ? 1 : 0}" bandRow="1"/><a:tblGrid>${grid}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
    return { id, h: rowH * all.length, sz };
  }
  /** v3.33 视觉风格用：表格外框（内容由风格自己画）/ 页码 */
  frame(x, y, w, h, tbl) {
    const id = this.id++;
    this.parts.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="表格 ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.floor(x * K)}" y="${Math.floor(y * K)}"/><a:ext cx="${Math.floor(w * K)}" cy="${Math.floor(h * K)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">${tbl}</a:graphicData></a:graphic></p:graphicFrame>`);
  }
  pageNo(x, y, w, h, sz, color, no) {
    const id = this.id++;
    this.parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="页码 ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.floor(x * K)}" y="${Math.floor(y * K)}"/><a:ext cx="${Math.floor(w * K)}" cy="${Math.floor(h * K)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="r"/><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US" sz="${Z(sz * 100)}" dirty="0"><a:solidFill>${color}</a:solidFill>${FT}</a:rPr><a:t>${no || ''}</a:t></a:fld></a:p></p:txBody></p:sp>`);
  }
  /** 原生图表：rid 用占位“@chartN@”，由 pptbuild 写部件时替换 */
  chart(x, y, w, h, ch, o) {
    const id = this.id++;
    const no = this.charts.length;
    this.charts.push({ xml: pc.chartXml(ch, { ...o, sz: o.sz * K }), data: ch });
    this.parts.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="图表 ${id}" descr="${esc(pc.chartText(ch).replace(/\n/g, '；'))}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.floor(x * K)}" y="${Math.floor(y * K)}"/><a:ext cx="${Math.floor(w * K)}" cy="${Math.floor(h * K)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="@chart${no}@"/></a:graphicData></a:graphic></p:graphicFrame>`);
    return id;
  }
}

// ---------- 内容整理 ----------
const SEP = /^(.{1,18}?)(?:：|(?<!\d):(?!\d))\s*(.+)$/;
/** 要点 → 顶层条目 [{ head, desc, text, children: [text] }] */
function groups(items) {
  const out = [];
  for (const it of items || []) {
    if (!it || !String(it.text || '').trim()) continue;
    if ((it.level || 0) === 0 || !out.length) {
      const m = SEP.exec(it.text);
      out.push({ text: it.text, head: m ? m[1].trim() : it.text, desc: m ? m[2].trim() : '', split: !!m, children: [] });
    } else out[out.length - 1].children.push(it.text);
  }
  return out;
}
const NUM = /([+-]?\d+(?:\.\d+)?)\s*(%|％|个百分点|百分点|分钟|小时|秒|倍|万吨|万元|亿元|万人|万|亿|千|次\/月|次\/年|次|项|类|个|家|人|天|年|吨|元|台|套|座)?/;
/** 从一条要点中取出“大数字”：{ value, label, note } */
function kpiOf(text) {
  const s = String(text || '').trim();
  const sp = SEP.exec(s);
  const head = sp ? sp[1].trim() : '';
  const rest0 = sp ? sp[2] : s;
  const ft = /(.*?)从\s*([\d.]+\s*%?)\s*(?:提升|提高|增加|增长|上升|降低|下降|减少|缩短)?(?:到|至)\s*([\d.]+\s*%?)/.exec(rest0);
  if (ft) {
    const after = rest0.slice(ft.index + ft[0].length).replace(/^[\s,，；;。]+/, '');
    const verb = (/(提升|提高|增加|增长|上升|降低|下降|减少|缩短)/.exec(ft[0]) || [])[1] || '';
    const a = parseFloat(ft[2]), b = parseFloat(ft[3]), pct = /%/.test(ft[2] + ft[3]);
    const delta = verb && Number.isFinite(a) && Number.isFinite(b) ? `${verb} ${+Math.abs(b - a).toFixed(2)}${pct ? ' 个百分点' : ''}` : '';
    return { value: `${ft[2].replace(/\s+/g, '')} → ${ft[3].replace(/\s+/g, '')}`, label: head || ft[1].trim() || after, note: [head ? ft[1].trim() : '', delta, after].filter(Boolean).join('，') };
  }
  // 第一个像“指标”的数字：跳过时刻（7:00）、年份区间、编号；没有单位的小整数不算
  let m = null;
  for (const x of rest0.matchAll(new RegExp(NUM.source, 'g'))) {
    const around = rest0.slice(Math.max(0, x.index - 1), x.index + x[0].length + 1);
    if (/[:：]\d|\d[:：]|\d-\d|[A-Za-z]\d|\d[A-Za-z]/.test(around)) continue;
    if (!x[2] && Math.abs(parseFloat(x[1])) < 10 && !/\./.test(x[1])) continue;
    // “第 3 个月”“9 月”“2026 年”“3 期”是序号 / 日期，不是指标
    if (/第\s*$/.test(rest0.slice(0, x.index)) || (!x[2] && /^\s*(月|日|号|期|季度|阶段|级|层|步)/.test(rest0.slice(x.index + x[0].length))) || (x[2] === '年' && /^(19|20)\d{2}$/.test(x[1]))) continue;
    m = x; break;
  }
  if (!m) return null;
  const pre = rest0.slice(0, m.index), post = rest0.slice(m.index + m[0].length);
  const plus = /^\s*(以上|余|多|\+)\s*(次|个|项|家|人|台|套|起|架次)?/.exec(post);
  const unit = m[2] ? (/[%％]/.test(m[2]) ? '%' : ` ${m[2]}`) : '';
  const value = `${/约\s*$/.test(pre) ? '约 ' : ''}${m[1]}${unit}${plus ? `+${plus[2] && !unit ? ` ${plus[2]}` : ''}` : ''}`;
  const clean = (x) => String(x || '').replace(/\s+/g, ' ').replace(/^[\s,，；;。:：+]+/, '').replace(/^(以上|余|多)\s*/, '').replace(/(约|达到?|超过?|近|[\s,，；;。:：])+$/, '').trim();
  const post2 = clean(post.slice(plus ? plus[0].length : 0));
  // 句子按“，”分：数字所在的分句作为标签（去掉数字），其余作为说明
  const parts = rest0.split(/[，,；;。]\s*/);
  let at = 0, acc = 0; for (let i = 0; i < parts.length; i++) { if (m.index < acc + parts[i].length + 1) { at = i; break; } acc += parts[i].length + 1; }
  const inPart = clean(parts[at].replace(m[0], ' ').replace(/(以上|余次|余|多次)/, ''));
  const others = parts.filter((_, i) => i !== at).map(clean).filter(Boolean).join('，');
  if (head) return { value, label: head, note: [others, inPart].filter(Boolean).join('，') || post2 };
  // 数字在句子中间：去掉数字会读不通，标签用原句
  const seg = parts[at], k = seg.indexOf(m[0]);
  if (k >= 0 && clean(seg.slice(0, k)) && clean(seg.slice(k + m[0].length + (plus ? plus[0].length : 0)))) return { value, label: seg.trim(), note: others };
  return { value, label: inPart || others, note: inPart ? others : '' };
}
/** 大数字的文字段：数字大、单位 / “约”小（与界面统计卡片一致） */
function valueRuns(value, sz, color) {
  const m = /^(约\s*)?([+-]?[\d.]+%?\+?(?:\s*→\s*[\d.]+%?\+?)?)(.*)$/.exec(String(value));
  if (!m) return [{ t: value, sz, b: true, color }];
  return [m[1] ? { t: m[1], sz: sz * 0.5, b: true, color } : null, { t: m[2], sz, b: true, color }, m[3] ? { t: m[3], sz: sz * 0.5, b: true, color } : null].filter(Boolean);
}
const PHASE = /^(第?[一二三四五六七八九十\d]+\s*(?:期|阶段|步|年|季度)|阶段\s*[一二三四五六七八九十\d]+|phase\s*\d+|step\s*\d+|q[1-4]|\d{4}\s*年?(?:\s*q[1-4])?|\d{1,2}\s*月|近期|中期|远期|短期|长期)/i;
function phaseOf(g) {
  const t = g.text;
  const m = /^(.{1,14}?)\s*[（(]([^）)]{1,20})[）)]\s*[：:]?\s*(.*)$/.exec(t);
  if (m && PHASE.test(m[1].trim())) return { name: m[1].trim(), when: m[2].trim(), desc: m[3].trim() || g.children.join('；') };
  if (PHASE.test(g.head)) return { name: g.head, when: '', desc: g.desc || g.children.join('；') };
  return null;
}
const isArrowChain = (t) => (String(t).match(/→|->|⇒|＞/g) || []).length >= 1;
const stepsOf = (g) => String(g.split ? g.desc : g.text).split(/\s*(?:→|->|⇒|＞)\s*/).map((x) => x.trim()).filter(Boolean);

/** 自动选择呈现方式 */
function autoVisual(s) {
  const v = normVisual(s.visual);
  const kind = s.layout || 'content';
  if (['title', 'section', 'end'].includes(kind)) return kind === 'title' ? 'cover' : kind;
  const gs = groups(s.bullets);
  const n = gs.length;
  const ok = (x) => x && renderable(x, s, gs);
  if (v && v !== 'auto' && ok(v)) return v;
  if (s.table && (s.table.header || []).length) return pc.chartOf(s.table) ? 'chart' : 'table';
  if ((s.cases || []).length) return 'case';
  if ((s.bullets2 || []).length || kind === 'comparison') return 'compare';
  if (n === 0) return s.subtitle ? 'statement' : 'bullets';
  if (/提纲|目录|议程|agenda|contents|outline/i.test(s.title || '') && n >= 2 && n <= 8 && gs.every((g) => g.text.length <= 16 && !g.children.length)) return 'agenda';
  if (n >= 1 && n <= 5 && gs.filter((g) => isArrowChain(g.text)).length >= Math.max(1, Math.ceil(n * 0.6))) return 'flow';
  if (n >= 2 && n <= 6 && gs.every((g) => phaseOf(g))) return 'timeline';
  if (n >= 2 && n <= 6 && gs.filter((g) => /层$|层[（(]|layer/i.test(g.head)).length >= Math.ceil(n * 0.6)) return 'layers';
  if (n >= 3 && n <= 6 && /架构|分层|体系|层级|architecture/i.test(s.title || '') && gs.every((g) => g.split || g.children.length)) return 'layers';
  const k = gs.filter((g) => kpiOf(g.text)).length;
  if (n >= 2 && n <= 5 && k >= Math.ceil(n * 0.6) && gs.every((g) => g.text.length <= 48)) return 'kpi';
  if (n >= 2 && n <= 6 && gs.every((g) => (g.split || g.children.length) && g.head.length <= 14)) return 'cards';
  if (n === 1 && !gs[0].children.length && gs[0].text.length <= 60) return 'statement';
  return 'bullets';
}
function renderable(v, s, gs) {
  const n = gs.length;
  switch (v) {
    case 'chart': return !!pc.chartOf(s.table);
    case 'table': return !!(s.table && (s.table.header || []).length);
    case 'case': return (s.cases || []).length > 0;
    case 'compare': return (s.bullets2 || []).length > 0 || n >= 2;
    case 'agenda': case 'cards': return n >= 2 && n <= 8;
    case 'kpi': return n >= 1 && n <= 6 && gs.some((g) => kpiOf(g.text));
    case 'flow': return n >= 1 && n <= 6;
    case 'timeline': return n >= 2 && n <= 6;
    case 'layers': return n >= 2 && n <= 7;
    case 'statement': return n >= 1 || !!s.subtitle;
    default: return true;
  }
}

// ---------- 版面 ----------
/** 页面框架：标题区 / 正文区（按页面尺寸计算，不用模板 4:3 的占位符位置） */
function frame(cv, deco) {
  const W = cv.W, H = cv.H;
  const M = Math.round(W * 0.055);
  const f = { W, H, M, x0: M, x1: W - M, tx1: W - M, titleY: Math.round(H * 0.05), titleH: Math.round(H * 0.13), barY: Math.round(H * 0.195), bodyY: Math.round(H * 0.245), bodyB: Math.round(H * 0.93), bar: true };
  if (!deco) return f;
  const u = (v) => v / K;
  if (deco.left) f.x0 = Math.max(f.x0, u(deco.left) + W * 0.025);
  if (deco.right) f.x1 = Math.min(f.x1, u(deco.right) - W * 0.025);
  f.tx1 = f.x1;
  if (deco.title) { // 模板有标题线 / 标题色条：标题放在模板的标题位置，正文从装饰下方开始，不再画自己的短线
    const t = deco.title;
    f.x0 = Math.max(W * 0.02, u(t.x)); if (!deco.right) f.x1 = Math.max(f.x0 + W * 0.6, Math.min(W - W * 0.03, W - f.x0)); f.tx1 = Math.min(f.x1, u(t.x + t.cx));
    f.titleY = u(t.y); f.titleH = u(t.cy); f.bar = false; f.titleIn = true; f.titleInherit = !!deco.titleInherit;
    f.bodyY = Math.max(u(deco.top), f.titleY + f.titleH) + H * 0.045;
  }
  for (const l of deco.logos || []) if (u(l.y) < f.titleY + f.titleH && u(l.y + l.cy) > f.titleY && u(l.x) > W * 0.5) f.tx1 = Math.min(f.tx1, u(l.x) - W * 0.02);
  for (const l of deco.logos || []) if (u(l.y + l.cy) > f.bodyY && u(l.y) < H * 0.35 && u(l.x) > W * 0.5) f.bodyY = Math.min(H * 0.32, u(l.y + l.cy) + H * 0.02);
  if (deco.bottom) f.bodyB = Math.min(f.bodyB, u(deco.bottom) - H * 0.03);
  return f;
}
function drawTitle(cv, f, s, titlePh) {
  const t = String(s.title || '');
  const w = f.tx1 - f.x0;
  const cap = f.titleH / PT / 1.15;
  let sz = Math.min(26, cap);
  while (sz > 17 && lineCount(t, sz, w / PT) > 1) sz -= 1;
  if (lineCount(t, sz, w / PT) > 1) { sz = Math.min(22, cap / 2); while (sz > 12 && lineCount(t, sz, w / PT) > 2) sz -= 1; }
  const paras = [{ runs: [{ t, sz, b: true, color: f.titleInherit ? null : C.title }], algn: 'l', lh: 100 }];
  const anchor = f.titleIn ? 'ctr' : 'b';
  if (titlePh) cv.placeholder(titlePh, f.x0, f.titleY, w, f.titleH, paras, { anchor });
  else cv.text(f.x0, f.titleY, w, f.titleH, [{ runs: [{ t, sz, b: true, color: C.tx }], algn: 'l', lh: 100 }], { anchor, name: '标题' });
  if (f.bar) cv.shape({ x: f.x0, y: f.barY, w: Math.round(f.W * 0.05), h: Math.round(3 * PT), fill: C.accent, name: '标题线' });
}
/** 页脚：左侧章节名（模板没有页脚装饰时）、右侧页码 */
function drawFooter(cv, f, s, ctx) {
  if (ctx.pageNo === false) return;
  const deco = ctx.deco || {};
  const fld = `<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US" sz="${Z(900)}" dirty="0">${deco.num ? '' : `<a:solidFill>${C.muted}</a:solidFill>`}</a:rPr><a:t>${ctx.no || ''}</a:t></a:fld>`;
  const id = cv.id++;
  if (deco.num) {
    const b = deco.num.box;
    const xf = b ? '' : `<a:xfrm><a:off x="${Math.floor((f.x1 - 80 * PT) * K)}" y="${Math.floor(cv.H * 0.945 * K)}"/><a:ext cx="${Z(80 * PT)}" cy="${Z(cv.H * 0.04)}"/></a:xfrm>`;
    cv.parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="灯片编号占位符 ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${deco.num.tag}</p:nvPr></p:nvSpPr><p:spPr>${xf}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${b ? '' : '<a:pPr algn="r"/>'}${fld}</a:p></p:txBody></p:sp>`);
  } else if (!deco.bottom) {
    cv.parts.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="页码 ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.floor((f.x1 - 80 * PT) * K)}" y="${Math.floor(cv.H * 0.945 * K)}"/><a:ext cx="${Z(80 * PT)}" cy="${Z(cv.H * 0.04)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="r"/>${fld}</a:p></p:txBody></p:sp>`);
  }
}
const body = (f) => ({ x: f.x0, y: f.bodyY, w: f.x1 - f.x0, h: f.bodyB - f.bodyY });

/** 3~6 条并列的完整句子：序号 + 文字分行排开，占满正文区（不再是页面上方一小段字） */
function drawPoints(cv, box, gs) {
  const n = gs.length;
  const gap = Math.round(box.h * 0.03);
  const rh = Math.min((box.h - gap * (n - 1)) / n, box.h * 0.26);
  const nw = Math.min(rh, 34 * PT);
  const tw = box.w - nw - 34 * PT;
  const txt = gs.map((g) => (g.split ? `${g.head}：${g.desc}` : g.text));
  const sz = Math.min(...txt.map((t) => fitSize([{ text: t }], tw, rh - 10 * PT, 18, 11)));
  gs.forEach((g, i) => {
    const y = box.y + i * (rh + gap);
    card(cv, box.x, y, box.w, rh, { fill: C.tint(8), name: `要点 ${i + 1} 底` });
    cv.shape({ x: box.x, y, w: Math.round(4 * PT), h: rh, fill: C.accent, name: `要点 ${i + 1} 色条` });
    cv.text(box.x + 12 * PT, y, nw, rh, [{ runs: [{ t: String(i + 1).padStart(2, '0'), sz: Math.min(20, sz * 1.25), b: true, color: C.accentTx }], algn: 'l', lh: 100 }], { anchor: 'ctr', name: `要点 ${i + 1} 序号` });
    cv.text(box.x + 12 * PT + nw + 8 * PT, y, tw, rh, [{ runs: g.split ? [{ t: `${g.head}：`, sz, b: true, color: C.tx }, { t: g.desc, sz, color: C.tx }] : [{ t: g.text, sz, color: C.tx }], lh: 110 }], { anchor: 'ctr', name: `要点 ${i + 1}` });
  });
}

function drawBullets(cv, box, items, o = {}) {
  const list = (items || []).filter((x) => String(x.text || '').trim());
  if (!list.length) return;
  const ps = list.map((it, i) => ({ text: it.text, k: it.level ? 0.86 : 1, gap: i && !it.level ? 0.55 : 0.2, indent: 1.2 + (it.level || 0) * 1.2 }));
  const sz = fitSize(ps, box.w, box.h, o.max || 20, o.min || 11);
  const paras = list.map((it, i) => {
    const lv = it.level || 0;
    const s = lv ? sz * 0.86 : sz;
    const m = !lv && SEP.exec(it.text);
    const runs = m ? [{ t: `${m[1]}：`, sz: s, b: true, color: C.tx }, { t: m[2], sz: s, color: C.tx }] : [{ t: it.text, sz: s, color: lv ? C.muted : C.tx }];
    return { runs, bullet: lv ? '–' : '•', marL: Math.round(lv * s * 1.3 * PT), before: i && !lv ? s * (o.gap || 0.55) : s * 0.2, lh: 112, buColor: lv ? C.muted : C.accent };
  });
  cv.text(box.x, box.y, box.w, box.h, paras, { name: o.name || '要点' });
}

function card(cv, x, y, w, h, o) {
  cv.shape({ x, y, w, h, geom: 'roundRect', adj: 6000, fill: o.fill || C.tint(10), line: o.line || null, name: o.name || '卡片' });
}

function drawCards(cv, box, gs) {
  const n = gs.length;
  const cols = n <= 4 ? n : n <= 6 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  const gap = Math.round(box.w * 0.02);
  const cw = (box.w - gap * (cols - 1)) / cols;
  let ch = (box.h - gap * (rows - 1)) / rows;
  const r = Math.min(cw, ch) * 0.13, circle = Math.min(Math.round(30 * PT), Math.round(r * 2));
  const heads = gs.map((g) => ({ text: g.head, k: 1 }));
  const inner = cw - 24 * PT;
  const hs = Math.min(...heads.map((p) => fitSize([p], inner, 2.6 * 22 * PT, 20, 12)));
  const descs = gs.map((g) => [g.split ? g.desc : '', ...g.children].filter(Boolean));
  const dh = ch - circle - 26 * PT - hs * 2.6 * PT;
  const ds = Math.min(...descs.map((d) => (d.length ? fitSize(d.map((t, i) => ({ text: t, gap: i ? 0.3 : 0 })), inner, Math.max(dh, 30 * PT), 16, 10) : 16)));
  // 一行卡片时按内容收高度（不留大片空白），至少占正文区一半
  if (rows === 1) {
    const need = Math.max(...gs.map((g, i) => (14 + circle / PT + 8 + lineCount(g.head, hs, inner / PT) * hs * 1.25 + 6 + descs[i].reduce((h, t) => h + lineCount(t, ds, inner / PT - (descs[i].length > 1 ? ds * 1.1 : 0)) * ds * 1.2 + ds * 0.3, 0) + 16) * PT));
    ch = Math.max(box.h * 0.55, Math.min(box.h, need));
  }
  gs.forEach((g, i) => {
    const x = box.x + (i % cols) * (cw + gap), y = box.y + (rows === 1 ? (box.h - ch) * 0.25 : 0) + Math.floor(i / cols) * (ch + gap);
    card(cv, x, y, cw, ch, { name: `卡片 ${i + 1}` });
    cv.shape({ x, y, w: cw, h: Math.round(3 * PT), fill: C.accent, name: `卡片 ${i + 1} 色条` });
    cv.shape({ x: x + 12 * PT, y: y + 14 * PT, w: circle, h: circle, geom: 'ellipse', fill: C.accent, anchor: 'ctr', ins: [0, 0, 0, 0], paras: [{ runs: [{ t: String(i + 1), sz: Math.max(10, circle / PT * 0.5), b: true, color: C.white }], algn: 'ctr' }], name: `序号 ${i + 1}` });
    const ty = y + 14 * PT + circle + 8 * PT;
    const lines = lineCount(g.head, hs, inner / PT);
    cv.text(x + 12 * PT, ty, inner, lines * hs * 1.25 * PT, [{ runs: [{ t: g.head, sz: hs, b: true, color: C.tx }], lh: 105 }], { name: `卡片 ${i + 1} 标题` });
    const d = descs[i];
    if (d.length) cv.text(x + 12 * PT, ty + lines * hs * 1.25 * PT + 6 * PT, inner, Math.max(20 * PT, y + ch - (ty + lines * hs * 1.25 * PT + 6 * PT) - 8 * PT), d.map((t, k) => ({ runs: [{ t, sz: ds, color: C.muted }], before: k ? ds * 0.3 : 0, lh: 115, bullet: d.length > 1 ? '•' : null, buColor: C.accent })), { name: `卡片 ${i + 1} 说明` });
  });
}

function drawKpi(cv, box, gs) {
  const ks = gs.map((g) => ({ g, k: kpiOf(g.text) }));
  const tiles = ks.filter((x) => x.k), others = ks.filter((x) => !x.k);
  const n = tiles.length;
  const gap = Math.round(box.w * 0.02);
  let tileH = others.length ? box.h * 0.5 : box.h * 0.62;
  const tw = (box.w - gap * (n - 1)) / n;
  const vs = Math.min(...tiles.map(({ k }) => fitSize([{ text: k.value }], tw - 20 * PT, tileH * 0.42, 40, 18, 1.1)));
  const subPs = tiles.map(({ g, k }) => [{ text: k.label || ' ' }, ...(k.note ? [{ text: k.note, k: 0.88, gap: 0.3 }] : []), ...g.children.map((c) => ({ text: c, k: 0.88, gap: 0.3 }))]);
  const subSize = () => Math.min(...subPs.map((ps) => fitSize(ps, tw - 24 * PT, tileH * 0.4, 15, 9)));
  while (tileH < box.h * (others.length ? 0.66 : 0.9) && subSize() < 12) tileH += box.h * 0.04; // 说明多时卡片加高，不压小字
  const ls = subSize();
  const y0 = others.length ? box.y : box.y + (box.h - tileH) * 0.3;
  tiles.forEach(({ g, k }, i) => {
    const x = box.x + i * (tw + gap);
    card(cv, x, y0, tw, tileH, { name: `指标 ${i + 1}` });
    cv.shape({ x, y: y0, w: Math.round(4 * PT), h: tileH, fill: C.accent, name: `指标 ${i + 1} 色条` });
    cv.text(x + 14 * PT, y0 + tileH * 0.1, tw - 22 * PT, tileH * 0.4, [{ runs: valueRuns(k.value, vs, C.accentTx), lh: 100 }], { anchor: 'b', name: `指标 ${i + 1} 数字` });
    const sub = [k.label ? { runs: [{ t: k.label, sz: ls, b: true, color: C.tx }], lh: 110 } : null, k.note ? { runs: [{ t: k.note, sz: ls * 0.88, color: C.muted }], before: 3, lh: 110 } : null,
      ...g.children.map((c) => ({ runs: [{ t: c, sz: ls * 0.88, color: C.muted }], before: 3, lh: 110 }))].filter(Boolean);
    if (sub.length) cv.text(x + 14 * PT, y0 + tileH * 0.54, tw - 22 * PT, tileH * 0.42, sub, { name: `指标 ${i + 1} 说明` });
  });
  if (others.length) {
    const y = y0 + tileH + gap * 1.5;
    const items = [];
    others.forEach(({ g }) => { items.push({ text: g.text, level: 0 }); g.children.forEach((c) => items.push({ text: c, level: 1 })); });
    const avail = box.y + box.h - y;
    const ps = items.map((it, i) => ({ text: it.text, k: it.level ? 0.86 : 1, gap: i && !it.level ? 0.55 : 0.2, indent: 1.2 }));
    const bs = fitSize(ps, box.w - 28 * PT, avail - 20 * PT, 16, 10);
    const need = ps.reduce((h, p) => h + lineCount(p.text, bs * p.k, (box.w - 28 * PT) / PT - bs * 1.4) * bs * p.k * 1.3 + p.gap * bs, 0) * PT + 22 * PT;
    const hh = Math.min(avail, need);
    card(cv, box.x, y, box.w, hh, { fill: C.tint(6), name: '补充说明底' });
    drawBullets(cv, { x: box.x + 14 * PT, y: y + 10 * PT, w: box.w - 28 * PT, h: hh - 16 * PT }, items, { max: bs });
  }
}

function drawFlow(cv, box, gs) {
  const rows = gs.map((g) => ({ label: g.split ? g.head : '', steps: isArrowChain(g.text) ? stepsOf(g) : [g.text], note: g.children.join('；') }));
  const n = rows.length;
  const gap = Math.round(box.h * 0.04);
  const rh = Math.min((box.h - gap * (n - 1)) / n, box.h * 0.36);
  const y0 = box.y + (box.h - (rh * n + gap * (n - 1))) * (n === 1 ? 0.35 : 0.1);
  const hasLabel = rows.some((r) => r.label);
  const lw = hasLabel ? Math.round(box.w * 0.13) : 0;
  const maxSteps = Math.max(...rows.map((r) => r.steps.length));
  const ls = hasLabel ? Math.min(...rows.map((r) => fitSize([{ text: r.label || ' ' }], lw - 10 * PT, rh - 8 * PT, 16, 10))) : 0;
  rows.forEach((r, i) => {
    const y = y0 + i * (rh + gap);
    if (lw) cv.shape({ x: box.x, y, w: lw, h: rh, geom: 'roundRect', adj: 8000, fill: C.accent, anchor: 'ctr', ins: [4, 2, 4, 2], paras: [{ runs: [{ t: r.label, sz: ls, b: true, color: C.white }], algn: 'ctr', lh: 105 }], name: `环节 ${i + 1}` });
    const ax = box.x + (lw ? lw + 8 * PT : 0), aw = box.x + box.w - ax;
    const k = r.steps.length;
    const over = Math.round(Math.min(rh * 0.28, aw / k * 0.18));
    const sw = (aw + over * (k - 1)) / k;
    const ss = Math.min(...r.steps.map((t) => fitSize([{ text: t }], sw - over * 2 - 6 * PT, rh - 8 * PT, maxSteps > 5 ? 13 : 15, 8.5)));
    r.steps.forEach((t, j) => {
      cv.shape({ x: ax + j * (sw - over), y, w: sw, h: rh, geom: j === 0 ? 'homePlate' : 'chevron', adj: Math.round(Math.min(50000, over / rh * 100000)), fill: j % 2 ? C.tint(20) : C.tint(12), anchor: 'ctr',
        ins: [j === 0 ? 8 : over / PT + 2, 2, over / PT + 2, 2], paras: [{ runs: [{ t, sz: ss, b: j === 0 || j === k - 1, color: C.tx }], algn: 'ctr', lh: 100 }], name: `步骤 ${i + 1}.${j + 1}` });
    });
  });
}

function drawTimeline(cv, box, gs) {
  const ps = gs.map((g) => phaseOf(g) || { name: g.head, when: '', desc: g.desc || g.children.join('；') });
  const n = ps.length;
  const lineY = box.y + box.h * 0.3;
  const seg = box.w / n;
  cv.shape({ x: box.x, y: lineY - 1.5 * PT, w: box.w, h: 3 * PT, fill: C.tint(35), name: '时间轴' });
  const ns = Math.min(...ps.map((p) => fitSize([{ text: p.name }], seg - 16 * PT, box.h * 0.13, 20, 12)));
  const ds = Math.min(...ps.map((p) => fitSize([{ text: p.desc || ' ' }], seg - 40 * PT, box.h * 0.5, 17, 10)));
  const cardNeed = Math.max(...ps.map((p) => (lineCount(p.desc || ' ', ds, (seg - 40 * PT) / PT) * ds * 1.3 + 24) * PT));
  ps.forEach((p, i) => {
    const cx = box.x + seg * i + seg / 2;
    const d = 14 * PT;
    cv.text(cx - seg / 2 + 8 * PT, box.y, seg - 16 * PT, lineY - box.y - d, [{ runs: [{ t: p.name, sz: ns, b: true, color: C.accentTx }], algn: 'ctr', lh: 100 }, ...(p.when ? [{ runs: [{ t: p.when, sz: ns * 0.62, color: C.muted }], algn: 'ctr', before: 3 }] : [])], { anchor: 'b', name: `阶段 ${i + 1}` });
    cv.shape({ x: cx - d / 2, y: lineY - d / 2, w: d, h: d, geom: 'ellipse', fill: C.accent, line: C.bg, lineW: 2, name: `节点 ${i + 1}` });
    const cy = lineY + d;
    if (p.desc) {
      const ch = Math.max(box.h * 0.32, Math.min(box.y + box.h - cy, cardNeed));
      card(cv, cx - seg / 2 + 10 * PT, cy, seg - 20 * PT, ch, { name: `阶段 ${i + 1} 说明底` });
      cv.shape({ x: cx - seg / 2 + 10 * PT, y: cy, w: seg - 20 * PT, h: Math.round(3 * PT), fill: C.accent, name: `阶段 ${i + 1} 色条` });
      cv.text(cx - seg / 2 + 20 * PT, cy + 10 * PT, seg - 40 * PT, ch - 20 * PT, [{ runs: [{ t: p.desc, sz: ds, color: C.tx }], algn: 'l', lh: 115 }], { anchor: 'ctr', name: `阶段 ${i + 1} 说明` });
    }
  });
}

function drawLayers(cv, box, gs) {
  // 自下而上列出的（数据 / 接入 / 基础在前）倒过来画：上层在上
  const bottomUp = /数据|接入|基础|底层|infra|data/i.test(gs[0].head) && !/数据|接入|基础|底层/.test(gs[gs.length - 1].head);
  const ls = bottomUp ? [...gs].reverse() : gs;
  const n = ls.length;
  const gap = Math.round(box.h * 0.025);
  const rh = (box.h - gap * (n - 1)) / n;
  const lw = Math.round(box.w * 0.2);
  const hs = Math.min(...ls.map((g) => fitSize([{ text: g.head }], lw - 12 * PT, rh - 6 * PT, 16, 10)));
  const dsz = Math.min(...ls.map((g) => fitSize([{ text: [g.desc, ...g.children].filter(Boolean).join('；') || ' ' }], box.w - lw - 30 * PT, rh - 8 * PT, 16, 9)));
  ls.forEach((g, i) => {
    const y = box.y + i * (rh + gap);
    cv.shape({ x: box.x, y, w: lw, h: rh, geom: 'roundRect', adj: 8000, fill: C.accent, anchor: 'ctr', ins: [6, 2, 6, 2], paras: [{ runs: [{ t: g.head, sz: hs, b: true, color: C.white }], algn: 'ctr', lh: 100 }], name: `层 ${i + 1}` });
    const d = [g.desc, ...g.children].filter(Boolean).join('；');
    cv.shape({ x: box.x + lw + 8 * PT, y, w: box.w - lw - 8 * PT, h: rh, geom: 'roundRect', adj: 8000, fill: C.tint(10 + Math.round((i / Math.max(1, n - 1)) * 8)), anchor: 'ctr', ins: [12, 2, 12, 2], paras: [{ runs: [{ t: d, sz: dsz, color: C.tx }], lh: 108 }], name: `层 ${i + 1} 内容` });
  });
}

function drawAgenda(cv, box, gs) {
  const n = gs.length;
  if (n > 6) { drawBullets(cv, box, gs.map((g) => ({ text: g.text, level: 0 })), { max: 20 }); return; }
  const gap = Math.round(box.w * 0.018);
  const cw = (box.w - gap * (n - 1)) / n, ch = Math.min(box.h * 0.7, cw * 1.15);
  const y = box.y + (box.h - ch) * 0.3;
  const ts = Math.min(...gs.map((g) => fitSize([{ text: g.text }], cw - 20 * PT, ch * 0.45, 18, 11)));
  gs.forEach((g, i) => {
    const x = box.x + i * (cw + gap);
    card(cv, x, y, cw, ch, { name: `目录 ${i + 1}` });
    cv.shape({ x, y, w: cw, h: Math.round(4 * PT), fill: C.accent, name: `目录 ${i + 1} 色条` });
    cv.text(x + 10 * PT, y + ch * 0.12, cw - 20 * PT, ch * 0.32, [{ runs: [{ t: String(i + 1).padStart(2, '0'), sz: Math.min(36, cw / PT * 0.3), b: true, color: C.accentTx }], algn: 'ctr', lh: 100 }], { anchor: 'ctr', name: `目录 ${i + 1} 序号` });
    cv.text(x + 10 * PT, y + ch * 0.5, cw - 20 * PT, ch * 0.45, [{ runs: [{ t: g.text, sz: ts, b: true, color: C.tx }], algn: 'ctr', lh: 110 }], { name: `目录 ${i + 1} 名称` });
  });
}

function drawStatement(cv, box, s, gs) {
  const main = gs.length ? gs[0].text : s.subtitle;
  const rest = gs.length ? [...gs[0].children, ...gs.slice(1).map((g) => g.text)] : [];
  const h = rest.length ? box.h * 0.5 : box.h * 0.62;
  const y = box.y + (rest.length ? 0 : box.h * 0.08);
  const pad = 34 * PT;
  const ms = fitSize([{ text: main }], box.w - pad * 2, h - 30 * PT, 34, 16, 1.25);
  cv.shape({ x: box.x, y, w: box.w, h, fill: C.tint(9), name: '观点底' });
  cv.shape({ x: box.x, y, w: Math.round(7 * PT), h, fill: C.accent, name: '强调线' });
  // 句中的数字用主题色突出
  const runs = String(main).split(/((?:[+-]?\d[\d,.]*\s*(?:%|％|个百分点|万元|亿元|万人|万吨|分钟|小时|天|倍|万|亿|元)))/).filter(Boolean).map((t) => ({ t, sz: ms, b: true, color: /^[+-]?\d[\d,.]*\s*\D+$/.test(t) && t.length < 14 ? C.accentTx : C.tx }));
  cv.text(box.x + pad, y, box.w - pad * 2, h, [{ runs, lh: 120 }], { anchor: 'ctr', name: '观点' });
  if (rest.length) drawBullets(cv, { x: box.x + 7 * PT, y: y + h + box.h * 0.06, w: box.w - 14 * PT, h: box.h * 0.42 }, rest.map((t) => ({ text: t, level: 0 })), { max: 18, gap: 0.8 });
}

/** 对比的两栏：[{ head, list }]（没有第二栏时把要点对半分；各栏以短标题开头时取作栏标题） */
function splitColumns(s) {
  let a = s.bullets || [], b = s.bullets2 || [];
  if (!b.length) {
    const tops = a.map((x, i) => (x.level === 0 ? i : -1)).filter((i) => i >= 0);
    const cut = tops[Math.ceil(tops.length / 2)] ?? Math.ceil(a.length / 2);
    b = a.slice(cut); a = a.slice(0, cut);
  }
  const isHead = (l) => l.length > 0 && l[0].level === 0 && l[0].text.length <= 16 && l.slice(1).every((x) => x.level > 0);
  const strip = (l) => ({ head: l[0].text, list: l.slice(1).map((x) => ({ ...x, level: x.level - 1 })) });
  const heads = [a, b].map((l) => isHead(l));
  return [a, b].map((l) => (heads[0] && heads[1] && (a.length > 1 || b.length > 1) ? strip(l) : isHead(l) && l.length > 1 ? strip(l) : { head: '', list: l }));
}
function drawCompare(cv, box, s, gs) {
  const cols = splitColumns(s);
  const gap = Math.round(box.w * 0.03);
  const cw = (box.w - gap) / 2;
  // 两栏同一字号；卡片高度按内容收（至少占正文区 55%）
  const hh = cols.some((c) => c.head) ? 36 * PT : 0;
  const iw = cw - 28 * PT;
  const psOf = (l) => l.map((it, i) => ({ text: it.text, k: it.level ? 0.86 : 1, gap: i && !it.level ? 0.8 : 0.2, indent: 1.2 + (it.level || 0) * 1.2 }));
  const sz = Math.min(...cols.map((c) => fitSize(psOf(c.list), iw, box.h - hh - 28 * PT, 22, 11)));
  const need = Math.max(...cols.map((c) => psOf(c.list).reduce((h, p) => h + lineCount(p.text, sz * p.k, iw / PT - p.indent * sz * p.k) * sz * p.k * 1.25 + p.gap * sz, 0))) * PT + hh + 34 * PT;
  const ch = Math.min(box.h, Math.max(box.h * 0.68, need));
  cols.forEach((c, k) => {
    const x = box.x + k * (cw + gap);
    cv.shape({ x, y: box.y, w: cw, h: ch, fill: C.tint(k ? 14 : 7), name: `栏 ${k + 1}` });
    if (c.head) cv.shape({ x, y: box.y, w: cw, h: hh, fill: k ? C.accent : C.ref, anchor: 'ctr', ins: [14, 2, 10, 2], paras: [{ runs: [{ t: c.head, sz: 16, b: true, color: C.white }] }], name: `栏 ${k + 1} 标题` });
    const y = box.y + hh + 14 * PT;
    drawBullets(cv, { x: x + 14 * PT, y, w: iw, h: box.y + ch - y - 8 * PT }, c.list, { max: sz, gap: need < box.h * 0.5 ? 1.2 : 0.8 });
  });
}

function drawCase(cv, box, s, gs) {
  const cs = groups(s.cases || []);
  const hasLeft = gs.length > 0;
  const gap = Math.round(box.w * 0.025);
  const lw = hasLeft ? Math.round(box.w * 0.4) : 0;
  if (hasLeft) {
    const left = { x: box.x, y: box.y, w: lw, h: box.h };
    const ks = gs.map((g) => kpiOf(g.text));
    if (gs.length <= 4 && ks.filter(Boolean).length >= Math.ceil(gs.length * 0.6)) {
      const th = (left.h - gap * (gs.length - 1)) / gs.length;
      const vs = Math.min(...ks.filter(Boolean).map((k) => fitSize([{ text: k.value }], lw - 30 * PT, th * 0.5, 30, 14, 1.1)));
      gs.forEach((g, i) => {
        const y = left.y + i * (th + gap), k = ks[i];
        card(cv, left.x, y, lw, th, { name: `指标 ${i + 1}` });
        cv.shape({ x: left.x, y, w: Math.round(4 * PT), h: th, fill: C.accent, name: `指标 ${i + 1} 色条` });
        if (k) {
          cv.text(left.x + 14 * PT, y + 4 * PT, lw - 22 * PT, th * 0.56, [{ runs: valueRuns(k.value, vs, C.accentTx), lh: 100 }], { anchor: 'b', name: `指标 ${i + 1} 数字` });
          cv.text(left.x + 14 * PT, y + th * 0.6, lw - 22 * PT, th * 0.38, [{ runs: [{ t: [k.label, k.note].filter(Boolean).join('，'), sz: Math.min(13, vs * 0.5), color: C.muted }], lh: 105 }], { name: `指标 ${i + 1} 说明` });
        } else cv.text(left.x + 14 * PT, y, lw - 22 * PT, th, [{ runs: [{ t: g.text, sz: 13, color: C.tx }] }], { anchor: 'ctr' });
      });
    } else {
      card(cv, left.x, left.y, lw, left.h, { fill: C.tint(6), name: '要点底' });
      drawBullets(cv, { x: left.x + 12 * PT, y: left.y + 10 * PT, w: lw - 24 * PT, h: left.h - 20 * PT }, s.bullets, { max: 17 });
    }
  }
  const rx = box.x + (hasLeft ? lw + gap : 0), rw = box.x + box.w - rx;
  const name = cs.length ? cs[0].text : '案例';
  const blocks = cs.length ? (cs[0].children.length ? cs[0].children : cs.slice(1).map((g) => g.text)) : [];
  const bar = 32 * PT;
  cv.shape({ x: rx, y: box.y, w: rw, h: bar, fill: C.accent, anchor: 'ctr', ins: [12, 2, 12, 2], paras: [{ runs: [{ t: `案例 · ${name}`, sz: fitSize([{ text: `案例 · ${name}` }], rw - 24 * PT, bar, 15, 10), b: true, color: C.white }] }], name: '案例标题' });
  const by = box.y + bar + 8 * PT, bh = box.y + box.h - by;
  const n = Math.max(1, blocks.length);
  const g2 = 6 * PT;
  const h1 = (bh - g2 * (n - 1)) / n;
  const parsed = blocks.map((t) => { const m = SEP.exec(t); return m ? { k: m[1], v: m[2] } : { k: '', v: t }; });
  const vs = Math.min(15, ...parsed.map((p) => fitSize([{ text: p.v }], rw - 34 * PT, h1 - (p.k ? 22 * PT : 10 * PT), 15, 9.5)));
  parsed.forEach((p, i) => {
    const y = by + i * (h1 + g2);
    card(cv, rx, y, rw, h1, { fill: C.tint(8), name: `案例 ${i + 1}` });
    cv.shape({ x: rx, y, w: Math.round(3 * PT), h: h1, fill: C.accent, name: `案例 ${i + 1} 色条` });
    const paras = [...(p.k ? [{ runs: [{ t: p.k, sz: Math.min(13, vs), b: true, color: C.accentTx }], lh: 100 }] : []), { runs: [{ t: p.v, sz: vs, color: C.tx }], before: p.k ? 3 : 0, lh: 112 }];
    cv.text(rx + 14 * PT, y + 6 * PT, rw - 24 * PT, h1 - 12 * PT, paras, { anchor: 'ctr', name: `案例 ${i + 1} 文字` });
  });
}

function drawTable(cv, box, s) {
  let y = box.y;
  const intro = (s.bullets || []).filter((x) => x.level === 0).map((x) => x.text).join('；');
  if (intro) {
    const sz = fitSize([{ text: intro }], box.w, box.h * 0.16, 16, 11);
    const h = lineCount(intro, sz, box.w / PT) * sz * 1.3 * PT;
    cv.text(box.x, y, box.w, h, [{ runs: [{ t: intro, sz, color: C.muted }] }], { name: '表格说明' });
    y += h + 8 * PT;
  }
  cv.table(box.x, y, box.w, box.y + box.h - y, s.table);
}

/** 条形图没有自然顺序时从大到小排（“其他”放最后） */
function sortBars(ch) {
  if (ch.type !== 'bar' || ch.series.length !== 1 || ch.cats.some((c) => /^\s*[\d一二三四五六七八九十]+\s*[、.)）]/.test(c))) return ch;
  const other = (c) => /^(其他|其它|other)/i.test(c);
  const idx = ch.cats.map((_, i) => i).sort((a, b) => (other(ch.cats[a]) - other(ch.cats[b])) || ch.series[0].values[b] - ch.series[0].values[a]);
  ch.cats = idx.map((i) => ch.cats[i]); ch.series[0].values = idx.map((i) => ch.series[0].values[i]);
  return ch;
}
/** 图表页：左侧图表（或整幅）+ 右侧读数结论 */
function drawChart(cv, box, s, gs) {
  const ch = pc.chartOf(s.table);
  const notes = gs.slice(0, 4);
  // 一两条短结论：放在图表下方的结论条；多条 / 有子项：放右侧
  const strip = notes.length > 0 && notes.length <= 2 && notes.every((g) => !g.children.length && g.text.length <= 40) && ch.type !== 'line';
  const side = notes.length > 0 && !strip;
  const full = box;
  if (strip) { const hh = notes.length * 28 * PT + 10 * PT; box = { ...box, h: box.h - hh - 10 * PT }; }
  const gap = Math.round(box.w * 0.03);
  const w = side ? Math.round(box.w * 0.64) : box.w;
  const single = ch.series.length === 1;
  sortBars(ch);
  const refK = ch.series.length > 1 ? ch.series.findIndex((x) => pc.REF.test(x.name)) : -1;
  let pal = [C.accent, C.accentLight, C.ref, '<a:schemeClr val="accent2"/>'];
  if (refK >= 0) { const rest = [C.accent, C.accentLight, '<a:schemeClr val="accent2"/>']; let r = 0; pal = ch.series.map((_, k) => (k === refK ? C.ref : rest[r++])); }
  const v0 = ch.series[0].values;
  const hi = single && ch.type !== 'line' ? v0.indexOf(Math.max(...v0)) : -1;
  const label = `${single ? ch.series[0].name : ch.series.map((x) => x.name).join(' / ')}${ch.unit ? `（${ch.unit}）` : ''}`;
  const lh = 20 * PT;
  cv.text(box.x, box.y, w, lh, [{ runs: [{ t: label, sz: 12, color: C.muted }], lh: 100 }], { anchor: 'ctr', name: '图表标题' });
  const n = ch.cats.length * ch.series.length;
  cv.chart(box.x, box.y + lh, w, box.h - lh, ch, { colors: single && hi >= 0 ? [C.accentLight] : pal, hi, hiColor: C.accent, tx: C.tx, muted: C.muted, line: C.line, sz: n > 14 ? 10 : n > 8 ? 11.5 : 13 });
  if (strip) {
    const y = box.y + box.h + 10 * PT, hh = full.y + full.h - y;
    cv.shape({ x: box.x, y, w: box.w, h: hh, fill: C.tint(10), name: '结论底' });
    cv.shape({ x: box.x, y, w: Math.round(4 * PT), h: hh, fill: C.accent, name: '结论色条' });
    const nz = Math.min(...notes.map((g) => fitSize([{ text: g.text }], box.w - 36 * PT, 26 * PT, 17, 11)));
    cv.text(box.x + 16 * PT, y, box.w - 28 * PT, hh, notes.map((g) => ({ runs: [{ t: g.text, sz: nz, b: true, color: C.tx }], before: 0, lh: 125 })), { anchor: 'ctr', name: '结论' });
  }
  if (!side) return;
  const x = box.x + w + gap, rw = box.w - w - gap;
  const items = []; notes.forEach((g) => { items.push({ text: g.text, level: 0 }); g.children.forEach((c) => items.push({ text: c, level: 1 })); });
  card(cv, x, box.y, rw, box.h, { fill: C.tint(8), name: '结论底' });
  cv.shape({ x, y: box.y, w: rw, h: Math.round(3 * PT), fill: C.accent, name: '结论色条' });
  const ks = notes.map((g) => (g.children.length ? null : kpiOf(g.text)));
  const iw = rw - 24 * PT;
  const each = (box.h - 20 * PT) / notes.length;
  if (ks.every((k) => k && k.label)) { // 每条结论都有数字：数字放大
    const vs = Math.min(...ks.map((k) => fitSize([{ text: k.value }], iw, each * 0.42, 28, 14, 1.1)));
    const ls = Math.min(...ks.map((k) => fitSize([{ text: [k.label, k.note].filter(Boolean).join('，') }], iw, each * 0.46, 14, 9.5)));
    ks.forEach((k, i) => {
      const y = box.y + 12 * PT + i * each;
      cv.text(x + 12 * PT, y, iw, each * 0.42, [{ runs: valueRuns(k.value, vs, C.accentTx), lh: 100 }], { anchor: 'b', name: `结论 ${i + 1} 数字` });
      cv.text(x + 12 * PT, y + each * 0.45, iw, each * 0.5, [{ runs: [{ t: [k.label, k.note].filter(Boolean).join('，'), sz: ls, color: C.tx }], lh: 110 }], { name: `结论 ${i + 1}` });
    });
  } else drawBullets(cv, { x: x + 12 * PT, y: box.y + 14 * PT, w: iw, h: box.h - 24 * PT }, items, { max: 16, gap: 0.9 });
}

// ---------- 封面 / 章节 / 结束 ----------
/** 标题字号：放得下，并避免最后一行只剩一两个字（稍小一点能少一行就缩小） */
function titleSize(t, max, min, wPt, hPt, lines) {
  let sz = max;
  while (sz > min && (lineCount(t, sz, wPt) > lines || lineCount(t, sz, wPt) * sz * 1.18 > hPt)) sz -= 1;
  const n = lineCount(t, sz, wPt);
  if (n > 1 && textW(t, sz) - (n - 1) * wPt < wPt * 0.35) for (let k = sz; k >= Math.max(min, sz * 0.74); k -= 1) if (lineCount(t, k, wPt) < n) return k;
  return sz;
}
/** 版式自带整幅图片：用模板自己的标题 / 副标题位置与颜色，不画自己的色块 */
function drawArt(cv, s, phs, deco) {
  const u = (v) => v / K;
  const titlePh = phs.find((p) => p.type === 'ctrTitle' || p.type === 'title');
  const subPh = phs.find((p) => p.type === 'subTitle') || phs.find((p) => p.type === 'body');
  const t = String(s.title || '');
  const b = deco.title || { x: cv.W * K * 0.08, y: cv.H * K * 0.34, cx: cv.W * K * 0.6, cy: cv.H * K * 0.22 };
  const w = u(b.cx), h = u(b.cy);
  const sz = titleSize(t, 36, 16, w / PT, h / PT, 3);
  const color = deco.titleColor || null;
  const algn = deco.titleAlgn || 'l';
  if (titlePh) cv.placeholder(titlePh, u(b.x), u(b.y), w, h, [{ runs: [{ t, sz, b: true, color: null }], algn }], { anchor: deco.titleAnchor || 'b' });
  else cv.text(u(b.x), u(b.y), w, h, [{ runs: [{ t, sz, b: true, color: color || C.white }], algn }], { anchor: 'b', name: '标题' });
  const sub = s.subtitle || (s.bullets || []).map((x) => x.text).join('；');
  if (!sub) return;
  const sb = deco.sub || { x: b.x, y: b.y + b.cy + cv.H * K * 0.03, cx: b.cx, cy: cv.H * K * 0.14 };
  const sp = [{ runs: [{ t: sub, sz: fitSize([{ text: sub }], u(sb.cx), u(sb.cy), 18, 11), color: deco.subColor ? null : color }], algn }];
  if (subPh && subPh.type === 'subTitle') cv.placeholder(subPh, u(sb.x), u(sb.y), u(sb.cx), u(sb.cy), sp, { anchor: 't' });
  else cv.text(u(sb.x), u(sb.y), u(sb.cx), u(sb.cy), sp.map((p) => ({ ...p, runs: p.runs.map((r) => ({ ...r, color: r.color || C.white })) })), { name: '副标题' });
}
function drawCover(cv, f, s, phs, kind) {
  const titlePh = phs.find((p) => p.type === 'ctrTitle' || p.type === 'title');
  const subPh = phs.find((p) => p.type === 'subTitle') || null;
  const W = f.W, H = f.H;
  const end = kind === 'end';
  // 封面：右侧主题色块 + 斜切装饰；结束页：整页主题色
  const px = end ? 0 : Math.round(W * 0.68);
  cv.shape({ x: px, y: 0, w: W - px, h: H, fill: C.accent, name: '色块' });
  if (!end) cv.shape({ x: Math.round(W * 0.655), y: 0, w: Math.round(W * 0.012), h: H, fill: C.accentLight, name: '色带' });
  const wash = (a) => `<a:srgbClr val="FFFFFF"><a:alpha val="${a * 1000}"/></a:srgbClr>`;
  cv.shape({ x: W * 0.74, y: H * 0.5, w: W * 0.26, h: H * 0.5, geom: 'rtTriangle', flipH: true, fill: wash(10), name: '装饰 1' });
  cv.shape({ x: W * 0.84, y: H * 0.2, w: W * 0.16, h: H * 0.8, geom: 'rtTriangle', flipH: true, fill: wash(8), name: '装饰 2' });
  const x = Math.round(W * 0.08), w = Math.round(W * (end ? 0.62 : 0.53));
  const TT = end ? C.white : C.title;
  const t = String(s.title || '');
  const big = kind === 'end' ? 40 : 36;
  const sz = titleSize(t, big, 20, w / PT, H * 0.36 / PT, 2);
  const tl = lineCount(t, sz, w / PT);
  const th = tl * sz * 1.18 * PT;
  const ty = Math.round(H * (kind === 'end' ? 0.36 : 0.32));
  const paras = [{ runs: [{ t, sz, b: true, color: TT }], algn: 'l', lh: 100 }];
  if (titlePh) cv.placeholder(titlePh, x, ty, w, th, paras, { anchor: 'b' });
  else cv.text(x, ty, w, th, [{ runs: [{ t, sz, b: true, color: end ? C.white : C.tx }], lh: 100 }], { anchor: 'b', name: '标题' });
  cv.shape({ x, y: ty + th + 14 * PT, w: Math.round(W * 0.07), h: Math.round(4 * PT), fill: end ? C.white : C.accent, name: '标题线' });
  const sub = s.subtitle || (kind !== 'title' ? (s.bullets || []).map((b) => b.text).join('；') : '');
  if (sub) {
    const ss = fitSize([{ text: sub }], w, H * 0.16, 18, 11);
    const sp = [{ runs: [{ t: sub, sz: ss, color: end ? C.white : C.muted }], algn: 'l', lh: 110 }];
    const sy = ty + th + 30 * PT;
    if (subPh) cv.placeholder(subPh, x, sy, w, H * 0.18, sp, { anchor: 't' });
    else cv.text(x, sy, w, H * 0.18, sp, { name: '副标题' });
  }
}
function drawSection(cv, f, s, phs, no) {
  const titlePh = phs.find((p) => p.type === 'title' || p.type === 'ctrTitle');
  const W = f.W, H = f.H;
  cv.shape({ x: 0, y: 0, w: Math.round(W * 0.34), h: H, fill: C.accent, name: '章节色块' });
  cv.text(Math.round(W * 0.05), Math.round(H * 0.3), Math.round(W * 0.26), Math.round(H * 0.4), [{ runs: [{ t: String(no).padStart(2, '0'), sz: 72, b: true, color: C.white }], algn: 'l', lh: 100 }], { anchor: 'ctr', name: '章节序号' });
  const x = Math.round(W * 0.4), w = Math.round(W * 0.54);
  const t = String(s.title || '');
  let sz = 32; while (sz > 20 && lineCount(t, sz, w / PT) > 2) sz -= 1;
  const paras = [{ runs: [{ t, sz, b: true, color: C.title }], algn: 'l', lh: 100 }];
  if (titlePh) cv.placeholder(titlePh, x, H * 0.3, w, H * 0.25, paras, { anchor: 'b' });
  else cv.text(x, H * 0.3, w, H * 0.25, [{ runs: [{ t, sz, b: true, color: C.tx }] }], { anchor: 'b', name: '标题' });
  const sub = s.subtitle || (s.bullets || []).map((b) => b.text).join('；');
  if (sub) cv.text(x, H * 0.58, w, H * 0.2, [{ runs: [{ t: sub, sz: fitSize([{ text: sub }], w, H * 0.2, 18, 11), color: C.muted }], lh: 115 }], { name: '章节说明' });
}

const HELP = { colors: () => C, font: () => FT, Z, paraXml, lineCount, fits: fitsAt, fitSize, textW, groups, kpiOf, phaseOf, isArrowChain, stepsOf, SEP, splitColumns, sortBars };
/**
 * 画一页：返回 { parts: [xml], visual, warn: [] }。
 * phs = 所用版式的占位符（取标题 / 副标题占位符，保留模板字体）；ctx = { sectionNo }。
 */
function renderSlide(size, phs, s, ctx = {}) {
  C = ctx.style ? { ...BASE_C, ...ps.palette(ctx.style) } : paletteFor(ctx.tone);
  FT = ctx.style ? ps.fontXml(ctx.style, ctx.zh !== false) : '';
  K = Math.min(size.cx / (720 * PT), size.cy / (405 * PT)) || 1;
  try { return renderInner(size, phs, s, ctx); } finally { C = BASE_C; K = 1; FT = ''; }
}
function renderInner(size, phs, s, ctx) {
  const lang = /[一-鿿]/.test(`${s.title || ''}${(s.bullets || []).map((x) => x.text).join('')}`) ? 'zh-CN' : 'en-US';
  const cv = new Canvas(size, lang);
  const deco = ctx.deco || null;
  const warn = [];
  const visual = autoVisual(s);
  const want = normVisual(s.visual);
  if (want && want !== 'auto' && want !== visual) warn.push(`呈现“${VISUAL_NAMES[want] || want}”不适合这一页的内容，改用“${VISUAL_NAMES[visual] || visual}”`);
  const out = () => ({ parts: cv.parts, charts: cv.charts, visual, warn });
  if (ctx.style) { const r = ps.drawStyled(HELP, cv, s, phs, visual, ctx, warn); return { ...out(), over: r.over }; }
  if (deco && deco.art && ['cover', 'end', 'section'].includes(visual)) { drawArt(cv, s, phs, deco); return out(); }
  const f = frame(cv, ['cover', 'end', 'section'].includes(visual) ? null : deco);
  if (visual === 'cover' || visual === 'end') { drawCover(cv, f, s, phs, visual === 'cover' ? 'title' : 'end'); return out(); }
  if (visual === 'section') { drawSection(cv, f, s, phs, ctx.sectionNo || 1); return out(); }
  const titlePh = phs.find((p) => p.type === 'title' || p.type === 'ctrTitle');
  drawTitle(cv, f, s, titlePh);
  const box = body(f);
  const gs = groups(s.bullets);
  switch (visual) {
    case 'cards': drawCards(cv, box, gs); break;
    case 'kpi': drawKpi(cv, box, gs); break;
    case 'flow': drawFlow(cv, box, gs); break;
    case 'timeline': drawTimeline(cv, box, gs); break;
    case 'layers': drawLayers(cv, box, gs); break;
    case 'agenda': drawAgenda(cv, box, gs); break;
    case 'statement': drawStatement(cv, box, s, gs); break;
    case 'compare': drawCompare(cv, box, s, gs); break;
    case 'case': drawCase(cv, box, s, gs); break;
    case 'chart': drawChart(cv, box, s, gs); break;
    case 'table': drawTable(cv, box, s); break;
    default: {
      const items = [...(s.bullets || [])];
      if (s.subtitle) items.unshift({ text: s.subtitle, level: 0 });
      const g2 = groups(items);
      if (g2.length >= 2 && g2.length <= 6 && g2.every((g) => !g.children.length && g.text.length <= 110)) { drawPoints(cv, box, g2); break; }
      drawBullets(cv, box, items, { gap: 0.9 });
      const ps = items.map((it) => ({ text: it.text, k: it.level ? 0.86 : 1, gap: 0.55, indent: 1.2 }));
      if (!fitsAt(ps, box.w, box.h, 11)) warn.push('文字太多，最小字号也放不下，建议拆成两页或精简');
    }
  }
  drawFooter(cv, f, s, ctx);
  return out();
}

module.exports = { renderSlide, autoVisual, normVisual, visualText, VISUALS, VISUAL_NAMES, groups, kpiOf, phaseOf, fitSize, lineCount, textW, frame };
