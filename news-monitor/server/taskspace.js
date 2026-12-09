// Task space operations (the practices of editors / catalog apps):
//   lock        .nmtask.lock while this app uses the folder (heartbeat; stale after 3 min) — warns when another
//               instance (another copy, another computer on a shared drive) is using it
//   snapshots   .history/topic-*.json — list and restore the task definition (terms, vendors, sources, folders)
//   check       missing files, files nobody references, out-of-date task-space file, lock owner
//   repair      rebuild manifest / data / generated files, drop dead references, sync documents dropped into 文档/
//   pack        the whole folder as one .nmpack file (zip) to share or back up; unpack = import a copy
//   open        open a .nmtask / folder: focus the task when it is already here (same uid), else link it in place
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { all, get, run, now, tx, parseJson } from './db.js';
import { DATA_DIR } from './paths.js';
import { SUB, wsDir, ensureWorkspace, writeManifest, importWorkspace, taskFileName, FORMAT, safeName, TASKS_DIR, onWorkspaceWrite } from './workspace.js';
import { pdfText, extractiveSummary } from './crawler.js';
import { log } from './log.js';

const require = createRequire(import.meta.url);
const LOCK = '.nmtask.lock'; const STALE_MS = 3 * 60 * 1000;
const INSTANCE = crypto.randomUUID();
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

// ---------------------------------------------------------------- lock
export function lockInfo(dir) {
  let l = null; try { l = JSON.parse(fs.readFileSync(path.join(dir, LOCK), 'utf8')); } catch { return null; }
  const age = Date.now() - new Date(l.heartbeat || l.started || 0).getTime();
  return { ...l, mine: l.instance === INSTANCE, stale: age > STALE_MS };
}
function writeLock(dir) {
  const l = { app: 'NewsMonitor', instance: INSTANCE, pid: process.pid, host: os.hostname(), user: os.userInfo().username, dataDir: DATA_DIR, started: now(), heartbeat: now() };
  try { fs.writeFileSync(path.join(dir, LOCK), JSON.stringify(l, null, 2)); } catch { /* read-only folder */ }
}
let timer = null; const conflicts = new Map();
// a task folder written for the first time (new task, imported, linked) is locked by this instance unless another live one holds it
onWorkspaceWrite((dir) => { const l = lockInfo(dir); if (!l || l.stale) writeLock(dir); });
/** Take the lock of every task folder (start-up); report folders that another live instance holds. */
export function acquireLocks() {
  for (const t of all("SELECT id, name, workspace FROM topics WHERE deleted_at IS NULL AND workspace != ''")) {
    const dir = wsDir(t); if (!dir || !exists(dir)) continue;
    const l = lockInfo(dir);
    if (l && !l.mine && !l.stale) { conflicts.set(t.id, l); log('warn', 'workspace', `任务空间“${t.name}”正被另一个程序使用：${l.user}@${l.host}（进程 ${l.pid}，数据目录 ${l.dataDir}）`, { topicId: t.id }); continue; }
    writeLock(dir);
  }
  clearInterval(timer);
  timer = setInterval(() => {
    for (const t of all("SELECT id, workspace FROM topics WHERE deleted_at IS NULL AND workspace != ''")) {
      const dir = wsDir(t); const l = dir && lockInfo(dir);
      if (l?.mine) { try { fs.writeFileSync(path.join(dir, LOCK), JSON.stringify({ ...l, mine: undefined, stale: undefined, heartbeat: now() }, null, 2)); } catch { /* ignore */ } }
      else if (dir && exists(dir) && (!l || l.stale)) { writeLock(dir); conflicts.delete(t.id); }
    }
  }, 60 * 1000);
  timer.unref?.();
}
export function releaseLocks() {
  clearInterval(timer);
  for (const t of all("SELECT workspace FROM topics WHERE workspace != ''")) { const dir = wsDir(t); const l = dir && lockInfo(dir); if (l?.mine) { try { fs.unlinkSync(path.join(dir, LOCK)); } catch { /* ignore */ } } }
}
export const lockConflict = (topicId) => conflicts.get(Number(topicId)) || null;

