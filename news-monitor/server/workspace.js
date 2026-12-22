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
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { all, get, run, now, tx, parseJson } from './db.js';
import { DATA_DIR, APP_ROOT } from './paths.js';
import { log, logError } from './log.js';
import { siteMapOutline } from './sitemap.js';
import { normalize as normalizePanorama } from './panorama-kit/panorama-core.js';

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

let afterWrite = null;
/** taskspace.js registers its lock keeper here (no import cycle) */
export const onWorkspaceWrite = (f) => { afterWrite = f; };
export const FORMAT = 2;
export const uidOf = (topicId) => {
  const t = get('SELECT uid FROM topics WHERE id = ?', topicId);
  if (t?.uid) return t.uid;
  const uid = crypto.randomUUID(); run('UPDATE topics SET uid = ? WHERE id = ?', uid, topicId); return uid;
};
export const taskFileName = (name) => `${safeName(name, 60)}.nmtask`;

export function writeManifest(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t || t.deleted_at || !t.workspace) return;
  const ws = wsDir(t);
  const uid = uidOf(topicId);
  for (const s of Object.values(SUB)) fs.mkdirSync(path.join(ws, s), { recursive: true });
  const terms = all('SELECT term, lang, kind, origin, note, enabled, sort, role, website FROM terms WHERE topic_id = ? AND deleted_at IS NULL ORDER BY sort, id', topicId);
  const sources = all('SELECT id, name, url, type, category, feed_url, origin, reason, enabled, keyword_filter, site_map, media_key, max_pages, max_depth, status, status_note, watch_urls, summary, baseline_at, last_checked FROM sources WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id', topicId)
    .map((s) => ({ ...s, watch_urls: parseJson(s.watch_urls, []) }));
  const manifest = {
    app: 'NewsMonitor', appVersion: VERSION, format: FORMAT, savedAt: now(), uid,
    topic: { id: t.id, uid, name: t.name, input: t.input, description: t.description, languages: parseJson(t.languages, []), country: t.country, created_at: t.created_at },
    terms, sources,
    // folders (收藏夹) this topic's items are filed in — matched by URL on import
    folders: Object.values(all('SELECT d.name, d.icon, i.url FROM item_folders f JOIN folders d ON d.id = f.folder_id AND d.deleted_at IS NULL JOIN items i ON i.id = f.item_id WHERE i.topic_id = ? ORDER BY d.sort, d.id', topicId)
      .reduce((m, r) => { (m[r.name] ||= { name: r.name, icon: r.icon, items: [] }).items.push(r.url); return m; }, {})),
  };
  snapshot(ws, manifest);
  writeAtomic(path.join(ws, 'topic.json'), JSON.stringify(manifest, null, 2));
  writeTaskData(topicId, ws);
  writeTaskFile(t, ws, uid);
  try { afterWrite?.(ws); } catch { /* ignore */ }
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

