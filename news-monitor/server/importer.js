// Import from earlier versions (导入历史版本): settings files and task data of any older release.
//   candidates()  — earlier versions found automatically: sibling folders of this application folder (green
//                   versions unzipped side by side), the installed version (%APPDATA%\业界动态监测), and the
//                   v0.4.0 task folders under 文档\业界动态监测
//   inspect(p)    — what can be reused from a file / folder: settings groups and tasks
//   runImport()   — apply the chosen settings groups and copy the chosen tasks into the current data directory
// Older formats are read tolerantly: unknown fields are ignored, missing ones get defaults, and whatever cannot be
// reused (e.g. an API key sealed on another machine) is reported so the user can redo it by hand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { all, get, run, now, tx, parseJson } from './db.js';
import { DATA_DIR } from './paths.js';
import { getSettings, saveSettings, setSection, DEFAULTS } from './settings.js';
import { connection } from './ai.js';
import { TASKS_DIR, SUB, safeName, freeFolder, ensureWorkspace, writeManifest, importWorkspace, uniquePath, restoreFolders } from './workspace.js';
import { log } from './log.js';

const require = createRequire(import.meta.url);
const am = require('./agent-model');
const gs = require('./global-settings.cjs');

const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { return null; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (p, dir) => { const r = path.relative(dir, p); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };
const bad = (m) => Object.assign(new Error(m), { status: 400 });

// ---------------------------------------------------------------- locate the parts of an earlier version
/** From a file or folder, find the settings file, the data directory and task folders it refers to. */
function locate(input) {
  let p = path.resolve(String(input || '').trim().replace(/^"|"$/g, ''));
  if (!exists(p)) throw bad(`找不到：${p}`);
  const out = { input: p, settingsFile: null, desktopJson: null, dataDir: null, taskFolders: [] };
  if (!isDir(p)) {
    const base = path.basename(p).toLowerCase();
    if (base === 'topic.json' || base.endsWith('.nmtask')) { out.taskFolders.push(path.dirname(p)); return ownerOf(out, path.dirname(p)); }
    if (base.endsWith('.db')) { out.dataDir = path.dirname(p); return finish(out); }
    if (base === 'desktop.json') { out.desktopJson = p; p = path.dirname(p); }
    else if (base.endsWith('.json')) { out.settingsFile = p; p = path.dirname(p); }
    else throw bad('请选择设置文件（.json）、数据库（monitor.db）或文件夹');
  }
  if (exists(path.join(p, 'topic.json'))) { out.taskFolders.push(p); return ownerOf(out, p); }
  // an application folder, its parent (unzipped green version), a data directory or a userData folder
  for (const d of [p, path.join(p, 'NewsMonitor')]) {
    if (!out.settingsFile && exists(path.join(d, 'NewsMonitor.settings.json'))) out.settingsFile = path.join(d, 'NewsMonitor.settings.json');
    if (!out.desktopJson && exists(path.join(d, 'desktop.json'))) out.desktopJson = path.join(d, 'desktop.json');
    for (const dd of [d, path.join(d, 'data')]) if (!out.dataDir && exists(path.join(dd, 'monitor.db'))) out.dataDir = dd;
  }
  // the settings may name the data directory the old version used (installed version, custom folder)
  if (out.settingsFile && !out.dataDir) {
    const dsk = readJson(out.settingsFile)?.desktop || {};
    const d = dsk.dataDir && (path.isAbsolute(dsk.dataDir) ? dsk.dataDir : path.join(path.dirname(out.settingsFile), dsk.dataDir));
    if (d && exists(path.join(d, 'monitor.db'))) out.dataDir = d;
  }
  if (!out.dataDir) {
    // a folder of task folders (v0.4.0 文档\业界动态监测, or <data>\任务)
    for (const root of [p, path.join(p, '任务')]) {
      if (!isDir(root)) continue;
      for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && exists(path.join(root, e.name, 'topic.json'))) out.taskFolders.push(path.join(root, e.name));
    }
  }
  return finish(out);
}
/** Data directories an older version may have used: this user's history, the installed version, green copies nearby. */
function knownDataDirs() {
  const out = new Set();
  const add = (d) => { if (d && exists(path.join(d, 'monitor.db')) && !same(d, DATA_DIR)) out.add(path.resolve(d)); };
  for (const h of gs.section('desktop').dataDirHistory || []) add(h.path);
  const installed = process.env.NM_INSTALLED_USERDATA || (process.env.APPDATA ? path.join(process.env.APPDATA, '业界动态监测') : null);
  if (installed) add(path.join(installed, 'data'));
  const appDir = process.env.NM_APP_DIR;
  if (appDir) for (const par of [path.dirname(appDir), path.dirname(path.dirname(appDir))]) {
    let list = []; try { list = fs.readdirSync(par, { withFileTypes: true }); } catch { continue; }
    for (const e of list) if (e.isDirectory() && /newsmonitor|业界动态监测/i.test(e.name)) { add(path.join(par, e.name, 'data')); add(path.join(par, e.name, 'NewsMonitor', 'data')); }
  }
  return [...out];
}
/** A task folder picked on its own: find the database that owns it, so its records (all collected items, structure
 *  map, AI judgements, folders) come along — <data>\任务\<task> next to <data>\monitor.db, or any known data dir
 *  whose topic points at this folder (v0.4.0 kept task folders under 文档\业界动态监测). */
