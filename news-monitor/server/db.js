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
addColumn('topics', 'languages', "TEXT DEFAULT '[]'");
addColumn('topics', 'country', "TEXT DEFAULT ''");
addColumn('terms', 'sort', 'INTEGER DEFAULT 0');
addColumn('terms', 'role', "TEXT DEFAULT 'entity'"); // entity = matched in content; vendor = related company (context, sources)
addColumn('terms', 'website', "TEXT DEFAULT ''");
db.exec('UPDATE terms SET sort = id WHERE sort = 0');

export const now = () => new Date().toISOString();
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const parseJson = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
