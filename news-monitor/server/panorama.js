// 业务与技术全景图: per topic, a profile built from the baseline material and all past updates — business modules and
// ICT modules (by technical layer), confirmed facts with their sources, layered comments, and gaps left blank.
// “更新” adds what was collected since the last build on top of the previous version; “重建” starts over.
// Schema, prompt, normalisation and the md / html / docx / pptx exporters come from panorama-kit (the UI skill's
// reference/panorama); this file only holds what is specific to this app: material selection, storage, task space.
import fs from 'node:fs';
import path from 'node:path';
import { normalize, collectRefs, translationTexts, applyTranslation, chunkTexts, LANGS, toMarkdown as kitMarkdown, exportPanorama as kitExport } from './panorama-kit/panorama-core.js';
import { all, get, run, now, parseJson } from './db.js';
import { runTask, models } from './ai.js';
import { getSettings } from './settings.js';
import { termsOf } from './monitor.js';
import { wsDir, SUB } from './workspace.js';
import { log } from './log.js';
import { notify } from './notify.js';

export const TASK = 'panorama';
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const MAX_ITEMS = 160;

function material(topicId, sinceId = 0) {
  // updates the AI judged relevant first, then documents and articles of the baseline, newest first
  return all(`SELECT i.id, i.kind, i.title, i.summary, COALESCE(i.published_at, i.first_seen) date, s.name source, i.ai_relevant, i.is_baseline
    FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = ? AND s.deleted_at IS NULL AND i.change_type != 'filtered' AND i.id > ?
    ORDER BY (i.ai_relevant = 1) DESC, (i.kind IN ('doc', 'article')) DESC, COALESCE(i.published_at, i.first_seen) DESC LIMIT ?`, topicId, sinceId, MAX_ITEMS);
}

/**
 * lang: the content language to show. The panorama is generated in one language (source); other languages are
 * translations cached in panoramas.translations. When the requested language has no translation yet, the source is
 * shown and `missing` names the requested language (the page offers / starts the translation).
 */
