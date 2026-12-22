// HTTP API + static UI. Listens on 127.0.0.1 only (a local, single-user app).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { all, get, run, now, tx, parseJson } from './db.js';
import { APP_ROOT, DATA_DIR, LOG_FILE } from './paths.js';
import { addClient, emit } from './events.js';
import { log, logError, logFile, readLog, clearLog } from './log.js';
import { getSettings, saveSettings, publicSettings, setSecret, settingsFile } from './settings.js';
import { aiStatus, runTask, models, LANGS, LANG_NAMES } from './ai.js';
import { siteMap, nodeHistory, scanSite } from './sitemap.js';
import { spaceInfo, snapshots as spaceSnapshots, restoreSnapshot, check as spaceCheck, repair as spaceRepair, pack as spacePack, unpack as spaceUnpack, open as spaceOpen, acquireLocks, releaseLocks } from './taskspace.js';
import { startJob, cancelJob, currentJob, ready as classifyReady } from './classify.js';
import { read as readPanorama, build as buildPanorama, translate as translatePanorama, exportPanorama } from './panorama.js';
import { generate as generateDigest, read as readDigest, days as digestDays, compile as compileDigests, compileOptions, listCompilations, readCompilation, compilationAsDigest, lastWeek, dayOf as digestDayOf } from './digest.js';
import { exportDigests, parseDigests, FORMATS as DIGEST_FORMATS, detectFormat as detectDigestFormat } from './digest-io.js';
import { candidates, inspect, runImport, missingFeatures } from './importer.js';
import { ensureWorkspace, touchWorkspace, writeManifest, listWorkspace, importWorkspace, workspaceRoot, resolveRef, flushWorkspaces, migrateWorkspaces, wsDir } from './workspace.js';
import { enqueue, pauseRun, resumeRun, cancelRun, listRuns, getRun, runFeed, recoverRuns } from './jobs.js';
import { startScheduler, nextRunAt, scheduledSources, nextNewsAt, newsSources } from './scheduler.js';
import { newsSearchUrl, termsOf, mediaSources } from './monitor.js';
import { mediaGroupsFor, groupByKey, countryCodeOf } from './media-catalog.js';
import { screenshotStatus, closeBrowser } from './screenshot.js';
import { normalizeUrl } from './crawler.js';

const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));
export const app = express();
app.use(express.json({ limit: '2mb' }));

const wrap = (fn) => async (req, res) => {
  try { const out = await fn(req, res); if (out !== undefined) res.json(out); } catch (e) {
    if (e.code === 'MODEL_NOT_READY') return res.status(409).json({ error: e.message, code: 'MODEL_NOT_READY' });
    if ((e.status || 500) >= 500) logError('api', e, `${req.method} ${req.path}`); else log('warn', 'api', `${req.method} ${req.path}: ${e.message}`);
    res.status(e.status || 500).json({ error: e.message });
  }
};
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const id = (req, k = 'id') => Number(req.params[k]);

// ---------------------------------------------------------------- state
app.get('/api/state', wrap(() => ({
  version: pkg.version,
  settings: publicSettings(),
  ai: aiStatus(),
  screenshot: screenshotStatus(),
  schedule: { next: nextRunAt(), sources: scheduledSources().length, nextNews: nextNewsAt(), newsSources: newsSources().length },
  unread: get('SELECT COUNT(*) n FROM notifications WHERE read = 0').n,
  settingsMigratedFrom: process.env.NM_SETTINGS_MIGRATED_FROM || null,
  settingsStatus: settingsStatus(),
  dataDir: DATA_DIR,
  logFile: logFile(),
  settingsFile: settingsFile(),
})));
app.get('/api/events', (req, res) => addClient(res));

// ---------------------------------------------------------------- topics
const TOPIC_SQL = `SELECT t.*,
  (SELECT COUNT(*) FROM terms x WHERE x.topic_id = t.id AND x.deleted_at IS NULL) term_count,
  (SELECT COUNT(*) FROM sources s WHERE s.topic_id = t.id AND s.deleted_at IS NULL) source_count,
  (SELECT COUNT(*) FROM sources s WHERE s.topic_id = t.id AND s.deleted_at IS NULL AND s.status = 'ready') ready_count,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.is_baseline = 1 AND i.change_type != 'filtered') baseline_count,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.kind = 'doc') doc_count,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.is_baseline = 0) update_count,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.is_baseline = 0 AND i.read = 0) unread_count,
  (SELECT MAX(last_checked) FROM sources s WHERE s.topic_id = t.id AND s.deleted_at IS NULL) last_checked,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.is_baseline = 0 AND i.ai_relevant = 1) ai_relevant_count,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.is_baseline = 0 AND i.ai_relevant = 1 AND i.read = 0) ai_relevant_unread,
  (SELECT COUNT(*) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = t.id AND s.deleted_at IS NULL AND i.is_baseline = 0 AND i.ai_relevant IS NULL) ai_pending,
  (SELECT COALESCE(SUM((SELECT c.added + c.changed + c.removed FROM site_scans c WHERE c.source_id = s.id ORDER BY c.id DESC LIMIT 1)), 0) FROM sources s WHERE s.topic_id = t.id AND s.deleted_at IS NULL AND s.site_map = 1) site_badge,
  (SELECT status FROM runs r WHERE r.topic_id = t.id ORDER BY r.id DESC LIMIT 1) run_status
  FROM topics t WHERE t.deleted_at IS NULL`;
const withDir = (t) => t && { ...t, workspace: wsDir(t) || '' };
app.get('/api/topics', wrap(() => all(TOPIC_SQL + ' ORDER BY t.id').map(withDir)));
app.get('/api/topics/:id', wrap((req) => withDir(get(TOPIC_SQL + ' AND t.id = ?', id(req))) || Promise.reject(Object.assign(new Error('主题不存在'), { status: 404 }))));
app.post('/api/topics', wrap((req) => {
  const input = String(req.body.input || '').trim(); if (!input) throw bad('请输入关键词');
  const r = run('INSERT INTO topics(name, input, languages, created_at, updated_at) VALUES(?,?,?,?,?)', req.body.name || input, input, JSON.stringify(req.body.languages || []), now(), now());
  const tid = Number(r.lastInsertRowid);
  run('INSERT INTO terms(topic_id, term, lang, kind, origin, sort, created_at) VALUES(?,?,?,?,?,?,?)', tid, input, guessLang(input), '输入词', 'manual', 1, now());
  ensureWorkspace(tid);
  log('info', 'topic', `新建监测主题：${input}`, { topicId: tid });
  return get(TOPIC_SQL + ' AND t.id = ?', tid);
}));
app.patch('/api/topics/:id', wrap((req) => {
  const b = req.body; const t = get('SELECT * FROM topics WHERE id = ?', id(req)); if (!t) throw bad('主题不存在');
  run('UPDATE topics SET name = ?, description = ?, languages = ?, country = ?, updated_at = ? WHERE id = ?', b.name ?? t.name, b.description ?? t.description,
    b.languages ? JSON.stringify(b.languages) : t.languages, b.country ?? t.country, now(), t.id);
  touchWorkspace(t.id);
  return get(TOPIC_SQL + ' AND t.id = ?', t.id);
}));
app.delete('/api/topics/:id', wrap((req) => { run('UPDATE topics SET deleted_at = ? WHERE id = ?', now(), id(req)); log('info', 'topic', '主题移入回收站', { topicId: id(req) }); return { ok: true }; }));
app.get('/api/languages', wrap(() => LANGS.map(([code, name]) => ({ code, name }))));

const termRows = (tid) => all('SELECT * FROM terms WHERE topic_id = ? AND deleted_at IS NULL ORDER BY sort, id', tid);

