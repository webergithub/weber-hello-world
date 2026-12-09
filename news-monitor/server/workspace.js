// Task workspaces: every monitoring topic owns a folder on disk that holds everything about it —
//   topic.json            manifest (topic, tracking terms, vendors, sources) — enough to reopen the task
//   数据/items.jsonl       collected pages / articles / documents (metadata + text)
//   生成/                  generated files: 跟踪词.csv, 监测范围.csv, 监测范围.md, 基线小结.md
//   报告/                  新动态-YYYY-MM-DD.md, one per check that found something
//   文档/<来源>/            documents downloaded from the monitored websites (original file names)
//   截图/<来源>/            screenshots of new items
// Task folders live INSIDE the data directory (<数据目录>/任务/<任务名>): one place for everything, so switching,
// moving or backing up the data folder takes every task's files with it. topics.workspace stores the folder name
// relative to <数据目录>/任务; files are referenced as "ws:<topicId>/<relative path>".
// v0.4.0 kept task folders under 文档/业界动态监测 — migrateWorkspaces() moves them in at start-up.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, now, tx, parseJson } from './db.js';
import { DATA_DIR, APP_ROOT } from './paths.js';
import { log, logError } from './log.js';
import { siteMapOutline } from './sitemap.js';

const VERSION = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version;
export const SUB = { docs: '文档', shots: '截图', gen: '生成', reports: '报告', data: '数据' };
export const TASKS_DIR = path.join(DATA_DIR, '任务');
export const workspaceRoot = () => TASKS_DIR;

export const safeName = (s, max = 60) => String(s || '未命名').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, max) || '未命名';
const inside = (p, dir) => { const r = path.relative(dir, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
/** Absolute folder of a topic row (null when it has none yet). */
export const wsDir = (t) => (t?.workspace ? (path.isAbsolute(t.workspace) ? t.workspace : path.join(TASKS_DIR, t.workspace)) : null);
export const freeFolder = (name, topicId) => {
  const base = safeName(name, 40); let n = 1; let rel = base;
  while (fs.existsSync(path.join(TASKS_DIR, rel)) && readManifestTopic(path.join(TASKS_DIR, rel)) !== topicId) rel = `${base} (${++n})`;
  return rel;
};

/** Make the workspace of a topic exist (creating / migrating it on first use) and return its absolute path. */
export function ensureWorkspace(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId);
  if (!t) throw new Error('主题不存在');
  if (t.workspace && path.isAbsolute(t.workspace) && !t.ws_linked) moveIntoDataDir(t);
  const cur = get('SELECT workspace FROM topics WHERE id = ?', topicId).workspace;
  if (cur && fs.existsSync(wsDir({ workspace: cur }))) return wsDir({ workspace: cur });
  const rel = cur || freeFolder(t.input || t.name, t.id);
  const dir = path.join(TASKS_DIR, rel);
  for (const s of Object.values(SUB)) fs.mkdirSync(path.join(dir, s), { recursive: true });
  run('UPDATE topics SET workspace = ? WHERE id = ?', rel, t.id);
  migrateLegacyFiles(t.id, dir);
  writeManifest(t.id);
  log('info', 'workspace', `任务文件夹：${dir}`, { topicId: t.id });
  return dir;
}
function readManifestTopic(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, 'topic.json'), 'utf8')).topic?.id; } catch { return null; } }

