// 业务与技术全景图: per topic, a profile built from the baseline material and all past updates — business modules and
// ICT modules (by technical layer), confirmed facts with their sources, layered comments, and gaps left blank.
// “更新” adds what was collected since the last build on top of the previous version; “重建” starts over.
// Schema, prompt, normalisation and the md / html / docx / pptx exporters come from panorama-kit (the UI skill's
// reference/panorama); this file only holds what is specific to this app: material selection, storage, task space.
import fs from 'node:fs';
import path from 'node:path';
import { normalize, collectRefs, toMarkdown as kitMarkdown, exportPanorama as kitExport } from './panorama-kit/panorama-core.js';
import { all, get, run, now, parseJson } from './db.js';
import { runTask, models } from './ai.js';
import { getSettings } from './settings.js';
import { termsOf } from './monitor.js';
import { wsDir, SUB } from './workspace.js';
import { log } from './log.js';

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
  const ids = collectRefs(data);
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
  // keep only refs to items of this topic; unknown modules stay blank
  const data = normalize(r.result, new Set(all('SELECT id FROM items WHERE topic_id = ?', topicId).map((x) => x.id)));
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
// ---------------------------------------------------------------- export (panorama-kit)
function view(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); const r = read(topicId);
  return { title: t?.name || '', data: r.data, items: r.items || {}, lang: r.lang, engine: r.engine, updatedAt: r.updated_at, author: '业界动态监测' };
}
export const toMarkdown = (topicId) => kitMarkdown(view(topicId));
export async function exportPanorama(topicId, format) {
  const v = view(topicId); if (!v.data) throw bad('还没有全景图');
  return kitExport(v, format);
}
