'use strict';
// SQLite（node:sqlite，内置 FTS5）存储：任务、文件（含解析历史与去重指纹）、页面、全文索引、黑白底对应关系。
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dir TEXT NOT NULL,
  name TEXT,
  status TEXT DEFAULT 'pending',
  created_at INTEGER, started_at INTEGER, finished_at INTEGER,
  total INTEGER DEFAULT 0, parsed INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0, duplicate INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
  message TEXT
);
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,
  dir TEXT, name TEXT, ext TEXT,
  size INTEGER, mtime INTEGER, author TEXT, title TEXT,
  fingerprint TEXT,
  status TEXT,
  error TEXT,
  dup_of INTEGER,
  slide_count INTEGER DEFAULT 0,
  theme TEXT, dark_slides INTEGER DEFAULT 0, light_slides INTEGER DEFAULT 0,
  video_count INTEGER DEFAULT 0, notes_count INTEGER DEFAULT 0,
  lang TEXT,
  tags TEXT, category TEXT, terms TEXT,
  md_path TEXT, preview TEXT, meta TEXT,
  vec BLOB, emb BLOB,
  task_id INTEGER, parsed_at INTEGER, parse_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_files_fp ON files(fingerprint);
-- 任务的扫描清单 / 子任务文件清单（v3.40.1）：每份可达数 MB，不能放在 tasks 行里——读任务列表时会把全部清单从磁盘读一遍，启动时黑屏
CREATE TABLE IF NOT EXISTS task_lists (task_id INTEGER PRIMARY KEY, scan_list TEXT, roots TEXT);
CREATE TABLE IF NOT EXISTS task_files (
  task_id INTEGER, file_id INTEGER, path TEXT, action TEXT, message TEXT, at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tf_task ON task_files(task_id);
CREATE TABLE IF NOT EXISTS slides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  idx INTEGER, title TEXT, text TEXT, notes TEXT, md TEXT,
  theme TEXT, bg TEXT, hidden INTEGER, section TEXT,
  has_video INTEGER, media TEXT, layout TEXT, thumb TEXT,
  vec BLOB, emb BLOB
);
CREATE INDEX IF NOT EXISTS idx_slides_file ON slides(file_id);
CREATE VIRTUAL TABLE IF NOT EXISTS slides_fts USING fts5(title, body, notes, meta, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS pairs (slide_id INTEGER, other_id INTEGER, score REAL, PRIMARY KEY (slide_id, other_id));
CREATE TABLE IF NOT EXISTS notes_kb (path TEXT, idx INTEGER, variant TEXT, lang TEXT, text TEXT, source TEXT, written_back INTEGER DEFAULT 0, at INTEGER, PRIMARY KEY (path, idx, variant, lang));
CREATE TABLE IF NOT EXISTS slide_links (slide_id INTEGER, other_id INTEGER, score REAL, kind TEXT, reasons TEXT, PRIMARY KEY (slide_id, other_id));
CREATE TABLE IF NOT EXISTS file_views (file_id INTEGER, kind TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS idx_views_file ON file_views(file_id);
CREATE TABLE IF NOT EXISTS search_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, q TEXT, task_id INTEGER, use_llm INTEGER, at INTEGER, ms INTEGER,
  files INTEGER, light INTEGER, dark INTEGER, word INTEGER, status TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS convert_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, ms INTEGER, out_path TEXT, slides INTEGER, to_light INTEGER, to_dark INTEGER, keep INTEGER,
  sources TEXT, size INTEGER, verify_ok INTEGER, verify_total INTEGER, file_id INTEGER, result TEXT
);
CREATE TABLE IF NOT EXISTS notes_writeback (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, path TEXT, file_name TEXT, idx INTEGER, title TEXT, kind TEXT, lang TEXT, before TEXT, after TEXT, backup TEXT
);
CREATE TABLE IF NOT EXISTS recycle (
  id INTEGER PRIMARY KEY AUTOINCREMENT, file_id INTEGER, name TEXT, orig_path TEXT, bin_path TEXT, moved INTEGER,
  prev_status TEXT, size INTEGER, kind TEXT, slide_count INTEGER, reason TEXT, at INTEGER
);
-- 智能总结插件（v3.5）：大模型为每个文档生成的 Markdown 总结（另存为单独的 .md 文件），供检索 / RAG 使用
-- 文件夹特征值（v3.12）：每个任务扫描到的每个文件夹（只算直接包含的文档）的文档数、大小、最近修改时间与 MD5 特征值；
-- sig 为最近一次扫描的特征值，sig_done 为上次处理完成时的特征值，两者相同 = 文件夹没有变化，增量扫描时整体跳过
CREATE TABLE IF NOT EXISTS dir_stats (task_id INTEGER, dir TEXT, files INTEGER, bytes INTEGER, mtime INTEGER, sig TEXT, sig_done TEXT, done_at INTEGER, scanned_at INTEGER, PRIMARY KEY (task_id, dir));
CREATE TABLE IF NOT EXISTS doc_summaries (
  file_id INTEGER PRIMARY KEY, md_path TEXT, summary TEXT, model TEXT, at INTEGER, ms INTEGER
);
`;

const { sparsify, SparseVec } = require('./vectors');
const toBlob = (v) => { if (v instanceof SparseVec) v = v.toDense(); return v ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : null; };
// 读出的向量转为稀疏形式（v3.11，内存降为约 1/10；只通过 vectors.cosine 使用）
const fromBlob = (b) => (b && ArrayBuffer.isView(b) ? sparsify(new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))) : null);
const J = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    this.stmts = new Map();
    this.migrate();
  }

  migrate() {
    const cols = (t) => new Set(this.db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    const f = cols('files');
    if (!f.has('kind')) this.db.exec("ALTER TABLE files ADD COLUMN kind TEXT DEFAULT 'ppt'");
    if (!f.has('atime_pre')) this.db.exec('ALTER TABLE files ADD COLUMN atime_pre INTEGER');
    if (!f.has('ctime')) this.db.exec('ALTER TABLE files ADD COLUMN ctime INTEGER');
    const t = cols('tasks');
    if (!t.has('roots')) this.db.exec('ALTER TABLE tasks ADD COLUMN roots TEXT');
    if (!t.has('deleted')) this.db.exec('ALTER TABLE tasks ADD COLUMN deleted INTEGER DEFAULT 0');
    if (!t.has('run_started')) this.db.exec('ALTER TABLE tasks ADD COLUMN run_started INTEGER');
    if (!t.has('scan_list')) this.db.exec('ALTER TABLE tasks ADD COLUMN scan_list TEXT');
    if (!t.has('watch')) this.db.exec('ALTER TABLE tasks ADD COLUMN watch INTEGER DEFAULT 0');
    if (!t.has('last_watch_at')) this.db.exec('ALTER TABLE tasks ADD COLUMN last_watch_at INTEGER');
    if (!t.has('watch_summary')) this.db.exec('ALTER TABLE tasks ADD COLUMN watch_summary TEXT');
    // 子任务（v3.5）：大任务按盘符 / 文件夹拆分，parent_id 指向总任务
    if (!t.has('parent_id')) this.db.exec('ALTER TABLE tasks ADD COLUMN parent_id INTEGER');
    if (!t.has('part_no')) this.db.exec('ALTER TABLE tasks ADD COLUMN part_no INTEGER');
    if (!t.has('part_label')) this.db.exec('ALTER TABLE tasks ADD COLUMN part_label TEXT');
    // 文件大小统计（v3.11）：本轮要处理的文件总大小、已处理的大小（字节）
    if (!t.has('bytes_total')) this.db.exec('ALTER TABLE tasks ADD COLUMN bytes_total INTEGER DEFAULT 0');
    if (!t.has('bytes_done')) this.db.exec('ALTER TABLE tasks ADD COLUMN bytes_done INTEGER DEFAULT 0');
    if (!t.has('space_need')) this.db.exec('ALTER TABLE tasks ADD COLUMN space_need INTEGER DEFAULT 0');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_files_ver ON files(status, parsed_at)'); // v3.40.1：“数据有没有更新”只读索引，不扫描整张 files 表
    // 智能总结与原文件 / 解析 Markdown 的关联（v3.9）
    const ds = cols('doc_summaries');
    if (!ds.has('src_path')) this.db.exec('ALTER TABLE doc_summaries ADD COLUMN src_path TEXT');
    if (!ds.has('src_md')) this.db.exec('ALTER TABLE doc_summaries ADD COLUMN src_md TEXT');
    if (!cols('search_history').has('task_ids')) this.db.exec('ALTER TABLE search_history ADD COLUMN task_ids TEXT');
    if (!cols('search_history').has('pdf')) this.db.exec('ALTER TABLE search_history ADD COLUMN pdf INTEGER DEFAULT 0');
    const sl = cols('slides');
    if (!sl.has('notes_user')) this.db.exec('ALTER TABLE slides ADD COLUMN notes_user TEXT');
    if (!sl.has('md_user')) this.db.exec('ALTER TABLE slides ADD COLUMN md_user TEXT');
    // v3.23：大资料库常用查询的索引（完善讲解词、文件的处理记录、近 30 天统计）
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_slides_nu ON slides(file_id) WHERE notes_user IS NOT NULL');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_tf_file ON task_files(file_id)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_tf_at ON task_files(at)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_views_at ON file_views(at)');
    if (!sl.has('notes_ai')) this.db.exec('ALTER TABLE slides ADD COLUMN notes_ai TEXT');
    if (!sl.has('notes_user_at')) this.db.exec('ALTER TABLE slides ADD COLUMN notes_user_at INTEGER');
    if (!sl.has('kw')) this.db.exec('ALTER TABLE slides ADD COLUMN kw TEXT');
    if (!sl.has('tags')) this.db.exec('ALTER TABLE slides ADD COLUMN tags TEXT');
  }

  q(sql) {
    let s = this.stmts.get(sql);
    if (!s) {
      // 语句缓存设上限（v3.12）：动态拼接的 UPDATE / INSERT 字段组合不会无限累积
      if (this.stmts.size >= 400) this.stmts.delete(this.stmts.keys().next().value);
      s = this.db.prepare(sql); this.stmts.set(sql, s);
    }
    return s;
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---------- 任务 ----------
  createTask(dir, name) {
    const r = this.q('INSERT INTO tasks(dir, name, status, created_at) VALUES (?, ?, ?, ?)').run(dir, name, 'pending', Date.now());
    return Number(r.lastInsertRowid);
  }
  updateTask(id, f) {
    if ('scan_list' in f || 'roots' in f) {
      f = { ...f };
      for (const k of ['scan_list', 'roots']) if (k in f) { this.q(`INSERT INTO task_lists(task_id, ${k}) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET ${k} = excluded.${k}`).run(id, f[k] ?? null); f[k] = null; }
    }
    this.update('tasks', id, f);
  }
  /** 旧版本存在 tasks 行里的清单搬到 task_lists：一次一条、之间让出主进程（启动后在后台做一次） */
  async moveTaskLists(stop = () => false) {
    const ids = this.db.prepare('SELECT id FROM tasks WHERE scan_list IS NOT NULL OR roots IS NOT NULL').all();
    let n = 0;
    for (const { id } of ids) {
      if (stop()) break;
      this.tx(() => {
        this.q('INSERT INTO task_lists(task_id, scan_list, roots) SELECT id, scan_list, roots FROM tasks WHERE id = ? ON CONFLICT(task_id) DO UPDATE SET scan_list = COALESCE(excluded.scan_list, scan_list), roots = COALESCE(excluded.roots, roots)').run(id);
        this.q('UPDATE tasks SET scan_list = NULL, roots = NULL WHERE id = ?').run(id);
      });
      n++; await new Promise((r) => setTimeout(r, 15));
    }
    return n;
  }
  /** 含扫描清单（可能很大）：只在真正要用清单时调用，其余用 getTaskLite */
  getTask(id) {
    const t = this.q('SELECT * FROM tasks WHERE id = ?').get(id); if (!t) return null;
    const l = this.q('SELECT scan_list, roots FROM task_lists WHERE task_id = ?').get(id);
    if (l) { t.scan_list = t.scan_list ?? l.scan_list; t.roots = t.roots ?? l.roots; }
    return t;
  }
  /** 有活动状态的任务（启动时标记中断用；status 在行首，不读清单） */
  activeTasks() { return this.q("SELECT id, status FROM tasks WHERE status IN ('running', 'pending', 'pausing') AND (deleted IS NULL OR deleted = 0)").all(); }
  taskNames() { return new Map(this.q('SELECT id, name FROM tasks').all().map((t) => [t.id, t.name])); }
  // 给界面用的任务行：不含 scan_list（上万个文件时有数 MB，逐文件推送会拖垮主进程与界面）
  taskCols() {
    if (!this._taskCols) this._taskCols = this.db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name).filter((n) => n !== 'scan_list' && n !== 'roots').map((n) => `"${n}"`).join(', '); // v3.11：roots（子任务的文件清单 + 大小）也不带，refreshParent 每次都读全部子任务
    return this._taskCols;
  }
  getTaskLite(id) { return this.q(`SELECT ${this.taskCols()}, (scan_list IS NOT NULL OR EXISTS (SELECT 1 FROM task_lists l WHERE l.task_id = tasks.id AND l.scan_list IS NOT NULL)) AS has_scan FROM tasks WHERE id = ?`).get(id) || null; }
  listTasksLite() { return this.q(`SELECT ${this.taskCols()}, (scan_list IS NOT NULL OR EXISTS (SELECT 1 FROM task_lists l WHERE l.task_id = tasks.id AND l.scan_list IS NOT NULL)) AS has_scan FROM tasks WHERE deleted IS NULL OR deleted = 0 ORDER BY id DESC`).all(); }
  // 软删除：任务从列表移除，但解析历史保留
  deleteTask(id) { this.q('UPDATE tasks SET deleted = 1 WHERE id = ?').run(id); }
  /** 子任务（按拆分顺序；不含已删除的旧拆分） */
  children(pid) { return this.q(`SELECT ${this.taskCols()}, (scan_list IS NOT NULL OR EXISTS (SELECT 1 FROM task_lists l WHERE l.task_id = tasks.id AND l.scan_list IS NOT NULL)) AS has_scan FROM tasks WHERE parent_id = ? AND (deleted IS NULL OR deleted = 0) ORDER BY part_no, id`).all(pid); }
  /** 任务及其全部子任务（含重新拆分前的旧子任务，解析历史完整保留） */
  familyIds(id) { return this.q('SELECT id FROM tasks WHERE id = ? OR parent_id = ?').all(id, id).map((r) => r.id); }

  update(table, id, f) {
    const keys = Object.keys(f);
    if (!keys.length) return;
    const vals = keys.map((k) => {
      const v = f[k];
      if (v instanceof Float32Array || v instanceof SparseVec) return toBlob(v);
      if (ArrayBuffer.isView(v)) return v;
      if (v && typeof v === 'object') return JSON.stringify(v);
      if (typeof v === 'boolean') return v ? 1 : 0;
      return v === undefined ? null : v;
    });
    this.q(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
  }

  /** 文件夹统计（v3.12） */
  dirStats(taskId) { return this.q('SELECT dir, files, bytes, mtime, sig, sig_done, done_at, scanned_at FROM dir_stats WHERE task_id = ?').all(taskId); }
  /** 写入本次扫描的文件夹统计；replaceUnder：只替换这些文件夹（及其子文件夹）下的记录（按文件夹分析时） */
  saveDirScan(taskId, rows, replaceUnder = null) {
    const now = Date.now();
    this.tx(() => {
      if (replaceUnder) {
        // replaceUnder：[{ dir, prefix }]，prefix = dir + 路径分隔符；只删除这些文件夹下本次没有扫描到的记录
        const del = this.q('DELETE FROM dir_stats WHERE task_id = ? AND (dir = ? OR substr(dir, 1, length(?)) = ?) AND dir NOT IN (SELECT value FROM json_each(?))');
        const keep = JSON.stringify(rows.map((r) => r.dir));
        for (const d of replaceUnder) del.run(taskId, d.dir, d.prefix, d.prefix, keep);
      } else this.q('DELETE FROM dir_stats WHERE task_id = ? AND dir NOT IN (SELECT value FROM json_each(?))').run(taskId, JSON.stringify(rows.map((r) => r.dir)));
      const up = this.q('INSERT INTO dir_stats(task_id, dir, files, bytes, mtime, sig, scanned_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(task_id, dir) DO UPDATE SET files = excluded.files, bytes = excluded.bytes, mtime = excluded.mtime, sig = excluded.sig, scanned_at = excluded.scanned_at');
      for (const r of rows) up.run(taskId, r.dir, r.files, r.bytes, r.mtime, r.sig, now);
    });
  }
  /** 文件夹处理完成：记下处理时的特征值 */
  markDirsDone(taskId, sigs) {
    const now = Date.now();
    const up = this.q('UPDATE dir_stats SET sig_done = ?, done_at = ? WHERE task_id = ? AND dir = ?');
    this.tx(() => { for (const [dir, sig] of sigs) up.run(sig, now, taskId, dir); });
  }
  /** 批量记录“文件夹未变化，跳过”的文件（一个事务） */
  linkSkippedBulk(taskId, rows, message) {
    const ins = this.q('INSERT INTO task_files(task_id, file_id, path, action, message, at) VALUES (?, ?, ?, ?, ?, ?)');
    const now = Date.now();
    this.tx(() => { for (const r of rows) ins.run(taskId, r.id, r.path, 'skipped', message, now); });
  }
  /** 一批路径对应的已入库文件 */
  filesByPaths(paths) {
    const out = new Map();
    const st = this.db.prepare('SELECT id, path, status FROM files WHERE path IN (SELECT value FROM json_each(?))');
    for (let i = 0; i < paths.length; i += 2000) for (const r of st.all(JSON.stringify(paths.slice(i, i + 2000)))) out.set(r.path, r);
    return out;
  }

  linkTaskFile(taskId, fileId, filePath, action, message = '') {
    this.q('INSERT INTO task_files(task_id, file_id, path, action, message, at) VALUES (?, ?, ?, ?, ?, ?)').run(taskId, fileId, filePath, action, message, Date.now());
  }
  /** 本轮（run_started 之后）已处理过的文件路径，用于断点继续 */
  handledSince(taskId, since) {
    return new Set(this.q('SELECT path FROM task_files WHERE task_id = ? AND at >= ?').all(taskId, since || 0).map((r) => r.path));
  }
  // 任务的文件清单（v3.11）：只取当前这一轮——未删除的子任务（重新拆分前的旧子任务不算），且每个任务只取本轮开始（run_started）之后的记录；
  // 以前每次增量扫描都会把上一轮的记录也带上，几轮之后上万条重复记录让任务页面假死。完整记录仍在“解析历史”（history）。
  taskFileIdList(taskId) { return this.q(`SELECT DISTINCT tf.file_id FROM task_files tf WHERE tf.file_id IS NOT NULL AND tf.task_id IN (SELECT id FROM tasks WHERE (id = ? OR parent_id = ?) AND (deleted IS NULL OR deleted = 0)) AND tf.at >= (SELECT COALESCE(t2.run_started, 0) FROM tasks t2 WHERE t2.id = tf.task_id)`).all(taskId, taskId).map((r) => r.file_id); }
  /** 同 taskFilesLite，分页读取并在页之间让出主进程（上万条记录时不卡界面） */
  async taskFilesLiteAsync(taskId, size = 2000) {
    const cols = this.liteCols().split(', ').filter((c) => c !== '"auto_tags"').map((c) => (c === '"meta"' ? "json_object('slideSize', json_extract(f.meta, '$.slideSize'), 'legacy', json_extract(f.meta, '$.legacy')) AS meta" : `f.${c}`)).join(', ');
    const stmt = this.db.prepare(`SELECT tf.rowid AS _rid, tf.action, tf.message, tf.path AS link_path, tf.at, tf.task_id AS link_task, ${cols} FROM task_files tf LEFT JOIN files f ON f.id = tf.file_id WHERE tf.task_id IN (SELECT id FROM tasks WHERE (id = ? OR parent_id = ?) AND (deleted IS NULL OR deleted = 0)) AND tf.at >= (SELECT COALESCE(t2.run_started, 0) FROM tasks t2 WHERE t2.id = tf.task_id) AND tf.rowid > ? ORDER BY tf.rowid LIMIT ?`);
    const out = [];
    let last = -1;
    for (;;) {
      const rows = stmt.all(taskId, taskId, last, size);
      for (const r of rows) { const row = this.liteRow(r); delete row._rid; out.push(row); }
      if (rows.length < size) break;
      last = rows[rows.length - 1]._rid;
      await new Promise((r) => setImmediate(r));
    }
    return out;
  }
  /** 任务的处理记录（界面用的精简行） */
  taskFilesLite(taskId) {
    const cols = this.liteCols().split(', ').map((c) => `f.${c}`).join(', ');
    return this.q(`SELECT tf.action, tf.message, tf.path AS link_path, tf.at, tf.task_id AS link_task, ${cols} FROM task_files tf LEFT JOIN files f ON f.id = tf.file_id WHERE tf.task_id IN (SELECT id FROM tasks WHERE (id = ? OR parent_id = ?) AND (deleted IS NULL OR deleted = 0)) AND tf.at >= (SELECT COALESCE(t2.run_started, 0) FROM tasks t2 WHERE t2.id = tf.task_id) ORDER BY tf.rowid`).all(taskId, taskId).map(this.liteRow);
  }
  taskFiles(taskId) {
    // 总任务包含其全部子任务的处理记录
    return this.q(`SELECT tf.action, tf.message, tf.path AS link_path, tf.at, tf.task_id AS link_task, f.* FROM task_files tf LEFT JOIN files f ON f.id = tf.file_id WHERE tf.task_id IN (SELECT id FROM tasks WHERE (id = ? OR parent_id = ?) AND (deleted IS NULL OR deleted = 0)) AND tf.at >= (SELECT COALESCE(t2.run_started, 0) FROM tasks t2 WHERE t2.id = tf.task_id) ORDER BY tf.rowid`).all(taskId, taskId).map(this.fileRow);
  }

  history({ limit = 5000, action, q, taskId } = {}) {
    const where = [], args = [];
    if (taskId) { where.push('tf.task_id IN (SELECT id FROM tasks WHERE id = ? OR parent_id = ?)'); args.push(taskId, taskId); }
    if (action) { where.push('tf.action = ?'); args.push(action); }
    if (q) { where.push('tf.path LIKE ?'); args.push(`%${q}%`); }
    return this.db.prepare(`SELECT tf.rowid AS hid, tf.task_id, tf.file_id, tf.path, tf.action, tf.message, tf.at, t.name AS task_name,
      f.name, f.size, f.mtime, f.author, f.slide_count, f.kind, f.status, f.dup_of
      FROM task_files tf LEFT JOIN files f ON f.id = tf.file_id LEFT JOIN tasks t ON t.id = tf.task_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY tf.rowid DESC LIMIT ?`).all(...args, limit);
  }

  // ---------- 本工具内的查看 / 打开记录 ----------
  addView(fileId, kind) {
    const last = this.q('SELECT at FROM file_views WHERE file_id = ? AND kind = ? ORDER BY at DESC LIMIT 1').get(fileId, kind);
    if (kind === 'view' && last && Date.now() - last.at < 10 * 60 * 1000) return; // 10 分钟内重复浏览只记一次
    this.q('INSERT INTO file_views(file_id, kind, at) VALUES (?, ?, ?)').run(fileId, kind, Date.now());
  }
  viewStats() { return this.q("SELECT file_id, SUM(kind = 'view') views, SUM(kind = 'open') opens, MAX(at) last FROM file_views GROUP BY file_id").all(); }
  viewDaily(since) { return this.q('SELECT at, file_id FROM file_views WHERE at >= ?').all(since); }
  historyDaily(since) { return this.q('SELECT at, action, file_id FROM task_files WHERE at >= ?').all(since); }

  // ---------- 回收站 ----------
  addRecycle(r) { return Number(this.q('INSERT INTO recycle(file_id, name, orig_path, bin_path, moved, prev_status, size, kind, slide_count, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(r.file_id, r.name, r.orig_path, r.bin_path, r.moved ? 1 : 0, r.prev_status, r.size, r.kind, r.slide_count, r.reason || '', Date.now()).lastInsertRowid); }
  listRecycle() { return this.q('SELECT * FROM recycle ORDER BY id DESC').all(); }
  getRecycle(id) { return this.q('SELECT * FROM recycle WHERE id = ?').get(id) || null; }
  removeRecycle(id) { this.q('DELETE FROM recycle WHERE id = ?').run(id); }
  setFilePath(id, p) { this.q('UPDATE files SET path = ? WHERE id = ?').run(p, id); }
  moveSlides(fromId, toId) { this.q('UPDATE slides SET file_id = ? WHERE file_id = ?').run(toId, fromId); }
  duplicatesOf(id) { return this.q("SELECT * FROM files WHERE dup_of = ? AND status = 'duplicate' ORDER BY id").all(id).map(this.fileRow); }

  // ---------- 文件 ----------
  fileRow = (r) => (r ? { ...r, tags: J(r.tags, []), auto_tags: J(r.auto_tags, null), manual_tags: J(r.manual_tags, []), terms: undefined, meta: J(r.meta, {}), preview: J(r.preview, null), vec: undefined, emb: undefined } : null);
  fileByPath(p) { return this.fileRow(this.q('SELECT * FROM files WHERE path = ?').get(p)); }
  fileByFingerprint(fp) { return this.fileRow(this.q("SELECT * FROM files WHERE fingerprint = ? AND status = 'parsed' ORDER BY id LIMIT 1").get(fp)); }
  getFile(id) { return this.fileRow(this.q('SELECT * FROM files WHERE id = ?').get(id)); }
  upsertFile(f) {
    const ex = this.q('SELECT id FROM files WHERE path = ?').get(f.path);
    if (ex) { this.update('files', ex.id, f); return ex.id; }
    const keys = Object.keys(f);
    const r = this.q(`INSERT INTO files(${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => {
      const v = f[k];
      if (v instanceof Float32Array || v instanceof SparseVec) return toBlob(v);
      if (ArrayBuffer.isView(v)) return v;
      if (v && typeof v === 'object') return JSON.stringify(v);
      return v === undefined ? null : v;
    }));
    return Number(r.lastInsertRowid);
  }
  updateFile(id, f) { this.update('files', id, f); }
  listFiles({ status } = {}) {
    const rows = status ? this.q('SELECT * FROM files WHERE status = ? ORDER BY path').all(status) : this.q('SELECT * FROM files ORDER BY path').all();
    return rows.map(this.fileRow);
  }
  fileTerms() {
    return this.q("SELECT id, terms FROM files WHERE status = 'parsed'").all().map((r) => ({ id: r.id, terms: J(r.terms, {}) }));
  }
  fileVectors() {
    return this.q("SELECT id, vec, emb FROM files WHERE status = 'parsed'").all().map((r) => ({ id: r.id, vec: fromBlob(r.vec), emb: fromBlob(r.emb) }));
  }
  deleteFile(id) {
    const ids = this.q('SELECT id FROM slides WHERE file_id = ?').all(id).map((r) => r.id);
    this.deleteSlidesOf(id, ids);
    this.q('UPDATE files SET dup_of = NULL WHERE dup_of = ?').run(id);
    this.q('DELETE FROM files WHERE id = ?').run(id);
  }
  deleteSlidesOf(fileId, ids) {
    ids = ids || this.q('SELECT id FROM slides WHERE file_id = ?').all(fileId).map((r) => r.id);
    for (const sid of ids) {
      this.q('DELETE FROM slides_fts WHERE rowid = ?').run(sid);
      this.q('DELETE FROM pairs WHERE slide_id = ? OR other_id = ?').run(sid, sid);
      this.q('DELETE FROM slide_links WHERE slide_id = ? OR other_id = ?').run(sid, sid);
    }
    this.q('DELETE FROM slides WHERE file_id = ?').run(fileId);
  }

  // ---------- 页面 ----------
  insertSlide(fileId, s, fts) {
    const r = this.q(`INSERT INTO slides(file_id, idx, title, text, notes, md, theme, bg, hidden, section, has_video, media, layout, thumb, vec, kw)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      fileId, s.index, s.title || '', s.text || '', s.notes || '', s.md || '', s.theme, JSON.stringify(s.bg || {}), s.hidden ? 1 : 0, s.section || '',
      s.media && s.media.some((m) => m.type === 'video') ? 1 : 0, JSON.stringify(s.media || []), s.layout ? JSON.stringify(s.layout) : null, s.thumb || null, toBlob(s.vec), s.kw ? JSON.stringify(s.kw) : null);
    const id = Number(r.lastInsertRowid);
    this.q('INSERT INTO slides_fts(rowid, title, body, notes, meta) VALUES (?, ?, ?, ?, ?)').run(id, fts.title, fts.body, fts.notes, fts.meta);
    return id;
  }
  slideRow = (r, full = false) => {
    if (!r) return null;
    const o = { ...r, bg: J(r.bg, {}), media: J(r.media, []), hidden: !!r.hidden, has_video: !!r.has_video, vec: undefined, emb: undefined, kw: undefined, tags: J(r.tags, []) };
    o.layout = full ? J(r.layout, null) : undefined;
    // 用户编辑过的讲解词 / Markdown 优先生效，原文保留在 *_orig
    o.notes_orig = r.notes; o.md_orig = r.md;
    if (r.notes_user !== null && r.notes_user !== undefined) o.notes = r.notes_user;
    if (r.md_user !== null && r.md_user !== undefined) o.md = r.md_user;
    o.edited = r.notes_user != null || r.md_user != null;
    return o;
  };
  slidesOf(fileId, full = false) {
    return this.q('SELECT * FROM slides WHERE file_id = ? ORDER BY idx').all(fileId).map((r) => this.slideRow(r, full));
  }
  getSlide(id, full = true) { return this.slideRow(this.q('SELECT * FROM slides WHERE id = ?').get(id), full); }
  getSlides(ids, full = false) {
    if (!ids.length) return [];
    const out = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      out.push(...this.db.prepare(`SELECT * FROM slides WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk).map((r) => this.slideRow(r, full)));
    }
    const m = new Map(out.map((s) => [s.id, s]));
    return ids.map((id) => m.get(id)).filter(Boolean);
  }
  slideVectors() {
    return this.q(`SELECT s.id, s.file_id, s.theme, s.title, s.vec, s.emb, f.kind FROM slides s JOIN files f ON f.id = s.file_id WHERE f.status = 'parsed'`).all()
      .map((r) => ({ id: r.id, file_id: r.file_id, theme: r.theme, title: r.title, kind: r.kind || 'ppt', vec: fromBlob(r.vec), emb: fromBlob(r.emb) }));
  }
  setSlideUser(id, f) {
    const sets = [], vals = [];
    for (const k of ['notes_user', 'md_user', 'notes_ai']) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
    if ('notes_user' in f) { sets.push('notes_user_at = ?'); vals.push(f.notes_user == null ? null : Date.now()); }
    if (sets.length) this.q(`UPDATE slides SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }
  updateFts(id, fts) {
    this.q('DELETE FROM slides_fts WHERE rowid = ?').run(id);
    this.q('INSERT INTO slides_fts(rowid, title, body, notes, meta) VALUES (?, ?, ?, ?, ?)').run(id, fts.title, fts.body, fts.notes, fts.meta);
  }
  setSlideEmb(id, emb) { this.q('UPDATE slides SET emb = ? WHERE id = ?').run(toBlob(emb), id); }
  setSlideThumb(id, thumb) { this.q('UPDATE slides SET thumb = ? WHERE id = ?').run(thumb, id); }
  setSlideTheme(id, theme, bg) { this.q('UPDATE slides SET theme = ?, bg = ? WHERE id = ?').run(theme, JSON.stringify(bg), id); }
  ftsSearch(match, limit = 400) {
    try {
      return this.q(`SELECT rowid AS id, bm25(slides_fts, 4.0, 1.0, 0.8, 2.0) AS score FROM slides_fts WHERE slides_fts MATCH ? ORDER BY score LIMIT ?`).all(match, limit);
    } catch { return []; }
  }

  // ---------- 黑白底对应 ----------
  // ---------- 页面标签与页面关联 ----------
  /** 参与关联计算的页面（已解析文件）：向量、词项、标签 */
  relationRow(r) { return ((r) => ({ id: r.id, file_id: r.file_id, title: r.title, text: r.text, notes: r.notes, theme: r.theme, kind: r.kind || 'ppt', vec: fromBlob(r.vec), emb: fromBlob(r.emb), kw: r.kw ? JSON.parse(r.kw) : null, tags: r.tags ? JSON.parse(r.tags) : null }))(r); }
  relationRows() {
    return this.q(`SELECT s.id, s.file_id, s.title, s.text, s.notes, s.theme, s.vec, s.emb, s.kw, s.tags, f.kind FROM slides s JOIN files f ON f.id = s.file_id WHERE f.status = 'parsed'`).all()
      .map((r) => this.relationRow(r));
  }
  // ---------- 大批量分页读取：按 id 每次读 2000 行，页与页之间让出事件循环（上万个文件时一次性读取会卡住界面） ----------
  async paged(sql, params, map, idCol = 'id', size = 2000, onPage = null) {
    const stmt = this.db.prepare(`${sql} AND ${idCol} > ? ORDER BY ${idCol} LIMIT ?`);
    const out = [];
    let last = -1, n = Math.min(size, 200); // 每块按时间自动调整到 40 毫秒以内（v3.40.1），电脑慢、每行很大时也不占住主进程
    for (;;) {
      const t0 = Date.now();
      const rows = stmt.all(...params, last, n);
      for (const r of rows) out.push(map(r));
      if (onPage) onPage(out.length);
      if (rows.length < n) break;
      last = rows[rows.length - 1].id;
      const ms = Date.now() - t0; if (ms > 40) n = Math.max(50, Math.round(n * 30 / ms)); else if (ms < 15) n = Math.min(size, n * 2);
      await new Promise((r) => setImmediate(r));
    }
    return out;
  }
  /** 列表用的文件行（界面上的资料库 / 任务清单）：不带检索词、向量、指纹，meta 只保留页面尺寸等少量字段 */
  liteCols() {
    if (!this._liteCols) this._liteCols = this.db.prepare('PRAGMA table_info(files)').all().map((c) => c.name).filter((n) => !['terms', 'vec', 'emb', 'fingerprint'].includes(n)).map((n) => `"${n}"`).join(', ');
    return this._liteCols;
  }
  liteRow = (r) => {
    if (!r) return null;
    const m = J(r.meta, {});
    return { ...r, tags: J(r.tags, []), auto_tags: undefined, manual_tags: J(r.manual_tags, []), meta: { slideSize: m.slideSize, legacy: m.legacy }, preview: J(r.preview, null) };
  };
  // v3.23：资料库清单不带解析 Markdown 路径与自动标签（界面不用；上万份文档时少传约 1/3）
  async listLibraryAsync() {
    if (!this._libCols) this._libCols = this.liteCols().split(', ').filter((c) => !['"md_path"', '"auto_tags"'].includes(c)).map((c) => (c === '"meta"' ? "json_object('slideSize', json_extract(meta, '$.slideSize'), 'legacy', json_extract(meta, '$.legacy')) AS meta" : c)).join(', ');
    return (await this.paged(`SELECT ${this._libCols} FROM files WHERE status != 'recycled'`, [], this.liteRow)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
  async listAllFilesAsync() { return (await this.paged('SELECT * FROM files WHERE 1 = 1', [], this.fileRow)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)); }
  listFilesAsync(status, onPage) { return this.paged('SELECT * FROM files WHERE status = ?', [status], this.fileRow, 'id', 2000, onPage); }
  fileTermsAsync() { return this.paged("SELECT id, terms FROM files WHERE status = 'parsed'", [], (r) => ({ id: r.id, terms: J(r.terms, {}) })); }
  fileVectorsAsync() { return this.paged("SELECT id, vec, emb FROM files WHERE status = 'parsed'", [], (r) => ({ id: r.id, vec: fromBlob(r.vec), emb: fromBlob(r.emb) })); }
  slideVectorsAsync(onPage) {
    return this.paged("SELECT s.id, s.file_id, s.theme, s.title, s.vec, s.emb, f.kind FROM slides s JOIN files f ON f.id = s.file_id WHERE f.status = 'parsed'", [],
      (r) => ({ id: r.id, file_id: r.file_id, theme: r.theme, title: r.title, kind: r.kind || 'ppt', vec: fromBlob(r.vec), emb: fromBlob(r.emb) }), 's.id', 4000, onPage);
  }
  /** 检索缓存需要读取的行数（用于“准备检索索引”的进度） */
  searchLoadCounts() {
    return { files: this.q("SELECT COUNT(*) n FROM files WHERE status = 'parsed'").get().n, slides: this.q("SELECT COUNT(*) n FROM slides s JOIN files f ON f.id = s.file_id WHERE f.status = 'parsed'").get().n };
  }
  async relationRowsAsync() {
    return this.paged("SELECT s.id, s.file_id, s.title, s.text, s.notes, s.theme, s.vec, s.emb, s.kw, s.tags, f.kind FROM slides s JOIN files f ON f.id = s.file_id WHERE f.status = 'parsed'", [], (r) => this.relationRow(r), 's.id');
  }
  setSlideKwTags(rows) {
    this.tx(() => { for (const r of rows) this.q('UPDATE slides SET kw = COALESCE(?, kw), tags = ? WHERE id = ?').run(r.kw ? JSON.stringify(r.kw) : null, JSON.stringify(r.tags || []), r.id); });
  }
  /** 分批写入（每批 5000 行一个事务，批与批之间让出事件循环），十几万条关联时不会卡住界面 */
  async replaceLinksAsync(links) {
    this.q('DELETE FROM slide_links').run();
    const ins = this.q('INSERT OR REPLACE INTO slide_links(slide_id, other_id, score, kind, reasons) VALUES (?, ?, ?, ?, ?)');
    for (let i = 0; i < links.length; i += 5000) {
      this.tx(() => { for (const l of links.slice(i, i + 5000)) ins.run(l.a, l.b, l.score, l.kind, JSON.stringify(l.reasons || [])); });
      await new Promise((r) => setImmediate(r));
    }
  }
  async setSlideKwTagsAsync(rows) {
    for (let i = 0; i < rows.length; i += 5000) {
      this.setSlideKwTags(rows.slice(i, i + 5000));
      await new Promise((r) => setImmediate(r));
    }
  }
  replaceLinks(links) {
    this.tx(() => {
      this.q('DELETE FROM slide_links').run();
      const ins = this.q('INSERT OR REPLACE INTO slide_links(slide_id, other_id, score, kind, reasons) VALUES (?, ?, ?, ?, ?)');
      for (const l of links) ins.run(l.a, l.b, l.score, l.kind, JSON.stringify(l.reasons || []));
    });
  }
  linksOf(slideId) {
    return this.q('SELECT other_id, score, kind, reasons FROM slide_links WHERE slide_id = ? ORDER BY score DESC').all(slideId).map((r) => ({ ...r, reasons: J(r.reasons, []) }));
  }
  // ---------- 讲解词翻译知识库（按文件路径 + 页码保存，重新解析后仍保留） ----------
  kbGet(p, idx, variant, lang) { return this.q('SELECT * FROM notes_kb WHERE path = ? AND idx = ? AND variant = ? AND lang = ?').get(p, idx, variant, lang) || null; }
  kbList(p, idx) { return this.q('SELECT * FROM notes_kb WHERE path = ? AND idx = ? ORDER BY at DESC').all(p, idx); }
  kbPut(r) { this.q('INSERT OR REPLACE INTO notes_kb(path, idx, variant, lang, text, source, written_back, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(r.path, r.idx, r.variant, r.lang, r.text, r.source || '', r.written_back ? 1 : 0, Date.now()); }
  kbMarkWritten(p, idx, variant, lang) { this.q('UPDATE notes_kb SET written_back = 1 WHERE path = ? AND idx = ? AND variant = ? AND lang = ?').run(p, idx, variant, lang); }
  kbCount() { return this.q('SELECT COUNT(*) n FROM notes_kb').get().n; }
  linkStats() { return this.q('SELECT kind, COUNT(*) n, COUNT(DISTINCT slide_id) pages FROM slide_links GROUP BY kind').all(); }

  replacePairs(pairs) {
    this.tx(() => {
      this.q('DELETE FROM pairs').run();
      for (const p of pairs) {
        this.q('INSERT OR REPLACE INTO pairs(slide_id, other_id, score) VALUES (?, ?, ?)').run(p.a, p.b, p.score);
        this.q('INSERT OR REPLACE INTO pairs(slide_id, other_id, score) VALUES (?, ?, ?)').run(p.b, p.a, p.score);
      }
    });
  }
  counterparts(slideIds) {
    const m = new Map();
    for (let i = 0; i < slideIds.length; i += 500) {
      const chunk = slideIds.slice(i, i + 500);
      const rows = this.db.prepare(`SELECT slide_id, other_id, score FROM pairs WHERE slide_id IN (${chunk.map(() => '?').join(',')}) ORDER BY score DESC`).all(...chunk);
      for (const r of rows) if (!m.has(r.slide_id)) m.set(r.slide_id, { id: r.other_id, score: r.score });
    }
    return m;
  }

  stats() {
    const g = (sql) => this.q(sql).get();
    return {
      files: g("SELECT COUNT(*) n FROM files WHERE status = 'parsed'").n,
      duplicates: g("SELECT COUNT(*) n FROM files WHERE status = 'duplicate'").n,
      failed: g("SELECT COUNT(*) n FROM files WHERE status = 'failed'").n,
      slides: g('SELECT COUNT(*) n FROM slides').n,
      tasks: g('SELECT COUNT(*) n FROM tasks WHERE deleted IS NULL OR deleted = 0').n,
      history: g('SELECT COUNT(*) n FROM task_files').n,
    };
  }

  close() { try { this.db.close(); } catch { /* ignore */ } }
}

module.exports = { Store, toBlob, fromBlob };
