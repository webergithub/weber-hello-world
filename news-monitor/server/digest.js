// 每日要闻: per day (and per topic, or all topics = topic 0) a card with a headline, a summary of at most N
// characters and at most M top items with a one-line point each. One model call per day; without a model an
// offline extract is made (and labelled as such). Regenerated automatically after each check for that day.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, now, parseJson } from './db.js';
import { tryTask, models } from './ai.js';
import { getSettings } from './settings.js';
import { log } from './log.js';
import { emit } from './events.js';
import { wsDir, SUB } from './workspace.js';
import { extractiveSummary } from './crawler.js';

export const TASK = 'dailyDigest';
const pad = (n) => String(n).padStart(2, '0');
/** local calendar day of an ISO time */
export const dayOf = (iso) => { const d = new Date(iso || Date.now()); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const range = (day) => { const a = new Date(`${day}T00:00:00`); const b = new Date(a); b.setDate(b.getDate() + 1); return [a.toISOString(), b.toISOString()]; };
const cfg = () => ({ maxItems: 20, maxChars: 300, onlyRelevant: true, auto: true, ...(getSettings().digest || {}) });
const scopeName = (topicId) => (topicId ? get('SELECT name FROM topics WHERE id = ?', topicId)?.name || '' : '全部主题');

function dayItems(topicId, day) {
  const [a, b] = range(day);
  return all(`SELECT i.id, i.title, i.url, i.kind, i.summary, i.published_at, i.first_seen, i.ai_relevant, i.ai_score, i.ai_category, i.ai_reason, s.name source, i.topic_id
    FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id
    WHERE i.is_baseline = 0 AND s.deleted_at IS NULL AND t.deleted_at IS NULL AND i.first_seen >= ? AND i.first_seen < ? ${topicId ? 'AND i.topic_id = ?' : ''}
    ORDER BY (i.ai_relevant = 1) DESC, COALESCE(i.ai_score, -1) DESC, i.first_seen DESC`, a, b, ...(topicId ? [topicId] : []));
}

/** Make (or remake) the digest of one day. Returns the stored digest, or null when that day has no new items. */
export async function generate(topicId, day, { signal } = {}) {
  topicId = Number(topicId) || 0;
  const c = cfg();
  const every = dayItems(topicId, day);
  if (!every.length) { run('DELETE FROM digests WHERE topic_id = ? AND day = ? AND imported = 0', topicId, day); return null; }
  // strongly related first; with "只看强相关" the items AI judged as not strongly related are left out
  const pool = (c.onlyRelevant && every.some((i) => i.ai_relevant === 1) ? every.filter((i) => i.ai_relevant !== 0) : every).slice(0, 80);
  const ai = await tryTask(TASK, { lang: getSettings().lang || 'zh', day, topic: scopeName(topicId), maxItems: c.maxItems, maxChars: c.maxChars, items: pool.map((i) => ({ id: i.id, title: i.title, source: i.source, category: i.ai_category, score: i.ai_score, summary: i.summary })) }, { signal, ctx: { topicId: topicId || null } });
  let headline = ''; let summary = ''; let picks = [];
  const byId = new Map(pool.map((i) => [i.id, i]));
  if (ai) {
    headline = ai.result.headline;
    summary = [...ai.result.summary].slice(0, c.maxChars).join('');
    picks = ai.result.items.filter((x) => byId.has(x.id)).slice(0, c.maxItems);
    for (const i of pool) { if (picks.length >= Math.min(c.maxItems, pool.length)) break; if (!picks.some((p) => p.id === i.id) && picks.length < Math.min(3, pool.length)) picks.push({ id: i.id, brief: '' }); }
  } else {
    picks = pool.slice(0, c.maxItems).map((i) => ({ id: i.id, brief: (i.ai_reason || extractiveSummary(i.title, i.summary || '', 80)).slice(0, 80) }));
    headline = pool[0]?.title?.slice(0, 40) || '';
    summary = [...`${day} 共发现 ${every.length} 条新动态${pool.length < every.length ? `（其中 ${pool.length} 条与机场 / 航司相关或未识别）` : ''}。重点：${pool.slice(0, 4).map((i) => i.title).join('；')}。`].slice(0, c.maxChars).join('');
  }
  const items = picks.map((p) => { const i = byId.get(p.id); return { itemId: i.id, title: i.title, url: i.url.replace(/#changed-\d+$/, ''), source: i.source, brief: p.brief || i.ai_reason || '', category: i.ai_category || '', score: i.ai_score, published: i.published_at || i.first_seen }; });
  const engine = ai ? (ai.engine || models.status(TASK).engine || 'AI') : 'extract';
  const ts = now();
  run(`INSERT INTO digests(topic_id, day, headline, summary, items, total, engine, imported, source_file, created_at, updated_at) VALUES(?,?,?,?,?,?,?,0,'',?,?)
    ON CONFLICT(topic_id, day) DO UPDATE SET headline = excluded.headline, summary = excluded.summary, items = excluded.items, total = excluded.total, engine = excluded.engine, imported = 0, source_file = '', updated_at = excluded.updated_at`,
  topicId, day, headline, summary, JSON.stringify(items), every.length, engine, ts, ts);
  writeReport(topicId, day);
  emit('digest.changed', { topicId, day });
  log('info', 'digest', `每日要闻 ${day}（${scopeName(topicId)}）：${items.length} 条，${engine === 'extract' ? '离线摘录' : engine}`, { topicId: topicId || null });
  return read(topicId, day);
}

/** The stored digest, with each item linked to the collected item when it still exists. */
export function read(topicId, day) {
  const d = get('SELECT * FROM digests WHERE topic_id = ? AND day = ?', Number(topicId) || 0, day);
  if (!d) return null;
  const items = parseJson(d.items, []).map((x) => {
    let it = x.itemId ? get('SELECT id, topic_id, read, title FROM items WHERE id = ?', x.itemId) : null;
    if (!it && x.url) it = get(`SELECT id, topic_id, read, title FROM items WHERE url = ? ${d.topic_id ? 'AND topic_id = ?' : ''} ORDER BY id DESC LIMIT 1`, x.url, ...(d.topic_id ? [d.topic_id] : []));
    return { ...x, itemId: it?.id || null, topicId: it?.topic_id || null, read: it ? it.read : 1 };
  });
  return { ...d, items, scope: scopeName(d.topic_id) };
}

/** Days with new items or a digest (newest first), for the day list. */
export function days(topicId, limit = 120) {
  topicId = Number(topicId) || 0;
  const rows = all(`SELECT i.first_seen, i.ai_relevant, i.read FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id
    WHERE i.is_baseline = 0 AND s.deleted_at IS NULL AND t.deleted_at IS NULL ${topicId ? 'AND i.topic_id = ?' : ''}`, ...(topicId ? [topicId] : []));
  const m = new Map();
  for (const r of rows) { const k = dayOf(r.first_seen); const e = m.get(k) || { day: k, updates: 0, relevant: 0, unread: 0 }; e.updates++; if (r.ai_relevant === 1) e.relevant++; if (!r.read) e.unread++; m.set(k, e); }
  for (const d of all('SELECT day, items, engine, imported, updated_at FROM digests WHERE topic_id = ?', topicId)) {
    const e = m.get(d.day) || { day: d.day, updates: 0, relevant: 0, unread: 0 };
    e.digest = { items: parseJson(d.items, []).length, engine: d.engine, imported: !!d.imported, updated_at: d.updated_at };
    m.set(d.day, e);
  }
  return [...m.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, limit);
}

/** After a check: refresh today's digest of each topic it touched, and the all-topics digest. */
export async function afterCheck(topicIds, { signal } = {}) {
  if (!cfg().auto) return;
  const day = dayOf();
  for (const tid of [...new Set(topicIds), 0]) { if (signal?.aborted) return; try { await generate(tid, day, { signal }); } catch (e) { log('warn', 'digest', `生成每日要闻失败：${e.message}`, { topicId: tid || null }); } }
  await weeklyIfDue({ signal });
}

/** 报告/每日要闻-<day>.md in the task folder (topic digests only). */
function writeReport(topicId, day) {
  if (!topicId) return;
  try {
    const t = get('SELECT * FROM topics WHERE id = ?', topicId); const dir = wsDir(t); if (!dir) return;
    const d = read(topicId, day); if (!d) return;
    fs.mkdirSync(path.join(dir, SUB.reports), { recursive: true });
    fs.writeFileSync(path.join(dir, SUB.reports, `每日要闻-${day}.md`), toMarkdown([d]));
  } catch (e) { log('warn', 'digest', `写入每日要闻报告失败：${e.message}`, { topicId }); }
}

// ---------------------------------------------------------------- shared shape for export / import
/** Plain, portable form of a digest (what every export format carries). */
export const portable = (d) => ({ day: d.day, scope: d.scope || scopeName(d.topic_id), headline: d.headline || '', summary: d.summary || '', total: d.total || 0, engine: d.engine || '',
  items: (d.items || []).map((x, n) => ({ n: n + 1, title: x.title || '', url: x.url || '', source: x.source || '', brief: x.brief || '', category: x.category || '', score: x.score ?? null, published: x.published || '' })) });

export function toMarkdown(list) {
  return list.map((d0) => {
    const d = portable(d0);
    return [`# 每日要闻 · ${d.day} · ${d.scope}`, '', d.headline ? `**${d.headline}**` : '', '', d.summary, '', `## 要闻（${d.items.length} 条）`, '',
      ...d.items.map((x) => `${x.n}. [${x.title.replace(/[[\]]/g, '')}](${x.url}) — ${[x.source, x.category, x.score != null ? `评分 ${x.score}` : ''].filter(Boolean).join('｜')}${x.brief ? `\n   ${x.brief}` : ''}`),
      '', `<!-- nm-digest ${JSON.stringify(d).replace(/--/g, '\\u002d\\u002d')} -->`, ''].join('\n');
  }).join('\n---\n\n');
}

// ---------------------------------------------------------------- 要闻汇编 (weekly / custom compilations)
const daysBetween = (from, to) => { const out = []; const d = new Date(`${from}T00:00:00`); const e = new Date(`${to}T00:00:00`); while (d <= e && out.length < 62) { out.push(dayOf(d.toISOString())); d.setDate(d.getDate() + 1); } return out; };
/** what can go into a compilation: per topic and day, the digest (or that one can be made) */
export function compileOptions(topicIds, from, to) {
  const days = daysBetween(from, to);
  return (topicIds.length ? topicIds : all('SELECT id FROM topics WHERE deleted_at IS NULL ORDER BY id').map((t) => t.id)).map((tid) => ({
    topicId: tid, name: scopeName(tid),
    days: days.map((day) => { const d = get('SELECT items, headline FROM digests WHERE topic_id = ? AND day = ?', tid, day); return { day, digest: d ? { items: parseJson(d.items, []).length, headline: d.headline } : null, updates: dayItems(tid, day).length }; }).filter((x) => x.digest || x.updates),
  }));
}
/** picks: [{topicId, day}] — missing daily digests are made first */
export async function compile({ picks, title, kind = 'custom', from, to, signal, traceId }) {
  const c = cfg(); const lang = getSettings().lang || 'zh';
  const digests = [];
  for (const p of picks) {
    let d = read(p.topicId, p.day);
    if (!d) d = await generate(p.topicId, p.day, { signal });
    if (d && d.items.length) digests.push({ ...d, key: `${d.day}~${digests.length + 1}` });
  }
  if (!digests.length) throw Object.assign(new Error('所选日期没有要闻（也没有新动态）'), { status: 400 });
  const days = [...new Set(digests.map((d) => d.day))].sort();
  from = from || days[0]; to = to || days.at(-1);
  const topics = [...new Set(digests.map((d) => d.scope))];
  const range = from === to ? from : `${from} ~ ${to}`;
  const r = await tryTask('weeklyDigest', { lang, range, topics, maxItems: c.weeklyMaxItems || 20, maxChars: c.weeklyMaxChars || 500, digests }, { signal });
  const byRef = new Map(digests.flatMap((d) => d.items.map((x, n) => [`${d.key}#${n + 1}`, { ...x, day: d.day, scope: d.scope }])));
  let headline; let summary; let items;
  if (r) {
    headline = r.result.headline; summary = [...r.result.summary].slice(0, c.weeklyMaxChars || 500).join('');
    items = r.result.items.map((x) => (byRef.has(x.ref) ? { ...byRef.get(x.ref), brief: x.brief || byRef.get(x.ref).brief } : null)).filter(Boolean);
  } else {
    headline = `${range} 要闻汇编`; summary = [...digests.map((d) => `${d.day}（${d.scope}）：${d.headline || d.summary.slice(0, 60)}`).join('；')].slice(0, c.weeklyMaxChars || 500).join('');
    items = digests.flatMap((d) => d.items.slice(0, 3).map((x) => ({ ...x, day: d.day, scope: d.scope })));
  }
  items = [...new Map(items.map((x) => [x.url || x.title, x])).values()].slice(0, c.weeklyMaxItems || 20);
  const id = Number(run('INSERT INTO compilations(title, kind, range_from, range_to, topics, days, headline, summary, items, engine, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    title || `${kind === 'week' ? '每周要闻' : '要闻汇编'} ${range}`, kind, from, to, JSON.stringify(topics), JSON.stringify(picks), headline, summary, JSON.stringify(items), r ? (r.engine || 'AI') : 'extract', now()).lastInsertRowid);
  log('info', 'digest', `要闻汇编：${range}，${topics.length} 个主题，${digests.length} 份每日要闻 → ${items.length} 条`);
  emit('digest.changed', {});
  return readCompilation(id);
}
export const listCompilations = () => all('SELECT id, title, kind, range_from, range_to, topics, headline, engine, created_at, items FROM compilations ORDER BY id DESC LIMIT 200').map((c) => ({ ...c, topics: parseJson(c.topics, []), items: parseJson(c.items, []).length }));
export function readCompilation(id) {
  const c = get('SELECT * FROM compilations WHERE id = ?', id); if (!c) return null;
  const items = parseJson(c.items, []).map((x) => { const it = x.itemId ? get('SELECT id, topic_id, read FROM items WHERE id = ?', x.itemId) : (x.url ? get('SELECT id, topic_id, read FROM items WHERE url = ? ORDER BY id DESC LIMIT 1', x.url) : null); return { ...x, itemId: it?.id || null, topicId: it?.topic_id || null, read: it ? it.read : 1 }; });
  return { ...c, topics: parseJson(c.topics, []), days: parseJson(c.days, []), items };
}
/** as a digest-shaped object for the shared exporters */
export const compilationAsDigest = (c) => ({ day: c.range_from === c.range_to ? c.range_from : `${c.range_from} ~ ${c.range_to}`, scope: c.topics.join('、'), headline: c.headline || c.title, summary: c.summary, total: c.items.length, engine: c.engine, items: c.items.map((x) => ({ ...x, source: `${x.source}${x.day ? ` · ${x.day}` : ''}` })) });
/** last Monday–Sunday */
export function lastWeek() { const d = new Date(); const dow = (d.getDay() + 6) % 7; const mon = new Date(d); mon.setDate(d.getDate() - dow - 7); const sun = new Date(mon); sun.setDate(mon.getDate() + 6); return [dayOf(mon.toISOString()), dayOf(sun.toISOString())]; }
export async function weeklyIfDue({ signal } = {}) {
  if (!cfg().weeklyAuto) return null;
  const [from, to] = lastWeek();
  if (get("SELECT 1 FROM compilations WHERE kind = 'week' AND range_from = ? AND range_to = ?", from, to)) return null;
  const picks = compileOptions([], from, to).flatMap((t) => t.days.map((d) => ({ topicId: t.topicId, day: d.day })));
  if (!picks.length) return null;
  try { return await compile({ picks, kind: 'week', from, to, signal }); } catch (e) { log('warn', 'digest', `自动生成每周要闻失败：${e.message}`); return null; }
}
