// Daily scheduled check at a user-chosen local time.
import { all } from './db.js';
import { getSettings, saveSettings } from './settings.js';
import { enqueue } from './jobs.js';
import { log, logError } from './log.js';

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function nextRunAt(s = getSettings().schedule) {
  if (!s.enabled) return null;
  const [h, m] = s.time.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  if (d <= new Date() || s.lastRunDate === localDate()) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

export function scheduledSources() {
  return all("SELECT s.id, s.topic_id FROM sources s JOIN topics t ON t.id = s.topic_id WHERE s.enabled = 1 AND s.deleted_at IS NULL AND t.deleted_at IS NULL AND s.status = 'ready' ORDER BY s.topic_id, s.id");
}

export function tick({ force = false } = {}) {
  const s = getSettings().schedule;
  if (!s.enabled && !force) return null;
  const today = localDate(); const d = new Date();
  if (!force && (s.lastRunDate === today || `${pad(d.getHours())}:${pad(d.getMinutes())}` < s.time)) return null;
  saveSettings({ schedule: { lastRunDate: today } });
  const rows = scheduledSources();
  if (!rows.length) { log('info', 'schedule', '定时检查：没有已建立基线的监测源'); return null; }
  // one run per topic, so each topic's history stays scoped
  const byTopic = new Map();
  for (const r of rows) byTopic.set(r.topic_id, [...(byTopic.get(r.topic_id) || []), r.id]);
  log('info', 'schedule', `定时检查开始：${byTopic.size} 个主题，${rows.length} 个监测源`);
  return [...byTopic].map(([topicId, ids]) => enqueue({ type: 'check', sourceIds: ids, topicId, trigger: 'schedule' }));
}

// News searches and feeds are cheap (no page downloads): besides the daily check they are read every N hours, so the
// latest reports arrive the same day. Only while the app runs; skipped while the daily check is due or running.
const NEWS_TYPES = "('news_search', 'rss')";
export function newsSources() {
  return all(`SELECT s.id, s.topic_id FROM sources s JOIN topics t ON t.id = s.topic_id WHERE s.enabled = 1 AND s.deleted_at IS NULL AND t.deleted_at IS NULL AND s.status = 'ready' AND (s.type IN ${NEWS_TYPES} OR s.feed_url != '') ORDER BY s.topic_id, s.id`);
}
export function nextNewsAt(s = getSettings().schedule) {
  const h = Number(s.newsEveryHours) || 0; if (!s.enabled || h <= 0) return null;
  const last = s.lastNewsRun ? +new Date(s.lastNewsRun) : 0;
  return new Date(Math.max(Date.now(), last + h * 3600000)).toISOString();
}
export function newsTick({ force = false } = {}) {
  const s = getSettings().schedule; const h = Number(s.newsEveryHours) || 0;
  if (!force && (!s.enabled || h <= 0)) return null;
  if (!force && s.lastNewsRun && Date.now() - +new Date(s.lastNewsRun) < h * 3600000) return null;
  saveSettings({ schedule: { lastNewsRun: new Date().toISOString() } });
  if (!s.lastNewsRun && !force) return null;   // first start: begin counting from now
  const rows = newsSources(); if (!rows.length) return null;
  const byTopic = new Map();
  for (const r of rows) byTopic.set(r.topic_id, [...(byTopic.get(r.topic_id) || []), r.id]);
  log('info', 'schedule', `新闻检索（每 ${h} 小时）：${byTopic.size} 个主题，${rows.length} 个新闻检索 / 订阅源`);
  return [...byTopic].map(([topicId, ids]) => enqueue({ type: 'check', sourceIds: ids, topicId, trigger: 'news' }));
}

export function startScheduler() {
  const t = setInterval(() => { try { if (!tick()) newsTick(); } catch (e) { logError('schedule', e, '定时检查'); } }, 30000);
  t.unref?.();
  return t;
}
