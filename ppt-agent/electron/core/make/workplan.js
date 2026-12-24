'use strict';
// v3.25 工作模式分步生成：拆解上传的 PPT → plan.md（框架 / 每页重心与要求 / 每页案例，可手工修改）→ 逐页撰写 → content.md（可手工修改）→ 生成 PPT 并检查。
// 本文件只放纯函数：两种 Markdown 的格式、解析、离线拆解（大模型不可用 / 测试替身时用）、content → buildDeck 规格、生成后检查
// （检查项参照 DeepSeek Harness office-pptx 技能的“Check and deliver”：重新打开生成的文件核对页数、内容、标题顺序与讲解词）。
const { KIND_LABEL, LAYOUT_KINDS } = require('./pptbuild');
const { methodHints } = require('./pptmethods');
const { normVisual, visualText, VISUAL_NAMES: VNAMES } = require('./pptvisual');
const { oneLine, flat } = require('../base/util');

const KINDS = Object.keys(KIND_LABEL);
const LABEL_KIND = Object.fromEntries(Object.entries(KIND_LABEL).map(([k, v]) => [v, k]));
const BODY_PH = new Set(['body', 'obj', 'tbl', 'chart', 'dgm', 'media', 'clipArt', 'pic']);

/** 版式写法：类别（content）/ 中文名（标题和内容）/ 模板版式名或序号 → 规范值 */
function normLayout(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (KINDS.includes(s)) return s;
  if (LABEL_KIND[s]) return LABEL_KIND[s];
  const k = KINDS.find((x) => x.toLowerCase() === s.toLowerCase());
  if (k) return k;
  const m = s.match(/^(.+?)[（(]([A-Za-z]+)[)）]$/);
  if (m && KINDS.includes(m[2])) return m[2];
  return s;
}
const layoutText = (v) => { const k = normLayout(v); return KIND_LABEL[k] ? `${KIND_LABEL[k]}（${k}）` : k; };

// ---------- 通用：列表 / 表格 ----------
/** Markdown 列表 → [{ text, level }]（两个空格或一个 Tab 为一级；也接受编号列表） */
function parseList(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ');
    const m = line.match(/^(\s*)(?:[-*+]|\d+[.)、])\s+(.*)$/);
    if (m) { const t = m[2].trim(); if (t) out.push({ text: t, level: Math.min(4, Math.floor(m[1].length / 2)) }); continue; }
    if (line.trim() && out.length && /^\s{2,}/.test(line)) out[out.length - 1].text += ' ' + line.trim();
    else if (line.trim() && !/^\|/.test(line.trim())) out.push({ text: line.trim(), level: 0 });
  }
  return out;
}
const listMd = (items) => (items || []).map((x) => `${'  '.repeat(x.level || 0)}- ${String(x.text).replace(/\s*\n\s*/g, ' ')}`).join('\n');
const cell = (s) => String(s ?? '').replace(/\|/g, '｜').replace(/\s*\n\s*/g, ' ').trim();
function tableMd(t) {
  if (!t || !(t.header || []).length) return '';
  const w = t.header.length;
  return [`| ${t.header.map(cell).join(' | ')} |`, `| ${t.header.map(() => '---').join(' | ')} |`, ...(t.rows || []).map((r) => `| ${Array.from({ length: w }, (_, i) => cell(r[i])).join(' | ')} |`)].join('\n');
}
function parseTable(lines) {
  const rows = lines.map((l) => l.trim()).filter((l) => /^\|.*\|$/.test(l)).map((l) => l.slice(1, -1).split('|').map((c) => c.trim()));
  const data = rows.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
  if (!data.length) return null;
  return { header: data[0], rows: data.slice(1) };
}
/** 按标题切块：{ head, lines } */
function blocks(lines, re) {
  const out = []; let cur = null; const pre = [];
  for (const l of lines) {
    const m = l.match(re);
    if (m) { cur = { m, head: l, lines: [] }; out.push(cur); } else if (cur) cur.lines.push(l); else pre.push(l);
  }
  return { pre, list: out };
}
// v3.26 PPT Master：沟通契约六问、阅读模式、页面节奏
const CONTRACT = [['audience', '受众'], ['purpose', '目的'], ['outcome', '期望结果'], ['message', '核心信息'], ['context', '使用场合'], ['afterlife', '会后用途']];
const READING = ['演讲型', '平衡型', '阅读型'];
const RHYTHM = ['结构页', '信息页', '留白页'];
const normReading = (v) => { const s = String(v || '').trim(); if (!s) return ''; if (/演讲|presentation/i.test(s)) return '演讲型'; if (/阅读|text|read/i.test(s)) return '阅读型'; if (/平衡|balanced/i.test(s)) return '平衡型'; return s; };
const normRhythm = (v) => { const s = String(v || '').trim(); if (!s) return ''; if (/结构|anchor/i.test(s)) return '结构页'; if (/留白|停顿|breath/i.test(s)) return '留白页'; if (/信息|dense|正文/i.test(s)) return '信息页'; return s; };
const rhythmOf = (layout) => (['title', 'section', 'end'].includes(layout) ? '结构页' : '信息页');
const PAGE_RE = /^###?\s*第\s*(\d+)\s*页\s*(?:[｜|:：]\s*(.*))?$/;

// ---------- plan.md ----------
/**
 * plan = { title, topic, requirement, source, storyline, sections: [{ name, from, to, goal }],
 *          pages: [{ no, title, section, layout, ref, focus, asks: [], cases: [{ name, use }] }] }
 */