/** Language of a term from its script, when the caller did not say (mirrors guessLang in web/src/components/Suggest.tsx). */
function guessLang(term) {
  const t = String(term || '');
  if (/[\u3040-\u30ff]/.test(t)) return 'ja'; if (/[\uac00-\ud7af]/.test(t)) return 'ko'; if (/[\u4e00-\u9fff]/.test(t)) return 'zh';
  if (/[\u0600-\u06ff]/.test(t)) return 'ar'; if (/[\u0400-\u04ff]/.test(t)) return 'ru'; if (/[ğışİŞĞ]/.test(t)) return 'tr';
  if (/[ñ¿¡]/.test(t)) return 'es'; if (/ß/.test(t)) return 'de'; if (/[çéèêëàâîïôœùû]/i.test(t)) return 'fr';
  return 'en';
}

// AI: identify the entity, its country and languages, multilingual tracking terms and related vendors (suggestions; user confirms)
app.post('/api/topics/:id/expand', wrap(async (req) => {
  const t = get('SELECT * FROM topics WHERE id = ?', id(req));
  const rows = termRows(t.id);
  const languages = req.body.languages || parseJson(t.languages, []);
  const manual = rows.filter((x) => x.origin === 'manual' && x.role !== 'vendor' && x.kind !== '输入词').map((x) => x.term);
  const { result, engine } = await runTask('expandTerms', { input: t.input, hint: req.body.hint || t.description, languages, only: !!req.body.only, existing: rows.map((x) => x.term), manual }, { traceId: req.body.traceId });
  const existing = new Set(rows.map((x) => x.term.toLowerCase()));
  const terms = (result.terms || []).filter((x) => x?.term).map((x) => ({ ...x, lang: String(x.lang || '').toLowerCase(), exists: existing.has(String(x.term).toLowerCase()) }));
  const vendors = (result.vendors || []).filter((x) => x?.name).map((x) => ({ ...x, exists: existing.has(String(x.name).toLowerCase()) }));
  const suggested = [...new Set(['zh', 'en', ...(result.suggestedLanguages || []).map((c) => String(c).toLowerCase())])].filter((c) => LANG_NAMES[c]);
  const patch = [];
  if (result.canonical && t.name === t.input) patch.push(['name', `${t.input}（${result.canonical}）`.replace(`${result.canonical}（${result.canonical}）`, result.canonical)], ['description', result.description || t.description]);
  if (result.country && !t.country) patch.push(['country', result.countryCode ? `${result.country}（${String(result.countryCode).toUpperCase()}）` : result.country]);
  if (!parseJson(t.languages, []).length) patch.push(['languages', JSON.stringify(suggested)]);
  for (const [k, v] of patch) run(`UPDATE topics SET ${k} = ?, updated_at = ? WHERE id = ?`, v, now(), t.id);
  if (patch.length) touchWorkspace(t.id);
  log('info', 'ai', `跟踪词解析：${t.input} → ${terms.length} 个词、${vendors.length} 个相关厂商（${engine}）`, { topicId: t.id });
  return { canonical: result.canonical, description: result.description, country: result.country || '', countryCode: result.countryCode || '', suggestedLanguages: suggested, terms, vendors, engine };
}));

