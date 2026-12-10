// 业务与技术全景图: per topic, a profile built from the baseline material and all past updates — business modules and
// ICT modules (by technical layer), confirmed facts with their sources, layered comments, and gaps left blank.
// “更新” adds what was collected since the last build on top of the previous version; “重建” starts over.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { all, get, run, now, parseJson } from './db.js';
import { runTask, models } from './ai.js';
import { getSettings } from './settings.js';
import { termsOf } from './monitor.js';
import { wsDir, SUB } from './workspace.js';
import { log } from './log.js';

const require = createRequire(import.meta.url);
export const TASK = 'panorama';
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const MAX_ITEMS = 160;

function material(topicId, sinceId = 0) {
  // updates the AI judged relevant first, then documents and articles of the baseline, newest first
  return all(`SELECT i.id, i.kind, i.title, i.summary, COALESCE(i.published_at, i.first_seen) date, s.name source, i.ai_relevant, i.is_baseline
    FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = ? AND s.deleted_at IS NULL AND i.change_type != 'filtered' AND i.id > ?
    ORDER BY (i.ai_relevant = 1) DESC, (i.kind IN ('doc', 'article')) DESC, COALESCE(i.published_at, i.first_seen) DESC LIMIT ?`, topicId, sinceId, MAX_ITEMS);
}

export function read(topicId) {
  const p = get('SELECT * FROM panoramas WHERE topic_id = ?', topicId);
  const lastId = get('SELECT MAX(id) m FROM items WHERE topic_id = ?', topicId)?.m || 0;
  if (!p) return { data: null, pending: get("SELECT COUNT(*) n FROM items WHERE topic_id = ? AND change_type != 'filtered'", topicId).n };
  const data = parseJson(p.data, null);
  // the items a module or comment refers to, for the “数据源” panel
  const ids = new Set();
  for (const m of [...(data?.business || []), ...(data?.ict || [])]) for (const f of m.facts || []) for (const r of f.refs || []) ids.add(r);
  for (const c of data?.comments || []) for (const r of c.refs || []) ids.add(r);
  const items = {};
  for (const id of ids) { const i = get('SELECT i.id, i.title, i.url, i.kind, COALESCE(i.published_at, i.first_seen) date, s.name source, i.file_path FROM items i JOIN sources s ON s.id = i.source_id WHERE i.id = ?', id); if (i) items[id] = { ...i, url: i.url.replace(/#changed-\d+$/, '') }; }
  return { data, items, lang: p.lang, engine: p.engine, item_count: p.item_count, updated_at: p.updated_at, created_at: p.created_at,
    pending: get("SELECT COUNT(*) n FROM items WHERE topic_id = ? AND id > ? AND change_type != 'filtered'", topicId, p.last_item_id).n, lastId };
}

/** mode: 'update' (default; adds new material to the previous version) or 'rebuild' */
export async function build(topicId, { mode = 'update', traceId, signal } = {}) {
  const t = get('SELECT * FROM topics WHERE id = ? AND deleted_at IS NULL', topicId); if (!t) throw bad('任务不存在', 404);
  const prev = mode === 'update' ? get('SELECT * FROM panoramas WHERE topic_id = ?', topicId) : null;
  const items = material(topicId, prev ? prev.last_item_id : 0);
  if (!items.length && prev) return { ...read(topicId), unchanged: true };
  if (!items.length) throw bad('还没有可用的资料：请先建立基线');
  const lang = getSettings().lang || 'zh';
  const input = {
    topic: t.name, description: t.description, terms: termsOf(topicId), lang,
    vendors: all("SELECT term FROM terms WHERE topic_id = ? AND role = 'vendor' AND deleted_at IS NULL", topicId).map((x) => x.term),
    sources: all("SELECT name, summary FROM sources WHERE topic_id = ? AND deleted_at IS NULL AND summary != ''", topicId),
    items: items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, summary: i.summary, source: i.source, date: i.date })),
    previous: prev ? parseJson(prev.data, null) : null,
  };
  const r = await runTask(TASK, input, { traceId, signal });
  const data = r.result;
  // keep only refs to items of this topic
  const valid = new Set(all('SELECT id FROM items WHERE topic_id = ?', topicId).map((x) => x.id));
  for (const m of [...data.business, ...data.ict]) for (const f of m.facts) f.refs = f.refs.filter((x) => valid.has(x));
  for (const c of data.comments) c.refs = c.refs.filter((x) => valid.has(x));
  const lastId = get('SELECT MAX(id) m FROM items WHERE topic_id = ?', topicId)?.m || 0;
  const count = (prev?.item_count || 0) + items.length;
  const ts = now();
  run(`INSERT INTO panoramas(topic_id, data, lang, engine, item_count, last_item_id, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(topic_id) DO UPDATE SET data = excluded.data, lang = excluded.lang, engine = excluded.engine, item_count = excluded.item_count, last_item_id = excluded.last_item_id, updated_at = excluded.updated_at`,
  topicId, JSON.stringify(data), lang, r.engine || models.status(TASK).engine || '', mode === 'rebuild' ? items.length : count, lastId, ts, ts);
  log('info', 'panorama', `全景图${prev ? '更新' : '建立'}：${t.name}（资料 ${items.length} 条；业务模块 ${data.business.length}，技术模块 ${data.ict.length}，已确认 ${[...data.business, ...data.ict].filter((m) => m.status !== 'unknown').length}）`, { topicId });
  writeFiles(topicId);
  return read(topicId);
}