function planToMd(p) {
  const L = [`# 工作计划：${p.title || p.topic || '新 PPT'}`, ''];
  L.push(`- 主题：${oneLine(p.topic, 400)}`);
  L.push(`- 要求：${String(p.requirement || '').trim().replace(/\s*\n\s*/g, '；')}`);
  if (p.source) L.push(`- 来源：${p.source}`);
  if ((p.methods || []).length) L.push(`- 方法：${p.methods.map((n) => (p.methodTitles && p.methodTitles[n] ? `${n}（${p.methodTitles[n]}）` : n)).join(' + ')}`);
  if (p.reading) L.push(`- 阅读模式：${p.reading}`);
  if (p.subject) L.push(`- 洞察对象：${oneLine(p.subject, 100)}`);
  if ((p.caseSubjects || []).length) L.push(`- 案例对象：${p.caseSubjects.join('、')}`);
  if (p.contract) {
    L.push('', '## 〇、沟通契约', '');
    for (const [k, label] of CONTRACT) L.push(`- ${label}：${oneLine(p.contract[k] || '', 300)}`);
  }
  L.push('', '## 一、PPT 框架', '');
  if (p.storyline) L.push(String(p.storyline).trim(), '');
  (p.sections || []).forEach((s, i) => L.push(`${i + 1}. ${s.name}${s.from ? `（第 ${s.from}${s.to && s.to !== s.from ? `–${s.to}` : ''} 页）` : ''}${s.goal ? `：${s.goal}` : ''}`));
  L.push('', '## 二、每页重心与要求', '');
  for (const pg of p.pages || []) {
    L.push(`### 第 ${pg.no} 页｜${pg.title || ''}`);
    if (pg.section) L.push(`- 章节：${pg.section}`);
    if (pg.layout) L.push(`- 版式：${layoutText(pg.layout)}`);
    if (pg.rhythm) L.push(`- 节奏：${pg.rhythm}`);
    if (pg.ref) L.push(`- 参考：原第 ${pg.ref} 页`);
    L.push(`- 重心：${oneLine(pg.focus, 400)}`);
    L.push('- 要求：');
    (pg.asks || []).forEach((a, i) => L.push(`  ${i + 1}. ${oneLine(a, 400)}`));
    // v3.35 模板提示词页：提示词（逐条作答）、检索词（内部 / 外部）、只作参考的案例页、仿写要点
    if ((pg.prompts || []).length) { L.push('- 提示词：'); pg.prompts.forEach((a, i) => L.push(`  ${i + 1}. ${a.label && !a.text.startsWith(a.label) ? `〔${a.label}〕` : ''}${oneLine(a.text, 400)}`)); }
    const q = pg.queries;
    if (q && ((q.internal || []).length || (q.external || []).length)) { L.push('- 检索：'); for (const x of q.internal || []) L.push(`  - 内部：${oneLine(x, 160)}`); for (const x of q.external || []) L.push(`  - 外部：${oneLine(x, 160)}`); }
    if ((pg.casePages || []).length) L.push(`- 案例页：原第 ${pg.casePages.join('、')} 页`);
    if (pg.pattern) L.push(`- 仿写：${oneLine(pg.pattern, 400)}`);
    L.push('');
  }
  L.push('## 三、每页对应的案例', '', '| 页 | 案例 | 用法 |', '| --- | --- | --- |');
  for (const pg of p.pages || []) for (const c of pg.cases || []) L.push(`| ${pg.no} | ${cell(c.name)} | ${cell(c.use)} |`);
  L.push('');
  return L.join('\n');
}