// ---------------------------------------------------------------- terms (role 'entity' = matched in content; 'vendor' = related company)
app.get('/api/topics/:id/terms', wrap((req) => termRows(id(req))));
app.post('/api/topics/:id/terms', wrap((req) => {
  const tid = id(req); const list = (req.body.terms || []).filter((x) => String(x.term || '').trim());
  const existing = new Set(termRows(tid).map((x) => x.term.toLowerCase()));
  let sort = (get('SELECT MAX(sort) m FROM terms WHERE topic_id = ?', tid).m || 0);
  let added = 0;
  tx(() => { for (const x of list) {
    const term = String(x.term).trim(); if (existing.has(term.toLowerCase())) continue; existing.add(term.toLowerCase());
    run('INSERT INTO terms(topic_id, term, lang, kind, origin, note, role, website, sort, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', tid, term, x.lang || (x.role === 'vendor' ? '' : guessLang(term)), x.kind || (x.role === 'vendor' ? '厂商' : '别名'), x.origin || 'manual', x.note || x.relation || '', x.role === 'vendor' ? 'vendor' : 'entity', x.website || '', ++sort, now()); added++;
  } });
  log('info', 'terms', `添加${req.body.terms?.[0]?.role === 'vendor' ? '相关厂商' : '跟踪词'} ${added} 个`, { topicId: tid });
  touchWorkspace(tid);
  return { added };
}));
app.patch('/api/terms/:id', wrap((req) => {
  const t = get('SELECT * FROM terms WHERE id = ?', id(req)); const b = req.body;
  run('UPDATE terms SET term = ?, lang = ?, kind = ?, note = ?, enabled = ?, website = ? WHERE id = ?', b.term ?? t.term, b.lang ?? t.lang, b.kind ?? t.kind, b.note ?? t.note, b.enabled ?? t.enabled, b.website ?? t.website, t.id);
  touchWorkspace(t.topic_id);
  return get('SELECT * FROM terms WHERE id = ?', t.id);
}));
/** batch on/off (and other simple fields) for selected rows */
app.post('/api/terms/batch', wrap((req) => {
  const { ids = [], patch = {} } = req.body; const allowed = ['enabled']; const sets = Object.keys(patch).filter((k) => allowed.includes(k));
  if (!sets.length) throw bad('没有可批量修改的字段');
  let topic = null;
  tx(() => { for (const i of ids) { const r = get('SELECT topic_id FROM terms WHERE id = ?', i); if (!r) continue; topic = r.topic_id; run(`UPDATE terms SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...sets.map((k) => (patch[k] ? 1 : 0)), i); } });
  if (topic) touchWorkspace(topic);
  log('info', 'terms', `批量修改跟踪词 ×${ids.length}：${sets.map((k) => `${k}=${patch[k] ? '开' : '关'}`).join('，')}`, { topicId: topic });
  return { ok: true };
}));
/** drag-and-drop order */
app.post('/api/topics/:id/terms/order', wrap((req) => {
  const tid = id(req); const ids = (req.body.ids || []).map(Number);
  tx(() => { ids.forEach((tidm, i) => run('UPDATE terms SET sort = ? WHERE id = ? AND topic_id = ?', i + 1, tidm, tid)); });
  touchWorkspace(tid);
  return termRows(tid);
}));
app.post('/api/terms/delete', wrap((req) => {
  let topic = null;
  tx(() => { for (const i of req.body.ids || []) { topic = get('SELECT topic_id FROM terms WHERE id = ?', i)?.topic_id ?? topic; run('UPDATE terms SET deleted_at = ? WHERE id = ?', now(), i); } });
  touchWorkspace(topic); return { ok: true };
}));

// ---------------------------------------------------------------- sources
const SOURCE_SQL = `SELECT s.*,
  (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id AND i.is_baseline = 1 AND i.kind != 'doc' AND i.change_type != 'filtered') page_count,
  (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id AND i.kind = 'doc') doc_count,
  (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id AND i.is_baseline = 0) update_count,
  (SELECT COUNT(*) FROM site_pages p WHERE p.source_id = s.id AND p.status = 'ok') site_pages,
  (SELECT added + changed + removed FROM site_scans c WHERE c.source_id = s.id ORDER BY c.id DESC LIMIT 1) site_last_changes
  FROM sources s WHERE s.deleted_at IS NULL`;
const slimSource = (s) => ({ ...s, watch_urls: parseJson(s.watch_urls, []) });
app.get('/api/topics/:id/sources', wrap((req) => all(SOURCE_SQL + ' AND s.topic_id = ? ORDER BY s.id', id(req)).map(slimSource)));
app.get('/api/sources', wrap(() => all(SOURCE_SQL + ' ORDER BY s.topic_id, s.id').map(slimSource)));

app.post('/api/topics/:id/propose-sources', wrap(async (req) => {
  const t = get('SELECT * FROM topics WHERE id = ?', id(req));
  const rows = termRows(t.id).filter((x) => x.enabled);
  const ents = rows.filter((x) => x.role !== 'vendor'); const vendors = rows.filter((x) => x.role === 'vendor');
  const manual = ents.filter((x) => x.origin === 'manual').map((x) => x.term);
  const languages = parseJson(t.languages, []).length ? parseJson(t.languages, []) : ['zh', 'en'];
  const { result, engine } = await runTask('proposeSources', { canonical: t.name, description: t.description, country: t.country, languages, terms: ents.map((x) => x.term), manual, vendors }, { traceId: req.body.traceId });
  const list = result.filter((x) => x?.url).map((x) => ({ ...x, url: normalizeUrl(x.url, x.url) || x.url, origin: 'ai' }));
  // every related vendor gets its own site, even when the model left it out
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  for (const v of vendors) if (v.website && !list.some((x) => host(x.url) === host(v.website))) list.push({ name: `${v.term}（相关厂商）`, url: normalizeUrl(v.website, v.website) || v.website, type: 'vendor', category: 'ICT 供应商', reason: v.note || '相关厂商', keyword_filter: true, origin: 'auto' });
  // one news search per monitored language, with the tracking terms written in that language (manual terms included)
  const latin = ents.filter((x) => /[a-z]/i.test(x.term) && !/[一-龥]/.test(x.term)).map((x) => x.term);
  for (const lang of languages) {
    const own = ents.filter((x) => x.lang === lang).map((x) => x.term);
    const q = own.length ? own : lang === 'zh' ? ents.filter((x) => /[一-龥]/.test(x.term)).map((x) => x.term) : latin;
    if (!q.length) continue;
    list.push({ name: `Google 新闻搜索（${LANG_NAMES[lang] || lang}）`, url: newsSearchUrl(q, lang), type: 'news_search', category: '新闻聚合', lang, reason: `按${LANG_NAMES[lang] || lang}跟踪词检索近 7 天新闻`, keyword_filter: false, origin: 'auto' });
  }
  // 重点媒体检索: the country's mainstream media, aviation / airport / ICT trade media and international wires, searched
  // by site — finds reports on any page of those sites, not only what their home pages show
  for (const grp of mediaGroupsFor(countryCodeOf(t.country))) list.push(...mediaSources(t.id, grp));
  const existing = new Set(all('SELECT url FROM sources WHERE topic_id = ? AND deleted_at IS NULL', t.id).map((x) => x.url));
  log('info', 'ai', `监测范围建议：${list.length} 个（${engine}；语言 ${languages.join('/')}；手工词 ${manual.length} 个；相关厂商 ${vendors.length} 个）`, { topicId: t.id });
  return { sources: list.map((x) => ({ ...x, site_map: x.site_map ?? x.type === 'official', exists: existing.has(x.url) })), engine };
}));
// 媒体覆盖: which catalog media groups (national mainstream / trade / international) this topic already searches
app.get('/api/topics/:id/media', wrap((req) => {
  const t = get('SELECT * FROM topics WHERE id = ? AND deleted_at IS NULL', id(req)); if (!t) throw Object.assign(new Error('任务不存在'), { status: 404 });
  const code = countryCodeOf(t.country);
  const have = all("SELECT id, media_key, enabled, status FROM sources WHERE topic_id = ? AND deleted_at IS NULL AND media_key != ''", t.id);
  const groups = mediaGroupsFor(code).map((g) => {
    const queries = mediaSources(t.id, g);
    const mine = have.filter((x) => x.media_key.split('#')[0] === g.key);
    return { key: g.key, label: g.label, category: g.category, lang: g.lang, sites: g.sites, queries: queries.length, terms: queries.length ? null : '没有该语言的跟踪词', covered: mine.length, sourceIds: mine.map((x) => x.id) };
  });
  return { country: t.country || '', code, catalogHasCountry: groups.some((g) => g.key.startsWith('nat:')), groups,
    general: all("SELECT COUNT(*) n FROM sources WHERE topic_id = ? AND deleted_at IS NULL AND type = 'news_search' AND media_key = ''", t.id)[0].n };
}));
app.post('/api/topics/:id/media', wrap((req) => {
  const t = get('SELECT * FROM topics WHERE id = ? AND deleted_at IS NULL', id(req)); if (!t) throw Object.assign(new Error('任务不存在'), { status: 404 });
  const have = new Set(all("SELECT media_key FROM sources WHERE topic_id = ? AND deleted_at IS NULL AND media_key != ''", t.id).map((x) => x.media_key));
  const ids = [];
  tx(() => {
    for (const key of req.body.keys || []) {
      const g = groupByKey(String(key)); if (!g) continue;
      for (const x of mediaSources(t.id, g)) {
        if (have.has(x.media_key)) continue;
        ids.push(Number(run('INSERT INTO sources(topic_id, name, url, type, category, origin, reason, keyword_filter, site_map, media_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
          t.id, x.name, x.url, x.type, x.category, 'auto', x.reason, 0, 0, x.media_key, now()).lastInsertRowid));
      }
    }
  });
  log('info', 'sources', `媒体覆盖：新增 ${ids.length} 个重点媒体检索`, { topicId: t.id });
  touchWorkspace(t.id); emit('sources.changed', { topicId: t.id });
  const runRow = ids.length && req.body.baseline !== false ? enqueue({ type: 'baseline', sourceIds: ids, topicId: t.id }) : null;
  return { added: ids.length, sourceIds: ids, runId: runRow?.id || null };
}));
app.post('/api/topics/:id/sources', wrap((req) => {
  const tid = id(req); let added = 0;
  const existing = new Set(all('SELECT url FROM sources WHERE topic_id = ? AND deleted_at IS NULL', tid).map((x) => x.url));
  tx(() => {
    for (const x of req.body.sources || []) {
      const url = normalizeUrl(String(x.url || '').trim(), undefined); if (!url || existing.has(url)) continue; existing.add(url);
      run('INSERT INTO sources(topic_id, name, url, type, category, feed_url, origin, reason, keyword_filter, site_map, media_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        tid, x.name || new URL(url).hostname, url, x.type || 'website', x.category || '', x.feed_url || '', x.origin || 'manual', x.reason || '', x.keyword_filter ? 1 : 0, x.site_map ? 1 : 0, x.media_key || '', now());
      added++;
    }
  });
  log('info', 'sources', `添加监测源 ${added} 个`, { topicId: tid });
  touchWorkspace(tid);
  return { added };
}));
app.patch('/api/sources/:id', wrap((req) => {
  const s = get('SELECT * FROM sources WHERE id = ?', id(req)); const b = req.body;
  const url = b.url ? normalizeUrl(b.url) : s.url; if (!url) throw bad('网址无效');
  const resetStatus = (url !== s.url || (b.feed_url ?? s.feed_url) !== s.feed_url) && s.status !== 'new';
  run('UPDATE sources SET name = ?, url = ?, type = ?, category = ?, feed_url = ?, keyword_filter = ?, enabled = ?, site_map = ?, max_pages = ?, max_depth = ?, status = ? WHERE id = ?',
    b.name ?? s.name, url, b.type ?? s.type, b.category ?? s.category, b.feed_url ?? s.feed_url, b.keyword_filter ?? s.keyword_filter, b.enabled ?? s.enabled, b.site_map === undefined ? s.site_map : b.site_map ? 1 : 0,
    b.max_pages === undefined ? s.max_pages : b.max_pages || null, b.max_depth === undefined ? s.max_depth : (b.max_depth === '' || b.max_depth === null ? null : Number(b.max_depth)), resetStatus ? 'new' : s.status, s.id);
  touchWorkspace(s.topic_id);
  return slimSource(get(SOURCE_SQL + ' AND s.id = ?', s.id));
}));
app.post('/api/sources/batch', wrap((req) => {
  const { ids = [], patch = {} } = req.body; const allowed = ['enabled', 'keyword_filter', 'site_map']; const sets = Object.keys(patch).filter((k) => allowed.includes(k));
  if (!sets.length) throw bad('没有可批量修改的字段');
  let topic = null;
  tx(() => { for (const i of ids) { const r = get('SELECT topic_id FROM sources WHERE id = ?', i); if (!r) continue; topic = r.topic_id; run(`UPDATE sources SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...sets.map((k) => (patch[k] ? 1 : 0)), i); } });
  if (topic) touchWorkspace(topic);
  log('info', 'sources', `批量修改监测源 ×${ids.length}：${sets.map((k) => `${k}=${patch[k] ? '开' : '关'}`).join('，')}`, { topicId: topic });
  return { ok: true };
}));
// 导入历史版本（设置与任务）
app.get('/api/import/candidates', wrap((req) => candidates(req.query.kind)));
app.post('/api/import/inspect', wrap((req) => inspect(req.body.path, req.body.kind)));
app.post('/api/import/run', wrap((req) => { const r = runImport(req.body || {}); for (const t of r.tasks) if (t.topicId) touchWorkspace(t.topicId); return r; }));
app.get('/api/topics/:id/missing-features', wrap((req) => missingFeatures(id(req))));
// 网站结构图
app.get('/api/sources/:id/sitemap', wrap((req) => siteMap(id(req), req.query.scan)));
app.get('/api/sources/:id/sitemap/node', wrap((req) => nodeHistory(id(req), String(req.query.url || ''))));
app.post('/api/sources/:id/sitemap/scan', wrap(async (req) => {
  const s = get('SELECT * FROM sources WHERE id = ? AND deleted_at IS NULL', id(req)); if (!s) throw bad('监测源不存在');
  if (!s.site_map) run('UPDATE sources SET site_map = 1 WHERE id = ?', s.id);
  const r = await scanSite({ ...s, site_map: 1 }, { feed() {}, progress() {} });
  touchWorkspace(s.topic_id);
  return r;
}));
app.post('/api/sources/delete', wrap((req) => {
  let topic = null;
  tx(() => { for (const i of req.body.ids || []) { topic = get('SELECT topic_id FROM sources WHERE id = ?', i)?.topic_id ?? topic; run('UPDATE sources SET deleted_at = ? WHERE id = ?', now(), i); } });
  touchWorkspace(topic); log('info', 'sources', `监测源移入回收站 ×${(req.body.ids || []).length}`); return { ok: true };
}));