function ownerOf(out, folder) {
  out.focusFolder = folder;
  const tryDb = (dataDir) => {
    try {
      const db = new DatabaseSync(path.join(dataDir, 'monitor.db'), { readOnly: true });
      try {
        if (!db.prepare("SELECT 1 FROM pragma_table_info('topics') WHERE name = 'workspace'").get()) return false;
        for (const t of db.prepare("SELECT id, workspace FROM topics WHERE deleted_at IS NULL AND workspace != ''").all()) {
          const ws = path.isAbsolute(t.workspace) ? t.workspace : path.join(dataDir, '任务', t.workspace);
          if (same(ws, folder)) { out.dataDir = dataDir; out.focusTopicId = t.id; return true; }
        }
      } finally { db.close(); }
    } catch { /* not readable */ }
    return false;
  };
  const parent = path.dirname(folder);
  if (path.basename(parent) === '任务' && exists(path.join(path.dirname(parent), 'monitor.db')) && !same(path.dirname(parent), DATA_DIR) && tryDb(path.dirname(parent))) return out;
  for (const d of knownDataDirs()) if (tryDb(d)) return out;
  return out;
}
function finish(out) {
  if (out.dataDir && same(out.dataDir, DATA_DIR)) throw bad('这是当前正在使用的数据目录，无需导入');
  return out;
}

