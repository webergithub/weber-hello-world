'use strict';
// v3.33 视觉风格技能（metadata.kind: style）：决定生成的 PPT “长什么样”。内置并默认使用 hwppt（HW PPT 三色商务风格）。
//   · 技能的 metadata = 可调参数（颜色 / 字体 / 字号 / 摘要框 / 页码），由 styleOf 校验后交给下面的 drawStyled 画版面；
//   · 技能的正文 = 给大模型的写法要求（标题、摘要、每类内容怎么写），逐页撰写时放进 <skill_content>。
//   用户在“🧩 技能”中修改后立即对之后的撰写与生成生效；不选风格时（template）沿用上传模板自己的设计（pptvisual）。
// 坐标按 hwppt 的 10 × 5.625 英寸页面写，正好等于 pptvisual 的 720 × 405 磅设计页，写出时按页面实际大小缩放。
// 字号只有三种：标题 24、正文 14（整份任一页放不下时整份改为 12）。
const pc = require('./pptchart');

const IN = 914400, PT = 12700;
const DEFAULTS = { primary: '9B1C1C', text: '111111', fill: 'EBEBEB', line: 'BBBBBB', dash: '888888', background: 'FFFFFF', onPrimary: 'FFFFFF', fontZh: '微软雅黑', fontEn: 'Arial', titleSize: 24, bodySize: 14, smallSize: 12, summary: true, pageNo: true };
const COLOR_KEYS = ['primary', 'text', 'fill', 'line', 'dash', 'background', 'onPrimary'];

const HWPPT = `---
name: hwppt
description: HW PPT 视觉风格：深红、黑、浅灰三色，微软雅黑 / Arial，24 / 14 / 12 磅三种字号；每页“标题 → 红线 → 摘要框 → 内容”，来源写进备注。
whenToUse: 方案汇报、战略简报、竞争分析、技术介绍等商务 PPT
disable-model-invocation: true
metadata:
  title: HW PPT 三色商务
  kind: style
  primary: "9B1C1C"
  text: "111111"
  fill: "EBEBEB"
  line: "BBBBBB"
  dash: "888888"
  background: "FFFFFF"
  onPrimary: "FFFFFF"
  fontZh: 微软雅黑
  fontEn: Arial
  titleSize: "24"
  bodySize: "14"
  smallSize: "12"
  summary: "on"
  pageNo: "on"
---
# HW PPT 三色商务风格

生成程序按上面的参数画版面（颜色、字体、字号、页面骨架、各类组件），撰写时按下面的要求写内容。

## 1. 每页的结构
- 每个正文页固定为：标题 → 红线 → 摘要框 → 内容。
- 标题（title）：写结论，一行写完，≤ 25 个字。
- 摘要（subtitle，必写）：一句话概括这一页的关键信息，一行写完，≤ 40 个字；不要重复标题，补充依据、范围或影响。
- 对比页的摘要写对比的结果（谁更好、差多少），不写“下面对比两种方案”这类引入语。

## 2. 字数
- 字号固定（标题 24、正文 14，放不下时整份改为 12），字多不会自动缩小，所以要写短。
- 要点 3~6 条，每条 ≤ 40 字；表格 ≤ 7 行，每格 ≤ 20 字；一页放不下就拆成两页。

## 3. 按内容选版面（visual）
- 排名、占比、可比较的数字 → chart（横向条形图，最大项用深红，其余浅灰），不要写成表格；摘要写读数结论。
- 四象限 / SWOT / 四个并列主题 → cards，写 4 条“短标题：说明”，画成 2 × 2 的方框。
- 现状 / 过渡 / 目标三段 → cards，写 3 条；现状类标题为黑色，未来类标题为深红。
- 两个对象、两种方案、前后对比 → compare，左右两栏各以短标题开头，中间有分隔线。
- 分层架构、系统栈、组织层级 → layers，“××层：包含的内容”，左侧深红标签、右侧白底说明，层间有箭头。
- 流程、链路 → flow，“环节：步骤 → 步骤 → 步骤”。
- 里程碑、路线图 → timeline，“时间：目标与交付物”，画成横向时间轴，上下交错。
- 2~4 个关键数字 → kpi，浅灰卡片、深红数字。
- 多维度的文字对比、参数 → table，深红表头、白色单元格。
- 其余的并列说明 → bullets，写成“短标题：说明”，画成左侧加粗标签的横向表格。

## 4. 来源
- 来源只写进 sources（含完整网址），程序放进备注，不要写在页面正文里。
- 没有依据的数字不写；资料不足写“待补充：…”。

## 5. 颜色与强调
- 只有深红、黑、浅灰三种颜色；深红只用于标题、关键数字、表头、分层标签和封面左侧色块。
- 不要用颜色词、表情符号或特殊符号来强调；需要强调的内容放进标题、摘要或关键数字。

## 6. 生成后检查
- 每页都有摘要框；没有文字超出方框；没有灰色文字；表格单元格都是白底；来源都在备注里。
`;
const BUILTIN_STYLE_SKILLS = [{ category: '视觉风格', text: HWPPT }];
const DEFAULT_STYLE = 'hwppt';