// ---------------------------------------------------------------- task space v2: self-contained data, .nmtask, README, snapshots
const SNAP_DIR = '.history'; const SNAP_KEEP = 30;
const strip = (m) => JSON.stringify({ ...m, savedAt: undefined, appVersion: undefined });
/** Keep the previous topic.json in .history/ whenever the task definition changes (like an editor's local history). */
function snapshot(ws, next) {
  const cur = path.join(ws, 'topic.json');
  let prev = null; try { prev = JSON.parse(fs.readFileSync(cur, 'utf8')); } catch { return; }
  if (strip(prev) === strip(next)) return;
  const dir = path.join(ws, SNAP_DIR); fs.mkdirSync(dir, { recursive: true });
  const stamp = (prev.savedAt || now()).replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  fs.copyFileSync(cur, path.join(dir, `topic-${stamp}.json`));
  const old = fs.readdirSync(dir).filter((f) => /^topic-.*\.json$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - SNAP_KEEP))) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ } }
}
/** Everything the database knows about the task, so the folder alone restores it: structure map, digests, runs. */
function writeTaskData(topicId, ws) {
  const srcs = all('SELECT id, url FROM sources WHERE topic_id = ? AND deleted_at IS NULL', topicId);
  const siteMap = { sources: srcs.map((s) => ({
    url: s.url,
    pages: all('SELECT url, title, kind, depth, status, sig, lastmod, first_seen, last_seen, last_changed FROM site_pages WHERE source_id = ?', s.id),
    scans: all('SELECT id, kind, at, pages, added, changed, removed FROM site_scans WHERE source_id = ? ORDER BY id', s.id),
    changes: all('SELECT scan_id, url, change, title, detail, at FROM site_changes WHERE source_id = ? ORDER BY id', s.id),
  })).filter((x) => x.pages.length || x.scans.length) };
  writeAtomic(path.join(ws, SUB.data, 'site-map.json'), JSON.stringify(siteMap));
  const pano = get('SELECT * FROM panoramas WHERE topic_id = ?', topicId);
  if (pano) writeAtomic(path.join(ws, SUB.data, 'panorama.json'), JSON.stringify({ lang: pano.lang, engine: pano.engine, item_count: pano.item_count, updated_at: pano.updated_at, data: parseJson(pano.data, null), translations: parseJson(pano.translations, {}) }, null, 2));
  writeAtomic(path.join(ws, SUB.data, 'digests.jsonl'), all('SELECT day, headline, summary, items, total, engine, imported, source_file, created_at, updated_at FROM digests WHERE topic_id = ? ORDER BY day', topicId).map((d) => JSON.stringify({ ...d, items: parseJson(d.items, []) })).join('\n'));
  const urlOf = new Map(all('SELECT id, url FROM sources WHERE topic_id = ?', topicId).map((s) => [s.id, s.url]));
  const runs = all("SELECT * FROM runs WHERE status IN ('done', 'cancelled', 'failed') ORDER BY id").filter((r) => r.topic_id === topicId || parseJson(r.source_ids, []).some((x) => urlOf.has(x)));
  writeAtomic(path.join(ws, SUB.data, 'runs.jsonl'), runs.map((r) => JSON.stringify({ type: r.type, trigger: r.trigger, status: r.status, stats: parseJson(r.stats, {}), queued_at: r.queued_at, started_at: r.started_at, finished_at: r.finished_at, sources: parseJson(r.source_ids, []).map((x) => urlOf.get(x)).filter(Boolean) })).join('\n'));
}
/** <任务名>.nmtask — the task-space file (double-click to open), plus README.md describing the folder. */
function writeTaskFile(t, ws, uid) {
  const name = taskFileName(t.name);
  for (const f of fs.readdirSync(ws)) if (f.endsWith('.nmtask') && f !== name) { try { fs.unlinkSync(path.join(ws, f)); } catch { /* ignore */ } } // renamed task
  const file = { app: 'NewsMonitor', kind: 'task-space', format: FORMAT, uid, name: t.name, created: t.created_at, appVersion: VERSION, savedAt: now(),
    files: { manifest: 'topic.json', items: `${SUB.data}/items.jsonl`, siteMap: `${SUB.data}/site-map.json`, digests: `${SUB.data}/digests.jsonl`, runs: `${SUB.data}/runs.jsonl`, snapshots: SNAP_DIR },
    open: '双击用“业界动态监测”打开这个任务；或在应用中“导入历史任务”选择本文件 / 所在文件夹' };
  writeAtomic(path.join(ws, name), JSON.stringify(file, null, 2));
  const readme = path.join(ws, 'README.md');
  if (!fs.existsSync(readme) || !fs.readFileSync(readme, 'utf8').includes(`format ${FORMAT}`)) writeAtomic(readme, [
    `# ${t.name} · 任务空间`, '', `由“业界动态监测”维护（任务空间 format ${FORMAT}）。双击 \`${name}\` 即可在应用中打开；整个文件夹可复制、备份或打包分享。`, '',
    '| 位置 | 内容 |', '| --- | --- |',
    `| ${name} | 任务空间文件：任务的唯一 ID、格式版本与数据文件索引 |`,
    '| topic.json | 任务清单：跟踪词、相关厂商、监测范围、收藏文件夹 |',
    '| 数据/items.jsonl | 全部采集内容（含 AI 识别结果） |',
    '| 数据/site-map.json | 网站结构图（页面、每次扫描与变化） |',
    '| 数据/digests.jsonl | 每日要闻 |', '| 数据/runs.jsonl | 运行记录 |',
    '| 文档/<来源>/ | 下载的 PDF / Office 文档（原文件名）；也可以把自己的文档放进来，在“检查与修复”中“同步文件夹”收录 |',
    '| 截图/<来源>/ | 新内容的网页截图 |', '| 生成/ | 跟踪词、监测范围、基线小结、网站结构等生成文件 |', '| 报告/ | 每次检查的新动态报告、每日要闻 |',
    '| .history/ | 任务清单的历史快照（可在应用中恢复） |', '| .nmtask.lock | 正在使用此任务空间的程序（应用退出时删除） |', '',
  ].join('\n'));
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
      if (e.name.startsWith('.')) continue;                 // .history, .nmtask.lock
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && !e.name.endsWith('.tmp')) {
        const rel = path.relative(ws, p).split(path.sep).join('/'); const st = fs.statSync(p); const ref = `ws:${topicId}/${rel}`; const it = linked.get(ref);
        out.push({ ref, rel, name: e.name, folder: path.dirname(rel) === '.' ? '' : path.dirname(rel), category: CATEGORY[rel.split('/')[0]] || (rel === 'topic.json' || rel.endsWith('.nmtask') ? '任务清单' : rel === 'README.md' ? '说明' : '其他'), size: st.size, mtime: st.mtime.toISOString(), itemId: it?.id || null, itemTitle: it?.title || '' });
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
  if (abs.toLowerCase().endsWith('.nmtask') || path.basename(abs) === 'topic.json') abs = path.dirname(abs);   // the task-space file itself
  dir = abs;
  const mf = path.join(abs, 'topic.json');
  if (!fs.existsSync(mf)) throw Object.assign(new Error('该文件夹里没有 topic.json，不是任务文件夹'), { status: 400 });
  if (inside(abs, TASKS_DIR)) {
    const existing = get('SELECT id FROM topics WHERE workspace = ? AND deleted_at IS NULL', path.relative(TASKS_DIR, abs));
    if (existing) return { topicId: existing.id, existed: true };
  }
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  if (m.app !== 'NewsMonitor') throw Object.assign(new Error('topic.json 不是本应用的任务清单'), { status: 400 });
  if ((m.format || 1) > FORMAT) log('warn', 'workspace', `任务空间格式 ${m.format} 比本版本（${FORMAT}）新，按兼容方式读取：${abs}`);
  const uid = m.uid || m.topic?.uid || '';
  const same = (uid && get('SELECT id FROM topics WHERE uid = ? AND deleted_at IS NULL', uid))
    || (m.topic?.created_at && get('SELECT id FROM topics WHERE name = ? AND created_at = ? AND deleted_at IS NULL', m.topic.name || '', m.topic.created_at));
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
    topicId = Number(run('INSERT INTO topics(name, input, description, languages, country, workspace, ws_linked, uid, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)', t.name || t.input || abs, t.input || t.name || '', t.description || '', JSON.stringify(t.languages || []), t.country || '', rel, path.isAbsolute(rel) ? 1 : 0, uid || crypto.randomUUID(), t.created_at || now(), now()).lastInsertRowid);
    for (const x of m.terms || []) run('INSERT INTO terms(topic_id, term, lang, kind, origin, note, enabled, sort, role, website, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', topicId, x.term, x.lang || '', x.kind || '', x.origin || 'manual', x.note || '', x.enabled ?? 1, x.sort || 0, x.role || 'entity', x.website || '', now());
    const idMap = new Map();
    for (const s of m.sources || []) {
      const nid = Number(run(`INSERT INTO sources(topic_id, name, url, type, category, feed_url, origin, reason, enabled, keyword_filter, site_map, max_pages, max_depth, status, status_note, watch_urls, summary, baseline_at, last_checked, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, topicId, s.name, s.url, s.type || 'website', s.category || '', s.feed_url || '', s.origin || 'manual', s.reason || '', s.enabled ?? 1, s.keyword_filter ?? 0, s.site_map ?? 0, s.max_pages ?? null, s.max_depth ?? null,
        s.status === 'baselining' ? 'ready' : s.status || 'new', s.status_note || '', JSON.stringify(s.watch_urls || []), s.summary || '', s.baseline_at || null, s.last_checked || null, now()).lastInsertRowid);
      if (s.media_key) run('UPDATE sources SET media_key = ? WHERE id = ?', s.media_key, nid);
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
  const extra = restoreTaskData(topicId, abs);
  writeManifest(topicId);
  log('info', 'workspace', `已从任务文件夹恢复任务（结构图 ${extra.sitePages} 页、每日要闻 ${extra.digests} 天、运行记录 ${extra.runs} 条）：${dir}${copied ? `（已复制到 ${abs}）` : ''}`, { topicId });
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

/** Restore what format 2 keeps beside topic.json: structure map, daily digests, run history (sources matched by URL). */
export function restoreTaskData(topicId, dir) {
  const out = { sitePages: 0, digests: 0, runs: 0 };
  const srcByUrl = new Map(all('SELECT id, url FROM sources WHERE topic_id = ? AND deleted_at IS NULL', topicId).map((s) => [s.url, s.id]));
  const read = (f) => { try { return fs.readFileSync(path.join(dir, SUB.data, f), 'utf8'); } catch { return ''; } };
  const lines = (f) => read(f).split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  tx(() => {
    let sm = null; try { sm = JSON.parse(read('site-map.json') || 'null'); } catch { /* none */ }
    for (const s of sm?.sources || []) {
      const sid = srcByUrl.get(s.url); if (!sid || get('SELECT 1 FROM site_pages WHERE source_id = ? LIMIT 1', sid)) continue;
      for (const p of s.pages || []) { run('INSERT OR IGNORE INTO site_pages(source_id, url, title, kind, depth, status, sig, lastmod, first_seen, last_seen, last_changed) VALUES(?,?,?,?,?,?,?,?,?,?,?)', sid, p.url, p.title || '', p.kind || 'page', p.depth ?? 1, p.status || 'ok', p.sig || '', p.lastmod || '', p.first_seen || now(), p.last_seen || now(), p.last_changed || null); out.sitePages++; }
      const scanMap = new Map();
      for (const c of s.scans || []) scanMap.set(c.id, Number(run('INSERT INTO site_scans(source_id, run_id, kind, at, pages, added, changed, removed) VALUES(?,?,?,?,?,?,?,?)', sid, null, c.kind || 'check', c.at || now(), c.pages || 0, c.added || 0, c.changed || 0, c.removed || 0).lastInsertRowid));
      for (const c of s.changes || []) { const sc = scanMap.get(c.scan_id); if (sc) run('INSERT INTO site_changes(scan_id, source_id, url, change, title, detail, at) VALUES(?,?,?,?,?,?,?)', sc, sid, c.url, c.change, c.title || '', c.detail || '', c.at || now()); }
    }
    for (const d of lines('digests.jsonl')) {
      if (!d.day) continue;
      run(`INSERT OR IGNORE INTO digests(topic_id, day, headline, summary, items, total, engine, imported, source_file, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        topicId, d.day, d.headline || '', d.summary || '', JSON.stringify((d.items || []).map((x) => ({ ...x, itemId: null }))), d.total || 0, d.engine || '', d.imported ? 1 : 0, d.source_file || '', d.created_at || now(), d.updated_at || now());
      out.digests++;
    }
    try {
      const pj = JSON.parse(read('panorama.json') || 'null');
      if (pj?.data && !get('SELECT 1 FROM panoramas WHERE topic_id = ?', topicId)) {
        // facts referred to items by their old ids: keep the facts, drop the refs that are not this task's items
        const valid = new Set(all('SELECT id FROM items WHERE topic_id = ?', topicId).map((x) => x.id));
        const tr = Object.fromEntries(Object.entries(pj.translations || {}).filter(([, d]) => d && typeof d === 'object').map(([k, d]) => [k, normalizePanorama(d, valid)]));
        run('INSERT INTO panoramas(topic_id, data, lang, engine, item_count, last_item_id, created_at, updated_at, translations) VALUES(?,?,?,?,?,?,?,?,?)', topicId, JSON.stringify(normalizePanorama(pj.data, valid)), pj.lang || 'zh', pj.engine || '', pj.item_count || 0, get('SELECT MAX(id) m FROM items WHERE topic_id = ?', topicId)?.m || 0, pj.updated_at || now(), pj.updated_at || now(), JSON.stringify(tr));
        out.panorama = 1;
      }
    } catch { /* none */ }
    for (const r of lines('runs.jsonl')) {
      const ids = (r.sources || []).map((u) => srcByUrl.get(u)).filter(Boolean);
      run('INSERT INTO runs(type, trigger, topic_id, source_ids, status, progress, stats, queued_at, started_at, finished_at) VALUES(?,?,?,?,?,?,?,?,?,?)', r.type || 'check', r.trigger || 'manual', topicId, JSON.stringify(ids), r.status || 'done', JSON.stringify({ stage: '完成（导入的记录）' }), JSON.stringify(r.stats || {}), r.queued_at || now(), r.started_at || null, r.finished_at || null);
      out.runs++;
    }
  });
  return out;
}
