// An "earlier version" on disk for import tests: <parent>/NewsMonitor-Portable-0.4.2-x64/NewsMonitor with a
// v0.1–v0.3 style data directory (old schema, settings in the database, files under files/).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function makeOldVersion(parent) {
  const oldApp = path.join(parent, 'NewsMonitor-Portable-0.4.2-x64', 'NewsMonitor');
  const oldData = path.join(oldApp, 'data');
  fs.mkdirSync(path.join(oldData, 'files', '1'), { recursive: true });
  fs.writeFileSync(path.join(oldData, 'files', '1', 'a1b2.pdf'), '%PDF-old');
  const db = new DatabaseSync(path.join(oldData, 'monitor.db'));
  db.exec(`CREATE TABLE topics (id INTEGER PRIMARY KEY, name TEXT, input TEXT, description TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, legacy_col TEXT);
    CREATE TABLE terms (id INTEGER PRIMARY KEY, topic_id INTEGER, term TEXT, lang TEXT, kind TEXT, origin TEXT, note TEXT, enabled INTEGER, created_at TEXT, deleted_at TEXT);
    CREATE TABLE sources (id INTEGER PRIMARY KEY, topic_id INTEGER, name TEXT, url TEXT, type TEXT, category TEXT, feed_url TEXT, origin TEXT, reason TEXT, enabled INTEGER, keyword_filter INTEGER, status TEXT, watch_urls TEXT, summary TEXT, baseline_at TEXT, last_checked TEXT, created_at TEXT, deleted_at TEXT);
    CREATE TABLE items (id INTEGER PRIMARY KEY, source_id INTEGER, topic_id INTEGER, url TEXT, kind TEXT, title TEXT, text TEXT, summary TEXT, matched_terms TEXT, file_path TEXT, screenshot_path TEXT, is_baseline INTEGER, change_type TEXT, first_seen TEXT, last_seen TEXT, read INTEGER, run_id INTEGER);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);`);
  const ts = '2026-11-20T08:00:00.000Z';
  db.prepare('INSERT INTO topics VALUES (1, ?, ?, ?, ?, ?, NULL, ?)').run('旧版主题·汉莎', '汉莎', '德国汉莎航空', ts, ts, 'x');
  db.prepare('INSERT INTO topics VALUES (2, ?, ?, ?, ?, ?, ?, NULL)').run('已删除的主题', 'x', '', ts, ts, ts);
  for (const [i, t] of ['Lufthansa', '汉莎航空', 'LH'].entries()) db.prepare('INSERT INTO terms VALUES (?, 1, ?, ?, ?, ?, ?, 1, ?, NULL)').run(i + 1, t, 'en', '全称', 'ai', '', ts);
  db.prepare("INSERT INTO sources VALUES (5, 1, '汉莎官网', 'https://www.lufthansa.com/', 'official', '官方', '', 'ai', '', 1, 0, 'ready', '[]', '小结', ?, ?, ?, NULL)").run(ts, ts, ts);
  db.prepare("INSERT INTO items VALUES (9, 5, 1, 'https://www.lufthansa.com/report.pdf', 'doc', 'Annual report（report.pdf）', 'text', 's', '[\"Lufthansa\"]', 'files/1/a1b2.pdf', '', 1, '', ?, ?, 1, 3)").run(ts, ts);
  db.prepare("INSERT INTO settings VALUES ('app', ?)").run(JSON.stringify({ schedule: { enabled: true, time: '09:05' }, crawl: { delayMs: 0, maxPages: 41, timeoutSec: 10 }, theme: 'dark', unknownFutureKey: 1,
    ai: { allowNetwork: false, llm: { provider: 'deepseek', protocol: 'openai', baseURL: 'https://api.deepseek.com', model: 'deepseek-chat', apiKeyEnc: 'safe:c2VhbGVkLWVsc2V3aGVyZQ==', timeoutSec: 120 }, features: { summarize: false } } }));
  db.close();
  return { oldApp, oldData };
}