// ---------------------------------------------------------------- settings
const GROUPS = [
  ['schedule', '定时任务'], ['crawl', '采集参数'], ['look', '外观、快捷键与欢迎页'], ['ai', '大模型连接'], ['desktop', '桌面偏好（关闭窗口、启动时询问数据目录）'],
];
function readSettings(loc) {
  let app = null; let desktop = null; let from = '';
  if (loc.settingsFile) { const j = readJson(loc.settingsFile); if (j) { app = j.app || null; desktop = j.desktop || null; from = loc.settingsFile; } }
  if (!app && loc.dataDir) { // v0.1 – v0.3 kept the settings in the database
    try { const db = new DatabaseSync(path.join(loc.dataDir, 'monitor.db'), { readOnly: true }); const r = db.prepare("SELECT value FROM settings WHERE key = 'app'").get(); db.close(); if (r) { app = parseJson(r.value, null); from = from || path.join(loc.dataDir, 'monitor.db'); } } catch { /* no table */ }
  }
  if (!desktop && loc.desktopJson) desktop = readJson(loc.desktopJson);
  if (!app && !desktop) return null;
  return { from, app: app || {}, desktop: desktop || {} };
}
const keyUsable = (enc) => { if (!enc) return true; try { return !!am.unseal(connection.box, enc); } catch { return false; } };
function describeGroups(s) {
  const a = s.app; const out = [];
  const add = (key, summary, extra = {}) => out.push({ key, label: GROUPS.find((g) => g[0] === key)[1], summary, ...extra });
  if (a.schedule) add('schedule', a.schedule.enabled === false ? '每日定时检查：关闭' : `每日 ${a.schedule.time || DEFAULTS.schedule.time} 检查`);
  if (a.crawl) { const c = { ...DEFAULTS.crawl, ...a.crawl }; add('crawl', `请求间隔 ${c.delayMs} ms · 每源最多 ${c.maxPages} 页 / 深度 ${c.maxDepth} / ${c.maxDocs} 个文档 · 超时 ${c.timeoutSec} 秒${c.respectRobots ? '' : ' · 不遵守 robots.txt'}`); }
  if (a.theme || a.shortcuts || a.welcome) add('look', [`主题 ${({ light: '浅色', dark: '深色', system: '跟随系统' })[a.theme] || '跟随系统'}`, a.shortcuts && Object.keys(a.shortcuts).length ? `快捷键 ${Object.keys(a.shortcuts).length} 项` : ''].filter(Boolean).join(' · '));
  if (a.ai && (a.ai.llm || a.ai.features)) {
    const l = a.ai.llm || {}; const ok = keyUsable(l.apiKeyEnc);
    add('ai', [l.provider ? `服务商 ${am.PROVIDERS.find((p) => p.id === l.provider)?.name || l.provider}` : '', l.model ? `模型 ${l.model}` : '', l.baseURL ? `地址 ${l.baseURL}` : '', l.apiKeyEnc ? (ok ? 'API Key 可直接使用' : 'API Key 需要重新填写（在其他电脑或其他版本中加密）') : '', a.ai.allowNetwork ? '允许联网' : '未允许联网'].filter(Boolean).join(' · ') || '功能开关',
      ok ? {} : { warn: 'API Key 无法在本机解密，导入后请在“模型连接”中重新填写一次' });
  }
  const d = s.desktop || {};
  if (d.closeAction || d.askDataDirOnStart !== undefined) add('desktop', [d.closeAction ? `关闭窗口：${({ ask: '每次询问', tray: '最小化到托盘', quit: '退出应用' })[d.closeAction]}` : '', d.askDataDirOnStart === false ? '启动时不询问数据目录' : ''].filter(Boolean).join(' · ') || '默认');
  return out;
}
function applySettings(s, keys) {
  const a = s.app; const done = []; const warnings = [];
  const pick = (o, ks) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => ks.includes(k)));
  if (keys.includes('schedule') && a.schedule) { saveSettings({ schedule: pick(a.schedule, ['enabled', 'time', 'mode']) }); done.push('定时任务'); }
  if (keys.includes('crawl') && a.crawl) { saveSettings({ crawl: pick(a.crawl, Object.keys(DEFAULTS.crawl)) }); done.push('采集参数'); }
  if (keys.includes('look')) { const p = {}; if (a.theme) p.theme = a.theme; if (a.shortcuts) p.shortcuts = a.shortcuts; if (a.welcome) p.welcome = pick(a.welcome, ['showOnStart']); if (Object.keys(p).length) { saveSettings(p); done.push('外观与快捷键'); } }
  if (keys.includes('ai') && a.ai) {
    const cur = getSettings().ai || {};
    const llm = { ...(a.ai.llm || {}) }; delete llm.timeoutSec; delete llm.maxTokens; delete llm.hasApiKey;
    if (llm.apiKeyEnc && !keyUsable(llm.apiKeyEnc)) { delete llm.apiKeyEnc; if (cur.llm?.apiKeyEnc) llm.apiKeyEnc = cur.llm.apiKeyEnc; warnings.push('大模型 API Key 无法在本机解密，请在“模型连接”中重新填写一次'); }
    setSection('ai', { ...cur, allowNetwork: !!a.ai.allowNetwork, llm: { ...(cur.llm || {}), ...llm }, features: { ...(cur.features || {}), ...(a.ai.features || {}) } });
    done.push('大模型连接');
  }
  if (keys.includes('desktop') && s.desktop) { const p = pick(s.desktop, ['closeAction', 'askDataDirOnStart']); if (Object.keys(p).length) { gs.patchSection('desktop', p); done.push('桌面偏好'); } }
  return { done, warnings };
}