// ---------------------------------------------------------------- task workspaces
app.get('/api/topics/:id/workspace', wrap((req) => listWorkspace(id(req))));
app.post('/api/topics/:id/workspace/refresh', wrap((req) => { ensureWorkspace(id(req)); writeManifest(id(req)); return listWorkspace(id(req)); }));
app.post('/api/workspaces/import', wrap((req) => importWorkspace(String(req.body.dir || '').trim())));
// 任务空间（.nmtask）：概况、快照、检查与修复、打包、打开
app.get('/api/topics/:id/space', wrap((req) => spaceInfo(id(req))));
app.get('/api/topics/:id/space/snapshots', wrap((req) => spaceSnapshots(id(req))));
app.post('/api/topics/:id/space/restore', wrap((req) => { const r = restoreSnapshot(id(req), req.body.file); emit('settings', publicSettings()); return r; }));
app.get('/api/topics/:id/space/check', wrap((req) => spaceCheck(id(req))));
app.post('/api/topics/:id/space/repair', wrap((req) => spaceRepair(id(req), req.body || {})));
app.get('/api/topics/:id/space/pack', async (req, res) => {
  try { const { buf, name } = await spacePack(id(req)); res.setHeader('Content-Type', 'application/zip'); res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`); res.send(buf); }
  catch (e) { logError('workspace', e, '打包任务空间失败'); res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/workspaces/open', wrap(async (req) => { const r = await spaceOpen(req.body.path); emit('settings', publicSettings()); return r; }));
app.post('/api/workspaces/unpack', express.raw({ type: () => true, limit: '2gb' }), wrap(async (req) => { if (!req.body?.length) throw bad('文件是空的'); const r = await spaceUnpack(req.body); emit('settings', publicSettings()); return r; }));
app.get('/api/workspace-root', wrap(() => ({ root: workspaceRoot(), dataDir: DATA_DIR })));
app.get('/api/files/resolve', wrap((req) => { const p = resolveRef(String(req.query.ref || '')); if (!p) throw bad('文件引用无效'); return { path: p, exists: fs.existsSync(p) }; }));
app.get(/^\/ws\/(\d+)\/(.+)$/, (req, res) => {
  const p = resolveRef(`ws:${req.params[0]}/${decodeURIComponent(req.params[1])}`);
  if (!p || !fs.existsSync(p)) return res.status(404).send('文件不存在');
  res.sendFile(p);
});

// ---------------------------------------------------------------- runs
app.post('/api/runs', wrap((req) => {
  const { type, topicId } = req.body; let ids = req.body.sourceIds;
  if (!['baseline', 'check'].includes(type)) throw bad('type 无效');
  if (!ids?.length) {
    const rows = topicId ? all('SELECT id, status FROM sources WHERE topic_id = ? AND enabled = 1 AND deleted_at IS NULL', topicId)
      : all("SELECT s.id, s.status FROM sources s JOIN topics t ON t.id = s.topic_id WHERE s.enabled = 1 AND s.deleted_at IS NULL AND t.deleted_at IS NULL");
    ids = rows.filter((r) => (type === 'check' ? r.status === 'ready' : r.status !== 'ready' || req.body.rebuild)).map((r) => r.id);
  }
  if (!ids.length) throw bad(type === 'check' ? '没有已建立基线的监测源，请先建立基线' : '没有需要建立基线的监测源（已全部完成，可勾选后“重建基线”）');
  return enqueue({ type, sourceIds: ids, topicId: topicId || null });
}));
app.get('/api/runs', wrap((req) => listRuns({ topicId: req.query.topicId ? Number(req.query.topicId) : null })));
app.get('/api/runs/:id', wrap((req) => ({ ...getRun(id(req)), feed: runFeed(id(req)) })));
app.post('/api/runs/:id/:action', wrap((req) => {
  const f = { pause: pauseRun, resume: resumeRun, cancel: cancelRun }[req.params.action]; if (!f) throw bad('未知操作');
  return f(id(req));
}));

// ---------------------------------------------------------------- items
const ITEM_COLS = `i.id, i.source_id, i.topic_id, i.url, i.kind, i.title, i.published_at, i.summary, i.summary_engine, i.matched_terms, i.content_type,
  i.size, i.file_path, i.screenshot_path, i.is_baseline, i.change_type, i.first_seen, i.last_seen, i.read, s.name source_name, s.category source_category, t.name topic_name,
  i.ai_aviation, i.ai_ict, i.ai_ai, i.ai_relevant, i.ai_score, i.ai_category, i.ai_reason, i.ai_engine, i.ai_checked_at,
  (SELECT GROUP_CONCAT(f.folder_id) FROM item_folders f JOIN folders d ON d.id = f.folder_id AND d.deleted_at IS NULL WHERE f.item_id = i.id) folder_ids`;
const itemRow = (r) => ({ ...r, matched_terms: parseJson(r.matched_terms, []), folder_ids: r.folder_ids ? String(r.folder_ids).split(',').map(Number) : [] });
app.get('/api/items', wrap((req) => {
  const where = ['s.deleted_at IS NULL', 't.deleted_at IS NULL']; const p = [];
  if (req.query.topicId) { where.push('i.topic_id = ?'); p.push(Number(req.query.topicId)); }
  if (req.query.sourceId) { where.push('i.source_id = ?'); p.push(Number(req.query.sourceId)); }
  if (req.query.scope === 'updates') where.push('i.is_baseline = 0');
  if (req.query.scope === 'baseline') where.push("i.is_baseline = 1 AND i.change_type != 'filtered'");
  if (req.query.kind) { where.push('i.kind = ?'); p.push(req.query.kind); }
  if (req.query.runId) { where.push('i.run_id = ?'); p.push(Number(req.query.runId)); }
  if (req.query.folderId) { where.push('i.id IN (SELECT item_id FROM item_folders WHERE folder_id = ?)'); p.push(Number(req.query.folderId)); }
  return all(`SELECT ${ITEM_COLS} FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id WHERE ${where.join(' AND ')} ORDER BY COALESCE(i.published_at, i.first_seen) DESC LIMIT 20000`, ...p)
    .map(itemRow);
}));
app.get('/api/items/:id', wrap((req) => {
  const r = get(`SELECT ${ITEM_COLS}, i.text, i.diff_excerpt, s.url source_url FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id WHERE i.id = ?`, id(req));
  if (!r) throw Object.assign(new Error('内容不存在'), { status: 404 });
  if (!r.read) run('UPDATE items SET read = 1 WHERE id = ?', r.id);
  return itemRow(r);
}));
// 要闻汇编
app.get('/api/compile/options', wrap((req) => compileOptions(String(req.query.topicIds || '').split(',').filter(Boolean).map(Number), String(req.query.from), String(req.query.to))));
app.get('/api/compilations', wrap(() => listCompilations()));
app.get('/api/compilations/:id', wrap((req) => readCompilation(id(req)) || Promise.reject(Object.assign(new Error('汇编不存在'), { status: 404 }))));
app.post('/api/compilations', wrap((req) => {
  let picks = req.body.picks || [];
  if (req.body.lastDays || req.body.lastWeek) { const to = new Date(); const from = new Date(); from.setDate(to.getDate() - (Number(req.body.lastDays) || 7) + 1);
    const [f, t] = req.body.lastWeek ? lastWeek() : [digestDayOf(from.toISOString()), digestDayOf(to.toISOString())];
    picks = compileOptions((req.body.topicIds || []).map(Number), f, t).flatMap((x) => x.days.map((d) => ({ topicId: x.topicId, day: d.day })));
    return compileDigests({ picks, kind: req.body.lastWeek ? 'week' : 'recent', from: f, to: t, title: req.body.title });
  }
  return compileDigests({ picks, kind: req.body.kind || 'custom', title: req.body.title });
}));
app.delete('/api/compilations/:id', wrap((req) => { run('DELETE FROM compilations WHERE id = ?', id(req)); emit('digest.changed', {}); return { ok: true }; }));
app.get('/api/compilations/:id/export', async (req, res) => {
  try {
    const c = readCompilation(id(req)); if (!c) return res.status(404).json({ error: '汇编不存在' });
    const fmt = String(req.query.format || 'html'); const buf = await exportDigests([compilationAsDigest(c)], fmt);
    res.setHeader('Content-Type', DIGEST_FORMATS[fmt].mime);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${c.title.replace(/[\\/:*?"<>|~ ]+/g, '_')}.${DIGEST_FORMATS[fmt].ext}`)}`);
    res.send(buf);
  } catch (e) { logError('digest', e, '导出要闻汇编失败'); res.status(e.status || 500).json({ error: e.message }); }
});
// 大模型快速配置（新手欢迎页）：默认地址与模型；Key 可由应用旁的预置文件提供——只在服务端读取，绝不返回界面
const QUICK_DEFAULT = { provider: 'custom', protocol: 'openai', baseURL: 'http://models.ascend.huawei.com/v1', model: 'glm-5.3-flash' };
function preset() {
  const f = process.env.NM_PRESET_FILE || path.join(APP_ROOT, 'NewsMonitor.preset.json');
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\ufeff/, '')); return j.llm || j; } catch { return {}; }
}
app.get('/api/model/quick', wrap(() => {
  const p = preset(); const cur = getSettings().ai?.llm || {};
  return { baseURL: p.baseURL || QUICK_DEFAULT.baseURL, model: p.model || QUICK_DEFAULT.model, hasPresetKey: !!p.apiKey, configured: !!(cur.baseURL && (cur.apiKeyEnc || !/^https?:\/\//.test(cur.baseURL || 'x'))) || !!cur.apiKeyEnc, current: { baseURL: cur.baseURL || '', model: cur.model || '' } };
}));
app.post('/api/model/quick', wrap(async (req) => {
  const p = preset(); const b = req.body || {};
  const apiKey = String(b.apiKey || '').trim() || (b.usePreset !== false ? p.apiKey || '' : '');
  if (!apiKey) throw bad('请填写 API Key');
  const llm = { provider: p.provider || QUICK_DEFAULT.provider, protocol: p.protocol || QUICK_DEFAULT.protocol, baseURL: String(b.baseURL || p.baseURL || QUICK_DEFAULT.baseURL).trim(), model: String(b.model || p.model || QUICK_DEFAULT.model).trim() };
  if (b.test) return models.test({ ...llm, apiKey, once: true });
  models.setConfig({ allowNetwork: true, llm: { ...llm, apiKey } });
  log('info', 'model', `快速配置大模型：${llm.baseURL}（模型 ${llm.model}，Key ${String(b.apiKey || '').trim() ? '用户填写' : '预置'}）`);
  emit('settings', publicSettings());
  return { ok: true, state: models.state() };
}));
// 业务与技术全景图
app.get('/api/topics/:id/panorama', wrap((req) => readPanorama(id(req), req.query.lang)));
app.post('/api/topics/:id/panorama/translate', wrap((req) => translatePanorama(id(req), String(req.body.lang || ''), { traceId: req.body.traceId })));
app.post('/api/topics/:id/panorama/build', wrap(async (req) => { const r = await buildPanorama(id(req), { mode: req.body.mode === 'rebuild' ? 'rebuild' : 'update', traceId: req.body.traceId }); touchWorkspace(id(req)); return req.body.lang ? readPanorama(id(req), req.body.lang) : r; }));
app.get('/api/topics/:id/panorama/export', async (req, res) => {
  try {
    const fmt = String(req.query.format || 'pptx'); const t = get('SELECT name FROM topics WHERE id = ?', id(req));
    const lang = req.query.lang ? String(req.query.lang) : undefined;
    const buf = await exportPanorama(id(req), fmt, lang);
    const ext = { pptx: 'pptx', docx: 'docx', md: 'md', html: 'html' }[fmt];
    res.setHeader('Content-Type', { pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', md: 'text/markdown; charset=utf-8', html: 'text/html; charset=utf-8' }[fmt]);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`全景图-${t?.name || ''}${lang ? `-${lang}` : ''}.${ext}`)}`);
    res.send(buf);
  } catch (e) { if ((e.status || 500) >= 500) logError('panorama', e, '导出全景图失败'); res.status(e.status || 500).json({ error: e.message }); }
});
// 每日要闻
app.get('/api/digests/days', wrap((req) => digestDays(req.query.topicId)));
app.get('/api/digests/day/:day', wrap((req) => readDigest(req.query.topicId, req.params.day)));
app.post('/api/digests/generate', wrap(async (req) => {
  const tid = Number(req.body.topicId) || 0;
  let list = req.body.days || (req.body.day ? [req.body.day] : []);
  if (req.body.missing) list = digestDays(tid).filter((d) => d.updates && !d.digest).map((d) => d.day).slice(0, Number(req.body.limit) || 7);
  const out = [];
  for (const day of list) { if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue; const d = await generateDigest(tid, day); out.push({ day, items: d?.items.length || 0, engine: d?.engine || '' }); }
  return { generated: out };
}));
app.delete('/api/digests/day/:day', wrap((req) => { run('DELETE FROM digests WHERE topic_id = ? AND day = ?', Number(req.query.topicId) || 0, req.params.day); emit('digest.changed', {}); return { ok: true }; }));
app.get('/api/digests/export', async (req, res) => {
  try {
    const tid = Number(req.query.topicId) || 0; const fmt = String(req.query.format || 'html');
    const days = String(req.query.days || '').split(',').filter(Boolean);
    const list = (days.length ? days : digestDays(tid).filter((d) => d.digest).map((d) => d.day)).map((d) => readDigest(tid, d)).filter(Boolean);
    if (!list.length) return res.status(400).json({ error: '没有可导出的每日要闻' });
    const buf = await exportDigests(list, fmt);
    const scope = list[0].scope.replace(/[\\/:*?"<>|]+/g, '_');
    const name = `每日要闻-${scope}-${list.length === 1 ? list[0].day : `${list.at(-1).day}_${list[0].day}`}.${DIGEST_FORMATS[fmt].ext}`;
    log('info', 'digest', `导出每日要闻 ${list.length} 天（${DIGEST_FORMATS[fmt].label}）`, { topicId: tid || null });
    res.setHeader('Content-Type', DIGEST_FORMATS[fmt].mime);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.send(buf);
  } catch (e) { logError('digest', e, '导出每日要闻失败'); res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/digests/import', express.raw({ type: () => true, limit: '60mb' }), wrap(async (req) => {
  const name = String(req.query.name || ''); const pageTopic = Number(req.query.topicId) || 0;
  if (!req.body?.length) throw bad('文件是空的');
  const list = await parseDigests(req.body, name);
  if (!list.length) throw bad('没有在文件中找到每日要闻（需要带日期的标题，或本应用导出的文件）');
  const done = [];
  tx(() => {
    for (const d of list) {
      // the scope written in the file decides the topic when it names one of ours; otherwise the page's
      const t = d.scope && d.scope !== '全部主题' ? get('SELECT id FROM topics WHERE name = ? AND deleted_at IS NULL', d.scope) : null;
      const tid = t ? t.id : d.scope === '全部主题' ? 0 : pageTopic;
      const items = d.items.map((x) => ({ itemId: null, title: x.title, url: x.url, source: x.source, brief: x.brief, category: x.category, score: x.score, published: x.published }));
      run(`INSERT INTO digests(topic_id, day, headline, summary, items, total, engine, imported, source_file, created_at, updated_at) VALUES(?,?,?,?,?,?,?,1,?,?,?)
        ON CONFLICT(topic_id, day) DO UPDATE SET headline = excluded.headline, summary = excluded.summary, items = excluded.items, total = excluded.total, engine = excluded.engine, imported = 1, source_file = excluded.source_file, updated_at = excluded.updated_at`,
      tid, d.day, d.headline, d.summary, JSON.stringify(items), d.total || 0, '导入', name, now(), now());
      done.push({ day: d.day, topicId: tid, items: items.length });
    }
  });
  log('info', 'digest', `导入每日要闻 ${done.length} 天：${name}`);
  emit('digest.changed', {});
  return { imported: done, format: detectDigestFormat(name) };
}));
// AI 识别新动态
app.get('/api/classify', wrap(() => ({ job: currentJob(), status: classifyReady() })));
app.post('/api/classify', wrap((req) => startJob({ topicId: req.body.topicId, ids: req.body.ids, force: !!req.body.force })));
app.post('/api/classify/cancel', wrap(() => cancelJob()));
// folders (收藏夹)
const FOLDER_SQL = (scoped) => `SELECT d.*, (SELECT COUNT(*) FROM item_folders f JOIN items i ON i.id = f.item_id JOIN sources s ON s.id = i.source_id WHERE f.folder_id = d.id AND s.deleted_at IS NULL ${scoped ? 'AND i.topic_id = ?' : ''}) count FROM folders d WHERE d.deleted_at IS NULL ORDER BY d.sort, d.id`;
app.get('/api/folders', wrap((req) => (req.query.topicId ? all(FOLDER_SQL(true), Number(req.query.topicId)) : all(FOLDER_SQL(false)))));
app.post('/api/folders', wrap((req) => {
  const name = String(req.body.name || '').trim().slice(0, 40); if (!name) throw bad('请填写文件夹名称');
  if (get('SELECT 1 FROM folders WHERE name = ? AND deleted_at IS NULL', name)) throw bad('已有同名文件夹');
  const fid = Number(run('INSERT INTO folders(name, icon, sort, created_at) VALUES(?,?,?,?)', name, req.body.icon || '📁', (get('SELECT MAX(sort) m FROM folders').m || 0) + 1, now()).lastInsertRowid);
  log('info', 'folders', `新建文件夹：${name}`); emit('folders.changed', {}); return get('SELECT * FROM folders WHERE id = ?', fid);
}));
app.patch('/api/folders/:id', wrap((req) => {
  const f = get('SELECT * FROM folders WHERE id = ? AND deleted_at IS NULL', id(req)); if (!f) throw bad('文件夹不存在');
  const name = req.body.name !== undefined ? String(req.body.name).trim().slice(0, 40) : f.name; if (!name) throw bad('请填写文件夹名称');
  if (name !== f.name && get('SELECT 1 FROM folders WHERE name = ? AND deleted_at IS NULL AND id != ?', name, f.id)) throw bad('已有同名文件夹');
  run('UPDATE folders SET name = ?, icon = ? WHERE id = ?', name, req.body.icon ?? f.icon, f.id); emit('folders.changed', {}); return get('SELECT * FROM folders WHERE id = ?', f.id);
}));
app.delete('/api/folders/:id', wrap((req) => {
  const f = get('SELECT * FROM folders WHERE id = ?', id(req)); if (!f) throw bad('文件夹不存在');
  tx(() => { run('DELETE FROM item_folders WHERE folder_id = ?', f.id); run('UPDATE folders SET deleted_at = ? WHERE id = ?', now(), f.id); });
  log('info', 'folders', `删除文件夹：${f.name}（其中的动态不受影响）`); emit('folders.changed', {}); return { ok: true };
}));
app.post('/api/folders/:id/items', wrap((req) => {
  const f = get('SELECT * FROM folders WHERE id = ? AND deleted_at IS NULL', id(req)); if (!f) throw bad('文件夹不存在');
  const ids = (req.body.ids || []).map(Number); const topics = new Set();
  tx(() => { for (const i of ids) { if (req.body.remove) run('DELETE FROM item_folders WHERE folder_id = ? AND item_id = ?', f.id, i); else run('INSERT OR IGNORE INTO item_folders(folder_id, item_id, added_at) VALUES(?,?,?)', f.id, i, now()); const t = get('SELECT topic_id FROM items WHERE id = ?', i)?.topic_id; if (t) topics.add(t); } });
  for (const t of topics) touchWorkspace(t);
  emit('folders.changed', {}); return { ok: true, count: get('SELECT COUNT(*) n FROM item_folders WHERE folder_id = ?', f.id).n };
}));
app.post('/api/items/read', wrap((req) => { tx(() => { for (const i of req.body.ids || []) run('UPDATE items SET read = ? WHERE id = ?', req.body.read === false ? 0 : 1, i); }); return { ok: true }; }));

app.get('/api/stats', wrap(() => {
  const days = all(`SELECT substr(first_seen, 1, 10) day, COUNT(*) n FROM items WHERE is_baseline = 0 AND first_seen >= ? GROUP BY day ORDER BY day`, new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10));
  return { topics: all(TOPIC_SQL + ' ORDER BY t.id'), days, generatedAt: now() };
}));

// ---------------------------------------------------------------- notifications
app.get('/api/notifications', wrap(() => all('SELECT n.*, t.name topic_name FROM notifications n LEFT JOIN topics t ON t.id = n.topic_id ORDER BY n.id DESC LIMIT 5000').map((n) => ({ ...n, target: parseJson(n.target, {}) }))));
// toasts raised in the UI are stored too (already seen, so stored as read)
app.post('/api/notifications', wrap((req) => {
  const b = req.body; if (!b.message) throw bad('message 必填');
  const r = run('INSERT INTO notifications(time, category, level, message, target, topic_id, read) VALUES(?,?,?,?,?,?,1)', now(), b.category || '操作', b.level || 'info', String(b.message), JSON.stringify(b.target || {}), b.topicId || null);
  emit('notifications.changed', {}); return { id: Number(r.lastInsertRowid) };
}));
app.post('/api/notifications/read', wrap((req) => {
  if (req.body.all) run('UPDATE notifications SET read = 1'); else tx(() => { for (const i of req.body.ids || []) run('UPDATE notifications SET read = 1 WHERE id = ?', i); });
  emit('notifications.changed', {}); return { ok: true };
}));
app.post('/api/notifications/delete', wrap((req) => { tx(() => { for (const i of req.body.ids || []) run('DELETE FROM notifications WHERE id = ?', i); }); emit('notifications.changed', {}); return { ok: true }; }));

// ---------------------------------------------------------------- log
// errors raised in the UI (renderer) land in the same single log
app.post('/api/log/client', wrap((req) => {
  const b = req.body || {};
  log(b.level === 'warn' ? 'warn' : 'error', 'ui', String(b.message || '界面错误').slice(0, 2000), { stack: String(b.stack || '').slice(0, 8000), view: b.view, url: b.url });
  return { ok: true };
}));
app.get('/api/log', wrap((req) => readLog({ level: req.query.level, q: req.query.q, topicId: req.query.topicId })));
app.delete('/api/log', wrap(() => { clearLog(); log('info', 'log', '日志已清空'); return { ok: true }; }));
app.get('/api/log/export', (req, res) => {
  const filtered = req.query.filtered === '1';
  res.setHeader('Content-Disposition', `attachment; filename="news-monitor-log-${new Date().toISOString().slice(0, 10)}${filtered ? '-filtered' : ''}.log"`);
  if (!filtered) return fs.existsSync(LOG_FILE) ? res.sendFile(LOG_FILE) : res.send('');
  res.type('text/plain').send(readLog({ level: req.query.level, q: req.query.q, topicId: req.query.topicId, limit: 1e6 }).map((e) => JSON.stringify(e)).join('\n'));
});

// ---------------------------------------------------------------- settings & AI
app.get('/api/settings', wrap(() => publicSettings()));
// settings shown at start-up: new / migrated / adopted from another version (desktop only)
function settingsStatus() {
  let st = null; try { st = JSON.parse(process.env.NM_SETTINGS_STATUS || 'null'); } catch { /* none */ }
  if (!st || st.kind === 'same') return st;
  const gsx = createRequire(import.meta.url)('./global-settings.cjs');
  const a = getSettings(); const dsk = gsx.section('desktop'); const llm = a.ai?.llm || {};
  return { ...st, file: settingsFile().file, summary: { dataDir: dsk.dataDir || '', model: llm.model ? `${llm.provider || ''} · ${llm.model}` : '', hasKey: !!llm.apiKeyEnc, schedule: a.schedule?.enabled === false ? '关闭' : a.schedule?.time, theme: a.theme, topics: get('SELECT COUNT(*) n FROM topics WHERE deleted_at IS NULL').n } };
}
app.post('/api/settings/ack', wrap(() => {
  const gsx = createRequire(import.meta.url)('./global-settings.cjs');
  gsx.patchSection('meta', { lastAppVersion: pkg.version, lastAppDir: process.env.NM_RUN_DIR || APP_ROOT, lastAck: now() });
  try { const st = JSON.parse(process.env.NM_SETTINGS_STATUS || 'null'); if (st) { log('info', 'settings', `设置：${{ new: '使用新设置', migrated: '沿用导入的旧版本设置', existing: '沿用本机已有的设置' }[st.kind] || '确认'}（${settingsFile().file}）`); process.env.NM_SETTINGS_STATUS = JSON.stringify({ ...st, kind: 'same' }); } } catch { /* ignore */ }
  return { ok: true };
}));
/** start over with new settings: the current file is kept as a backup next to it; the desktop app then restarts */
app.post('/api/settings/reset', wrap(() => {
  const gsx = createRequire(import.meta.url)('./global-settings.cjs');
  const f = settingsFile().file; const backup = f.replace(/\.json$/, `.${now().replace(/[-:]/g, '').slice(0, 15)}.bak.json`);
  try { fs.copyFileSync(f, backup); } catch { /* nothing to back up */ }
  gsx.save({ meta: { lastAppVersion: pkg.version, lastAppDir: process.env.NM_RUN_DIR || APP_ROOT, lastAck: now() } });
  log('info', 'settings', `改用新设置；原设置已备份到 ${backup}`);
  return { ok: true, backup };
}));
app.put('/api/settings', wrap((req) => {
  const { ai, ...patch } = req.body;
  saveSettings(patch); log('info', 'settings', '设置已保存'); emit('settings', publicSettings());
  return publicSettings();
}));
// 🩺 诊断：用已保存的设置，按实际功能的方式调用（真实大小的摘要任务），并与最近一次成功的测试对比请求
app.post('/api/model/diagnose', wrap(async () => {
  const para = '土耳其航空（Turkish Airlines, THY）今日宣布与多家技术供应商签署合作协议，计划在未来三年内完成订座、离港与常旅客系统的云化改造，并在伊斯坦布尔新机场部署新一代自助值机与行李追踪系统。公司表示，此举将提升运营效率与旅客体验，同时满足欧洲数据合规要求。';
  return models.diagnose({ task: 'summarize', label: '新内容摘要（约 4000 字正文）', input: { title: 'Turkish Airlines 数字化转型合作公告', text: Array.from({ length: 30 }, () => para).join('\n'), terms: ['土耳其航空', 'Turkish Airlines', 'THY'] } });
}));
app.use('/api/model', models.router(express));

// ---------------------------------------------------------------- recycle bin
app.get('/api/recycle', wrap(() => [
  ...all('SELECT id, name, deleted_at, \'topic\' kind, NULL topic_name FROM topics WHERE deleted_at IS NOT NULL'),
  ...all('SELECT s.id, s.name || \'（\' || s.url || \'）\' name, s.deleted_at, \'source\' kind, t.name topic_name FROM sources s JOIN topics t ON t.id = s.topic_id WHERE s.deleted_at IS NOT NULL'),
  ...all('SELECT x.id, x.term name, x.deleted_at, \'term\' kind, t.name topic_name FROM terms x JOIN topics t ON t.id = x.topic_id WHERE x.deleted_at IS NOT NULL'),
].sort((a, b) => b.deleted_at.localeCompare(a.deleted_at))));
const TABLE = { topic: 'topics', source: 'sources', term: 'terms' };
app.post('/api/recycle/restore', wrap((req) => { tx(() => { for (const x of req.body.items || []) if (TABLE[x.kind]) run(`UPDATE ${TABLE[x.kind]} SET deleted_at = NULL WHERE id = ?`, x.id); }); log('info', 'recycle', `恢复 ${(req.body.items || []).length} 项`); return { ok: true }; }));
app.post('/api/recycle/purge', wrap((req) => {
  tx(() => {
    for (const x of req.body.items || []) {
      if (x.kind === 'term') run('DELETE FROM terms WHERE id = ? AND deleted_at IS NOT NULL', x.id);
      if (x.kind === 'source') { run('DELETE FROM items WHERE source_id = ?', x.id); for (const t of ['site_changes', 'site_scans', 'site_pages']) run(`DELETE FROM ${t} WHERE source_id = ?`, x.id); run('DELETE FROM sources WHERE id = ? AND deleted_at IS NOT NULL', x.id); }
      if (x.kind === 'topic') {
        if (!get('SELECT id FROM topics WHERE id = ? AND deleted_at IS NOT NULL', x.id)) continue;
        for (const t of ['site_changes', 'site_scans', 'site_pages']) run(`DELETE FROM ${t} WHERE source_id IN (SELECT id FROM sources WHERE topic_id = ?)`, x.id);
        run('DELETE FROM items WHERE topic_id = ?', x.id); run('DELETE FROM sources WHERE topic_id = ?', x.id); run('DELETE FROM terms WHERE topic_id = ?', x.id); run('DELETE FROM topics WHERE id = ?', x.id);
      }
    }
  });
  log('info', 'recycle', `永久删除 ${(req.body.items || []).length} 项`); return { ok: true };
}));

// ---------------------------------------------------------------- misc
app.post('/api/feedback', wrap((req) => { const t = String(req.body.text || '').trim(); if (!t) throw bad('请填写反馈内容'); run('INSERT INTO feedback(time, text) VALUES(?,?)', now(), t); log('info', 'feedback', '反馈已加入发送队列（发件邮箱未配置，暂存本地）'); return { ok: true, queued: true }; }));
app.get('/api/docs/requirements.docx', (req, res) => {
  // packaged builds carry an ASCII file name (zip tools mangle non-ASCII names on some Windows versions)
  const f = [path.join(APP_ROOT, 'docs', 'requirements.docx'), path.join(APP_ROOT, 'docs', '业界动态监测-需求文档.docx')].find((x) => fs.existsSync(x)) || '';
  if (!f) return res.status(404).send('Word 版需求文档尚未生成');
  res.download(f, '业界动态监测-需求文档.docx');
});
app.get('/api/docs/:name', (req, res) => {
  const f = { requirements: 'docs/requirements.md', guide: 'docs/guide.md' }[req.params.name];
  if (!f) return res.status(404).end();
  const file = path.join(APP_ROOT, f);
  if (!fs.existsSync(file)) { log('error', 'help', `帮助文档缺失：${file}`); return res.type('text/markdown').send(`> 帮助文档缺失（${f}），请重新安装最新版本。`); }
  res.type('text/markdown').send(fs.readFileSync(file, 'utf8'));
});
app.post('/api/reveal', wrap((req) => {
  const special = { '@log': () => logFile().file, '@settings': () => settingsFile().file };
  const ref = String(req.body.path || '');
  const p = special[ref] ? special[ref]() : ref.startsWith('ws:') ? resolveRef(ref) : path.resolve(DATA_DIR, ref);
  if (!p || (!special[ref] && !ref.startsWith('ws:') && !p.startsWith(DATA_DIR))) throw bad('路径无效');
  const dir = fs.existsSync(p) && fs.statSync(p).isFile() ? path.dirname(p) : p;
  const cmd = process.platform === 'win32' ? ['explorer', [`/select,${p}`]] : process.platform === 'darwin' ? ['open', ['-R', p]] : ['xdg-open', [dir]];
  try { spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch { /* no desktop */ }
  return { ok: true, path: p };
}));

app.use('/data/files', express.static(path.join(DATA_DIR, 'files'), { fallthrough: false }));
app.use('/data/screenshots', express.static(path.join(DATA_DIR, 'screenshots'), { fallthrough: false }));
const dist = path.join(APP_ROOT, 'web', 'dist');
app.use(express.static(dist));
app.get(/^\/(?!api|data).*/, (req, res) => (fs.existsSync(path.join(dist, 'index.html')) ? res.sendFile(path.join(dist, 'index.html')) : res.status(503).send('前端未构建：请先运行 npm run build（开发模式用 npm run dev）')));

// ---------------------------------------------------------------- start
/** Desktop: run inside Electron's main process. Resolves with the listening server; never exits the process. */
function catchProcessErrors() {
  process.on('uncaughtException', (e) => logError('process', e, '未捕获的异常'));
  process.on('unhandledRejection', (e) => logError('process', e, '未处理的 Promise 拒绝'));
}

function startup() {
  try { migrateWorkspaces(); } catch (e) { logError('workspace', e, '移动任务文件夹失败'); }
  try { acquireLocks(); } catch (e) { logError('workspace', e, '任务空间加锁失败'); }
  recoverRuns();
}
export function startEmbedded(port) {
  catchProcessErrors();
  startup();
  startScheduler();
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => { log('info', 'app', `业界动态监测 v${pkg.version}（桌面版）已启动：http://127.0.0.1:${port}（数据目录 ${DATA_DIR}，日志 ${logFile().file}）`); resolve(server); });
    server.on('error', reject);
  });
}
export const shutdown = () => { flushWorkspaces(); releaseLocks(); return closeBrowser(); };