// ---------------------------------------------------------------- overview of a task space
export function spaceInfo(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t) throw bad('任务不存在', 404);
  const dir = ensureWorkspace(topicId);
  const file = path.join(dir, taskFileName(t.name));
  let meta = null; try { meta = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not yet */ }
  let size = 0; let count = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { count++; try { size += fs.statSync(p).size; } catch { /* ignore */ } } } };
  try { walk(dir); } catch { /* ignore */ }
  const l = lockInfo(dir);
  return { dir, taskFile: exists(file) ? file : null, uid: t.uid, format: meta?.format || null, appVersion: meta?.appVersion || null, savedAt: meta?.savedAt || null,
    linked: !!t.ws_linked, inDataDir: !t.ws_linked, size, files: count,
    lock: l ? { mine: l.mine, stale: l.stale, host: l.host, user: l.user, pid: l.pid, heartbeat: l.heartbeat } : null, conflict: lockConflict(topicId) };
}

// ---------------------------------------------------------------- snapshots
export function snapshots(topicId) {
  const dir = path.join(ensureWorkspace(topicId), '.history');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^topic-.*\.json$/.test(f)).sort().reverse().map((f) => {
    let m = {}; try { m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { /* broken */ }
    return { file: f, savedAt: m.savedAt || null, name: m.topic?.name || '', terms: (m.terms || []).filter((x) => x.role !== 'vendor').length, vendors: (m.terms || []).filter((x) => x.role === 'vendor').length, sources: (m.sources || []).length, folders: (m.folders || []).length };
  });
}
/** Bring the task definition back to a snapshot: terms / vendors / sources matched by text / URL; extra ones go to the
 *  recycle bin; collected items stay. The current state is snapshotted first, so a restore can be undone. */
export function restoreSnapshot(topicId, file) {
  if (!/^topic-[\w-]+\.json$/.test(String(file))) throw bad('快照文件名无效');
  const dir = ensureWorkspace(topicId);
  let m; try { m = JSON.parse(fs.readFileSync(path.join(dir, '.history', file), 'utf8')); } catch { throw bad('快照不存在或已损坏'); }
  writeManifest(topicId); // current state → becomes the newest snapshot when it differs
  const ts = now(); const out = { terms: 0, sources: 0, removed: 0 };
  tx(() => {
    const t = m.topic || {};
    run('UPDATE topics SET name = COALESCE(?, name), description = COALESCE(?, description), languages = ?, country = ?, updated_at = ? WHERE id = ?', t.name || null, t.description ?? null, JSON.stringify(t.languages || []), t.country || '', ts, topicId);
    const want = new Map((m.terms || []).map((x) => [`${x.role || 'entity'}|${String(x.term).toLowerCase()}`, x]));
    for (const cur of all('SELECT * FROM terms WHERE topic_id = ? AND deleted_at IS NULL', topicId)) {
      const k = `${cur.role || 'entity'}|${cur.term.toLowerCase()}`; const x = want.get(k);
      if (!x) { run('UPDATE terms SET deleted_at = ? WHERE id = ?', ts, cur.id); out.removed++; continue; }
      run('UPDATE terms SET lang = ?, kind = ?, note = ?, enabled = ?, sort = ?, website = ? WHERE id = ?', x.lang || '', x.kind || '', x.note || '', x.enabled ?? 1, x.sort || 0, x.website || '', cur.id); want.delete(k); out.terms++;
    }
    for (const x of want.values()) { run('INSERT INTO terms(topic_id, term, lang, kind, origin, note, enabled, sort, role, website, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', topicId, x.term, x.lang || '', x.kind || '', x.origin || 'manual', x.note || '', x.enabled ?? 1, x.sort || 0, x.role || 'entity', x.website || '', ts); out.terms++; }
    const wantS = new Map((m.sources || []).map((x) => [x.url, x]));
    for (const cur of all('SELECT * FROM sources WHERE topic_id = ? AND deleted_at IS NULL', topicId)) {
      const x = wantS.get(cur.url);
      if (!x) { run('UPDATE sources SET deleted_at = ? WHERE id = ?', ts, cur.id); out.removed++; continue; }
      run('UPDATE sources SET name = ?, type = ?, category = ?, feed_url = ?, enabled = ?, keyword_filter = ?, site_map = ?, max_pages = ?, max_depth = ?, reason = ? WHERE id = ?', x.name, x.type || cur.type, x.category || '', x.feed_url || '', x.enabled ?? 1, x.keyword_filter ?? 0, x.site_map ?? 0, x.max_pages ?? null, x.max_depth ?? null, x.reason || '', cur.id);
      wantS.delete(cur.url); out.sources++;
    }
    for (const x of wantS.values()) {
      const back = get('SELECT id FROM sources WHERE topic_id = ? AND url = ? AND deleted_at IS NOT NULL ORDER BY id DESC LIMIT 1', topicId, x.url);
      if (back) run('UPDATE sources SET deleted_at = NULL WHERE id = ?', back.id);
      else run('INSERT INTO sources(topic_id, name, url, type, category, feed_url, origin, reason, enabled, keyword_filter, site_map, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', topicId, x.name, x.url, x.type || 'website', x.category || '', x.feed_url || '', x.origin || 'manual', x.reason || '', x.enabled ?? 1, x.keyword_filter ?? 0, x.site_map ?? 0, ts);
      out.sources++;
    }
  });
  writeManifest(topicId);
  log('info', 'workspace', `已恢复任务快照 ${file}：跟踪词 / 厂商 ${out.terms}，监测源 ${out.sources}，移入回收站 ${out.removed}`, { topicId });
  return out;
}

