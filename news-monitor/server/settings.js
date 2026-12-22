// App settings live in the global settings file next to the application (server/global-settings.cjs),
// not in the data folder: switching data folders keeps them.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { get } from './db.js';
import { SECRET_FILE } from './paths.js';

const gs = createRequire(import.meta.url)('./global-settings.cjs');
export const settingsFile = () => gs.location();

// one-time import: v0.1–v0.3 kept settings inside the data folder's database
if (!gs.has('app')) {
  let fromDb = {};
  try { const row = get('SELECT value FROM settings WHERE key = ?', 'app'); fromDb = row ? JSON.parse(row.value) : {}; } catch { /* no table */ }
  gs.setSection('app', fromDb);
}

export const DEFAULTS = {
  theme: 'system',
  lang: 'zh', // 应用语言：zh / en / tr / de / fr / es（界面与 AI 生成内容）
  welcome: { showOnStart: true },
  digest: { maxItems: 20, maxChars: 300, onlyRelevant: true, auto: true, weeklyAuto: false, weeklyMaxItems: 20, weeklyMaxChars: 500 }, // 每日要闻 / 要闻汇编
  schedule: { enabled: true, time: '08:17', mode: 'check', lastRunDate: '', newsEveryHours: 4, lastNewsRun: '' }, // newsEveryHours: news searches / feeds also every N hours (0 = daily only)
  panorama: { auto: true }, // 全景图：每天随检查自动增量更新（每个任务每天一次）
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
  return merge(DEFAULTS, gs.section('app'));
}

export function saveSettings(patch) {
  const next = merge(getSettings(), patch);
  gs.setSection('app', next);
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

/** Replace one top-level section entirely (no merge) — used for ai = { allowNetwork, llm, features }. */
export function setSection(key, value) {
  gs.patchSection('app', { [key]: value });
}

/** Settings for the UI: the model section is served by /api/model only, never with key material. */
export function publicSettings() {
  const { ai, ...rest } = getSettings();
  return rest;
}