export function read(topicId, lang) {
  const p = get('SELECT * FROM panoramas WHERE topic_id = ?', topicId);
  const lastId = get('SELECT MAX(id) m FROM items WHERE topic_id = ?', topicId)?.m || 0;
  if (!p) return { data: null, auto: getSettings().panorama?.auto !== false, pending: get("SELECT COUNT(*) n FROM items WHERE topic_id = ? AND change_type != 'filtered'", topicId).n };
  const source = parseJson(p.data, null);
  const tr = parseJson(p.translations, {}) || {};
  const want = LANGS.some((l) => l.id === lang) ? lang : p.lang;
  const shown = want === p.lang ? p.lang : tr[want] ? want : p.lang;
  const data = shown === p.lang ? source : tr[shown];
  // the items a module or comment refers to, for the “数据源” panel
  const ids = collectRefs(source);
  const items = {};
  for (const id of ids) { const i = get('SELECT i.id, i.title, i.url, i.kind, COALESCE(i.published_at, i.first_seen) date, s.name source, i.file_path FROM items i JOIN sources s ON s.id = i.source_id WHERE i.id = ?', id); if (i) items[id] = { ...i, url: i.url.replace(/#changed-\d+$/, '') }; }
  return { data, items, lang: shown, source: p.lang, available: [p.lang, ...Object.keys(tr).filter((k) => k !== p.lang)], missing: shown !== want ? want : null,
    engine: p.engine, item_count: p.item_count, updated_at: p.updated_at, created_at: p.created_at,
    auto_day: p.auto_day || '', auto: getSettings().panorama?.auto !== false,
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
  // a new version invalidates the translations (they are made again when another language is chosen)
  run(`INSERT INTO panoramas(topic_id, data, lang, engine, item_count, last_item_id, created_at, updated_at, translations) VALUES(?,?,?,?,?,?,?,?,'{}')
    ON CONFLICT(topic_id) DO UPDATE SET data = excluded.data, lang = excluded.lang, engine = excluded.engine, item_count = excluded.item_count, last_item_id = excluded.last_item_id, updated_at = excluded.updated_at, translations = '{}'`,
  topicId, JSON.stringify(data), lang, r.engine || models.status(TASK).engine || '', mode === 'rebuild' ? items.length : count, lastId, ts, ts);
  log('info', 'panorama', `全景图${prev ? '更新' : '建立'}：${t.name}（资料 ${items.length} 条；业务模块 ${data.business.length}，技术模块 ${data.ict.length}，已确认 ${[...data.business, ...data.ict].filter((m) => m.status !== 'unknown').length}）`, { topicId });
  writeFiles(topicId);
  return read(topicId, lang);
}

/** Translate the panorama into `lang` (text only; ids, refs and statuses unchanged) and cache it. */
export async function translate(topicId, lang, { traceId, signal } = {}) {
  const p = get('SELECT * FROM panoramas WHERE topic_id = ?', topicId); if (!p) throw bad('还没有全景图');
  if (!LANGS.some((l) => l.id === lang)) throw bad('不支持的语言');
  if (lang === p.lang) return read(topicId, lang);
  const source = parseJson(p.data, null); const texts = {};
  const chunks = chunkTexts(translationTexts(source));
  let engine = '';
  for (const chunk of chunks) {
    const r = await runTask('panoramaTranslate', { texts: chunk, lang, from: p.lang }, { traceId, signal });
    Object.assign(texts, r.result.texts); engine = r.engine || engine;
  }
  const tr = parseJson(p.translations, {}) || {};
  tr[lang] = applyTranslation(source, texts);
  run('UPDATE panoramas SET translations = ? WHERE topic_id = ?', JSON.stringify(tr), topicId);
  const t = get('SELECT name FROM topics WHERE id = ?', topicId);
  log('info', 'panorama', `全景图已翻译为 ${LANGS.find((l) => l.id === lang).label}：${t?.name}（${chunks.length} 段，${engine}）`, { topicId });
  writeFiles(topicId);
  return read(topicId, lang);
}

/** 生成/全景图.md in the task space (the data itself is part of 数据/panorama.json via the task-space writer). */
function writeFiles(topicId) {
  try {
    const t = get('SELECT * FROM topics WHERE id = ?', topicId); const dir = wsDir(t); if (!dir) return;
    fs.mkdirSync(path.join(dir, SUB.gen), { recursive: true });
    fs.writeFileSync(path.join(dir, SUB.gen, '全景图.md'), toMarkdown(topicId));
    const p = get('SELECT * FROM panoramas WHERE topic_id = ?', topicId);
    if (p) fs.writeFileSync(path.join(dir, SUB.data, 'panorama.json'), JSON.stringify({ lang: p.lang, engine: p.engine, item_count: p.item_count, updated_at: p.updated_at, data: parseJson(p.data, null), translations: parseJson(p.translations, {}) }, null, 2));
  } catch (e) { log('warn', 'panorama', `写入全景图文件失败：${e.message}`, { topicId }); }
}
// ---------------------------------------------------------------- export (panorama-kit)
function view(topicId, lang) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); const r = read(topicId, lang);
  return { title: t?.name || '', data: r.data, items: r.items || {}, lang: r.lang, engine: r.engine, updatedAt: r.updated_at, author: '业界动态监测' };
}
export const toMarkdown = (topicId) => kitMarkdown(view(topicId));
/** lang: export the language shown on the page (its translation when cached, otherwise the source). */
export async function exportPanorama(topicId, format, lang) {
  const v = view(topicId, lang); if (!v.data) throw bad('还没有全景图');
  return kitExport(v, format);
}

// ---------------------------------------------------------------- daily automatic update (with the scheduled check)
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const quiet = /关闭大模型|还没有配置|未允许联网|没有可用的资料/;

/**
 * After a check: for every task it touched, once a day, add what was collected since the last build to the panorama
 * (incremental update: new facts, new links between items and modules) — or build it the first time there is material.
 * Languages that were translated before are translated again so switching stays instant. Off in 设置 → 定时任务.
 */
export async function afterCheck(topicIds, { signal, force = false } = {}) {
  if (getSettings().panorama?.auto === false) return [];
  const day = today(); const done = [];
  for (const tid of [...new Set(topicIds)]) {
    if (signal?.aborted) break;
    const p = get('SELECT * FROM panoramas WHERE topic_id = ?', tid);
    if (!force && p?.auto_day === day) continue;
    const before = read(tid);
    if (!before.pending) continue;
    const langs = p ? Object.keys(parseJson(p.translations, {}) || {}) : [];
    try {
      const r = await build(tid, { mode: 'update', signal });
      run('UPDATE panoramas SET auto_day = ? WHERE topic_id = ?', day, tid);
      for (const l of langs) { if (signal?.aborted) break; try { await translate(tid, l, { signal }); } catch (e) { log('warn', 'panorama', `全景图自动翻译失败（${l}）：${e.message}`, { topicId: tid }); } }
      const t = get('SELECT name FROM topics WHERE id = ?', tid);
      const known = r.data ? [...r.data.business, ...r.data.ict].filter((m) => m.status !== 'unknown').length : 0;
      notify({ category: '全景图', message: `全景图已${p ? '自动更新' : '自动建立'}：${t?.name}（纳入新资料 ${before.pending} 条，已确认模块 ${known} 个）`, target: { view: 'panorama', topicId: tid }, topicId: tid });
      done.push(tid);
    } catch (e) {
      if (!quiet.test(e.message)) log('warn', 'panorama', `全景图自动更新失败：${e.message}`, { topicId: tid });
    }
  }
  return done;
}