/** Move a v0.4.0 task folder (absolute path, e.g. 文档/业界动态监测/土航) into <数据目录>/任务. */
function moveIntoDataDir(t) {
  const old = path.resolve(t.workspace);
  if (inside(old, TASKS_DIR)) { run('UPDATE topics SET workspace = ? WHERE id = ?', path.relative(TASKS_DIR, old), t.id); return; }
  if (!fs.existsSync(old)) { run("UPDATE topics SET workspace = '' WHERE id = ?", t.id); return; }
  const rel = freeFolder(path.basename(old), t.id); const dest = path.join(TASKS_DIR, rel);
  fs.mkdirSync(TASKS_DIR, { recursive: true });
  try { fs.renameSync(old, dest); } catch {
    fs.cpSync(old, dest, { recursive: true, errorOnExist: false });          // other drive: copy, then remove the old one
    try { fs.rmSync(old, { recursive: true, force: true }); } catch (e) { logError('workspace', e, `旧任务文件夹未能删除（已复制到数据目录）：${old}`, { topicId: t.id }); }
  }
  run('UPDATE topics SET workspace = ? WHERE id = ?', rel, t.id);
  try { const parent = path.dirname(old); if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent); } catch { /* keep */ }
  log('info', 'workspace', `任务文件夹已移入数据目录：${old} → ${dest}`, { topicId: t.id });
}
/** Start-up: bring every task folder into the data directory. */
export function migrateWorkspaces() {
  fs.mkdirSync(TASKS_DIR, { recursive: true });
  for (const t of all("SELECT * FROM topics WHERE workspace != '' AND workspace IS NOT NULL AND COALESCE(ws_linked, 0) = 0")) {
    if (!path.isAbsolute(t.workspace)) continue;
    try { moveIntoDataDir(t); } catch (e) { logError('workspace', e, `移动任务文件夹失败：${t.workspace}`, { topicId: t.id }); }
  }
}

/** "ws:<id>/a/b" ↔ absolute path */
export const wsRef = (topicId, abs) => `ws:${topicId}/${path.relative(ensureWorkspace(topicId), abs).split(path.sep).join('/')}`;
export function resolveRef(ref) {
  if (!ref) return null;
  if (!ref.startsWith('ws:')) { const p = path.resolve(DATA_DIR, ref); return inside(p, DATA_DIR) ? p : null; }
  const m = ref.match(/^ws:(\d+)\/(.+)$/); if (!m) return null;
  const dir = wsDir(get('SELECT workspace FROM topics WHERE id = ?', Number(m[1]))); if (!dir) return null;
  const p = path.resolve(dir, m[2]);
  return inside(p, path.resolve(dir)) ? p : null;
}

/** A free file name inside dir (keeps the original name; adds " (2)" … when taken by a different file). */
export function uniquePath(dir, name, sameAs) {
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(name); const stem = safeName(path.basename(name, ext), 80);
  let p = path.join(dir, stem + ext);
  for (let n = 2; fs.existsSync(p); n++) {
    if (sameAs && fs.statSync(p).size === sameAs.length && fs.readFileSync(p).equals(sameAs)) return p;
    p = path.join(dir, `${stem} (${n})${ext}`);
  }
  return p;
}

/** Save a downloaded document into 文档/<source>/ with its original name; returns the "ws:" reference. */
export function saveDocument(topicId, sourceName, url, buffer) {
  const ws = ensureWorkspace(topicId);
  let name = ''; try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { /* keep empty */ }
  if (!name || !path.extname(name)) name = (name || 'document') + '.bin';
  const p = uniquePath(path.join(ws, SUB.docs, safeName(sourceName, 40)), name, buffer);
  if (!fs.existsSync(p)) fs.writeFileSync(p, buffer);
  return wsRef(topicId, p);
}
export function screenshotPath(topicId, sourceName, itemId, title) {
  const ws = ensureWorkspace(topicId);
  return path.join(ws, SUB.shots, safeName(sourceName, 40), `${itemId}-${safeName(title, 40)}.png`);
}

