'use strict';
// v3.31 业务 / 技术架构图（SVG）：界面显示、HTML 导出、单独导出 SVG / PNG 共用这一份画法。
// 分层：每层一行（左侧层名 + 色条，右侧组件卡片）；技术架构的“安全与标准”画成右侧贯穿各层的竖条。
// 层的颜色是分类色（固定顺序，已用 dataviz 校验：浅色 / 深色两套），文字一律用中性墨色；没有资料的层画虚线“待补充（留白）”；
// 增量补充的未读组件右上角红色“新”。css = true 时颜色写成 var(--ad-*, 默认值)，由界面 / HTML 的浅色深色变量控制。
const archm = require('./panoarch');

const HUES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17'];
const BASE = { bg: '#ffffff', fg: '#191919', fg2: '#666666', line: '#e0e0e0', card: '#ffffff', new: '#dc3c3d', accent: '#257de0' };
const FONT = '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC","Source Han Sans SC",sans-serif';
const L = {
  zh: { blank: '待补充（留白）', new: '新', legend: ['组件（S 编号 = 来源）', '待补充（留白）', '增量补充（未读）'], layers: '层', comps: '个组件' },
  en: { blank: 'To be filled (no material yet)', new: 'NEW', legend: ['Component (S = source)', 'To be filled', 'New (unread)'], layers: 'layers', comps: 'components' },
};
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const tx = (v, lang) => (v == null ? '' : typeof v === 'string' ? v : v[lang] || v[lang === 'en' ? 'zh' : 'en'] || '');
// 估算文字宽度：中日韩字符 1em，其余 0.56em
const width = (s, size) => [...String(s)].reduce((w, ch) => w + (/[⺀-鿿豈-﫿＀-￯]/.test(ch) ? 1 : 0.56), 0) * size;
/** 按宽度折行，最多 max 行，超出加省略号 */
function wrap(s, size, maxW, max = 2) {
  const out = []; let cur = '';
  const chars = [...String(s || '')];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (width(cur + ch, size) > maxW && cur) {
      // 英文单词尽量不断开
      const sp = cur.lastIndexOf(' ');
      if (/[A-Za-z0-9]/.test(ch) && sp > 0 && sp > cur.length - 14) { out.push(cur.slice(0, sp)); cur = cur.slice(sp + 1) + ch; } else { out.push(cur); cur = ch === ' ' ? '' : ch; }
      if (out.length === max) { cur = ''; const last = out[max - 1]; let t = last; while (t && width(t + '…', size) > maxW) t = t.slice(0, -1); out[max - 1] = t + '…'; return out; }
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out.slice(0, max);
}

/**
 * 生成 SVG。kind = 'biz' | 'tech'；opts = { css, header: { title, sub }, legend, width }
 * 返回 { svg, w, h }。组件 <g data-node="b0i1">，层名 <g data-layer="0">（界面点击用）。
 */
function archSvg(arch, kind, lang = 'zh', opts = {}) {
  const t = L[lang] || L.zh;
  const K = archm.KINDS[kind];
  const a = (arch && arch[kind]) || { layers: [], notes: [] };
  const css = !!opts.css;
  const C = (k) => (css ? `var(--ad-${k},${BASE[k]})` : BASE[k]);
  const hue = (i) => (css ? `var(--ad-c${(i % HUES.length) + 1},${HUES[i % HUES.length]})` : HUES[i % HUES.length]);
  const W = opts.width || 1200, PAD = 20, GAP = 10, LABW = 150, CARDH = 64, CARDMIN = 150, CARDMAX = 230, NAME = 13.5, REF = 10.5;
  const layers = a.layers || [];
  const pre = K.pre;
  // 技术架构：安全与标准 = 右侧竖条
  const pillarIdx = kind === 'tech' ? layers.findIndex((l) => l.key === 'security') : -1;
  const PILW = pillarIdx >= 0 ? 190 : 0;
  const rows = layers.map((l, i) => ({ l, i })).filter((x) => x.i !== pillarIdx);
  const head = opts.header ? 64 : 0;
  const areaX = PAD + LABW + GAP;
  const areaW = W - areaX - PAD - (PILW ? PILW + GAP : 0);
  const out = [];
  let y = PAD + head;
  const card = (it, x, cy, w, id, i) => {
    const name = wrap(tx(it.name, lang), NAME, w - 20, 2);
    const refs = (it.refs || []).slice(0, 4).join(' ');
    const tip = [tx(it.name, lang), tx(it.desc, lang), (it.refs || []).join(' ')].filter(Boolean).join('\n');
    const ny = cy + (name.length === 1 ? 27 : 20);
    let g = `<g class="ad-node${it.unread ? ' ad-unread' : ''}" data-node="${id}" style="cursor:pointer"><title>${esc(tip)}</title>`;
    g += `<rect class="ad-card" x="${x}" y="${cy}" width="${w}" height="${CARDH}" rx="7" style="fill:${C('card')};stroke:${it.unread ? C('new') : C('line')};stroke-width:1"/>`;
    g += `<rect x="${x}" y="${cy}" width="4" height="${CARDH}" rx="2" style="fill:${hue(i)}"/>`;
    name.forEach((ln, k) => { g += `<text x="${x + 12}" y="${ny + k * 17}" style="font-size:${NAME}px;font-weight:600;fill:${C('fg')}">${esc(ln)}</text>`; });
    if (refs) g += `<text x="${x + 12}" y="${cy + CARDH - 8}" style="font-size:${REF}px;fill:${C('fg2')}">${esc(refs)}</text>`;
    if (it.unread) {
      const bw = width(t.new, 10) + 10;
      g += `<rect x="${x + w - bw - 4}" y="${cy - 7}" width="${bw}" height="15" rx="7.5" style="fill:${C('new')}"/><text x="${x + w - bw / 2 - 4}" y="${cy + 4}" text-anchor="middle" style="font-size:10px;font-weight:700;fill:#ffffff">${esc(t.new)}</text>`;
    }
    return g + '</g>';
  };
  const blank = (x, by, w, h) => `<g class="ad-blank"><rect x="${x}" y="${by}" width="${w}" height="${h}" rx="7" style="fill:none;stroke:${C('fg2')};stroke-opacity:.55;stroke-width:1.2;stroke-dasharray:5 4"/><text x="${x + w / 2}" y="${by + h / 2 + 4}" text-anchor="middle" style="font-size:12.5px;font-style:italic;fill:${C('fg2')}">${esc(t.blank)}</text></g>`;
  const label = (l, i, x, ly, w, h, vertical = false) => {
    const nm = tx(l.name, lang);
    const n = (l.items || []).length;
    const lines = wrap(nm, 14, w - 26, vertical ? 2 : 3);
    const unread = (l.items || []).filter((it) => it.unread).length;
    let g = `<g class="ad-layer" data-layer="${i}" style="cursor:pointer"><title>${esc(`${nm} · ${n}`)}</title>`;
    g += `<rect x="${x}" y="${ly}" width="${w}" height="${h}" rx="8" style="fill:${hue(i)};fill-opacity:.14"/>`;
    g += `<rect x="${x}" y="${ly}" width="6" height="${h}" rx="3" style="fill:${hue(i)}"/>`;
    const ty = vertical ? ly + 24 : ly + h / 2 - (lines.length - 1) * 9 + 2;
    lines.forEach((ln, k) => { g += `<text x="${x + 16}" y="${ty + k * 18}" style="font-size:14px;font-weight:700;fill:${C('fg')}">${esc(ln)}</text>`; });
    g += `<text x="${x + 16}" y="${ty + lines.length * 18 - 1}" style="font-size:11px;fill:${C('fg2')}">${n} ${esc(t.comps)}</text>`;
    if (unread) g += `<circle cx="${x + w - 12}" cy="${ly + 12}" r="8" style="fill:${C('new')}"/><text x="${x + w - 12}" y="${ly + 15.5}" text-anchor="middle" style="font-size:10px;font-weight:700;fill:#ffffff">${unread}</text>`;
    return g + '</g>';
  };
  // 每层一行
  for (const { l, i } of rows) {
    const items = l.items || [];
    const inner = areaW - 12;
    const cols2 = Math.max(1, Math.min(items.length || 1, Math.floor((inner + GAP) / (CARDMIN + GAP))));
    const cw = Math.min(CARDMAX, (inner - GAP * (cols2 - 1)) / cols2);
    const cols = cols2;
    const nr = items.length ? Math.ceil(items.length / cols) : 1;
    const h = Math.max(78, 20 + nr * CARDH + (nr - 1) * GAP);
    out.push(`<rect x="${areaX - 4}" y="${y}" width="${areaW + 8}" height="${h}" rx="9" style="fill:${hue(i)};fill-opacity:.05"/>`);
    out.push(label(l, i, PAD, y, LABW, h));
    if (!items.length) out.push(blank(areaX + 6, y + 10, areaW - 12, h - 20));
    else items.forEach((it, j) => { const r = Math.floor(j / cols), c = j % cols; out.push(card(it, areaX + 6 + c * (cw + GAP), y + 10 + r * (CARDH + GAP), cw, `${pre}${i}i${j}`, i)); });
    y += h + GAP;
  }
  const bodyBottom = y - GAP;
  // 竖条（安全与标准）
  if (PILW) {
    const l = layers[pillarIdx], i = pillarIdx;
    const x = W - PAD - PILW, top = PAD + head, h = Math.max(bodyBottom - top, 120);
    out.push(`<g class="ad-layer" data-layer="${i}" style="cursor:pointer"><title>${esc(tx(l.name, lang))}</title><rect x="${x}" y="${top}" width="${PILW}" height="${h}" rx="9" style="fill:${hue(i)};fill-opacity:.14"/><rect x="${x}" y="${top}" width="${PILW}" height="6" rx="3" style="fill:${hue(i)}"/>`
      + wrap(tx(l.name, lang), 14, PILW - 24, 2).map((ln, k) => `<text x="${x + PILW / 2}" y="${top + 28 + k * 18}" text-anchor="middle" style="font-size:14px;font-weight:700;fill:${C('fg')}">${esc(ln)}</text>`).join('')
      + `<text x="${x + PILW / 2}" y="${top + 28 + Math.min(2, wrap(tx(l.name, lang), 14, PILW - 24, 2).length) * 18}" text-anchor="middle" style="font-size:11px;fill:${C('fg2')}">${(l.items || []).length} ${esc(t.comps)}</text></g>`);
    const items = l.items || [];
    const cy0 = top + 74;
    if (!items.length) out.push(blank(x + 10, cy0, PILW - 20, Math.max(60, h - 84)));
    else items.forEach((it, j) => { const cy = cy0 + j * (CARDH + GAP); if (cy + CARDH <= top + h - 6) out.push(card(it, x + 10, cy, PILW - 20, `${pre}${i}i${j}`, i)); });
    y = Math.max(y, top + h + GAP);
  }
  // 图例
  let H = y + (opts.legend === false ? PAD - GAP : 26);
  if (opts.legend !== false) {
    const ly = y + 8;
    let lx = PAD;
    const sw = (body, text) => { const s = `${body}<text x="${lx + 22}" y="${ly + 11}" style="font-size:11.5px;fill:${C('fg2')}">${esc(text)}</text>`; lx += 30 + width(text, 11.5) + 18; return s; };
    out.push(sw(`<rect x="${lx}" y="${ly}" width="16" height="14" rx="3" style="fill:${C('card')};stroke:${C('line')}"/>`, t.legend[0]));
    out.push(sw(`<rect x="${lx}" y="${ly}" width="16" height="14" rx="3" style="fill:none;stroke:${C('fg2')};stroke-dasharray:3 2"/>`, t.legend[1]));
    out.push(sw(`<circle cx="${lx + 8}" cy="${ly + 7}" r="6" style="fill:${C('new')}"/>`, t.legend[2]));
    H = ly + 14 + PAD;
  }
  let hd = '';
  if (opts.header) {
    hd = `<text x="${PAD}" y="${PAD + 24}" style="font-size:22px;font-weight:700;fill:${C('fg')}">${esc(opts.header.title || '')}</text>`
      + (opts.header.sub ? `<text x="${PAD}" y="${PAD + 46}" style="font-size:12.5px;fill:${C('fg2')}">${esc(opts.header.sub)}</text>` : '');
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="arch-svg" viewBox="0 0 ${W} ${Math.ceil(H)}" width="${W}" height="${Math.ceil(H)}" font-family='${FONT}'>`
    + `<rect class="ad-bg" x="0" y="0" width="${W}" height="${Math.ceil(H)}" style="fill:${C('bg')}"/>${hd}${out.join('')}</svg>`;
  return { svg, w: W, h: Math.ceil(H) };
}

/**
 * 适配显示区域：在若干画布宽度中挑选“适配后缩放比例最大”的一个（窄面板时卡片多折几行、字更大）。
 * fit = { w, h }（显示区域像素）；不给时同 archSvg。
 */
function archSvgFit(arch, kind, lang, opts = {}, fit = null) {
  if (!fit || !(fit.w > 0) || !(fit.h > 0)) return archSvg(arch, kind, lang, opts);
  let best = null;
  for (let W = 600; W <= 1600; W += 80) {
    const r = archSvg(arch, kind, lang, { ...opts, width: W });
    const k = Math.min(fit.w / r.w, fit.h / r.h);
    if (!best || k > best.k + 1e-6) best = { k, r };
  }
  return best.r;
}

/** HTML / 界面用的浅色 / 深色变量（与 dataviz 校验过的分类色一致） */
const CSS_VARS = {
  light: { bg: '#ffffff', fg: '#191919', fg2: '#666666', line: '#e0e0e0', card: '#ffffff', new: '#dc3c3d', c: HUES },
  dark: { bg: '#191919', fg: '#efefef', fg2: '#9c9c9c', line: '#3a3a3a', card: '#222222', new: '#eb6263', c: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23'] },
};
const cssVars = (m) => { const v = CSS_VARS[m]; return ['bg', 'fg', 'fg2', 'line', 'card', 'new'].map((k) => `--ad-${k}:${v[k]}`).concat(v.c.map((c, i) => `--ad-c${i + 1}:${c}`)).join(';'); };

module.exports = { archSvg, archSvgFit, wrap, width, HUES, CSS_VARS, cssVars };