export function start(port = Number(process.env.PORT || 5320)) {
  catchProcessErrors();
  startup();
  startScheduler();
  const server = app.listen(port, '127.0.0.1', () => {
    log('info', 'app', `业界动态监测 v${pkg.version} 已启动：http://127.0.0.1:${port}（数据目录 ${DATA_DIR}）`);
    console.log(`业界动态监测 v${pkg.version} → http://127.0.0.1:${port}`);
    if (process.env.NM_OPEN === '1') openBrowser(`http://127.0.0.1:${port}`);
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') { console.log(`已有实例在运行：http://127.0.0.1:${port}`); if (process.env.NM_OPEN === '1') openBrowser(`http://127.0.0.1:${port}`); process.exit(0); }
    throw e;
  });
  const quit = async () => { flushWorkspaces(); releaseLocks(); await closeBrowser(); process.exit(0); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
  return server;
}
function openBrowser(url) {
  const c = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(c[0], c[1], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch { /* ignore */ }
}

/** One-shot mode for OS schedulers: check every baselined source once, then exit. */
async function checkOnce() {
  const { tick } = await import('./scheduler.js');
  recoverRuns();
  const runs = tick({ force: true }) || [];
  console.log(`检查 ${runs.length} 个主题…`);
  for (;;) {
    const busy = get("SELECT COUNT(*) n FROM runs WHERE status IN ('queued','running','pausing','cancelling')").n;
    if (!busy) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  for (const r of runs) { const x = getRun(r.id); console.log(`#${x.id} ${x.status}：新内容 ${x.stats.newItems || 0}，页面更新 ${x.stats.changed || 0}，错误 ${x.stats.errors || 0}`); }
  await closeBrowser(); process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(APP_ROOT, 'server', 'index.js')) {
  if (process.argv.includes('--check-once')) checkOnce(); else start();
}
