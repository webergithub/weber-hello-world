// SQLite data layer (node:sqlite, no native build needed).
import { DatabaseSync } from 'node:sqlite';
import { DB_FILE } from './paths.js';

process.removeAllListeners('warning'); // silence the ExperimentalWarning for node:sqlite
export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  input TEXT NOT NULL,
  description TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL REFERENCES topics(id),
  term TEXT NOT NULL,
  lang TEXT DEFAULT '',
  kind TEXT DEFAULT 'alias',
  origin TEXT DEFAULT 'manual',
  note TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL REFERENCES topics(id),
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  type TEXT DEFAULT 'website',
  category TEXT DEFAULT '',
  feed_url TEXT DEFAULT '',
  origin TEXT DEFAULT 'manual',
  reason TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  keyword_filter INTEGER DEFAULT 0,
  max_pages INTEGER,
  max_depth INTEGER,
  status TEXT DEFAULT 'new',
  status_note TEXT DEFAULT '',
  watch_urls TEXT DEFAULT '[]',
  summary TEXT DEFAULT '',
  baseline_at TEXT,
  last_checked TEXT,
  last_error TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES sources(id),
  topic_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  kind TEXT DEFAULT 'page',
  title TEXT DEFAULT '',
  published_at TEXT,
  text TEXT DEFAULT '',
  text_hash TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  summary_engine TEXT DEFAULT '',
  matched_terms TEXT DEFAULT '[]',
  content_type TEXT DEFAULT '',
  size INTEGER DEFAULT 0,
  file_path TEXT DEFAULT '',
  screenshot_path TEXT DEFAULT '',
  is_baseline INTEGER DEFAULT 1,
  change_type TEXT DEFAULT '',
  diff_excerpt TEXT DEFAULT '',
  run_id INTEGER,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  read INTEGER DEFAULT 0,
  UNIQUE(source_id, url)
);
CREATE INDEX IF NOT EXISTS idx_items_topic ON items(topic_id, is_baseline);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  trigger TEXT DEFAULT 'manual',
  topic_id INTEGER,
  source_ids TEXT DEFAULT '[]',
  status TEXT NOT NULL,
  progress TEXT DEFAULT '{}',
  stats TEXT DEFAULT '{}',
  error TEXT DEFAULT '',
  queued_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  category TEXT NOT NULL,
  level TEXT DEFAULT 'info',
  message TEXT NOT NULL,
  target TEXT DEFAULT '{}',
  topic_id INTEGER,
  read INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, text TEXT NOT NULL, status TEXT DEFAULT 'queued'
);
`);

// additive migrations (v0.4): workspace + languages on topics, ordering / role / website on terms
function addColumn(table, col, decl) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
}
addColumn('topics', 'workspace', "TEXT DEFAULT ''");
addColumn('sources', 'media_key', "TEXT DEFAULT ''"); // 重点媒体检索: media-catalog group key + query index (search rebuilt from current terms)
addColumn('topics', 'languages', "TEXT DEFAULT '[]'");
addColumn('topics', 'country', "TEXT DEFAULT ''");
addColumn('topics', 'ws_linked', 'INTEGER DEFAULT 0');
addColumn('topics', 'uid', "TEXT DEFAULT ''");                 // stable identity of a task across machines and copies // 1 = task folder linked in place (imported without copying)
addColumn('terms', 'sort', 'INTEGER DEFAULT 0');
addColumn('terms', 'role', "TEXT DEFAULT 'entity'"); // entity = matched in content; vendor = related company (context, sources)
addColumn('terms', 'website', "TEXT DEFAULT ''");
db.exec('UPDATE terms SET sort = id WHERE sort = 0');
// AI 识别新动态: per-item judgement (NULL ai_relevant = not judged yet)
addColumn('items', 'ai_aviation', "TEXT DEFAULT ''");   // strong | weak | none — about airports / airlines
addColumn('items', 'ai_ict', "TEXT DEFAULT ''");        // strong | weak | none — about airport / airline ICT
addColumn('items', 'ai_ai', "TEXT DEFAULT ''");         // strong | weak | none — about AI
addColumn('items', 'ai_relevant', 'INTEGER');            // 1 = strongly related (shown by default), 0 = not, NULL = not judged
addColumn('items', 'ai_score', 'INTEGER');
addColumn('items', 'ai_category', "TEXT DEFAULT ''");
addColumn('items', 'ai_reason', "TEXT DEFAULT ''");
addColumn('items', 'ai_engine', "TEXT DEFAULT ''");
addColumn('items', 'ai_checked_at', 'TEXT');
// 每日要闻: one digest per day and scope (topic_id 0 = all topics)
db.exec(`
CREATE TABLE IF NOT EXISTS digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL,
  headline TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  items TEXT DEFAULT '[]',          -- [{itemId?, title, url, source, brief, category, score, published}]
  total INTEGER DEFAULT 0,          -- new items that day
  engine TEXT DEFAULT '',
  imported INTEGER DEFAULT 0,
  source_file TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(topic_id, day)
);
`);
// 业务与技术全景图 (one per topic) and 要闻汇编 (weekly / custom compilations of daily digests)
db.exec(`
CREATE TABLE IF NOT EXISTS panoramas (topic_id INTEGER PRIMARY KEY, data TEXT NOT NULL, lang TEXT DEFAULT 'zh', engine TEXT DEFAULT '', item_count INTEGER DEFAULT 0, last_item_id INTEGER DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS compilations (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT DEFAULT '', kind TEXT DEFAULT 'custom', range_from TEXT, range_to TEXT, topics TEXT DEFAULT '[]', days TEXT DEFAULT '[]', headline TEXT DEFAULT '', summary TEXT DEFAULT '', items TEXT DEFAULT '[]', engine TEXT DEFAULT '', created_at TEXT NOT NULL);
`);
addColumn('panoramas', 'translations', "TEXT DEFAULT '{}'");
addColumn('panoramas', 'auto_day', "TEXT DEFAULT ''"); // last day the daily automatic update ran for this task // { lang: PanoramaData } — content-language versions of the panorama
// folders (收藏夹): user-made categories items can be filed into while reading; shared by all topics
db.exec(`
CREATE TABLE IF NOT EXISTS folders (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, icon TEXT DEFAULT '📁', sort INTEGER DEFAULT 0, created_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS item_folders (folder_id INTEGER NOT NULL, item_id INTEGER NOT NULL, added_at TEXT NOT NULL, PRIMARY KEY (folder_id, item_id));
CREATE INDEX IF NOT EXISTS item_folders_item ON item_folders(item_id);
`);
if (!db.prepare('SELECT 1 FROM folders LIMIT 1').get()) db.prepare("INSERT INTO folders(name, icon, sort, created_at) VALUES('收藏', '⭐', 1, ?)").run(new Date().toISOString());
// website structure map (网站结构图): one row per known URL of a source, one row per scan, one row per detected change
addColumn('sources', 'site_map', 'INTEGER DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS site_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES sources(id),
  url TEXT NOT NULL,
  title TEXT DEFAULT '',
  kind TEXT DEFAULT 'page',        -- page | doc
  depth INTEGER DEFAULT 0,
  status TEXT DEFAULT 'ok',        -- ok | gone
  sig TEXT DEFAULT '',             -- hashes of the page's text lines (fetched pages only)
  lastmod TEXT DEFAULT '',         -- from the sitemap
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  last_changed TEXT,
  UNIQUE(source_id, url)
);
CREATE TABLE IF NOT EXISTS site_scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL REFERENCES sources(id),
  run_id INTEGER,
  kind TEXT DEFAULT 'check',       -- baseline | check
  at TEXT NOT NULL,
  pages INTEGER DEFAULT 0, added INTEGER DEFAULT 0, changed INTEGER DEFAULT 0, removed INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS site_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id INTEGER NOT NULL REFERENCES site_scans(id),
  source_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  change TEXT NOT NULL,            -- new | changed | removed
  title TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS site_changes_src ON site_changes(source_id, scan_id);
`);

export const now = () => new Date().toISOString();
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const parseJson = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