function migrateLegacyFiles(topicId, ws) {
  const rows = all("SELECT i.id, i.file_path, i.screenshot_path, i.title, s.name source FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = ? AND ((i.file_path != '' AND i.file_path NOT LIKE 'ws:%') OR (i.screenshot_path != '' AND i.screenshot_path NOT LIKE 'ws:%'))", topicId);
  let n = 0;
  for (const r of rows) {
    try {
      if (r.file_path && !r.file_path.startsWith('ws:')) {
        const src = path.join(DATA_DIR, r.file_path);
        if (fs.existsSync(src)) { const buf = fs.readFileSync(src); const p = uniquePath(path.join(ws, SUB.docs, safeName(r.source, 40)), path.basename(r.title.match(/（(.+)）$/)?.[1] || path.basename(src)), buf); if (!fs.existsSync(p)) fs.writeFileSync(p, buf); run('UPDATE items SET file_path = ? WHERE id = ?', `ws:${topicId}/${path.relative(ws, p).split(path.sep).join('/')}`, r.id); n++; }
      }
      if (r.screenshot_path && !r.screenshot_path.startsWith('ws:')) {
        const src = path.join(DATA_DIR, r.screenshot_path);
        if (fs.existsSync(src)) { const p = path.join(ws, SUB.shots, safeName(r.source, 40), `${r.id}-${safeName(r.title, 40)}.png`); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.copyFileSync(src, p); run('UPDATE items SET screenshot_path = ? WHERE id = ?', `ws:${topicId}/${path.relative(ws, p).split(path.sep).join('/')}`, r.id); n++; }
      }
    } catch (e) { logError('workspace', e, `迁移文件到任务文件夹失败（条目 ${r.id}）`, { topicId }); }
  }
  if (n) log('info', 'workspace', `已把 ${n} 个已下载文档 / 截图复制到任务文件夹（原文件保留）`, { topicId });
}

// ---------------------------------------------------------------- manifest + generated files
const csv = (rows) => '﻿' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
const pending = new Map();
/** Debounced: refresh topic.json, items.jsonl and the generated files of a topic. */
export function touchWorkspace(topicId) {
  if (!topicId) return;
  clearTimeout(pending.get(topicId));
  pending.set(topicId, setTimeout(() => { pending.delete(topicId); try { writeManifest(topicId); } catch (e) { logError('workspace', e, '更新任务文件夹失败', { topicId }); } }, 800));
}
export function flushWorkspaces() { for (const [id, t] of pending) { clearTimeout(t); pending.delete(id); try { writeManifest(id); } catch { /* logged elsewhere */ } } }

