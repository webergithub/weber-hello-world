// HTTP API + static UI. Listens on 127.0.0.1 only (a local, single-user app).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { all, get, run, now, tx, parseJson } from './db.js';
import { APP_ROOT, DATA_DIR, LOG_FILE } from './paths.js';
import { addClient, emit } from './events.js';
import { log, logError, logFile, readLog, clearLog } from './log.js';
import { getSettings, saveSettings, publicSettings, setSecret } from './settings.js';
import { aiStatus, runTask, models } from './ai.js';
import { enqueue, pauseRun, resumeRun, cancelRun, listRuns, getRun, runFeed, recoverRuns } from './jobs.js';
import { startScheduler, nextRunAt, scheduledSources } from './scheduler.js';
import { newsSearchUrl, termsOf } from './monitor.js';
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
  schedule: { next: nextRunAt(), sources: scheduledSources().length },
  unread: get('SELECT COUNT(*) n FROM notifications WHERE read = 0').n,
  dataDir: DATA_DIR,
  logFile: logFile(),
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
  (SELECT status FROM runs r WHERE r.topic_id = t.id ORDER BY r.id DESC LIMIT 1) run_status
  FROM topics t WHERE t.deleted_at IS NULL`;
app.get('/api/topics', wrap(() => all(TOPIC_SQL + ' ORDER BY t.id')));
app.get('/api/topics/:id', wrap((req) => get(TOPIC_SQL + ' AND t.id = ?', id(req)) || Promise.reject(Object.assign(new Error('主题不存在'), { status: 404 }))));
app.post('/api/topics', wrap((req) => {
  const input = String(req.body.input || '').trim(); if (!input) throw bad('请输入关键词');
  const r = run('INSERT INTO topics(name, input, created_at, updated_at) VALUES(?,?,?,?)', req.body.name || input, input, now(), now());
  const tid = Number(r.lastInsertRowid);
  run('INSERT INTO terms(topic_id, term, lang, kind, origin, created_at) VALUES(?,?,?,?,?,?)', tid, input, '', '输入词', 'manual', now());
  log('info', 'topic', `新建监测主题：${input}`, { topicId: tid });
  return get(TOPIC_SQL + ' AND t.id = ?', tid);
}));
app.patch('/api/topics/:id', wrap((req) => {
  const b = req.body; const t = get('SELECT * FROM topics WHERE id = ?', id(req)); if (!t) throw bad('主题不存在');
  run('UPDATE topics SET name = ?, description = ?, updated_at = ? WHERE id = ?', b.name ?? t.name, b.description ?? t.description, now(), t.id);
  return get(TOPIC_SQL + ' AND t.id = ?', t.id);
}));
app.delete('/api/topics/:id', wrap((req) => { run('UPDATE topics SET deleted_at = ? WHERE id = ?', now(), id(req)); log('info', 'topic', '主题移入回收站', { topicId: id(req) }); return { ok: true }; }));

// AI: expand a keyword into a tracking-term list (returns suggestions; user confirms)
app.post('/api/topics/:id/expand', wrap(async (req) => {
  const t = get('SELECT * FROM topics WHERE id = ?', id(req));
  const { result, engine } = await runTask('expandTerms', { input: t.input, hint: req.body.hint || t.description }, { ctx: { topicId: t.id } });
  const existing = new Set(all('SELECT LOWER(term) term FROM terms WHERE topic_id = ? AND deleted_at IS NULL', t.id).map((x) => x.term));
  const terms = (result.terms || []).filter((x) => x?.term).map((x) => ({ ...x, exists: existing.has(String(x.term).toLowerCase()) }));
  if (result.canonical && t.name === t.input) run('UPDATE topics SET name = ?, description = ?, updated_at = ? WHERE id = ?', `${t.input}（${result.canonical}）`.replace(`${result.canonical}（${result.canonical}）`, result.canonical), result.description || t.description, now(), t.id);
  log('info', 'ai', `跟踪词解析：${t.input} → ${terms.length} 个建议（${engine}）`, { topicId: t.id });
  return { canonical: result.canonical, description: result.description, terms, engine };
}));

// ---------------------------------------------------------------- terms
app.get('/api/topics/:id/terms', wrap((req) => all('SELECT * FROM terms WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id', id(req))));
app.post('/api/topics/:id/terms', wrap((req) => {
  const tid = id(req); const list = (req.body.terms || []).filter((x) => String(x.term || '').trim());
  const existing = new Set(all('SELECT LOWER(term) term FROM terms WHERE topic_id = ? AND deleted_at IS NULL', tid).map((x) => x.term));
  let added = 0;
  tx(() => { for (const x of list) { const term = String(x.term).trim(); if (existing.has(term.toLowerCase())) continue; existing.add(term.toLowerCase()); run('INSERT INTO terms(topic_id, term, lang, kind, origin, note, created_at) VALUES(?,?,?,?,?,?,?)', tid, term, x.lang || '', x.kind || '别名', x.origin || 'manual', x.note || '', now()); added++; } });
  log('info', 'terms', `添加跟踪词 ${added} 个`, { topicId: tid });
  return { added };
}));
app.patch('/api/terms/:id', wrap((req) => {
  const t = get('SELECT * FROM terms WHERE id = ?', id(req)); const b = req.body;
  run('UPDATE terms SET term = ?, lang = ?, kind = ?, note = ?, enabled = ? WHERE id = ?', b.term ?? t.term, b.lang ?? t.lang, b.kind ?? t.kind, b.note ?? t.note, b.enabled ?? t.enabled, t.id);
  return get('SELECT * FROM terms WHERE id = ?', t.id);
}));
app.post('/api/terms/delete', wrap((req) => { tx(() => { for (const i of req.body.ids || []) run('UPDATE terms SET deleted_at = ? WHERE id = ?', now(), i); }); return { ok: true }; }));

// ---------------------------------------------------------------- sources
const SOURCE_SQL = `SELECT s.*,
  (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id AND i.is_baseline = 1 AND i.kind != 'doc' AND i.change_type != 'filtered') page_count,
  (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id AND i.kind = 'doc') doc_count,
  (SELECT COUNT(*) FROM items i WHERE i.source_id = s.id AND i.is_baseline = 0) update_count
  FROM sources s WHERE s.deleted_at IS NULL`;
const slimSource = (s) => ({ ...s, watch_urls: parseJson(s.watch_urls, []) });
app.get('/api/topics/:id/sources', wrap((req) => all(SOURCE_SQL + ' AND s.topic_id = ? ORDER BY s.id', id(req)).map(slimSource)));
app.get('/api/sources', wrap(() => all(SOURCE_SQL + ' ORDER BY s.topic_id, s.id').map(slimSource)));

app.post('/api/topics/:id/propose-sources', wrap(async (req) => {
  const t = get('SELECT * FROM topics WHERE id = ?', id(req)); const terms = termsOf(t.id);
  const { result, engine } = await runTask('proposeSources', { canonical: t.name, description: t.description, terms }, { ctx: { topicId: t.id } });
  const list = [
    ...result.filter((x) => x?.url).map((x) => ({ ...x, url: normalizeUrl(x.url, x.url) || x.url, origin: 'ai' })),
    { name: 'Google 新闻搜索（英文）', url: newsSearchUrl(terms.filter((x) => /[a-z]/i.test(x)).length ? terms.filter((x) => /[a-z]/i.test(x)) : terms, 'en'), type: 'news_search', category: '新闻聚合', reason: '按跟踪词检索全网新闻', keyword_filter: false, origin: 'auto' },
    { name: 'Google 新闻搜索（中文）', url: newsSearchUrl(terms.filter((x) => /[一-龥]/.test(x)).length ? terms.filter((x) => /[一-龥]/.test(x)) : terms, 'zh'), type: 'news_search', category: '新闻聚合', reason: '按跟踪词检索中文新闻', keyword_filter: false, origin: 'auto' },
  ];
  const existing = new Set(all('SELECT url FROM sources WHERE topic_id = ? AND deleted_at IS NULL', t.id).map((x) => x.url));
  log('info', 'ai', `监测范围建议：${list.length} 个（${engine}）`, { topicId: t.id });
  return { sources: list.map((x) => ({ ...x, exists: existing.has(x.url) })), engine };
}));
app.post('/api/topics/:id/sources', wrap((req) => {
  const tid = id(req); let added = 0;
  const existing = new Set(all('SELECT url FROM sources WHERE topic_id = ? AND deleted_at IS NULL', tid).map((x) => x.url));
  tx(() => {
    for (const x of req.body.sources || []) {
      const url = normalizeUrl(String(x.url || '').trim(), undefined); if (!url || existing.has(url)) continue; existing.add(url);
      run('INSERT INTO sources(topic_id, name, url, type, category, feed_url, origin, reason, keyword_filter, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        tid, x.name || new URL(url).hostname, url, x.type || 'website', x.category || '', x.feed_url || '', x.origin || 'manual', x.reason || '', x.keyword_filter ? 1 : 0, now());
      added++;
    }
  });
  log('info', 'sources', `添加监测源 ${added} 个`, { topicId: tid });
  return { added };
}));
app.patch('/api/sources/:id', wrap((req) => {
  const s = get('SELECT * FROM sources WHERE id = ?', id(req)); const b = req.body;
  const url = b.url ? normalizeUrl(b.url) : s.url; if (!url) throw bad('网址无效');
  const resetStatus = (url !== s.url || (b.feed_url ?? s.feed_url) !== s.feed_url) && s.status !== 'new';
  run('UPDATE sources SET name = ?, url = ?, type = ?, category = ?, feed_url = ?, keyword_filter = ?, enabled = ?, max_pages = ?, max_depth = ?, status = ? WHERE id = ?',
    b.name ?? s.name, url, b.type ?? s.type, b.category ?? s.category, b.feed_url ?? s.feed_url, b.keyword_filter ?? s.keyword_filter, b.enabled ?? s.enabled,
    b.max_pages === undefined ? s.max_pages : b.max_pages || null, b.max_depth === undefined ? s.max_depth : (b.max_depth === '' || b.max_depth === null ? null : Number(b.max_depth)), resetStatus ? 'new' : s.status, s.id);
  return slimSource(get(SOURCE_SQL + ' AND s.id = ?', s.id));
}));
app.post('/api/sources/delete', wrap((req) => { tx(() => { for (const i of req.body.ids || []) run('UPDATE sources SET deleted_at = ? WHERE id = ?', now(), i); }); log('info', 'sources', `监测源移入回收站 ×${(req.body.ids || []).length}`); return { ok: true }; }));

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
  i.size, i.file_path, i.screenshot_path, i.is_baseline, i.change_type, i.first_seen, i.last_seen, i.read, s.name source_name, s.category source_category, t.name topic_name`;