// ---------------------------------------------------------------- tasks
function dbTasks(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'monitor.db'), { readOnly: true });
  try {
    const has = (t) => !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    if (!has('topics')) return [];
    const cnt = (sql, id) => { try { return db.prepare(sql).get(id).n; } catch { return 0; } };
    return db.prepare('SELECT * FROM topics WHERE deleted_at IS NULL ORDER BY id').all().map((t) => {
      const folder = t.workspace ? (path.isAbsolute(t.workspace) ? t.workspace : path.join(dataDir, '任务', t.workspace)) : null;
      const hasFolder = !!(folder && exists(path.join(folder, 'topic.json')));
      const legacy = cnt("SELECT COUNT(*) n FROM items WHERE topic_id = ? AND ((file_path != '' AND file_path NOT LIKE 'ws:%') OR (screenshot_path != '' AND screenshot_path NOT LIKE 'ws:%'))", t.id);
      return {
        key: `db:${t.id}`, uid: t.uid || '', name: t.name, created_at: t.created_at,
        counts: { terms: cnt('SELECT COUNT(*) n FROM terms WHERE topic_id = ? AND deleted_at IS NULL', t.id), sources: cnt('SELECT COUNT(*) n FROM sources WHERE topic_id = ? AND deleted_at IS NULL', t.id), items: cnt('SELECT COUNT(*) n FROM items WHERE topic_id = ?', t.id) },
        assoc: {
          folder: hasFolder ? folder : null, files: hasFolder ? countFiles(folder) : 0, dataDir,
          updates: cnt('SELECT COUNT(*) n FROM items WHERE topic_id = ? AND is_baseline = 0', t.id),
          judged: cnt('SELECT COUNT(*) n FROM items WHERE topic_id = ? AND ai_relevant IS NOT NULL', t.id),
          sitePages: has('site_pages') ? cnt('SELECT COUNT(*) n FROM site_pages WHERE source_id IN (SELECT id FROM sources WHERE topic_id = ?)', t.id) : 0,
          folderItems: has('item_folders') ? cnt('SELECT COUNT(*) n FROM item_folders WHERE item_id IN (SELECT id FROM items WHERE topic_id = ?)', t.id) : 0,
          legacyFiles: legacy,
        },
        linkable: hasFolder && !legacy,
      };
    });
  } finally { db.close(); }
}
function countFiles(dir) { let n = 0; const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name)); else n++; } } catch { /* ignore */ } }; walk(dir); return n; }
function folderTask(dir) {
  const m = readJson(path.join(dir, 'topic.json'));
  if (!m || m.app !== 'NewsMonitor') return null;
  let items = 0; try { items = fs.readFileSync(path.join(dir, SUB.data, 'items.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).length; } catch { /* none */ }
  return { key: `dir:${dir}`, uid: m.uid || m.topic?.uid || '', name: m.topic?.name || path.basename(dir), created_at: m.topic?.created_at, version: m.appVersion, counts: { terms: (m.terms || []).length, sources: (m.sources || []).length, items },
    assoc: { folder: dir, files: countFiles(dir), dataDir: null, folderItems: (m.folders || []).reduce((a, f) => a + (f.items || []).length, 0) }, linkable: true };
}
const existing = (t) => !!((t.uid && get('SELECT 1 FROM topics WHERE uid = ? AND deleted_at IS NULL', t.uid)) || (t.created_at && get('SELECT 1 FROM topics WHERE name = ? AND created_at = ? AND deleted_at IS NULL', t.name, t.created_at)));

/** Copy one topic (with terms, sources, items, files, structure map) out of an older version's database. */
function importDbTopic(dataDir, oldId, { link = false } = {}) {
  const db = new DatabaseSync(path.join(dataDir, 'monitor.db'), { readOnly: true });
  try {
    const cols = (table) => new Set(all(`PRAGMA table_info(${table})`).map((c) => c.name));
    const has = (t) => !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const ins = (table, row, skip = ['id']) => {
      const mine = cols(table); const keys = Object.keys(row).filter((k) => mine.has(k) && !skip.includes(k));
      return Number(run(`INSERT INTO ${table}(${keys.join(', ')}) VALUES(${keys.map(() => '?').join(', ')})`, ...keys.map((k) => row[k])).lastInsertRowid);
    };
    const t = db.prepare('SELECT * FROM topics WHERE id = ?').get(oldId); if (!t) throw bad('任务不存在');
    // the old task folder (v0.4.0: absolute path; v0.4.1+: relative to <data>\任务)
    const oldWs = t.workspace ? (path.isAbsolute(t.workspace) ? t.workspace : path.join(dataDir, '任务', t.workspace)) : null;
    let topicId; const stats = { terms: 0, sources: 0, items: 0, files: 0, sitePages: 0, missingFiles: 0 };
    tx(() => {
      topicId = ins('topics', { ...t, workspace: '', updated_at: now() }, ['id', 'workspace', 'deleted_at']);
      for (const r of db.prepare('SELECT * FROM terms WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id').all(oldId)) { ins('terms', { ...r, topic_id: topicId }, ['id', 'deleted_at']); stats.terms++; }
      run('UPDATE terms SET sort = id WHERE topic_id = ? AND (sort IS NULL OR sort = 0)', topicId);
    });
    // task folder: copy the old one whole (keeps original document names, screenshots, reports)
    if (oldWs && exists(path.join(oldWs, 'topic.json'))) {
      if (link) { run('UPDATE topics SET workspace = ?, ws_linked = 1 WHERE id = ?', path.resolve(oldWs), topicId); stats.linked = path.resolve(oldWs); }
      else {
        const rel = freeFolder(path.basename(oldWs), topicId); fs.mkdirSync(TASKS_DIR, { recursive: true });
        fs.cpSync(oldWs, path.join(TASKS_DIR, rel), { recursive: true }); run('UPDATE topics SET workspace = ? WHERE id = ?', rel, topicId);
      }
    }
    const ws = ensureWorkspace(topicId);
    const srcMap = new Map(); const srcName = new Map();
    tx(() => {
      for (const s of db.prepare('SELECT * FROM sources WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id').all(oldId)) {
        const nid = ins('sources', { ...s, topic_id: topicId, status: s.status === 'baselining' ? (s.baseline_at ? 'ready' : 'new') : s.status }, ['id', 'deleted_at']);
        srcMap.set(s.id, nid); srcName.set(s.id, s.name); stats.sources++;
      }
    });
    const fileRef = (ref, sourceId, sub, fallbackName) => {
      if (!ref) return '';
      if (ref.startsWith('ws:')) { const relp = ref.replace(/^ws:\d+\//, ''); if (exists(path.join(ws, relp))) return `ws:${topicId}/${relp}`; stats.missingFiles++; return ''; }
      const src = path.join(dataDir, ref);                               // v0.1 – v0.3: files/… screenshots/… in the data folder
      if (!exists(src)) { stats.missingFiles++; return ''; }
      const buf = fs.readFileSync(src);
      const dest = uniquePath(path.join(ws, sub, safeName(srcName.get(sourceId) || '来源', 40)), fallbackName || path.basename(src), buf);
      if (!exists(dest)) fs.writeFileSync(dest, buf);
      stats.files++;
      return `ws:${topicId}/${path.relative(ws, dest).split(path.sep).join('/')}`;
    };
    tx(() => {
      for (const i of db.prepare('SELECT * FROM items WHERE topic_id = ? ORDER BY id').all(oldId)) {
        const sid = srcMap.get(i.source_id); if (!sid) continue;
        const docName = (i.title || '').match(/（([^（）]+\.[a-z0-9]{2,5})）$/i)?.[1];
        ins('items', { ...i, source_id: sid, topic_id: topicId, run_id: null,
          file_path: fileRef(i.file_path, i.source_id, SUB.docs, docName), screenshot_path: fileRef(i.screenshot_path, i.source_id, SUB.shots) }, ['id']);
        stats.items++;
      }
      if (has('site_pages')) {
        for (const r of db.prepare('SELECT * FROM site_pages WHERE source_id IN (SELECT id FROM sources WHERE topic_id = ?)').all(oldId)) { const sid = srcMap.get(r.source_id); if (sid) { ins('site_pages', { ...r, source_id: sid }); stats.sitePages++; } }
        const scanMap = new Map();
        for (const r of db.prepare('SELECT * FROM site_scans WHERE source_id IN (SELECT id FROM sources WHERE topic_id = ?) ORDER BY id').all(oldId)) { const sid = srcMap.get(r.source_id); if (sid) scanMap.set(r.id, ins('site_scans', { ...r, source_id: sid, run_id: null })); }
        for (const r of db.prepare('SELECT * FROM site_changes WHERE source_id IN (SELECT id FROM sources WHERE topic_id = ?)').all(oldId)) { const sid = srcMap.get(r.source_id); const sc = scanMap.get(r.scan_id); if (sid && sc) ins('site_changes', { ...r, source_id: sid, scan_id: sc }); }
      }
    });
    // 每日要闻 (v0.4.6+)
    if (has('digests')) for (const d of db.prepare('SELECT * FROM digests WHERE topic_id = ?').all(oldId)) { run(`INSERT OR IGNORE INTO digests(topic_id, day, headline, summary, items, total, engine, imported, source_file, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, topicId, d.day, d.headline || '', d.summary || '', JSON.stringify(parseJson(d.items, []).map((x) => ({ ...x, itemId: null }))), d.total || 0, d.engine || '', d.imported || 0, d.source_file || '', d.created_at || now(), d.updated_at || now()); stats.digests = (stats.digests || 0) + 1; }
    // folders (v0.4.4+): membership by folder name and item URL
    if (has('item_folders') && has('folders')) {
      const rows = db.prepare('SELECT d.name, d.icon, i.url FROM item_folders f JOIN folders d ON d.id = f.folder_id AND d.deleted_at IS NULL JOIN items i ON i.id = f.item_id WHERE i.topic_id = ?').all(oldId);
      stats.folderItems = restoreFolders(topicId, Object.values(rows.reduce((m, r) => { (m[r.name] ||= { name: r.name, icon: r.icon, items: [] }).items.push(r.url); return m; }, {})));
    }
    writeManifest(topicId);
    return { topicId, ...stats };
  } finally { db.close(); }
}

/** What a task does not have yet because it came from an older version — the UI offers a button for each. */
export function missingFeatures(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t) return [];
  const out = [];
  if (!parseJson(t.languages, []).length || !t.country) out.push({ key: 'languages', label: '所属国家与监测语言', how: 'wizard' });
  if (!get("SELECT 1 FROM terms WHERE topic_id = ? AND role = 'vendor' AND deleted_at IS NULL", topicId)) out.push({ key: 'vendors', label: '相关厂商', how: 'wizard' });
  const site = all("SELECT id, site_map, type FROM sources WHERE topic_id = ? AND deleted_at IS NULL AND type IN ('official', 'website', 'newsroom')", topicId);
  if (site.length && !site.some((s) => s.site_map)) out.push({ key: 'sitemap', label: '网站结构图', how: 'sources' });
  return out;
}

// ---------------------------------------------------------------- public API
/** kind: 'settings' | 'tasks' | undefined (both) */
export function inspect(input, kind) {
  const loc = locate(input);
  const s = kind === 'tasks' ? null : readSettings(loc);
  let tasks = [];
  const warnings = [];
  if (kind !== 'settings') {
    if (loc.dataDir) { try { tasks.push(...dbTasks(loc.dataDir)); } catch (e) { warnings.push(`无法读取数据库：${e.message}`); } }
    if (loc.focusTopicId) tasks = tasks.filter((t) => t.key === `db:${loc.focusTopicId}`);
    if (!tasks.length) for (const d of loc.taskFolders) { const t = folderTask(d); if (t) tasks.push(t); }
    for (const t of tasks) t.exists = existing(t);
    if (loc.focusFolder && !loc.focusTopicId) warnings.push('没有找到这个任务文件夹原来所属的数据目录：只能导入文件夹里的任务清单、采集记录与文件（网站结构图、AI 识别结果以 topic.json / items.jsonl 中保存的为准）。');
  }
  if (kind === 'settings' && !s) throw bad('没有找到可导入的设置（NewsMonitor.settings.json，或旧版本数据库里的设置）');
  if (kind === 'tasks' && !tasks.length) throw bad('没有找到可导入的任务（任务文件夹 topic.json，或旧版本的数据目录）');
  if (!s && !tasks.length) throw bad('没有找到可导入的内容（设置文件、数据库或任务文件夹）');
  return { path: loc.input, settingsFile: s?.from || null, dataDir: loc.dataDir, focusFolder: loc.focusFolder || null, settings: s ? describeGroups(s) : [], tasks, warnings };
}

export function runImport({ path: input, settings = [], tasks = [], mode = 'copy' }) {
  const loc = locate(input);
  const link = mode === 'link';
  const out = { settings: { done: [], warnings: [] }, tasks: [], warnings: [] };
  if (settings.length) { const s = readSettings(loc); if (s) out.settings = applySettings(s, settings); }
  for (const key of tasks) {
    try {
      let r;
      if (key.startsWith('db:')) {
        if (!loc.dataDir) throw bad('找不到原数据库');
        const meta = dbTasks(loc.dataDir).find((t) => t.key === key); if (!meta) throw bad('任务不存在');
        if (existing(meta)) { out.tasks.push({ key, name: meta.name, skipped: '已存在' }); continue; }
        if (link && !meta.linkable) out.warnings.push(`“${meta.name}”含旧版本放在数据目录中的文件，无法原位置关联，已改为复制`);
        r = { name: meta.name, ...importDbTopic(loc.dataDir, Number(key.slice(3)), { link: link && meta.linkable }) };
      } else if (key.startsWith('dir:')) {
        const dir = key.slice(4);
        if (!loc.taskFolders.some((d) => same(d, dir))) throw bad('任务文件夹不在所选位置中');
        const w = importWorkspace(dir, { link });
        if (w.existed) { out.tasks.push({ key, name: folderTask(dir)?.name, skipped: '已存在' }); continue; }
        r = { name: get('SELECT name FROM topics WHERE id = ?', w.topicId).name, topicId: w.topicId, ...(link ? { linked: path.resolve(dir) } : {}) };
      } else continue;
      r.missing = missingFeatures(r.topicId);
      out.tasks.push(r);
    } catch (e) { out.tasks.push({ key, error: e.message }); }
  }
  log('info', 'import', `导入历史${settings.length && !tasks.length ? '设置' : tasks.length && !settings.length ? '任务' : '版本'}：${loc.input}；设置 ${out.settings.done.join('、') || '无'}；任务 ${out.tasks.filter((t) => t.topicId).length} 个${link ? '（原位置关联）' : ''}${out.settings.warnings.length ? `；${out.settings.warnings.join('；')}` : ''}`);
  return out;
}

/** Earlier versions on this computer. */
export function candidates(kind) {
  const found = []; const seen = new Set();
  const consider = (p, label) => {
    if (!p || seen.has(path.resolve(p).toLowerCase())) return; seen.add(path.resolve(p).toLowerCase());
    try {
      const r = inspect(p);
      const tasks = r.tasks.filter((t) => !t.exists).length;
      if (kind === 'settings' ? !r.settings.length : kind === 'tasks' ? !tasks : !r.settings.length && !tasks) return;
      let mtime = null; try { mtime = fs.statSync(r.dataDir ? path.join(r.dataDir, 'monitor.db') : r.settingsFile || p).mtime.toISOString(); } catch { /* ignore */ }
      found.push({ path: r.path, label, settings: r.settings.length, tasks, taskNames: r.tasks.filter((t) => !t.exists).map((t) => t.name).slice(0, 5), modified: mtime });
    } catch { /* not an earlier version */ }
  };
  const appDir = process.env.NM_APP_DIR;
  if (appDir) {
    // green versions unzipped side by side: <parent>\NewsMonitor-Portable-0.4.2-x64\NewsMonitor, <parent>\NewsMonitor-old …
    const parents = [path.dirname(appDir), path.dirname(path.dirname(appDir))];
    for (const par of parents) {
      let entries = []; try { entries = fs.readdirSync(par, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isDirectory() || !/newsmonitor|业界动态监测/i.test(e.name)) continue;
        const d = path.join(par, e.name);
        if (inside(appDir, d) || inside(d, appDir)) continue;
        consider(d, `旧版本文件夹：${e.name}`);
      }
    }
  }
  const installed = process.env.NM_INSTALLED_USERDATA || (process.env.APPDATA ? path.join(process.env.APPDATA, '业界动态监测') : null);
  if (installed && !inside(DATA_DIR, installed)) consider(installed, '安装版（%APPDATA%\\业界动态监测）');
  if (process.env.LOCALAPPDATA) consider(path.join(process.env.LOCALAPPDATA, 'Programs', 'NewsMonitor'), '安装版程序目录');
  consider(path.join(os.homedir(), 'Documents', '业界动态监测'), 'v0.4.0 任务工作区（文档\\业界动态监测）');
  for (const extra of (process.env.NM_IMPORT_SCAN || '').split(path.delimiter).filter(Boolean)) consider(extra, extra);
  return found.sort((a, b) => String(b.modified || '').localeCompare(String(a.modified || '')));
}