// ---------------------------------------------------------------- check & repair
export function check(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t) throw bad('任务不存在', 404);
  const dir = ensureWorkspace(topicId);
  const refs = new Map();
  for (const r of all("SELECT id, title, file_path, screenshot_path FROM items WHERE topic_id = ? AND (file_path LIKE 'ws:%' OR screenshot_path LIKE 'ws:%')", topicId)) {
    for (const ref of [r.file_path, r.screenshot_path]) if (ref?.startsWith('ws:')) refs.set(ref.replace(/^ws:\d+\//, ''), r);
  }
  const missing = [...refs.entries()].filter(([rel]) => !exists(path.join(dir, rel))).map(([rel, r]) => ({ rel, itemId: r.id, title: r.title }));
  const orphans = [];
  for (const sub of [SUB.docs, SUB.shots]) {
    const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const rel = path.relative(dir, p).split(path.sep).join('/'); if (!refs.has(rel)) orphans.push({ rel, size: fs.statSync(p).size, folder: rel.split('/')[0], source: rel.split('/')[1] || '' }); } } };
    walk(path.join(dir, sub));
  }
  const sources = new Set(all('SELECT name FROM sources WHERE topic_id = ? AND deleted_at IS NULL', topicId).map((s) => safeName(s.name, 40)));
  for (const o of orphans) o.syncable = o.folder === SUB.docs && sources.has(o.source);
  let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(dir, taskFileName(t.name)), 'utf8')); } catch { /* missing */ }
  const problems = [];
  if (!meta) problems.push('缺少任务空间文件（.nmtask）');
  else if ((meta.format || 1) < FORMAT) problems.push(`任务空间是旧格式（format ${meta.format || 1}）`);
  if (!exists(path.join(dir, 'topic.json'))) problems.push('缺少任务清单 topic.json');
  for (const f of ['items.jsonl', 'site-map.json', 'digests.jsonl', 'runs.jsonl']) if (!exists(path.join(dir, SUB.data, f))) problems.push(`缺少数据文件 ${SUB.data}/${f}`);
  if (missing.length) problems.push(`${missing.length} 个文件已不在任务空间中`);
  const l = lockInfo(dir);
  if (l && !l.mine && !l.stale) problems.push(`正被另一个程序使用：${l.user}@${l.host}（进程 ${l.pid}）`);
  return { ok: !problems.length && !orphans.some((o) => o.syncable), problems, missing, orphans, lock: l };
}