function parsePlanMd(md) {
  const lines = String(md || '').replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
  const warnings = [];
  const p = { title: '', topic: '', requirement: '', source: '', methods: [], reading: '', subject: '', caseSubjects: [], contract: null, storyline: '', sections: [], pages: [] };
  const { pre, list } = blocks(lines, /^##\s+(?!#)(.*)$/);
  for (const l of pre) {
    const t = l.match(/^#\s+(?:工作计划[：:]\s*)?(.*)$/); if (t && !p.title) { p.title = t[1].trim(); continue; }
    const kv = l.match(/^\s*[-*]\s*(主题|要求|来源|方法|阅读模式|洞察对象|案例对象)\s*[：:]\s*(.*)$/);
    if (!kv) continue;
    if (kv[1] === '方法') {
      p.methodTitles = {};
      for (const x of kv[2].split(/\s*[+＋]\s*|\s*[,，、]\s*/)) { const m = x.trim().match(/^([^（(]+?)\s*(?:[（(](.*)[)）])?$/); if (!m) continue; p.methods.push(m[1].trim()); if (m[2]) p.methodTitles[m[1].trim()] = m[2].trim(); }
    }
    else if (kv[1] === '阅读模式') p.reading = normReading(kv[2]);
    else if (kv[1] === '洞察对象') p.subject = kv[2].trim();
    else if (kv[1] === '案例对象') p.caseSubjects = kv[2].split(/\s*[、；;]\s*/).map((x) => x.trim()).filter((x) => x && !/^无$/.test(x));
    else p[{ 主题: 'topic', 要求: 'requirement', 来源: 'source' }[kv[1]]] = kv[2].trim();
  }
  const sec = (re) => list.find((b) => re.test(b.m[1]));
  const ct = sec(/沟通契约/);
  if (ct) {
    p.contract = {};
    for (const l of ct.lines) { const m = l.match(/^\s*[-*]\s*([^：:]+?)\s*[：:]\s*(.*)$/); const k = m && CONTRACT.find(([, lb]) => lb === m[1].trim()); if (k) p.contract[k[0]] = m[2].trim(); }
  }
  const fw = sec(/框架/);
  if (fw) {
    const story = [];
    for (const l of fw.lines) {
      const m = l.match(/^\s*\d+[.、)]\s*(.+?)\s*(?:[（(]第\s*(\d+)\s*(?:[-–—~～至到]\s*(\d+))?\s*页[)）])?\s*(?:[：:]\s*(.*))?$/);
      if (m) p.sections.push({ name: m[1].trim(), from: m[2] ? +m[2] : null, to: m[3] ? +m[3] : m[2] ? +m[2] : null, goal: (m[4] || '').trim() });
      else if (l.trim()) story.push(l.trim());
    }
    p.storyline = story.join('\n');
  }
  const pagesSec = sec(/重心|要求|每页/) || { lines };
  const pb = blocks(pagesSec.lines, PAGE_RE);
  const seen = new Set();
  for (const b of pb.list) {
    const pg = { no: +b.m[1], title: (b.m[2] || '').trim(), section: '', layout: '', rhythm: '', ref: null, focus: '', asks: [], cases: [], prompts: [], queries: { internal: [], external: [] }, casePages: [], pattern: '' };
    if (seen.has(pg.no)) warnings.push(`第 ${pg.no} 页出现了两次，按出现顺序都保留`);
    seen.add(pg.no);
    let inAsk = false, inP = false, inQ = false;
    for (const l of b.lines) {
      const kv = l.match(/^[-*]\s*(章节|版式|节奏|参考|重心|要求|标题|提示词|检索|案例页|仿写)\s*[：:]\s*(.*)$/);
      if (kv) {
        inAsk = kv[1] === '要求'; inP = kv[1] === '提示词'; inQ = kv[1] === '检索';
        const v = kv[2].trim();
        if (kv[1] === '章节') pg.section = v;
        else if (kv[1] === '版式') pg.layout = normLayout(v);
        else if (kv[1] === '节奏') pg.rhythm = normRhythm(v);
        else if (kv[1] === '参考') { const n = v.match(/\d+/); pg.ref = n ? +n[0] : null; }
        else if (kv[1] === '重心') pg.focus = v;
        else if (kv[1] === '标题') pg.title = v;
        else if (kv[1] === '案例页') pg.casePages = (v.match(/\d+/g) || []).map(Number);
        else if (kv[1] === '仿写') pg.pattern = v;
        else if (inP) { if (v) pg.prompts.push({ label: '', text: v }); }
        else if (inQ) { if (v) pg.queries.internal.push(v); }
        else if (v) pg.asks.push(...v.split(/[；;]\s*/).filter(Boolean));
        continue;
      }
      if (inP && l.trim()) { const it = parseList([l]); if (it.length) { const m = /^〔([^〕]*)〕\s*(.*)$/.exec(it[0].text); pg.prompts.push(m ? { label: m[1], text: m[2] } : { label: '', text: it[0].text }); } continue; }
      if (inQ && l.trim()) { const it = parseList([l]); if (it.length) { const m = /^(内部|外部|资料库|联网|网络)\s*[：:]\s*(.*)$/.exec(it[0].text); const v = (m ? m[2] : it[0].text).trim(); if (v) pg.queries[m && /外部|联网|网络/.test(m[1]) ? 'external' : 'internal'].push(v); } continue; }
      if (inAsk && l.trim()) { const it = parseList([l]); if (it.length) pg.asks.push(it[0].text); }
    }
    if (!pg.focus && !pg.asks.length && !pg.prompts.length) warnings.push(`第 ${pg.no} 页没有写重心与要求`);
    p.pages.push(pg);
  }
  const cs = sec(/案例/);
  if (cs) {
    const t = parseTable(cs.lines);
    for (const r of (t && t.rows) || []) {
      const no = +(String(r[0] || '').match(/\d+/) || [])[0];
      const name = (r[1] || '').trim();
      if (!no || !name || /^[-—无（(]/.test(name) && name.length <= 3) continue;
      const pg = p.pages.find((x) => x.no === no);
      if (pg) pg.cases.push({ name, use: (r[2] || '').trim() });
      else warnings.push(`案例表中的第 ${no} 页在“每页重心与要求”中不存在`);
    }
  }
  for (const pg of p.pages) if (!pg.section) { const s = p.sections.find((x) => x.from && pg.no >= x.from && pg.no <= (x.to || x.from)); if (s) pg.section = s.name; }
  if (!p.pages.length) warnings.push('没有找到任何页面（每页以“### 第 N 页｜标题”开头）');
  return { plan: p, warnings };
}

// ---------- content.md ----------
/**
 * content = { title, pages: [{ no, title, subtitle, layout, visual（v3.31 呈现：auto/cards/kpi/flow/timeline/layers/agenda/compare/case/chart/table/statement/bullets）, section, bullets: [{text, level}], cases: [{text, level}],
 *             table: { header, rows } | null, notes, sources: [] }] }
 */
function pageToMd(pg) {
  const L = [`## 第 ${pg.no} 页｜${pg.title || ''}`];
  if (pg.layout) L.push(`- 版式：${layoutText(pg.layout)}`);
  if (pg.visual || !['title', 'section', 'end'].includes(pg.layout || 'content')) L.push(`- 呈现：${pg.visual === 'fill' ? '原页（fill）' : visualText(pg.visual || 'auto')}`);
  if (pg.visual === 'fill' && pg.ref) L.push(`- 参考：原第 ${pg.ref} 页`);
  if (pg.section) L.push(`- 章节：${pg.section}`);
  if (pg.subtitle) L.push(`- 副标题：${oneLine(pg.subtitle, 300)}`);
  L.push('');
  // v3.35 按模板填充：每个槽位一段（[编号] 对应模板页中的文本框 / 表格 / 图表，编号不要改）
  if ((pg.fill || []).length) { L.push('### 填充', ''); for (const f of pg.fill) L.push(`#### [${f.slot}]${f.label ? ` ${oneLine(f.label, 60)}` : ''}`, f.table ? tableMd({ header: (f.table.header || []).length ? f.table.header : (f.table.rows[0] || []).map((_, i) => `列${i + 1}`), rows: f.table.rows }) : listMd(f.lines), ''); }
  if ((pg.bullets || []).length) L.push('### 要点', listMd(pg.bullets), '');
  if ((pg.cases || []).length) L.push('### 案例', listMd(pg.cases), '');
  if (pg.table && (pg.table.header || []).length) L.push('### 表格', tableMd(pg.table), '');
  if (pg.notes) L.push('### 讲解词', String(pg.notes).trim(), '');
  if ((pg.sources || []).length) L.push('### 依据', pg.sources.map((s) => `- ${oneLine(s, 300)}`).join('\n'), '');
  return L.join('\n');
}
function contentToMd(c) { return [`# ${c.title || '新 PPT'}`, '', ...(c.pages || []).map(pageToMd)].join('\n'); }

function parsePage(m, lines) {
  const pg = { no: +m[1], title: (m[2] || '').trim(), subtitle: '', layout: '', visual: '', section: '', bullets: [], cases: [], table: null, notes: '', sources: [], ref: null, fill: [] };
  const { pre, list } = blocks(lines, /^###\s+(.*)$/);
  for (const l of pre) {
    const kv = l.match(/^[-*]\s*(版式|呈现|参考|章节|副标题|标题)\s*[：:]\s*(.*)$/);
    if (!kv) continue;
    const v = kv[2].trim();
    if (kv[1] === '版式') pg.layout = normLayout(v); else if (kv[1] === '参考') { const n = v.match(/\d+/); pg.ref = n ? +n[0] : null; } else if (kv[1] === '呈现' && /原页|fill/i.test(v)) pg.visual = 'fill'; else if (kv[1] === '呈现') { const x = normVisual(v); pg.visual = x === 'auto' ? '' : x; } else if (kv[1] === '章节') pg.section = v; else if (kv[1] === '副标题') pg.subtitle = v; else pg.title = v;
  }
  for (const b of list) {
    const h = b.m[1].trim();
    const body = b.lines;
    if (/^填充/.test(h)) {
      for (const f of blocks(body, /^####\s*\[([\w.]+)\]\s*(.*)$/).list) { const t = parseTable(f.lines); pg.fill.push(t ? { slot: f.m[1], label: f.m[2].trim(), table: t } : { slot: f.m[1], label: f.m[2].trim(), lines: parseList(f.lines) }); }
    } else if (/要点|正文|内容/.test(h)) pg.bullets = parseList(body);
    else if (/案例/.test(h)) pg.cases = parseList(body);
    else if (/表格/.test(h)) pg.table = parseTable(body);
    else if (/讲解|备注/.test(h)) pg.notes = body.join('\n').trim();
    else if (/依据|来源|出处/.test(h)) pg.sources = parseList(body).map((x) => x.text);
  }
  return pg;
}
function parseContentMd(md) {
  const lines = String(md || '').replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
  const warnings = [];
  const { pre, list } = blocks(lines, /^##\s*第\s*(\d+)\s*页\s*(?:[｜|:：]\s*(.*))?$/);
  const t = pre.map((l) => l.match(/^#\s+(.*)$/)).find(Boolean);
  const c = { title: t ? t[1].trim() : '', pages: list.map((b) => parsePage(b.m, b.lines)) };
  for (const pg of c.pages) {
    if (!pg.title) warnings.push(`第 ${pg.no} 页没有标题`);
    if (!['title', 'section', 'end', 'titleOnly', 'blank'].includes(pg.layout) && !pg.bullets.length && !pg.cases.length && !pg.table && pg.visual !== 'fill') warnings.push(`第 ${pg.no} 页没有要点、案例或表格`);
  }
  if (!c.pages.length) warnings.push('没有找到任何页面（每页以“## 第 N 页｜标题”开头）');
  return { content: c, warnings };
}
/** 替换 content.md 中某一页的块（保留其他页的手工修改）；没有该页时按页码插入 */
function replacePageBlock(md, pg) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const re = /^##\s*第\s*(\d+)\s*页/;
  const heads = lines.map((l, i) => { const m = l.match(re); return m ? { i, no: +m[1] } : null; }).filter(Boolean);
  const block = pageToMd(pg).replace(/\n+$/, '').split('\n').concat('');
  const at = heads.find((h) => h.no === pg.no);
  if (at) {
    const next = heads.find((h) => h.i > at.i);
    lines.splice(at.i, (next ? next.i : lines.length) - at.i, ...block);
  } else {
    const after = heads.find((h) => h.no > pg.no);
    if (after) lines.splice(after.i, 0, ...block); else { if (lines.length && lines[lines.length - 1].trim()) lines.push(''); lines.push(...block); }
  }
  return lines.join('\n');
}

// ---------- 离线拆解（大模型不可用时的回退，也是测试替身） ----------
const CASE_RE = /案例|客户|实践|标杆|成功经验|示范|携手|合作伙伴|上线后|投运/;
const END_RE = /^(谢谢|感谢|thank|q\s*&\s*a|问答|结束)/i;
function slideKind(info, s, i, n) {
  const lay = s.layout ? info.layouts[s.layout - 1] : null;
  const body = s.shapes.filter((x) => x.text && x.text !== s.title).map((x) => x.text).join('\n');
  if (i === 0) return 'title';
  if (i === n - 1 && (END_RE.test(s.title || '') || body.length < 30 && END_RE.test(body))) return 'end';
  if (lay && lay.kind && lay.kind !== 'content') return lay.kind;
  if (lay && lay.type === 'secHead') return 'section';
  if (body.length < 25 && !s.tables && !s.charts && !s.pics) return 'section';
  return 'content';
}
/** 每页给大模型 / 离线拆解看的文字 */
function slideBrief(info, s) {
  const body = s.shapes.filter((x) => x.text && x.text !== s.title).map((x) => x.text).join('\n');
  const lay = s.layout ? info.layouts[s.layout - 1] : null;
  return `## ${s.ref && s.ref !== s.no ? `第 ${s.no} 页（原 PPT 第 ${s.ref} 页）` : `原第 ${s.no} 页`}｜${s.title || '（无标题）'}\n版式：${lay ? `${lay.name || lay.type}${lay.kind ? `（${lay.kind}）` : ''}` : '-'}${s.tables ? `；表格 ${s.tables}` : ''}${s.charts ? `；图表 ${s.charts}` : ''}${s.pics ? `；图片 ${s.pics}` : ''}\n${oneLine(body, 1200)}${s.notes ? `\n讲解词：${oneLine(s.notes, 500)}` : ''}`;
}
function heuristicPages(info, topic, slides = info.slides) {
  const n = info.slides.length;
  return slides.map((s) => {
    const i = info.slides.indexOf(s);
    const kind = slideKind(info, s, i, n);
    const lines = s.shapes.filter((x) => x.text && !x.chart && x.text !== s.title).flatMap((x) => x.text.split('\n')).map((x) => x.trim()).filter(Boolean);
    const focus = kind === 'title' ? `点题：${oneLine(topic, 60)}` : kind === 'end' ? '结束与致谢' : oneLine(lines.slice(0, 2).join('；') || s.title, 80);
    const asks = [];
    if (kind === 'content' || kind === 'twoContent' || kind === 'comparison') {
      asks.push(`围绕“${oneLine(topic, 40)}”重写本页：${oneLine(s.title || focus, 40)}`);
      if (lines.length) asks.push(`保持原页的结构（约 ${Math.min(6, lines.length)} 条要点），每条要点给出依据`);
      if (s.tables) asks.push('用表格对比关键数据，注明数据来源');
      if (s.charts) asks.push('把关键数据写进表格并画成图表（呈现写 chart）；数据来自原页图表、Wiki / 资料库，不编造');
    } else if (kind === 'title') asks.push('标题点明主题，副标题写清对象与场合');
    else if (kind === 'section') asks.push('章节名简短，概括本章要讲的内容');
    const cases = kind === 'title' || kind === 'end' || kind === 'section' ? [] : lines.filter((l) => CASE_RE.test(l)).slice(0, 2).map((l) => ({ name: oneLine(l, 40), use: '换成与主题相关的同类案例（从 Wiki / 资料库中找）' }));
    return { no: s.no, title: kind === 'title' ? oneLine(topic, 30) : s.title || `第 ${s.no} 页`, section: '', layout: kind, rhythm: rhythmOf(kind), ref: s.ref || s.no, focus, asks, cases };
  });
}
const GENERIC = [['title', '封面', '开篇'], ['content', '目录', '开篇'], ['content', '背景与挑战', '为什么'], ['content', '目标与思路', '为什么'], ['content', '方案概述', '怎么做'], ['twoContent', '关键能力', '怎么做'], ['content', '典型案例', '效果'], ['content', '价值与收益', '效果'], ['content', '下一步计划', '下一步'], ['end', '谢谢', '结尾']];
function frameworkOf(pages) {
  const sections = [];
  for (const pg of pages) {
    const name = pg.section || (pg.layout === 'title' ? '开篇' : pg.layout === 'end' ? '结尾' : '正文');
    const last = sections[sections.length - 1];
    if (last && last.name === name) last.to = pg.no; else sections.push({ name, from: pg.no, to: pg.no, goal: '' });
  }
  return sections;
}
/** 离线拆解：按原 PPT 逐页给出框架、重心与要求、案例；空模板时给一个通用框架 */
function heuristicDecompose(info, { topic, requirement, methods = [], methodTitles = null, learned = null }) {
  let pages;
  if ((info.slides || []).length >= 2) {
    pages = heuristicPages(info, topic);
    let cur = '开篇';
    for (const pg of pages) { if (pg.layout === 'section') cur = pg.title; else if (pg.layout === 'end') cur = '结尾'; else if (pg.layout !== 'title' && cur === '开篇') cur = '正文'; pg.section = cur; }
  } else if (learned && learned.length) { // v3.40 空模板：用同类 PPT 的故事线
    pages = learned.map((p) => ({ ...p, rhythm: rhythmOf(p.layout), asks: [...p.asks] }));
    for (const p of pages) p.section = p.layout === 'title' || p.title === '目录' ? '开篇' : p.layout === 'end' ? '结尾' : p.section || '正文';
  } else {
    pages = GENERIC.map(([layout, title, section], i) => ({ no: i + 1, title: i === 0 ? oneLine(topic, 30) : title, section, layout, rhythm: rhythmOf(layout), ref: null, focus: title, asks: layout === 'content' || layout === 'twoContent' ? [`围绕“${oneLine(topic, 40)}”写“${title}”，3~5 条要点，每条有依据`] : [], cases: title === '典型案例' ? [{ name: '与主题相关的客户案例', use: '从 Wiki / 资料库中找 1~2 个' }] : [] }));
  }
  // v3.26 按整体方法补上方法要求：封面钩子、结尾收束、正文页的写法
  const h = methodHints(methods);
  for (const pg of pages) {
    const add = (a) => { if (a && !pg.asks.includes(a)) pg.asks.push(a); };
    if (pg.layout === 'title') add(h.coverAsk);
    else if (pg.layout === 'end') add(h.endAsk);
    else if (pg.layout !== 'section') add(h.ask);
  }
  const contract = methods.length ? { audience: '', purpose: h.purpose, outcome: '', message: oneLine(topic, 120), context: '', afterlife: '' } : null;
  return { title: oneLine(topic, 40), topic, requirement, methods, methodTitles, reading: h.reading, contract, storyline: info.name ? `借鉴《${info.name}》的框架，围绕“${oneLine(topic, 60)}”重新组织内容。` : `围绕“${oneLine(topic, 60)}”组织内容。`, sections: frameworkOf(pages), pages };
}

// ---------- content → buildDeck 规格 ----------
function twoColumnLayout(info) {
  const l = (info.layouts || []).find((x) => (LAYOUT_KINDS.twoContent || []).includes(x.type)) || (info.layouts || []).find((x) => x.placeholders.filter((p) => BODY_PH.has(p.type)).length >= 2);
  return l || null;
}
/** v3.35 “原页”呈现的页换成别的视觉风格时：槽位内容 → 要点 / 表格 */
function unfill(pg) {
  if (!(pg.fill || []).length) return { ...pg, visual: '' };
  const bullets = [...(pg.bullets || [])]; let table = pg.table; let chart = false;
  for (const f of pg.fill) {
    if (f.table) { if (!table) { table = f.table; chart = f.kind === 'chart' || !!require('./pptchart').chartOf(f.table); } else for (const r of f.table.rows) bullets.push({ text: r.filter(Boolean).join('；'), level: 0 }); continue; }
    if (f.label && f.lines.length > 1) bullets.push({ text: f.label.replace(/[：:]$/, ''), level: 0 }, ...f.lines.map((x) => ({ text: x.text, level: Math.min(4, x.level + 1) })));
    else bullets.push(...f.lines.map((x, i) => ({ text: f.label && !i ? `${f.label.replace(/[：:]$/, '')}：${x.text}` : x.text, level: x.level })));
  }
  return { ...pg, visual: chart ? 'chart' : '', bullets, table, fill: [] };
}
function contentToSpec(c, info, opts = {}) {
  // opts.keep = 沿用模板设计：“原页”呈现的页直接在模板原页上填充；rename = 案例对象名 → 新对象名
  const fillOf = (pg) => {
    if (pg.visual !== 'fill') return null;
    const src = opts.keep && pg.ref ? (info.slides || []).find((s) => s.no === pg.ref) : null;
    if (!src) return null;
    return { from: pg.ref, title: pg.title || '', ...(pg.subtitle ? { subtitle: pg.subtitle } : {}), ...(pg.section ? { section: pg.section } : {}), fill: pg.fill || [], promptKeys: src.promptKeys || [], rename: opts.rename || [], notes: [String(pg.notes || '').trim(), (pg.sources || []).length ? `依据：\n${pg.sources.map((x) => `- ${x}`).join('\n')}` : ''].filter(Boolean).join('\n\n') };
  };
  const fills = (c.pages || []).map(fillOf);
  if (fills.some(Boolean) || (c.pages || []).some((pg) => pg.visual === 'fill')) {
    const rest = contentToSpec({ ...c, pages: c.pages.map((pg) => (pg.visual === 'fill' ? unfill(pg) : pg)) }, info, { ...opts, keep: false });
    return { ...rest, slides: rest.slides.map((s, i) => fills[i] || s) };
  }
  if (opts.design !== false) {
    // v3.31 版面组件：要点 / 案例 / 表格原样交给 pptvisual，由“呈现”或内容自动决定版面
    const slides = (c.pages || []).map((pg) => {
      let layout = pg.layout || 'content';
      if ((layout === 'titleOnly' || layout === 'blank') && ((pg.bullets || []).length || (pg.cases || []).length || pg.table)) layout = 'content';
      const notes = [String(pg.notes || '').trim(), (pg.sources || []).length ? `依据：${pg.sources.join('；')}` : ''].filter(Boolean).join('\n\n');
      const s = { layout, title: pg.title || '', notes };
      if (pg.visual) s.visual = pg.visual;
      if (pg.subtitle) s.subtitle = pg.subtitle;
      if (pg.section) s.section = pg.section;
      if ((pg.bullets || []).length) s.bullets = pg.bullets.map((x) => ({ ...x }));
      if ((pg.cases || []).length) s.cases = pg.cases.map((x) => ({ ...x }));
      if (pg.table && (pg.table.header || []).length) s.table = pg.table;
      return s;
    });
    return { title: c.title || '新 PPT', slides };
  }
  const two = twoColumnLayout(info);
  const slides = (c.pages || []).map((pg) => {
    let layout = pg.layout || 'content';
    // 仅标题 / 空白版式没有正文占位符：有要点、案例或表格时改用标题和内容
    if ((layout === 'titleOnly' || layout === 'blank') && ((pg.bullets || []).length || (pg.cases || []).length || pg.table)) layout = 'content';
    let bullets = (pg.bullets || []).map((x) => ({ ...x }));
    let bullets2 = [];
    const cases = (pg.cases || []).map((x) => ({ ...x }));
    if (cases.length) {
      if ((layout === 'twoContent' || layout === 'comparison' || layout === 'content') && two && bullets.length) { layout = layout === 'content' ? 'twoContent' : layout; bullets2 = [{ text: '案例', level: 0 }, ...cases.map((x) => ({ ...x, level: x.level + 1 }))]; }
      else bullets = [...bullets, { text: '案例', level: 0 }, ...cases.map((x) => ({ ...x, level: x.level + 1 }))];
    } else if ((layout === 'twoContent' || layout === 'comparison') && bullets.length >= 2) {
      const tops = bullets.map((x, i) => (x.level === 0 ? i : -1)).filter((i) => i >= 0);
      const cut = tops[Math.ceil(tops.length / 2)] ?? Math.ceil(bullets.length / 2);
      bullets2 = bullets.slice(cut); bullets = bullets.slice(0, cut);
    }
    const notes = [String(pg.notes || '').trim(), (pg.sources || []).length ? `依据：${pg.sources.join('；')}` : ''].filter(Boolean).join('\n\n');
    const s = { layout, title: pg.title || '', notes };
    if (pg.subtitle) s.subtitle = pg.subtitle;
    if (pg.section) s.section = pg.section;
    if (bullets.length) s.bullets = bullets;
    if (bullets2.length) s.bullets2 = bullets2;
    if (pg.table && (pg.table.header || []).length) s.table = pg.table;
    return s;
  });
  return { title: c.title || '新 PPT', slides };
}

// ---------- 生成后检查（DSH office-pptx：Check and deliver） ----------
// 版面组件会重排文字（数字与标签分开、“：”拆成标题与说明）：按二字组 / 字覆盖率判断要点是否出现在页面中
const PUNCT = /[，,；;。:：、（）()“”"'→\-–—·/|]/g;
function coverage(t, normText) {
  const a = [...flat(t).replace(PUNCT, '')];
  const page = String(normText).replace(PUNCT, '');
  if (a.length < 2) return page.includes(a.join('')) ? 1 : 0;
  let hit = 0;
  for (let i = 0; i < a.length - 1; i++) if (page.includes(a[i] + a[i + 1])) hit++;
  const chars = new Set(page);
  const ch = a.filter((c) => chars.has(c)).length / a.length;
  return Math.max(hit / (a.length - 1), ch >= 0.85 ? 0.8 : 0);
}
function checkDeck(outline, c, opts = {}) {
  const items = [];
  const add = (level, no, text) => items.push({ level, no, text });
  const pages = c.pages || [];
  if (outline.length !== pages.length) add('error', null, `页数不一致：内容 ${pages.length} 页，生成的 PPT ${outline.length} 页`);
  const titles = outline.map((s) => s.title || '');
  const dup = new Map();
  outline.forEach((s, i) => {
    const pg = pages[i] || {};
    const no = s.no;
    if (pg.visual === 'fill' && opts.keep) { if (pg.notes && !String(s.notes || '').trim()) add('warn', no, '讲解词没有写入（模板没有备注母版）'); return; }
    if (pg.title && flat(s.title) !== flat(pg.title)) add('warn', no, `标题与内容不一致：应为“${oneLine(pg.title, 40)}”，实际“${oneLine(s.title, 40)}”（模板版式可能没有标题占位符）`);
    if (!s.title) add('warn', no, '没有标题');
    const k = flat(s.title); if (k) dup.set(k, [...(dup.get(k) || []), no]);
    const kind = pg.layout || 'content';
    const text = String(s.text || '');
    if (!['title', 'section', 'end', 'titleOnly', 'blank'].includes(kind) && !text.trim()) add('warn', no, '正文为空（内容没有写进版式的正文占位符）');
    else { const nt = flat(text); const miss = (pg.bullets || []).concat(pg.cases || []).filter((x) => !nt.includes(flat(x.text).slice(0, 12)) && coverage(x.text, nt) < 0.8); if (miss.length && text.trim()) add('warn', no, `${miss.length} 条要点没有出现在生成的页面中（版式的占位符不够）`); else if (miss.length) add('warn', no, '要点没有写进页面（所选版式没有正文占位符）'); }
    const tops = (pg.bullets || []).filter((x) => x.level === 0).length;
    if (tops > 7) add('warn', no, `要点 ${tops} 条，可能放不下（建议 ≤ 6 条或拆成两页）`);
    const long = (pg.bullets || []).concat(pg.cases || []).filter((x) => x.text.length > 60);
    if (long.length) add('warn', no, `${long.length} 条要点超过 60 字，可能溢出文本框`);
    if (text.length > 900) add('warn', no, `正文 ${text.length} 字，文字偏多`);
    if (pg.notes && !String(s.notes || '').trim()) add('warn', no, '讲解词没有写入（模板没有备注母版）');
    if (!pg.notes && !['title', 'end', 'section'].includes(kind)) add('info', no, '没有讲解词');
    if (!['title', 'end', 'section'].includes(kind) && !(pg.sources || []).length) add('info', no, '没有写依据（来源）');
  });
  for (const [, nos] of dup) if (nos.length > 1) add('warn', nos[0], `标题重复：第 ${nos.join('、')} 页`);
  // v3.31 版面：正文页大多是文字列表时提醒（要点按“短标题：说明”、数字、流程等写法组织即可画成卡片 / 数字 / 流程）
  const vis = opts.visuals || [];
  const bodyIdx = pages.map((pg, i) => (['title', 'section', 'end', 'titleOnly', 'blank'].includes(pg.layout || 'content') ? -1 : i)).filter((i) => i >= 0 && vis[i]);
  const plainN = bodyIdx.filter((i) => vis[i] === 'bullets').length;
  if (bodyIdx.length >= 4 && plainN / bodyIdx.length > 0.6) add('info', null, `${bodyIdx.length} 个正文页中有 ${plainN} 页是文字列表：可在 content.md 的“- 呈现：”中选卡片 / 数字 / 流程 / 时间线 / 分层，或按对应写法改写要点`);
  for (let i = 1; i < bodyIdx.length - 1; i++) { const a = vis[bodyIdx[i - 1]], b = vis[bodyIdx[i]], c = vis[bodyIdx[i + 1]]; if (a === b && b === c && a !== 'bullets' && bodyIdx[i + 1] - bodyIdx[i - 1] === 2) { add('info', pages[bodyIdx[i]].no, `连续 3 页都是“${(VNAMES[a] || a)}”版面，可换一种呈现`); break; } }
  if (opts.insight) insightChecks(outline, pages, opts.insight, add);
  methodChecks(pages, opts, add);
  if (opts.style) require('./pptstyle').styleChecks(pages, opts.style, add);
  return { ok: !items.some((x) => x.level === 'error'), errors: items.filter((x) => x.level === 'error').length, warns: items.filter((x) => x.level === 'warn').length, items, titles };
}
/** v3.35 洞察报告检查：提示词 / 案例对象残留、数字出处、待补充、外部资料。ins = { prompts: Map(序号 → [提示词]), caseSubjects, subject, evidence: (页) → 文字, requirement, caseText: (页) → 文字, web } */
function insightChecks(outline, pages, ins, add) {
  const wi = require('./workinsight');
  let gaps = 0; const gapPages = [];
  outline.forEach((s, i) => {
    const pg = pages[i]; if (!pg) return;
    const text = `${s.title || ''}\n${s.text || ''}`, f = flat(text);
    const left = (ins.prompts.get(pg.no) || []).filter((p) => flat(p.text).length >= 6 && f.includes(flat(p.text)));
    if (left.length) add('error', s.no, `页面上还留着 ${left.length} 条提示词：“${oneLine(left[0].text, 40)}”`);
    const cs = (ins.caseSubjects || []).find((x) => f.includes(flat(x)) && !flat(ins.subject).includes(flat(x)));
    if (cs) add('error', s.no, `页面上还有案例对象的名字“${cs}”`);
    for (const x of wi.pageIssues(pg, { prompts: [], evidence: ins.evidence(pg), requirement: ins.requirement, caseText: ins.caseText(pg), subject: ins.subject })) if (/^(casenum|number)$/.test(x.code)) add(x.code === 'casenum' ? 'error' : 'warn', s.no, x.text.replace(/。请.*$/, ''));
    const n = (text.match(/待补充/g) || []).length; if (n) { gaps += n; gapPages.push(s.no); }
  });
  if (gaps) add('info', null, `“待补充”${gaps} 处（第 ${gapPages.join('、')} 页）：资料中没有找到，可在 资料.md 中补充后单页重写`);
  if (ins.wantWeb && !ins.web) add('info', null, '本次没有外部资料：在“工作模式设置”中允许联网并填写搜索地址后，可重新检索');
}
// v3.26 按整体方法检查（PPT Master：封面钩子、结尾收束、事实溯源、页面节奏；金字塔 / 咨询 / 断言—证据：标题写结论）
const TOPIC_TITLE = /^(.{0,6})(介绍|概述|概况|简介|背景|现状|情况|方案|总结|小结|分析|规划|计划|目录|议程|问题|挑战|思路|架构|能力|优势|价值|案例|展望)$/;
const NUM_RE = /\d+(?:\.\d+)?\s*(?:%|％|倍|亿|万|千|百万|元|美元|人|家|个|项|台|小时|分钟|天)/;
const VERBISH = /[是有将把让使达提降增减超低高快慢少多升跌占由从被实现完成成为需要应该可以]|\d/;
function methodChecks(pages, opts, add) {
  const ms = (opts.methods || []).map(String);
  if (!ms.length) return;
  const base = ms.includes('ppt-master');
  const assertive = ms.some((n) => ['pyramid-principle', 'consulting-action-title', 'assertion-evidence'].includes(n));
  const tag = (n) => (opts.methodTitles && opts.methodTitles[n]) || n;
  const body = (pg) => !['title', 'section', 'end', 'titleOnly', 'blank'].includes(pg.layout || 'content');
  if (base && pages.length) {
    const first = pages[0];
    if (!first.subtitle && String(first.title || '').length <= 6) add('info', first.no, `封面没有钩子：标题很短且没有副标题，可用一句最有力的主张 / 数字作标题、完整名称放副标题（${tag('ppt-master')}）`);
    const last = pages[pages.length - 1];
    if (pages.length > 1 && END_RE.test(String(last.title || '').trim()) && !last.subtitle && !(last.bullets || []).length) add('info', last.no, `结尾只有致谢：建议写要带走的结论或行动号召（${tag('ppt-master')}）`);
    for (const pg of pages) {
      const txt = [(pg.bullets || []).concat(pg.cases || []).map((x) => x.text).join(' '), pg.table ? JSON.stringify(pg.table) : ''].join(' ');
      if (!opts.insight && NUM_RE.test(txt) && !(pg.sources || []).length && !/示意|预测|目标|假设|待补充/.test(txt)) add('warn', pg.no, `有数字但没有写依据：外部数字要写出处，示意数字要标“示意”（${tag('ppt-master')}）`);
    }
    let run = [];
    const flush = () => { if (run.length >= 6) add('info', run[0], `第 ${run[0]}–${run[run.length - 1]} 页连续 ${run.length} 页信息密集，可考虑插入章节页 / 留白页或合并（${tag('ppt-master')}：页面节奏）`); run = []; };
    for (const pg of pages) { if (body(pg) && ((pg.bullets || []).filter((x) => x.level === 0).length >= 5 || pg.table)) run.push(pg.no); else flush(); }
    flush();
  }
  if (assertive) {
    const which = ms.find((n) => ['pyramid-principle', 'consulting-action-title', 'assertion-evidence'].includes(n));
    for (const pg of pages) {
      const t = String(pg.title || '').trim();
      if (body(pg) && t && (TOPIC_TITLE.test(t) || (t.length <= 8 && !VERBISH.test(t)))) add('info', pg.no, `标题“${oneLine(t, 20)}”是话题而不是结论，建议改为一句判断（${tag(which)}）`);
    }
  }
  if (ms.includes('keynote-showcase') || ms.includes('pitch-deck')) {
    const which = ms.includes('keynote-showcase') ? 'keynote-showcase' : 'pitch-deck';
    for (const pg of pages) { const tops = (pg.bullets || []).filter((x) => x.level === 0).length; if (body(pg) && tops > 4) add('info', pg.no, `要点 ${tops} 条：演讲型每页只突出一个观点，细节放讲解词（${tag(which)}）`); }
  }
}
function checkMd(r, file) {
  const L = [`# 生成检查：${file}`, '', `- 页数：${r.titles.length}`, `- 错误 ${r.errors} 条，提醒 ${r.warns} 条`, '', '## 标题串读（只读标题能否讲清整个故事）', '', ...r.titles.map((t, i) => `${i + 1}. ${t || '（无标题）'}`), ''];
  if (r.items.length) { L.push('## 检查项', ''); for (const x of r.items) L.push(`- [${{ error: '错误', warn: '提醒', info: '信息' }[x.level]}]${x.no ? ` 第 ${x.no} 页` : ''}：${x.text}`); L.push(''); }
  return L.join('\n');
}

/** 大模型 write_page 的参数 → content 的一页 */
function pageFromTool(a, planPage) {
  const items = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => {
    if (x && typeof x === 'object') return { text: oneLine(x.text, 400), level: Math.max(0, Math.min(4, Number(x.level) || 0)) };
    const s = String(x ?? ''); const m = s.match(/^(\s*)/); return { text: oneLine(s.replace(/^\s*[-*•]\s*/, ''), 400), level: Math.min(4, Math.floor((m ? m[1].length : 0) / 2)) };
  }).filter((x) => x.text);
  const t = a.table && Array.isArray(a.table.header) && a.table.header.length ? { header: a.table.header.map((x) => oneLine(x, 60)), rows: (Array.isArray(a.table.rows) ? a.table.rows : []).slice(0, 20).map((r) => (Array.isArray(r) ? r : [r]).map((x) => oneLine(x, 120))) } : null;
  // 两栏对比：第二栏接在第一栏后面（每栏以短标题开头），版面按顶层条目平分为两栏
  const b2 = items(a.bullets2);
  const bl = items(a.bullets).concat(b2);
  const vis = normVisual(a.visual || planPage.visual || '') || (b2.length ? 'compare' : '');
  const fill = (Array.isArray(a.fill) ? a.fill : []).map((f) => {
    if (!f || f.slot == null) return null;
    const ft = f.table && Array.isArray(f.table.rows) ? { header: (Array.isArray(f.table.header) ? f.table.header : []).map((x) => oneLine(x, 60)), rows: f.table.rows.slice(0, 20).map((r) => (Array.isArray(r) ? r : [r]).map((x) => oneLine(x, 300))) } : null;
    return { slot: String(f.slot).replace(/^\[|\]$/g, ''), label: '', ...(ft && ft.rows.length ? { table: ft } : { lines: items(f.lines != null ? f.lines : f.text) }) };
  }).filter((f) => f && (f.table || f.lines.length));
  if (fill.length) return { no: planPage.no, title: oneLine(a.title || planPage.title, 80), subtitle: oneLine(a.subtitle || '', 200), layout: normLayout(a.layout || planPage.layout || 'content'), visual: 'fill', ref: planPage.ref, section: oneLine(planPage.section || '', 40), fill, bullets: [], cases: [], table: null, notes: String(a.notes || '').trim().slice(0, 3000), sources: srcOf(a) };
  return { no: planPage.no, title: oneLine(a.title || planPage.title, 60), subtitle: oneLine(a.subtitle || '', 200), layout: normLayout(a.layout || planPage.layout || 'content'), visual: vis === 'auto' ? '' : vis, section: oneLine(a.section || planPage.section || '', 40), bullets: bl, cases: items(a.cases), table: t, notes: String(a.notes || '').trim().slice(0, 3000), sources: srcOf(a) };
}
const srcOf = (a) => (Array.isArray(a.sources) ? a.sources : a.sources ? [a.sources] : []).map((x) => oneLine(x, 200)).filter(Boolean).slice(0, 12);

// ---------- v3.27 original.md：上传 PPT 中所选页面的文字（可编辑），拆解与撰写以它为准 ----------
const ORIG_HEAD_RE = /^##\s*第\s*(\d+)\s*[页节](?:[：:]\s*(.*))?\s*$/;
const ORIG_NOTES_RE = /^###\s*(?:🗣\s*)?备注（讲解词）\s*$/;
/** pages = [{ no, md }]（md 为 markdown.slideToMd 的结果） */
function originalToMd({ name, source, total, pages }) {
  const L = [`# 原始内容：${name}`, '', `- 来源：${source}`, `- 选择的页：${pages.map((p) => p.no).join('、') || '（无）'}（共 ${total} 页，选了 ${pages.length} 页）`, '- 说明：拆解与撰写以本文件为准，可直接修改文字、删除不需要的页；每页以“## 第 N 页：标题”开头（N 为原 PPT 页码）。', ''];
  for (const p of pages) L.push(String(p.md || `## 第 ${p.no} 页\n`).trim(), '');
  return L.join('\n');
}
function parseOriginalMd(text) {
  const pages = [];
  const warnings = [];
  let cur = null, inNotes = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = ORIG_HEAD_RE.exec(raw.trim());
    if (m) { cur = { no: Number(m[1]), title: (m[2] || '').trim(), body: [], notes: [] }; pages.push(cur); inNotes = false; continue; }
    if (!cur) continue;
    if (ORIG_NOTES_RE.test(raw.trim())) { inNotes = true; continue; }
    if (/^<sub>.*<\/sub>$/.test(raw.trim())) continue;
    (inNotes ? cur.notes : cur.body).push(raw);
  }
  const seen = new Set();
  for (const p of pages) {
    p.body = p.body.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    p.notes = p.notes.join('\n').trim().replace(/^_（无备注）_$/, '');
    if (seen.has(p.no)) warnings.push(`第 ${p.no} 页出现了不止一次`);
    seen.add(p.no);
  }
  if (!pages.length) warnings.push('original.md 中没有找到“## 第 N 页：标题”形式的页面');
  return { pages, warnings };
}
/** Markdown 正文 → 纯文字行（去掉列表符号、标题符号、表格分隔） */
function mdPlain(body) {
  return String(body || '').split('\n').map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '').trim())
    .filter((l) => l && !/^\|?\s*-{3,}/.test(l)).map((l) => (l.startsWith('|') ? l.replace(/^\||\|$/g, '').split('|').map((x) => x.trim()).join(' / ') : l)).join('\n');
}
/** 用 original.md 替换模板分析结果中的页面：按 original.md 的顺序重新编号（ref = 原页码），文字取 original.md */
function applyOriginal(info, orig) {
  const byNo = new Map((info.slides || []).map((s) => [s.no, s]));
  const slides = orig.pages.map((o, i) => {
    const s = byNo.get(o.no) || { layout: null, shapes: [], notes: '', pics: 0, charts: 0, tables: 0 };
    const title = o.title || s.title || '';
    const body = mdPlain(o.body);
    return { ...s, no: i + 1, ref: o.no, title, shapes: [{ id: 't', ph: 'title', text: title }, ...(body ? [{ id: 'b', ph: null, text: body }] : [])], notes: o.notes };
  });
  return { ...info, slides };
}

module.exports = { CONTRACT, READING, RHYTHM, normReading, normRhythm, rhythmOf, normLayout, layoutText, parseList, listMd, tableMd, parseTable, planToMd, parsePlanMd, pageToMd, contentToMd, parseContentMd, replacePageBlock, heuristicDecompose, heuristicPages, frameworkOf, slideBrief, contentToSpec, originalToMd, parseOriginalMd, applyOriginal, mdPlain, checkDeck, checkMd, pageFromTool, twoColumnLayout };