export function writeManifest(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t || t.deleted_at || !t.workspace) return;
  const ws = wsDir(t);
  for (const s of Object.values(SUB)) fs.mkdirSync(path.join(ws, s), { recursive: true });
  const terms = all('SELECT term, lang, kind, origin, note, enabled, sort, role, website FROM terms WHERE topic_id = ? AND deleted_at IS NULL ORDER BY sort, id', topicId);
  const sources = all('SELECT id, name, url, type, category, feed_url, origin, reason, enabled, keyword_filter, site_map, max_pages, max_depth, status, status_note, watch_urls, summary, baseline_at, last_checked FROM sources WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id', topicId)
    .map((s) => ({ ...s, watch_urls: parseJson(s.watch_urls, []) }));
  const manifest = {
    app: 'NewsMonitor', appVersion: VERSION, format: 1, savedAt: now(),
    topic: { id: t.id, name: t.name, input: t.input, description: t.description, languages: parseJson(t.languages, []), country: t.country, created_at: t.created_at },
    terms, sources,
    // folders (收藏夹) this topic's items are filed in — matched by URL on import
    folders: Object.values(all('SELECT d.name, d.icon, i.url FROM item_folders f JOIN folders d ON d.id = f.folder_id AND d.deleted_at IS NULL JOIN items i ON i.id = f.item_id WHERE i.topic_id = ? ORDER BY d.sort, d.id', topicId)
      .reduce((m, r) => { (m[r.name] ||= { name: r.name, icon: r.icon, items: [] }).items.push(r.url); return m; }, {})),
  };
  writeAtomic(path.join(ws, 'topic.json'), JSON.stringify(manifest, null, 2));
  const items = all('SELECT i.*, s.url source_url FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = ? AND s.deleted_at IS NULL ORDER BY i.id', topicId);
  writeAtomic(path.join(ws, SUB.data, 'items.jsonl'), items.map((i) => JSON.stringify({ ...i, matched_terms: parseJson(i.matched_terms, []) })).join('\n'));
  // generated, human-readable files
  const gen = path.join(ws, SUB.gen);
  const ents = terms.filter((x) => x.role !== 'vendor'); const vendors = terms.filter((x) => x.role === 'vendor');
  writeAtomic(path.join(gen, '跟踪词.csv'), csv([['跟踪词', '语言', '类型', '来源', '启用', '说明'], ...ents.map((x) => [x.term, x.lang, x.kind, x.origin === 'ai' ? 'AI' : '手工', x.enabled ? '是' : '否', x.note])]));
  if (vendors.length) writeAtomic(path.join(gen, '相关厂商.csv'), csv([['厂商', '类别', '关系', '官网', '来源'], ...vendors.map((x) => [x.term, x.kind, x.note, x.website, x.origin === 'ai' ? 'AI' : '手工'])]));
  writeAtomic(path.join(gen, '监测范围.csv'), csv([['名称', '网址', '类型', '类别', '仅命中词通知', '启用', '状态', '基线时间', '最近检查', '跟踪理由'], ...sources.map((s) => [s.name, s.url, s.type, s.category, s.keyword_filter ? '是' : '否', s.enabled ? '是' : '否', s.status, s.baseline_at || '', s.last_checked || '', s.reason])]));
  writeAtomic(path.join(gen, '监测范围.md'), [`# ${t.name} · 监测范围`, '', `更新时间：${now().slice(0, 16).replace('T', ' ')}`, '', ...['官方', '官方社媒', '行业媒体', 'ICT 供应商', '新闻聚合', ''].flatMap((cat) => {
    const list = sources.filter((s) => (cat ? s.category === cat : !['官方', '官方社媒', '行业媒体', 'ICT 供应商', '新闻聚合'].includes(s.category)));
    return list.length ? [`## ${cat || '其他'}`, '', ...list.map((s) => `- [${s.name}](${s.url})${s.keyword_filter ? '（仅命中跟踪词时通知）' : ''}${s.reason ? ` —— ${s.reason}` : ''}`), ''] : [];
  })].join('\n'));
  for (const s of sources.filter((x) => x.site_map)) {
    if (get('SELECT 1 FROM site_pages WHERE source_id = ? LIMIT 1', s.id)) writeAtomic(path.join(gen, `网站结构-${safeName(s.name, 40)}.md`), siteMapOutline(s.id));
  }
  const withSummary = sources.filter((s) => s.summary);
  if (withSummary.length) writeAtomic(path.join(gen, '基线小结.md'), [`# ${t.name} · 基线小结`, '', ...withSummary.flatMap((s) => [`## ${s.name}`, '', `${s.url}　基线：${(s.baseline_at || '').slice(0, 16).replace('T', ' ')}`, '', s.summary, ''])].join('\n'));
}