/** 生成/全景图.md in the task space (the data itself is part of 数据/panorama.json via the task-space writer). */
function writeFiles(topicId) {
  try {
    const t = get('SELECT * FROM topics WHERE id = ?', topicId); const dir = wsDir(t); if (!dir) return;
    fs.mkdirSync(path.join(dir, SUB.gen), { recursive: true });
    fs.writeFileSync(path.join(dir, SUB.gen, '全景图.md'), toMarkdown(topicId));
    const p = get('SELECT * FROM panoramas WHERE topic_id = ?', topicId);
    if (p) fs.writeFileSync(path.join(dir, SUB.data, 'panorama.json'), JSON.stringify({ lang: p.lang, engine: p.engine, item_count: p.item_count, updated_at: p.updated_at, data: parseJson(p.data, null) }, null, 2));
  } catch (e) { log('warn', 'panorama', `写入全景图文件失败：${e.message}`, { topicId }); }
}
// ---------------------------------------------------------------- export
const L = {
  zh: { title: '业务与技术全景图', overview: '概述', business: '业务领域', ict: 'ICT 技术领域', comments: '分析评论', gaps: '待确认', sources: '数据源', status: { known: '已确认', partial: '部分确认', unknown: '待补充' }, vendors: '相关厂商', layer: '技术层', none: '（暂无确认信息）', level: ['', '整体', '领域', '模块'] },
  en: { title: 'Business & ICT Panorama', overview: 'Overview', business: 'Business domains', ict: 'ICT domains', comments: 'Comments', gaps: 'To be confirmed', sources: 'Sources', status: { known: 'Confirmed', partial: 'Partly confirmed', unknown: 'Unknown' }, vendors: 'Vendors', layer: 'Layer', none: '(no confirmed information yet)', level: ['', 'Overall', 'Domain', 'Module'] },
};
const lab = (lang) => L[lang] || L.en;
const groupBy = (arr, k) => arr.reduce((m, x) => { (m[x[k] || ''] ||= []).push(x); return m; }, {});

export function toMarkdown(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); const r = read(topicId); if (!r.data) return '';
  const d = r.data; const l = lab(r.lang); const it = r.items;
  const src = (refs) => refs.filter((x) => it[x]).map((x) => `[${it[x].source}](${it[x].url})`).join(' · ');
  const mod = (m) => [`### ${m.name}  （${l.status[m.status]}）`, '', m.desc || l.none, '', ...m.facts.map((f) => `- ${f.text}${src(f.refs) ? `　— ${l.sources}：${src(f.refs)}` : ''}`), m.vendors.length ? `\n${l.vendors}：${m.vendors.join('、')}` : '', ''];
  return [`# ${t.name} · ${l.title}`, '', `${r.updated_at?.slice(0, 16).replace('T', ' ')} · ${r.engine}`, '', `## ${l.overview}`, '', d.overview, '',
    `## ${l.business}`, '', ...d.business.flatMap(mod),
    `## ${l.ict}`, '', ...Object.entries(groupBy(d.ict, 'layer')).flatMap(([layer, ms]) => [`#### ${l.layer}：${layer}`, '', ...ms.flatMap(mod)]),
    `## ${l.comments}`, '', ...d.comments.map((c) => `${'  '.repeat(c.level - 1)}- **${l.level[c.level]} · ${c.scope}**：${c.text}`), '',
    d.gaps.length ? `## ${l.gaps}\n\n${d.gaps.map((g) => `- ${g}`).join('\n')}\n` : ''].join('\n');
}