app.get('/api/items', wrap((req) => {
  const where = ['s.deleted_at IS NULL', 't.deleted_at IS NULL']; const p = [];
  if (req.query.topicId) { where.push('i.topic_id = ?'); p.push(Number(req.query.topicId)); }
  if (req.query.sourceId) { where.push('i.source_id = ?'); p.push(Number(req.query.sourceId)); }
  if (req.query.scope === 'updates') where.push('i.is_baseline = 0');
  if (req.query.scope === 'baseline') where.push("i.is_baseline = 1 AND i.change_type != 'filtered'");
  if (req.query.kind) { where.push('i.kind = ?'); p.push(req.query.kind); }
  if (req.query.runId) { where.push('i.run_id = ?'); p.push(Number(req.query.runId)); }
  return all(`SELECT ${ITEM_COLS} FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id WHERE ${where.join(' AND ')} ORDER BY COALESCE(i.published_at, i.first_seen) DESC LIMIT 20000`, ...p)
    .map((r) => ({ ...r, matched_terms: parseJson(r.matched_terms, []) }));
}));
app.get('/api/items/:id', wrap((req) => {
  const r = get(`SELECT ${ITEM_COLS}, i.text, i.diff_excerpt, s.url source_url FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id WHERE i.id = ?`, id(req));
  if (!r) throw Object.assign(new Error('内容不存在'), { status: 404 });
  if (!r.read) run('UPDATE items SET read = 1 WHERE id = ?', r.id);
  return { ...r, matched_terms: parseJson(r.matched_terms, []) };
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
      if (x.kind === 'source') { run('DELETE FROM items WHERE source_id = ?', x.id); run('DELETE FROM sources WHERE id = ? AND deleted_at IS NOT NULL', x.id); }
      if (x.kind === 'topic') {
        if (!get('SELECT id FROM topics WHERE id = ? AND deleted_at IS NOT NULL', x.id)) continue;
        run('DELETE FROM items WHERE topic_id = ?', x.id); run('DELETE FROM sources WHERE topic_id = ?', x.id); run('DELETE FROM terms WHERE topic_id = ?', x.id); run('DELETE FROM topics WHERE id = ?', x.id);
      }
    }
  });
  log('info', 'recycle', `永久删除 ${(req.body.items || []).length} 项`); return { ok: true };
}));