/** Append the new items found by one check run to 报告/新动态-<date>.md */
export function writeUpdateReport(topicId, runId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t?.workspace) return null;
  const ws = wsDir(t);
  const items = all("SELECT i.*, s.name source_name FROM items i JOIN sources s ON s.id = i.source_id WHERE i.topic_id = ? AND i.run_id = ? AND i.is_baseline = 0 ORDER BY i.id", topicId, runId);
  if (!items.length) return null;
  const day = now().slice(0, 10);
  const file = path.join(ws, SUB.reports, `新动态-${day}.md`);
  const head = fs.existsSync(file) ? '' : `# ${t.name} · 新动态 ${day}\n\n`;
  const body = items.map((i) => `## ${i.title}\n\n- 来源：${i.source_name}\n- 网址：${i.url.replace(/#changed-\d+$/, '')}\n- 发现：${i.first_seen.slice(0, 16).replace('T', ' ')}${i.published_at ? `　发布：${i.published_at.slice(0, 10)}` : ''}\n${parseJson(i.matched_terms, []).length ? `- 命中：${parseJson(i.matched_terms, []).join('、')}\n` : ''}${i.file_path ? `- 文件：${i.file_path.replace(/^ws:\d+\//, '')}\n` : ''}${i.screenshot_path ? `- 截图：${i.screenshot_path.replace(/^ws:\d+\//, '')}\n` : ''}\n${i.summary || ''}\n`).join('\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, head + `> 检查 #${runId} · ${now().slice(11, 16)}\n\n` + body + '\n');
  return file;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------- file list + import
const CATEGORY = { [SUB.docs]: '文档', [SUB.shots]: '截图', [SUB.gen]: '生成文件', [SUB.reports]: '报告', [SUB.data]: '数据' };
export function listWorkspace(topicId) {
  const ws = ensureWorkspace(topicId);
  const linked = new Map();
  for (const r of all("SELECT id, title, file_path, screenshot_path FROM items WHERE topic_id = ? AND (file_path LIKE 'ws:%' OR screenshot_path LIKE 'ws:%')", topicId)) {
    if (r.file_path?.startsWith('ws:')) linked.set(r.file_path, r); if (r.screenshot_path?.startsWith('ws:')) linked.set(r.screenshot_path, r);
  }
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && !e.name.endsWith('.tmp')) {
        const rel = path.relative(ws, p).split(path.sep).join('/'); const st = fs.statSync(p); const ref = `ws:${topicId}/${rel}`; const it = linked.get(ref);
        out.push({ ref, rel, name: e.name, folder: path.dirname(rel) === '.' ? '' : path.dirname(rel), category: CATEGORY[rel.split('/')[0]] || (rel === 'topic.json' ? '任务清单' : '其他'), size: st.size, mtime: st.mtime.toISOString(), itemId: it?.id || null, itemTitle: it?.title || '' });
      }
    }
  };
  walk(ws);
  return { path: ws, files: out };
}

/** Reopen a task from a task folder (after reinstalling, from another machine or another data folder, …).
 *  A folder outside the data directory is copied into <数据目录>/任务 first, so everything stays in one place. */