const hex = (v, d) => { const s = String(v == null ? '' : v).trim().replace(/^#/, ''); return /^[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : d; };
const num = (v, d, lo, hi) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const bool = (v, d) => { const s = String(v == null ? '' : v).trim().toLowerCase(); return s === '' ? d : !['off', 'false', 'no', '0', '否'].includes(s); };
/** 风格技能 → 画版面用的参数（写错的值用默认值，warnings 说明） */
function styleOf(skill) {
  const m = (skill && skill.metadata) || {};
  const warnings = [];
  const o = { name: (skill && skill.name) || DEFAULT_STYLE, title: m.title || (skill && skill.name) || '', warnings };
  for (const k of COLOR_KEYS) { o[k] = hex(m[k], DEFAULTS[k]); if (m[k] && !hex(m[k], '')) warnings.push(`${k} 的值“${m[k]}”不是 6 位十六进制颜色，已用 ${DEFAULTS[k]}`); }
  for (const k of ['fontZh', 'fontEn']) o[k] = String(m[k] || DEFAULTS[k]).replace(/[<>"&]/g, '').trim().slice(0, 60) || DEFAULTS[k];
  o.titleSize = num(m.titleSize, DEFAULTS.titleSize, 16, 36);
  o.bodySize = num(m.bodySize, DEFAULTS.bodySize, 9, 24);
  o.smallSize = Math.min(o.bodySize, num(m.smallSize, DEFAULTS.smallSize, 8, 24));
  o.summary = bool(m.summary, DEFAULTS.summary);
  o.pageNo = bool(m.pageNo, DEFAULTS.pageNo);
  return o;
}
const srgb = (v) => `<a:srgbClr val="${v}"/>`;
/** pptvisual 的调色板（全部为明确的颜色，不随模板主题变） */
const palette = (st) => ({ accent: srgb(st.primary), accentTx: srgb(st.primary), title: srgb(st.primary), tx: srgb(st.text), muted: srgb(st.text), line: srgb(st.line), ref: srgb(st.line), white: srgb(st.onPrimary), bg: srgb(st.background), fill: srgb(st.fill), dash: srgb(st.dash) });
const fontXml = (st, zh) => { const f = zh ? st.fontZh : st.fontEn; return `<a:latin typeface="${f}"/><a:ea typeface="${zh ? f : st.fontZh}"/><a:cs typeface="${f}"/>`; };

const FUTURE = /目标|未来|远期|战略|过渡|规划|愿景|下一步|演进|长期|中期|to-?be|future|target/i;
const LH = 1.25, GAP = 0.13 * IN;

/**
 * 画一页（H = pptvisual 的工具函数，cv = 画布）；ctx = { style, body（正文字号）, no, sectionNo, outline: [章节 / 页标题] }。
 * 返回 { over: 正文放不下, min: 实际用到的最小字号 }
 */
function drawStyled(H, cv, s, phs, visual, ctx, warn) {
  const st = ctx.style, B = ctx.body || st.bodySize, C = H.colors(), T = st.titleSize, SM = Math.min(B, st.smallSize);
  const X0 = 0.5 * IN, CW = 9 * IN, X1 = X0 + CW, CB = 5.042 * IN;
  let CY = 1.02 * IN, over = false, min = B;
  const lc = H.lineCount;
  const run = (t, o = {}) => ({ t, sz: o.sz || B, b: !!o.b, color: o.color || C.tx });
  const para = (t, o = {}) => ({ runs: Array.isArray(t) ? t : [run(t, o)], algn: o.algn || 'l', lh: o.lh || 125, before: o.before || 0, bullet: o.bullet || null, buColor: C.tx });
  const rect = (x, y, w, h, o = {}) => cv.shape({ x, y, w, h, fill: o.fill || null, line: o.line || null, lineW: o.lineW || 0.8, dash: o.dash, geom: o.geom, name: o.name || '方框' });
  /** 放得下用正文字号，放不下记 over 并缩到放得下（整份会先改用小字号重排，仍放不下才真的缩小） */
  const fit = (paras, w, h, base = B) => {
    if (H.fits(paras, w, h, base, LH)) return base;
    over = true;
    const z = H.fitSize(paras, w, h, base, 8, LH);
    min = Math.min(min, z);
    return z;
  };
  const textH = (paras, w, sz) => paras.reduce((h, p) => h + lc(p.text, sz * (p.k || 1), w / PT - (p.indent || 0) * sz) * sz * (p.k || 1) * LH + (p.gap || 0) * sz, 0) * PT;
  const lines = (l) => l.map((t) => ({ text: t, indent: l.length > 1 ? 1.1 : 0, gap: 0.15 }));
  const linesXml = (l, sz, o = {}) => l.map((t, i) => para(t, { sz, before: i ? sz * 0.15 : 0, bullet: l.length > 1 && !o.plain ? '·' : null, algn: o.algn }));

  /** 白底 / 表头主色的网格表（真正的表格）：rows = [[单元格]]，单元格可含 \n；返回占用高度 */
  const grid = (x, y, w, maxH, header, rows, o = {}) => {
    const cols = Math.max((header || []).length, ...rows.map((r) => r.length));
    const pad = 16 * PT, all = header ? [header, ...rows] : rows;
    const cellLines = (t, sz, cw) => String(t ?? '').split('\n').reduce((n, l) => n + lc(l, sz, (cw - pad) / PT - (String(t).includes('\n') ? sz * 1.1 : 0)), 0);
    const widths = (sz) => {
      if (o.cols) return o.cols;
      const nat = Array.from({ length: cols }, (_, k) => Math.max(3 * sz, ...all.map((r) => H.textW(String(r[k] ?? ''), sz) * 1.12)) * PT + pad);
      const sum = nat.reduce((a, b) => a + b, 0);
      if (sum <= w) return nat.map((v) => v + (w - sum) * (0.6 / cols + 0.4 * v / sum));
      const order = nat.map((v, k) => [v, k]).sort((a, b) => a[0] - b[0]);
      const out = []; let left = w, n = cols;
      for (const [v, k] of order) { const g = Math.min(v, left / n); out[k] = g; left -= g; n--; }
      return out;
    };
    const heights = (sz) => { const ws = widths(sz); return all.map((r, i) => Math.max(...ws.map((cw, k) => cellLines(r[k], header && i === 0 ? st.bodySize : sz, cw))) * (header && i === 0 ? st.bodySize : sz) * 1.2 * PT + 9 * PT); };
    let sz = B, hs = heights(sz);
    const total = () => hs.reduce((a, b) => a + b, 0);
    if (total() > maxH) { over = true; while (sz > 8 && total() > maxH) { sz -= 0.5; hs = heights(sz); } min = Math.min(min, sz); }
    const ws = widths(sz).map(Math.floor);
    // 行高放松到 0.42 英寸以上；还有余量时均匀加高，但不拉得过空
    const want = hs.map((h) => Math.max(h, 0.42 * IN));
    const tw = want.reduce((a, b) => a + b, 0);
    if (tw <= maxH) hs = want.map((h) => h * Math.min(o.stretch || 1.8, maxH / tw)); else { const f = maxH / total(); if (f > 1) hs = hs.map((h) => h * f); }
    const bd = ['lnL', 'lnR', 'lnT', 'lnB'].map((t) => `<a:${t} w="${H.Z(0.5 * PT)}"><a:solidFill>${C.line}</a:solidFill></a:${t}>`).join('');
    const cell = (t, i, k) => {
      const head = header && i === 0, lab = !head && k === 0 && o.label;
      const ls = String(t ?? '').split('\n');
      const ps = ls.map((l) => H.paraXml(para([run(l, { sz: head ? st.bodySize : sz, b: head || lab || (o.boldCol === k && !head), color: head ? C.white : C.tx })], { algn: head || lab ? 'ctr' : 'l', lh: 110, bullet: ls.length > 1 && !head ? '·' : null }), cv.lang)).join('');
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${ps}</a:txBody><a:tcPr marL="${H.Z(8 * PT)}" marR="${H.Z(8 * PT)}" marT="${H.Z(3 * PT)}" marB="${H.Z(3 * PT)}" anchor="ctr">${bd}<a:solidFill>${head ? C.accent : C.bg}</a:solidFill></a:tcPr></a:tc>`;
    };
    cv.frame(x, y, ws.reduce((a, b) => a + b, 0), hs.reduce((a, b) => a + b, 0), `<a:tbl><a:tblPr firstRow="${header ? 1 : 0}"/><a:tblGrid>${ws.map((v) => `<a:gridCol w="${H.Z(v)}"/>`).join('')}</a:tblGrid>${all.map((r, i) => `<a:tr h="${H.Z(hs[i])}">${Array.from({ length: cols }, (_, k) => cell(r[k], i, k)).join('')}</a:tr>`).join('')}</a:tbl>`);
    return hs.reduce((a, b) => a + b, 0);
  };
  /** 白底灰框的说明框 */
  const info = (x, y, w, h, l, o = {}) => {
    const iw = w - 24 * PT, sz = fit(lines(l), iw, h - 14 * PT, o.base || B);
    rect(x, y, w, h, { fill: o.fill || C.bg, line: C.line, name: o.name || '说明框' });
    cv.text(x + 12 * PT, y + 7 * PT, iw, h - 14 * PT, linesXml(l, sz, o), { anchor: o.anchor || 't', name: o.name || '说明' });
  };
  const kpiCard = (x, y, w, h, value, label) => {
    rect(x, y, w, h, { fill: C.fill, line: C.line, name: '指标卡' });
    const vz = Math.min(T, H.fitSize([{ text: value }], w - 12 * PT, h * 0.48, T, 12, 1.1));
    cv.text(x + 6 * PT, y + h * 0.06, w - 12 * PT, h * 0.48, [para(value, { sz: vz, b: true, color: C.accentTx, algn: 'ctr', lh: 100 })], { anchor: 'b', name: '指标数字' });
    if (label) cv.text(x + 8 * PT, y + h * 0.58, w - 16 * PT, h * 0.38, [para(label, { sz: fit([{ text: label }], w - 16 * PT, h * 0.38), algn: 'ctr', lh: 110 })], { name: '指标名称' });
  };
  const arrow = (x, y, w, h, geom) => rect(x, y, w, h, { fill: C.line, geom, name: '箭头' });
  const titleText = (x, y, w, h, t, color, anchor, algn = 'l') => {
    const ph = phs.find((p) => p.type === 'title' || p.type === 'ctrTitle');
    let sz = T;
    if (anchor === 'ctr') { // 正文页标题：先保证一行，太长才用两行小一点的字（粗体按宽 6% 估算）
      while (sz > 18 && lc(t, sz * 1.06, w / PT) > 1) sz -= 1;
      if (lc(t, sz * 1.06, w / PT) > 1) while (sz > 12 && lc(t, sz * 1.06, w / PT) * sz * 1.15 * PT > h) sz -= 1;
    } else while (sz > 14 && lc(t, sz, w / PT) * sz * 1.15 * PT > h) sz -= 1;
    const paras = [{ runs: [{ t, sz, b: true, color }], algn, lh: 100 }];
    if (ph) cv.placeholder(ph, x, y, w, h, paras, { anchor }); else cv.text(x, y, w, h, paras, { anchor, name: '标题' });
    return sz;
  };
  const subText = (x, y, w, h, t, color, algn = 'l') => {
    const ph = phs.find((p) => p.type === 'subTitle');
    const paras = [{ runs: [{ t, sz: fit([{ text: t }], w, h), color }], algn, lh: 120 }];
    if (ph) cv.placeholder(ph, x, y, w, h, paras, { anchor: 't' }); else cv.text(x, y, w, h, paras, { name: '副标题' });
  };
  const done = () => { if (over && B <= st.smallSize && min < B) warn.push(`文字太多，${B} 磅放不下，这一页缩到了 ${min} 磅，建议精简或拆成两页`); return { over, min }; };

  // ---------- 封面 / 章节 / 结束 ----------
  const outline = ((visual === 'section' ? ctx.secList : ctx.outline) || []).filter((x) => x && x.t);
  if (visual === 'cover' || visual === 'section' || visual === 'end') {
    const cover = visual === 'cover', pw = 3.8 * IN;
    const own = (s.bullets || []).filter((b) => b.level === 0).map((b) => b.text);
    if (visual === 'end' && !own.length) { // 只有致谢 / 一句话：居中，不留半页空白
      const t = String(s.title || ''), th = Math.max(0.5 * IN, lc(t, T, 8 * IN / PT) * T * 1.2 * PT), y = 2.1 * IN;
      rect(0, 0, 10 * IN, 5.625 * IN, { fill: C.fill, name: '底色' });
      rect(0, 0, 0.12 * IN, 5.625 * IN, { fill: C.accent, name: '色条' });
      titleText(IN, y, 8 * IN, th, t, C.accentTx, 't', 'ctr');
      rect(4.7 * IN, y + th + 0.12 * IN, 0.6 * IN, 0.04 * IN, { fill: C.accent, name: '标题线' });
      if (s.subtitle) subText(IN, y + th + 0.32 * IN, 8 * IN, 1.2 * IN, s.subtitle, C.tx, 'ctr');
      return done();
    }
    rect(0, 0, pw, 5.625 * IN, { fill: cover ? C.accent : C.fill, name: cover ? '封面色块' : '左侧色块' });
    const ink = cover ? C.white : C.accentTx;
    const t = String(s.title || ''), tw = 3.2 * IN;
    let y = 0.9 * IN;
    if (visual === 'section') { cv.text(0.3 * IN, y, tw, 0.45 * IN, [para(String(ctx.sectionNo || 1).padStart(2, '0'), { sz: T, b: true, color: C.accentTx, lh: 100 })], { name: '章节序号' }); y += 0.55 * IN; }
    const th = Math.min(2.2 * IN, Math.max(0.5 * IN, lc(t, T, tw / PT) * T * 1.18 * PT));
    titleText(0.3 * IN, y, tw, th, t, ink, 't');
    y += th + 0.16 * IN;
    rect(0.3 * IN, y, 0.6 * IN, 0.04 * IN, { fill: ink, name: '标题线' });
    const sub = s.subtitle || '';
    if (sub) subText(0.3 * IN, y + 0.18 * IN, tw, Math.max(0.4 * IN, 4.9 * IN - y), sub, cover ? C.white : C.tx);
    // 右侧：本页要点 → 没有时列出章节 / 页标题（章节页标出当前章）
    const x = 4.3 * IN, w = X1 - x;
    if (own.length && visual !== 'section') { const h = Math.min(3.9 * IN, Math.max(1.3 * IN, textH(lines(own), w - 24 * PT, B) + 30 * PT)); info(x, 0.9 * IN, w, h, own, { fill: cover ? C.fill : C.bg, name: '要点' }); return done(); }
    const list = outline.slice(0, 7);
    if (visual !== 'end' && list.length >= 2) {
      cv.text(x, 0.9 * IN, w, 0.36 * IN, [para(cv.lang === 'zh-CN' ? '主要内容' : 'Contents', { b: true, color: C.accentTx, lh: 100 })], { anchor: 'ctr', name: '主要内容' });
      rect(x, 1.3 * IN, w, 0.02 * IN, { fill: C.line, name: '分隔线' });
      const rh = Math.min(0.55 * IN, 3.4 * IN / list.length);
      const sz = Math.min(...list.map((l) => H.fitSize([{ text: l.t }], w - 0.6 * IN, rh - 2 * PT, B, 10, 1.1)));
      list.forEach((l, i) => {
        const on = visual === 'section' && l.t === s.title, yy = 1.42 * IN + i * rh;
        cv.text(x, yy, 0.5 * IN, rh, [para(String(i + 1).padStart(2, '0'), { sz, b: true, color: C.accentTx, lh: 100 })], { anchor: 'ctr', name: `序号 ${i + 1}` });
        cv.text(x + 0.55 * IN, yy, w - 0.55 * IN, rh, [para(l.t, { sz, b: on, color: on ? C.accentTx : C.tx, lh: 110 })], { anchor: 'ctr', name: `内容 ${i + 1}` });
      });
    } else if (own.length) info(x, 0.9 * IN, w, 2.4 * IN, own, { name: '要点' });
    return done();
  }

  // ---------- 正文页：标题 → 主色线 → 摘要框 ----------
  const tz = titleText(X0, 0.18 * IN, CW, 0.64 * IN, String(s.title || ''), C.accentTx, 'ctr');
  if (tz < T) warn.push(`标题较长，${T} 磅一页放不下，已缩小到 ${tz} 磅（建议 ≤ 25 字）`);
  rect(X0, 0.84 * IN, CW, 0.04 * IN, { fill: C.accent, name: '标题线' });
  let bullets = s.bullets || [];
  let summary = st.summary ? String(s.subtitle || '').trim() : '';
  if (!st.summary && s.subtitle && visual !== 'statement') bullets = [{ text: s.subtitle, level: 0 }, ...bullets];
  if (visual === 'statement' && !bullets.length) summary = '';
  // 图表 / 表格页没写摘要时，第一条读数结论就是摘要
  if (st.summary && !summary && ['chart', 'table'].includes(visual) && bullets.length && bullets[0].level === 0 && !(bullets[1] && bullets[1].level > 0) && bullets[0].text.length <= 50) { summary = bullets[0].text; bullets = bullets.slice(1); }
  if (summary) {
    const h = 0.48 * IN, iw = CW - 20 * PT;
    rect(X0, 0.92 * IN, CW, h, { fill: C.fill, line: C.dash, lineW: 0.75, dash: true, name: '摘要框' });
    let sz = B; if (lc(summary, sz, iw / PT) > 1) sz = SM;
    if (lc(summary, sz, iw / PT) * sz * 1.15 * PT > h) sz = H.fitSize([{ text: summary }], iw, h, SM, 8, 1.15);
    cv.text(X0 + 10 * PT, 0.92 * IN, iw, h, [para(summary, { sz, lh: 100 })], { anchor: 'ctr', name: '摘要' });
    CY = 1.52 * IN;
  }
  const AH = CB - CY;
  const gs = H.groups(bullets);
  const descOf = (g) => [g.split ? g.desc : '', ...g.children].filter(Boolean);
  /** “标签 | 说明”横向表；标签都不短时改为“序号 | 整句” */
  const labelTable = (list, y, h, o = {}) => {
    const lab = list.every((g) => (g.split || g.children.length) && g.head.length <= 14);
    const rows = lab ? list.map((g) => [g.head, descOf(g).join('\n')]) : list.map((g, i) => [String(i + 1), g.children.length ? [g.text, ...g.children].join('\n') : g.text]);
    const w0 = lab ? Math.min(2.4 * IN, Math.max(1.2 * IN, Math.max(...rows.map((r) => H.textW(r[0], B))) * 1.1 * PT + 20 * PT)) : 0.5 * IN;
    return grid(X0, y, CW, h, null, rows, { cols: [w0, CW - w0], label: true, stretch: o.stretch || 2.1 });
  };

  switch (visual) {
    case 'cards': {
      const n = gs.length, cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4, rows = Math.ceil(n / cols);
      const w = (CW - GAP * (cols - 1)) / cols, iw = w - 24 * PT;
      const phase = n <= 3 && gs.some((g) => FUTURE.test(g.head)) && gs.some((g) => !FUTURE.test(g.head));
      const hh = Math.max(...gs.map((g) => lc(g.head, B, iw / PT))) * B * 1.15 * PT + 12 * PT;
      const full = (AH - GAP * (rows - 1)) / rows;
      const ds = gs.map(descOf);
      const sz = Math.min(...ds.map((d) => (d.length ? fit(lines(d), iw, full - hh - 16 * PT) : B)));
      const need = Math.max(...ds.map((d) => textH(lines(d), iw, sz))) + hh + 22 * PT;
      const h = rows > 1 ? full : Math.max(full * 0.72, Math.min(full, need));
      gs.forEach((g, i) => {
        const x = X0 + (i % cols) * (w + GAP), y = CY + Math.floor(i / cols) * (h + GAP);
        const red = !phase || FUTURE.test(g.head);
        rect(x, y, w, h, { fill: C.bg, line: C.line, name: `方框 ${i + 1}` });
        cv.text(x + 12 * PT, y + 3 * PT, iw, hh - 3 * PT, [para(g.head, { sz: B, b: true, color: red ? C.accentTx : C.tx, algn: phase ? 'l' : 'ctr', lh: 105 })], { anchor: 'ctr', name: `方框 ${i + 1} 标题` });
        rect(x + 8 * PT, y + hh, w - 16 * PT, 0.03 * IN, { fill: phase ? C.line : C.accent, name: `方框 ${i + 1} 线` });
        if (ds[i].length) cv.text(x + 12 * PT, y + hh + 9 * PT, iw, h - hh - 14 * PT, linesXml(ds[i], sz), { name: `方框 ${i + 1} 内容` });
      });
      break;
    }
    case 'kpi': {
      const ks = gs.map((g) => ({ g, k: H.kpiOf(g.text) })), tiles = ks.filter((x) => x.k), others = ks.filter((x) => !x.k).map((x) => x.g);
      const n = tiles.length, w = (CW - GAP * (n - 1)) / n;
      // 卡片只放数字与名称，补充说明放到下面的横向表
      const notes = tiles.filter((x) => x.k.note || x.g.children.length).map(({ g, k }) => [k.label || k.value, [k.note ? (g.split ? g.desc : g.text) : '', ...g.children].filter(Boolean).join('\n')]);
      const rest = [...notes, ...others.map((g) => [g.split ? g.head : '', g.split ? descOf(g).join('\n') : [g.text, ...g.children].join('\n')])];
      const h = rest.length ? Math.min(1.35 * IN, AH * 0.42) : Math.min(1.7 * IN, AH * 0.5);
      const y = rest.length ? CY : CY + (AH - h) * 0.25;
      tiles.forEach(({ k }, i) => kpiCard(X0 + i * (w + GAP), y, w, h, k.value, k.label));
      if (rest.length) { const lab = rest.some((r) => r[0]); const w0 = 2.2 * IN; grid(X0, y + h + GAP, CW, CB - y - h - GAP, null, lab ? rest : rest.map((r) => [r[1]]), lab ? { cols: [w0, CW - w0], label: true } : { cols: [CW] }); }
      break;
    }
    case 'flow': {
      const rows = gs.map((g) => ({ label: g.split ? g.head : '', steps: H.isArrowChain(g.text) ? H.stepsOf(g) : [g.split ? g.desc : g.text], note: g.children }));
      const n = rows.length, has = rows.some((r) => r.label), lw = has ? 1.5 * IN : 0;
      const notes = rows.flatMap((r) => r.note);
      const nh = notes.length ? Math.min(AH * 0.35, textH(lines(notes), CW - 24 * PT, B) + 18 * PT) : 0;
      const ah = AH - (nh ? nh + GAP : 0);
      const h = Math.min((ah - GAP * (n - 1)) / n, n === 1 ? 1.5 * IN : 1.1 * IN);
      const arrows = 0.24 * IN;
      const max = Math.max(...rows.map((r) => r.steps.length));
      const sz = Math.min(...rows.flatMap((r) => { const w = (CW - (lw ? lw + 0.06 * IN : 0) - arrows * (r.steps.length - 1)) / r.steps.length; return [...r.steps.map((t) => fit([{ text: t }], w - 10 * PT, h - 8 * PT)), r.label ? fit([{ text: r.label }], lw - 10 * PT, h - 6 * PT) : B]; }));
      rows.forEach((r, i) => {
        const y = CY + i * (h + GAP), k = r.steps.length, x = X0 + (lw ? lw + 0.06 * IN : 0);
        if (lw) cv.shape({ x: X0, y, w: lw, h, fill: C.accent, anchor: 'ctr', ins: [5, 2, 5, 2], paras: [para(r.label || `${i + 1}`, { sz, b: true, color: C.white, algn: 'ctr', lh: 105 })], name: `环节 ${i + 1}` });
        const w = (X1 - x - arrows * (k - 1)) / k;
        r.steps.forEach((t, j) => {
          const sx = x + j * (w + arrows);
          cv.shape({ x: sx, y, w, h, fill: C.bg, line: C.line, lineW: 0.8, anchor: 'ctr', ins: [5, 2, 5, 2], paras: [para(t, { sz, algn: k > 1 || max > 1 ? 'ctr' : 'l', lh: 110 })], name: `步骤 ${i + 1}.${j + 1}` });
          if (j < k - 1) arrow(sx + w + 0.03 * IN, y + h / 2 - 0.1 * IN, arrows - 0.06 * IN, 0.2 * IN, 'rightArrow');
        });
      });
      if (nh) info(X0, CY + n * h + (n - 1) * GAP + GAP, CW, nh, notes);
      break;
    }
    case 'layers': {
      const bottomUp = /数据|接入|基础|底层|infra|data/i.test(gs[0].head) && !/数据|接入|基础|底层/.test(gs[gs.length - 1].head);
      const ls = bottomUp ? [...gs].reverse() : gs, n = ls.length, ag = 0.19 * IN;
      const h = Math.min((AH - ag * (n - 1)) / n, 1.05 * IN), lw = 2 * IN, rw = CW - 2.06 * IN;
      const txt = ls.map((g) => descOf(g).join('；'));
      const sz = Math.min(...txt.map((t) => fit([{ text: t || ' ' }], rw - 20 * PT, h - 6 * PT)), ...ls.map((g) => fit([{ text: g.head }], lw - 12 * PT, h - 6 * PT)));
      ls.forEach((g, i) => {
        const y = CY + i * (h + ag);
        cv.shape({ x: X0, y, w: lw, h, fill: C.accent, anchor: 'ctr', ins: [6, 2, 6, 2], paras: [para(g.head, { sz, b: true, color: C.white, algn: 'ctr', lh: 105 })], name: `层 ${i + 1}` });
        cv.shape({ x: X0 + 2.06 * IN, y, w: rw, h, fill: C.bg, line: C.line, lineW: 0.6, anchor: 'ctr', ins: [10, 2, 10, 2], paras: [para(txt[i], { sz, lh: 112 })], name: `层 ${i + 1} 内容` });
        if (i < n - 1) arrow(X0 + CW / 2 - 0.12 * IN, y + h + 0.03 * IN, 0.24 * IN, ag - 0.06 * IN, 'downArrow');
      });
      break;
    }
    case 'timeline': {
      const ps = gs.map((g) => H.phaseOf(g) || { name: g.head, when: '', desc: g.desc || g.children.join('；') });
      const n = ps.length, seg = CW / n, ay = CY + AH * 0.5;
      rect(X0, ay - 0.02 * IN, CW, 0.04 * IN, { fill: C.line, name: '时间轴' });
      const w = Math.min(2.9 * IN, n <= 2 ? seg - GAP : (2.5 * seg - GAP) / 1.5, 2 * seg - GAP);
      const nh = B * 1.3 * PT;
      // 时间写在轴下方；名称与说明上下交错
      const up = (i) => i % 2 === 0;
      const named = (p) => !!p.when;
      const room = (i) => (up(i) ? ay - 0.16 * IN - CY : CB - ay - 0.16 * IN - nh);
      const sz = Math.min(...ps.map((p, i) => fit([...(named(p) ? [{ text: p.name }] : []), { text: p.desc || ' ' }], w - 14 * PT, room(i) - 12 * PT)));
      ps.forEach((p, i) => {
        const cx = X0 + seg * (i + 0.5), x = Math.min(X1 - w, Math.max(X0, cx - w / 2));
        rect(cx - 0.02 * IN, ay - 0.13 * IN, 0.04 * IN, 0.26 * IN, { fill: C.accent, name: `刻度 ${i + 1}` });
        const lw = Math.min(seg, w);
        cv.text(Math.max(X0, Math.min(X1 - lw, cx - lw / 2)), ay + 0.13 * IN, lw, nh, [para(p.when || p.name, { sz: Math.min(B, H.fitSize([{ text: p.when || p.name }], lw, nh, B, 8, 1.2)), b: true, color: C.accentTx, algn: 'ctr', lh: 100 })], { anchor: 'ctr', name: `时间 ${i + 1}` });
        const body = [...(named(p) ? [{ text: p.name }] : []), { text: p.desc || ' ' }];
        const h = Math.min(room(i), Math.max(0.85 * IN, textH(body, w - 14 * PT, sz) + 14 * PT));
        const y = up(i) ? ay - 0.16 * IN - h : ay + 0.16 * IN + nh;
        if (!p.desc && !named(p)) return;
        cv.shape({ x, y, w, h, fill: C.bg, line: C.line, lineW: 0.8, anchor: 'ctr', ins: [7, 3, 7, 3], paras: [...(named(p) ? [para(p.name, { sz, b: true, algn: 'ctr', lh: 115 })] : []), ...(p.desc ? [para(p.desc, { sz, algn: 'ctr', lh: 120 })] : [])], name: `节点 ${i + 1}` });
      });
      break;
    }
    case 'agenda': grid(X0, CY, CW, AH, null, gs.map((g, i) => [String(i + 1).padStart(2, '0'), g.text]), { cols: [0.8 * IN, CW - 0.8 * IN], label: true, boldCol: 1, stretch: 1.9 }); break;
    case 'statement': {
      const main = gs.length ? gs[0].text : String(s.subtitle || ''), rest = gs.length ? [...gs[0].children.map((t) => ({ text: t, head: t, desc: '', split: false, children: [] })), ...gs.slice(1)] : [];
      const h = rest.length ? AH * 0.42 : Math.min(AH, 2.2 * IN), y = rest.length ? CY : CY + (AH - h) * 0.3;
      rect(X0, y, CW, h, { fill: C.bg, line: C.line, name: '观点框' });
      cv.text(X0 + 0.4 * IN, y, CW - 0.8 * IN, h, [para(main, { sz: H.fitSize([{ text: main }], CW - 0.8 * IN, h - 16 * PT, T, 12, 1.25), b: true, color: C.accentTx, algn: 'ctr', lh: 120 })], { anchor: 'ctr', name: '观点' });
      if (rest.length) labelTable(rest, y + h + GAP, CB - y - h - GAP);
      break;
    }
    case 'compare': {
      const [a, b] = H.splitColumns({ ...s, bullets });
      const heads = a.head || b.head, w = 4.3 * IN, hh = heads ? 0.4 * IN : 0, iw = w - 6 * PT;
      const ps = (c) => c.list.map((it) => ({ text: it.text, indent: 1.1 + (it.level || 0), gap: 0.3 }));
      const loose = Math.max(a.list.length, b.list.length) <= 5 ? 0.7 : 0.3;
      const sz = Math.min(...[a, b].map((c) => (c.list.length ? fit(ps(c), iw, AH - hh - 6 * PT) : B)));
      const h = Math.min(AH, Math.max(AH * 0.9, ...[a, b].map((c) => textH(ps(c), iw, sz) + hh + 12 * PT)));
      rect(5 * IN - 0.02 * IN, CY, 0.04 * IN, h, { fill: C.line, name: '分隔线' });
      [a, b].forEach((c, k) => {
        const x = k ? 5.2 * IN : X0;
        if (c.head) cv.text(x, CY, w, 0.36 * IN, [para(c.head, { b: true, lh: 100, sz: Math.min(B, H.fitSize([{ text: c.head }], w, 0.36 * IN, B, 8, 1.1)) })], { anchor: 'ctr', name: `栏 ${k + 1} 标题` });
        if (c.list.length) cv.text(x, CY + hh, iw, AH - hh, c.list.map((it, i) => ({ ...para(it.text, { sz, bullet: it.level ? '–' : '·', before: i ? sz * loose : 0 }), marL: Math.round((it.level || 0) * sz * PT) })), { name: `栏 ${k + 1} 内容` });
      });
      break;
    }
    case 'case': {
      const cs = H.groups(s.cases || []), left = gs.length > 0, lw = left ? 2.9 * IN : 0, rx = X0 + (left ? lw + GAP : 0), rw = X1 - rx;
      const name = cs.length ? cs[0].text : '', blocks = cs.length ? (cs[0].children.length ? cs[0].children : cs.slice(1).map((g) => g.text)) : [];
      if (left) {
        const ks = gs.map((g) => H.kpiOf(g.text));
        if (gs.length <= 4 && ks.filter(Boolean).length >= Math.ceil(gs.length * 0.6)) {
          const h = (AH - GAP * (gs.length - 1)) / gs.length;
          gs.forEach((g, i) => { const y = CY + i * (h + GAP), k = ks[i]; if (k) kpiCard(X0, y, lw, h, k.value, [k.label, h > 1.1 * IN ? k.note : ''].filter(Boolean).join('，')); else info(X0, y, lw, h, [g.text], { fill: C.fill, anchor: 'ctr' }); });
        } else info(X0, CY, lw, AH, gs.flatMap((g) => [g.text, ...g.children]));
      }
      cv.text(rx, CY, rw, 0.36 * IN, [para(`案例：${name}`, { b: true, color: C.accentTx, lh: 100, sz: Math.min(B, H.fitSize([{ text: `案例：${name}` }], rw, 0.36 * IN, B, 8, 1.1)) })], { anchor: 'ctr', name: '案例标题' });
      const rows = blocks.map((t) => { const m = H.SEP.exec(t); return m ? [m[1], m[2]] : ['', t]; });
      const lab = rows.some((r) => r[0]);
      if (rows.length) grid(rx, CY + 0.42 * IN, rw, AH - 0.42 * IN, null, lab ? rows : rows.map((r) => [r[1]]), lab ? { cols: [0.95 * IN, rw - 0.95 * IN], label: true, stretch: 3 } : { cols: [rw], stretch: 3 });
      break;
    }
    case 'chart': {
      const ch = H.sortBars(pc.chartOf(s.table));
      const notes = gs.flatMap((g) => [g.text, ...g.children]).slice(0, 6);
      // 一两条短结论放在图表下方，多条放右侧
      const strip = notes.length > 0 && notes.length <= 2 && notes.every((t) => t.length <= 46);
      const side = notes.length > 0 && !strip, w = side ? 6.1 * IN : CW;
      const sh = strip ? notes.length * B * 1.35 * PT + 16 * PT : 0, ch0 = AH - (strip ? sh + GAP : 0);
      const single = ch.series.length === 1, refK = ch.series.length > 1 ? ch.series.findIndex((x) => pc.REF.test(x.name)) : -1;
      const rest = [C.accent, C.tx, C.dash, C.line]; let r = 0;
      const pal = ch.series.length === 1 ? [ch.type === 'line' ? C.accent : C.line] : ch.series.length === 2 && refK < 0 ? [C.accent, C.line] : ch.series.map((_, k) => (k === refK ? C.line : rest[r++]));
      const v = ch.series[0].values, hi = single && ch.type !== 'line' ? v.indexOf(Math.max(...v)) : -1;
      const label = `${ch.series.map((x) => x.name).join(' / ')}${ch.unit ? `（${ch.unit}）` : ''}`;
      cv.text(X0, CY, w, 0.3 * IN, [para(label, { sz: SM, b: true, lh: 100 })], { anchor: 'ctr', name: '图表标题' });
      const cz = ch.cats.length * ch.series.length > 12 ? SM - 1 : SM;
      cv.chart(X0, CY + 0.3 * IN, w, ch0 - 0.3 * IN, ch, { colors: pal, hi, hiColor: C.accent, tx: C.tx, muted: C.tx, line: C.line, sz: cz, font: H.font() });
      if (side) info(X0 + w + GAP, CY, CW - w - GAP, AH, notes, { name: '读数结论' });
      if (strip) info(X0, CB - sh, CW, sh, notes, { name: '读数结论', plain: true, anchor: 'ctr' });
      break;
    }
    case 'table': {
      const t = s.table, notes = gs.flatMap((g) => [g.text, ...g.children]);
      const nh = notes.length ? Math.min(AH * 0.3, textH(lines(notes), CW - 24 * PT, SM) + 16 * PT) : 0;
      const h = grid(X0, CY, CW, AH - (nh ? nh + GAP : 0), (t.header || []).map((x) => String(x ?? '')), (t.rows || []).map((r2) => (Array.isArray(r2) ? r2 : [r2]).map((x) => String(x ?? ''))), { boldCol: 0 });
      if (nh) info(X0, CY + h + GAP, CW, nh, notes, { base: SM });
      break;
    }
    default: if (gs.length) {
      if (gs.length <= 8) labelTable(gs, CY, AH);
      else info(X0, CY, CW, AH, gs.flatMap((g) => [g.text, ...g.children]));
    }
  }
  if (st.pageNo) cv.pageNo(X1 - 0.8 * IN, 5.18 * IN, 0.8 * IN, 0.26 * IN, SM, C.tx, ctx.no);
  return done();
}

/** 生成后按风格检查：摘要框、摘要长度 */
function styleChecks(pages, st, add) {
  if (!st || !st.summary) return;
  const miss = [];
  for (const pg of pages) {
    if (['title', 'section', 'end', 'titleOnly', 'blank'].includes(pg.layout || 'content') || pg.visual === 'statement') continue;
    const t = String(pg.subtitle || '').trim();
    if (!t && !(pg.table && (pg.bullets || []).length)) miss.push(pg.no); else if ([...t].length > 50) add('info', pg.no, `摘要 ${[...t].length} 字，一行放不下（建议 ≤ 40 字，${st.title}）`);
  }
  if (miss.length) add('warn', null, `第 ${miss.join('、')} 页没有摘要：在 content.md 该页写“- 副标题：一句话摘要”，就会显示标题下的摘要框（${st.title}）`);
}

module.exports = { BUILTIN_STYLE_SKILLS, DEFAULT_STYLE, DEFAULTS, COLOR_KEYS, styleOf, palette, fontXml, drawStyled, styleChecks };