// ---------------------------------------------------------------- misc
app.post('/api/feedback', wrap((req) => { const t = String(req.body.text || '').trim(); if (!t) throw bad('请填写反馈内容'); run('INSERT INTO feedback(time, text) VALUES(?,?)', now(), t); log('info', 'feedback', '反馈已加入发送队列（发件邮箱未配置，暂存本地）'); return { ok: true, queued: true }; }));
app.get('/api/docs/requirements.docx', (req, res) => {
  const f = path.join(APP_ROOT, 'docs', '业界动态监测-需求文档.docx');
  if (!fs.existsSync(f)) return res.status(404).send('Word 版需求文档尚未生成');
  res.download(f, '业界动态监测-需求文档.docx');
});
app.get('/api/docs/:name', (req, res) => {
  const f = { requirements: 'docs/requirements.md', guide: 'docs/guide.md' }[req.params.name];
  if (!f) return res.status(404).end();
  res.type('text/markdown').send(fs.readFileSync(path.join(APP_ROOT, f), 'utf8'));
});
app.post('/api/reveal', wrap((req) => {
  const p = req.body.path === '@log' ? logFile().file : path.resolve(DATA_DIR, String(req.body.path || ''));
  if (req.body.path !== '@log' && !p.startsWith(DATA_DIR)) throw bad('路径无效');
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

export function startEmbedded(port) {
  catchProcessErrors();
  recoverRuns();
  startScheduler();
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => { log('info', 'app', `业界动态监测 v${pkg.version}（桌面版）已启动：http://127.0.0.1:${port}（数据目录 ${DATA_DIR}，日志 ${logFile().file}）`); resolve(server); });
    server.on('error', reject);
  });
}
export const shutdown = () => closeBrowser();

export function start(port = Number(process.env.PORT || 5320)) {
  catchProcessErrors();
  recoverRuns();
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
  const quit = async () => { await closeBrowser(); process.exit(0); };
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