export function importWorkspace(dir, { link = false } = {}) {
  let abs = path.resolve(dir);
  const mf = path.join(abs, 'topic.json');
  if (!fs.existsSync(mf)) throw Object.assign(new Error('该文件夹里没有 topic.json，不是任务文件夹'), { status: 400 });
  if (inside(abs, TASKS_DIR)) {
    const existing = get('SELECT id FROM topics WHERE workspace = ? AND deleted_at IS NULL', path.relative(TASKS_DIR, abs));
    if (existing) return { topicId: existing.id, existed: true };
  }
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  if (m.app !== 'NewsMonitor') throw Object.assign(new Error('topic.json 不是本应用的任务清单'), { status: 400 });
  const same = m.topic?.created_at && get('SELECT id FROM topics WHERE name = ? AND created_at = ? AND deleted_at IS NULL', m.topic.name || '', m.topic.created_at);
  if (same) return { topicId: same.id, existed: true };
  let copied = false;
  if (!inside(abs, TASKS_DIR) && !link) {
    const dest = path.join(TASKS_DIR, freeFolder(path.basename(abs), -1));
    fs.mkdirSync(TASKS_DIR, { recursive: true }); fs.cpSync(abs, dest, { recursive: true }); abs = dest; copied = true;
  }
  const rel = inside(abs, TASKS_DIR) ? path.relative(TASKS_DIR, abs) : abs;   // linked in place: absolute path
  let topicId;
  tx(() => {
    const t = m.topic || {};
    topicId = Number(run('INSERT INTO topics(name, input, description, languages, country, workspace, ws_linked, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)', t.name || t.input || abs, t.input || t.name || '', t.description || '', JSON.stringify(t.languages || []), t.country || '', rel, path.isAbsolute(rel) ? 1 : 0, t.created_at || now(), now()).lastInsertRowid);
    for (const x of m.terms || []) run('INSERT INTO terms(topic_id, term, lang, kind, origin, note, enabled, sort, role, website, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', topicId, x.term, x.lang || '', x.kind || '', x.origin || 'manual', x.note || '', x.enabled ?? 1, x.sort || 0, x.role || 'entity', x.website || '', now());
    const idMap = new Map();
    for (const s of m.sources || []) {
      const nid = Number(run(`INSERT INTO sources(topic_id, name, url, type, category, feed_url, origin, reason, enabled, keyword_filter, site_map, max_pages, max_depth, status, status_note, watch_urls, summary, baseline_at, last_checked, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, topicId, s.name, s.url, s.type || 'website', s.category || '', s.feed_url || '', s.origin || 'manual', s.reason || '', s.enabled ?? 1, s.keyword_filter ?? 0, s.site_map ?? 0, s.max_pages ?? null, s.max_depth ?? null,
        s.status === 'baselining' ? 'ready' : s.status || 'new', s.status_note || '', JSON.stringify(s.watch_urls || []), s.summary || '', s.baseline_at || null, s.last_checked || null, now()).lastInsertRowid);
      idMap.set(s.id, nid);
    }
    const itemsFile = path.join(abs, SUB.data, 'items.jsonl');
    if (fs.existsSync(itemsFile)) {
      for (const line of fs.readFileSync(itemsFile, 'utf8').split('\n')) {
        if (!line.trim()) continue; const i = JSON.parse(line); const sid = idMap.get(i.source_id); if (!sid) continue;
        const fix = (ref) => (ref && ref.startsWith('ws:') ? ref.replace(/^ws:\d+\//, `ws:${topicId}/`) : '');
        run(`INSERT OR IGNORE INTO items(source_id, topic_id, url, kind, title, published_at, text, text_hash, summary, summary_engine, matched_terms, content_type, size, file_path, screenshot_path, is_baseline, change_type, diff_excerpt, first_seen, last_seen, read,
            ai_aviation, ai_ict, ai_ai, ai_relevant, ai_score, ai_category, ai_reason, ai_engine, ai_checked_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, sid, topicId, i.url, i.kind, i.title, i.published_at, i.text || '', i.text_hash || '', i.summary || '', i.summary_engine || '', JSON.stringify(i.matched_terms || []), i.content_type || '', i.size || 0,
        fix(i.file_path), fix(i.screenshot_path), i.is_baseline ?? 1, i.change_type || '', i.diff_excerpt || '', i.first_seen || now(), i.last_seen || now(), i.read ?? 1,
        i.ai_aviation || '', i.ai_ict || '', i.ai_ai || '', i.ai_relevant ?? null, i.ai_score ?? null, i.ai_category || '', i.ai_reason || '', i.ai_engine || '', i.ai_checked_at || null);
      }
    }
  });
  restoreFolders(topicId, m.folders);
  writeManifest(topicId);
  log('info', 'workspace', `已从任务文件夹恢复任务：${dir}${copied ? `（已复制到 ${abs}）` : ''}`, { topicId });
  return { topicId, existed: false, path: abs, copied };
}

/** Put a topic's items back into folders (by folder name and item URL); missing folders are created. */
export function restoreFolders(topicId, folders) {
  let n = 0;
  tx(() => {
    for (const f of folders || []) {
      if (!f?.name) continue;
      let d = get('SELECT id FROM folders WHERE name = ? AND deleted_at IS NULL', f.name);
      if (!d) d = { id: Number(run('INSERT INTO folders(name, icon, sort, created_at) VALUES(?,?,?,?)', f.name, f.icon || '📁', (get('SELECT MAX(sort) m FROM folders').m || 0) + 1, now()).lastInsertRowid) };
      for (const url of f.items || []) { const i = get('SELECT id FROM items WHERE topic_id = ? AND url = ?', topicId, url); if (i) { run('INSERT OR IGNORE INTO item_folders(folder_id, item_id, added_at) VALUES(?,?,?)', d.id, i.id, now()); n++; } }
    }
  });
  return n;
}