export async function exportPanorama(topicId, format) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); const r = read(topicId);
  if (!r.data) throw bad('还没有全景图');
  if (format === 'md') return Buffer.from('﻿' + toMarkdown(topicId), 'utf8');
  if (format === 'html') { const { marked } = await import('marked'); return Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>${t.name}</title><style>body{font:14px/1.7 -apple-system,"Microsoft YaHei",sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#1f2633}h1{border-bottom:3px solid #2f6bff}a{color:#2f6bff}</style></head><body>${marked.parse(toMarkdown(topicId))}</body></html>`, 'utf8'); }
  if (format === 'docx') return toDocx(t, r);
  if (format === 'pptx') return toPptx(t, r);
  throw bad('不支持的格式');
}

async function toDocx(t, r) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, ExternalHyperlink } = require('docx');
  const d = r.data; const l = lab(r.lang); const kids = [];
  const P = (text, o = {}) => new Paragraph({ children: [new TextRun({ text, ...o })] });
  kids.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(`${t.name} · ${l.title}`)] }));
  kids.push(P(`${(r.updated_at || '').slice(0, 16).replace('T', ' ')} · ${r.engine}`, { color: '888888', size: 18 }));
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.overview)] }), P(d.overview));
  const mod = (m) => {
    kids.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(`${m.name}`), new TextRun({ text: `  ${l.status[m.status]}`, color: m.status === 'unknown' ? '999999' : '2F6BFF', size: 18 })] }));
    kids.push(P(m.desc || l.none, m.desc ? {} : { color: '999999', italics: true }));
    for (const f of m.facts) kids.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(f.text), ...f.refs.filter((x) => r.items[x]).flatMap((x) => [new TextRun('  '), new ExternalHyperlink({ link: r.items[x].url || 'about:blank', children: [new TextRun({ text: `[${r.items[x].source}]`, style: 'Hyperlink', size: 18 })] })])] }));
    if (m.vendors.length) kids.push(P(`${l.vendors}：${m.vendors.join('、')}`, { size: 18, color: '666666' }));
  };
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.business)] })); d.business.forEach(mod);
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.ict)] }));
  for (const [layer, ms] of Object.entries(groupBy(d.ict, 'layer'))) { kids.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${l.layer}：${layer}`)] })); ms.forEach(mod); }
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.comments)] }));
  for (const c of d.comments) kids.push(new Paragraph({ bullet: { level: Math.max(0, c.level - 1) }, children: [new TextRun({ text: `${l.level[c.level]} · ${c.scope}：`, bold: true }), new TextRun(c.text)] }));
  if (d.gaps.length) { kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.gaps)] })); for (const g of d.gaps) kids.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(g)] })); }
  return Packer.toBuffer(new Document({ creator: '业界动态监测', title: `${t.name} · ${l.title}`, styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 21 } } } }, sections: [{ children: kids }] }));
}

async function toPptx(t, r) {
  const PptxGenJS = require('pptxgenjs');
  const d = r.data; const l = lab(r.lang); const p = new PptxGenJS(); p.layout = 'LAYOUT_WIDE'; const font = 'Microsoft YaHei';
  const head = (s, text) => { s.addShape(p.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.75, fill: { color: '2F6BFF' } }); s.addText(text, { x: 0.4, y: 0.08, w: 12.5, h: 0.6, fontFace: font, fontSize: 20, bold: true, color: 'FFFFFF' }); };
  const COLOR = { known: { fill: 'E8F0FF', line: '2F6BFF' }, partial: { fill: 'FFF6E0', line: 'E0A800' }, unknown: { fill: 'FFFFFF', line: 'BBBBBB' } };
  // 1) title + overview
  let s = p.addSlide(); head(s, `${t.name} · ${l.title}`);
  s.addText(d.overview || '', { x: 0.6, y: 1.1, w: 12.1, h: 2.4, fontFace: font, fontSize: 16, color: '333333', valign: 'top' });
  s.addText(Object.entries(l.status).map(([k, v]) => ({ text: `■ ${v}   `, options: { color: COLOR[k].line } })), { x: 0.6, y: 6.6, w: 12, h: 0.4, fontFace: font, fontSize: 12 });
  // 2) architecture: business modules on top, ICT layers below
  s = p.addSlide(); head(s, `${l.business} / ${l.ict}`);
  const box = (m, x, y, w, h) => { const c = COLOR[m.status]; s.addText(m.name, { x, y, w, h, fontFace: font, fontSize: 11, align: 'center', valign: 'middle', color: m.status === 'unknown' ? '999999' : '1F2633', fill: { color: c.fill }, line: { color: c.line, width: 1, dashType: m.status === 'unknown' ? 'dash' : 'solid' } }); };
  s.addText(l.business, { x: 0.3, y: 0.95, w: 1.6, h: 1.6, fontFace: font, fontSize: 12, bold: true, color: 'FFFFFF', fill: { color: '5B8CFF' }, align: 'center', valign: 'middle' });
  const bw = 11.0 / Math.max(1, d.business.length);
  d.business.forEach((m, i) => box(m, 2.1 + i * bw, 1.0, bw - 0.12, 1.5));
  const layers = Object.entries(groupBy(d.ict, 'layer')); const lh = 4.2 / Math.max(1, layers.length);
  layers.forEach(([layer, ms], k) => {
    const y = 2.8 + k * lh;
    s.addText(layer, { x: 0.3, y, w: 1.6, h: lh - 0.1, fontFace: font, fontSize: 11, bold: true, color: 'FFFFFF', fill: { color: '2F6BFF' }, align: 'center', valign: 'middle' });
    const w = 11.0 / Math.max(1, ms.length); ms.forEach((m, i) => box(m, 2.1 + i * w, y, w - 0.12, lh - 0.1));
  });
  // 3) one slide per confirmed module (unknown ones are listed on a gaps slide)
  for (const m of [...d.business, ...d.ict].filter((x) => x.status !== 'unknown')) {
    s = p.addSlide(); head(s, `${m.layer ? `${m.layer} · ` : ''}${m.name}  ·  ${l.status[m.status]}`);
    s.addText(m.desc || l.none, { x: 0.6, y: 1.0, w: 12.1, h: 1.3, fontFace: font, fontSize: 15, color: '333333', valign: 'top' });
    s.addText(m.facts.map((f) => ({ text: f.text + (f.refs.length ? `  [${f.refs.filter((x) => r.items[x]).map((x) => r.items[x].source).join(', ')}]` : ''), options: { bullet: true, breakLine: true } })), { x: 0.6, y: 2.4, w: 12.1, h: 3.8, fontFace: font, fontSize: 13, color: '333333', valign: 'top' });
    if (m.vendors.length) s.addText(`${l.vendors}：${m.vendors.join('、')}`, { x: 0.6, y: 6.4, w: 12.1, h: 0.5, fontFace: font, fontSize: 12, color: '666666' });
  }
  // 4) comments + gaps
  s = p.addSlide(); head(s, l.comments);
  s.addText(d.comments.map((c) => ({ text: `${l.level[c.level]} · ${c.scope}：${c.text}`, options: { bullet: { indent: 18 * c.level }, breakLine: true, fontSize: c.level === 1 ? 15 : 13, bold: c.level === 1 } })), { x: 0.6, y: 1.0, w: 12.1, h: 4.6, fontFace: font, color: '333333', valign: 'top' });
  if (d.gaps.length) s.addText(`${l.gaps}：${d.gaps.join('、')}`, { x: 0.6, y: 5.8, w: 12.1, h: 1.2, fontFace: font, fontSize: 12, color: '999999', valign: 'top' });
  return p.write({ outputType: 'nodebuffer' });
}
