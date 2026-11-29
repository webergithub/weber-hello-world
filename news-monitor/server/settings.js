import fs from 'node:fs';
import { get, run } from './db.js';
import { SECRET_FILE } from './paths.js';

export const DEFAULTS = {
  theme: 'system',
  welcome: { showOnStart: true },
  ai: { enabled: false, provider: 'deepseek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', timeoutSec: 90 },
  schedule: { enabled: true, time: '08:17', mode: 'check', lastRunDate: '' },
  crawl: {
    delayMs: 1000, maxPages: 40, maxDepth: 2, maxDocs: 30, maxDocMB: 20, timeoutSec: 25,
    respectRobots: true, screenshots: true, notifyPageChange: true, changeMinLines: 3,
    userAgent: 'Mozilla/5.0 (compatible; NewsMonitor/0.1; public pages only)',
  },
  feedback: { smtpConfigured: false },
};

function merge(base, over) {
  if (typeof base !== 'object' || base === null || Array.isArray(base)) return over ?? base;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = merge(base[k], over[k]);
  return out;
}

export function getSettings() {
  const row = get('SELECT value FROM settings WHERE key = ?', 'app');
  const saved = row ? JSON.parse(row.value) : {};
  return merge(DEFAULTS, saved);
}

export function saveSettings(patch) {
  const next = merge(getSettings(), patch);
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'app', JSON.stringify(next));
  return next;
}

// API keys live in a separate file with owner-only permissions and are never returned to the UI.
function readSecrets() { try { return JSON.parse(fs.readFileSync(SECRET_FILE, 'utf8')); } catch { return {}; } }
export function getSecret(name) { return readSecrets()[name] || ''; }
export function setSecret(name, value) {
  const s = readSecrets();
  if (value) s[name] = value; else delete s[name];
  fs.writeFileSync(SECRET_FILE, JSON.stringify(s), { mode: 0o600 });
}

export function publicSettings() {
  const s = getSettings();
  return { ...s, ai: { ...s.ai, hasKey: !!getSecret('aiKey') } };
}