/** opts: { rebuild = true, dropMissing = false, sync = false } */
export async function repair(topicId, { rebuild = true, dropMissing = false, sync = false } = {}) {
  const dir = ensureWorkspace(topicId); const out = { rebuilt: false, dropped: 0, synced: 0 };
  const c = check(topicId);
  if (dropMissing) tx(() => {
    for (const m of c.missing) {
      run("UPDATE items SET file_path = CASE WHEN file_path = ? THEN '' ELSE file_path END, screenshot_path = CASE WHEN screenshot_path = ? THEN '' ELSE screenshot_path END WHERE id = ?", `ws:${topicId}/${m.rel}`, `ws:${topicId}/${m.rel}`, m.itemId);
      out.dropped++;
    }
  });
  if (sync) {
    // documents dropped into 文档/<来源>/ become items of that source (like a catalog's “synchronize folder”)
    const srcByFolder = new Map(all('SELECT id, name FROM sources WHERE topic_id = ? AND deleted_at IS NULL', topicId).map((s) => [safeName(s.name, 40), s.id]));
    for (const o of c.orphans.filter((x) => x.syncable)) {
      const sid = srcByFolder.get(o.source); const abs = path.join(dir, o.rel); const ref = `ws:${topicId}/${o.rel}`;
      const text = /\.pdf$/i.test(o.rel) ? await pdfText(fs.readFileSync(abs)) : '';
      const r = run(`INSERT INTO items(source_id, topic_id, url, kind, title, text, summary, summary_engine, matched_terms, size, file_path, is_baseline, change_type, first_seen, last_seen, read)
        VALUES(?,?,?,'doc',?,?,?,'extract','[]',?,?,1,'manual',?,?,1) ON CONFLICT(source_id, url) DO NOTHING`, sid, topicId, ref, path.basename(o.rel), text, extractiveSummary('', text), o.size, ref, now(), now());
      if (r.changes) out.synced++;
    }
  }
  if (rebuild || out.dropped || out.synced) { writeManifest(topicId); out.rebuilt = true; }
  log('info', 'workspace', `检查与修复任务空间：重建 ${out.rebuilt ? '是' : '否'}，清除失效引用 ${out.dropped}，收录文档 ${out.synced}`, { topicId });
  return { ...out, check: check(topicId) };
}

// ---------------------------------------------------------------- pack / unpack (.nmpack = zip of the folder)
export async function pack(topicId) {
  const t = get('SELECT * FROM topics WHERE id = ?', topicId); if (!t) throw bad('任务不存在', 404);
  writeManifest(topicId);
  const dir = ensureWorkspace(topicId);
  const JSZip = require('jszip'); const zip = new JSZip(); const root = zip.folder(safeName(t.name, 60));
  const walk = (d, z) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === LOCK || e.name.endsWith('.tmp')) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p, z.folder(e.name)); else z.file(e.name, fs.readFileSync(p)); } };
  walk(dir, root);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  log('info', 'workspace', `打包任务空间：${t.name}（${(buf.length / 1048576).toFixed(1)} MB）`, { topicId });
  return { buf, name: `${safeName(t.name, 60)}.nmpack` };
}
/** Unzip a .nmpack into <数据目录>/任务 and import it (a copy). */
export async function unpack(buf) {
  const JSZip = require('jszip');
  let zip; try { zip = await JSZip.loadAsync(buf); } catch { throw bad('不是有效的任务包（.nmpack）'); }
  const manifest = Object.keys(zip.files).find((f) => /(^|\/)topic\.json$/.test(f) && f.split('/').length <= 2);
  if (!manifest) throw bad('任务包里没有 topic.json');
  const prefix = manifest.slice(0, -'topic.json'.length);
  const tmp = path.join(DATA_DIR, '.import', crypto.randomUUID());
  for (const [name, f] of Object.entries(zip.files)) {
    if (f.dir || !name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length); if (!rel || rel.split('/').includes('..')) continue;
    const dest = path.join(tmp, ...rel.split('/')); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, await f.async('nodebuffer'));
  }
  try { return importWorkspace(tmp); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** Open a task space (double-clicked .nmtask, a folder or a .nmpack). */
export async function open(p) {
  const abs = path.resolve(String(p || ''));
  if (!exists(abs)) throw bad(`找不到：${abs}`);
  if (abs.toLowerCase().endsWith('.nmpack')) { const r = await unpack(fs.readFileSync(abs)); return { ...r, how: r.existed ? 'existed' : 'unpacked' }; }
  const dir = abs.toLowerCase().endsWith('.nmtask') || path.basename(abs) === 'topic.json' ? path.dirname(abs) : abs;
  let m = null; try { m = JSON.parse(fs.readFileSync(path.join(dir, 'topic.json'), 'utf8')); } catch { throw bad('这里不是任务空间（缺少 topic.json）'); }
  const uid = m.uid || m.topic?.uid;
  const here = uid && get('SELECT id, workspace FROM topics WHERE uid = ? AND deleted_at IS NULL', uid);
  if (here) return { topicId: here.id, existed: true, how: path.resolve(wsDir(here) || '') === dir ? 'same' : 'existed-elsewhere' };
  const inData = !path.relative(TASKS_DIR, dir).startsWith('..');
  const r = importWorkspace(dir, { link: !inData });
  return { ...r, how: r.existed ? 'existed' : inData ? 'imported' : 'linked' };
}
