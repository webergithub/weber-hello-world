// Job queue: runs queue and execute one by one. Pause / cancel take effect immediately
// (the in-flight request is aborted); resume continues with the sources not yet finished.
import { classifyRun } from './classify.js';
import { afterCheck as digestAfterCheck } from './digest.js';
import { afterCheck as panoramaAfterCheck } from './panorama.js';
import { all, get, run, now, parseJson } from './db.js';
import { emit } from './events.js';
import { log } from './log.js';
import { notify } from './notify.js';
import { baselineSource, checkSource } from './monitor.js';
import { touchWorkspace, writeUpdateReport } from './workspace.js';

const feeds = new Map(); // runId -> last 400 feed events
let current = null; // { id, controller, mode: 'pause'|'cancel'|null }
let pumping = false;

const runRow = (id) => {
  const r = get('SELECT * FROM runs WHERE id = ?', id);
  return r && { ...r, source_ids: parseJson(r.source_ids, []), progress: parseJson(r.progress, {}), stats: parseJson(r.stats, {}) };
};
export const getRun = runRow;
export const runFeed = (id) => feeds.get(Number(id)) || [];

export function listRuns({ topicId, limit = 300 } = {}) {
  const rows = topicId
    ? all('SELECT * FROM runs WHERE topic_id = ? ORDER BY id DESC LIMIT ?', topicId, limit)
    : all('SELECT * FROM runs ORDER BY id DESC LIMIT ?', limit);
  return rows.map((r) => ({ ...r, source_ids: parseJson(r.source_ids, []), progress: parseJson(r.progress, {}), stats: parseJson(r.stats, {}) }));
}

function push(id) { emit('run.progress', runRow(id)); }

export function enqueue({ type, sourceIds, topicId = null, trigger = 'manual' }) {
  if (!sourceIds.length) throw new Error('没有可执行的监测源');
  const r = run('INSERT INTO runs(type, trigger, topic_id, source_ids, status, progress, queued_at) VALUES(?,?,?,?,?,?,?)',
    type, trigger, topicId, JSON.stringify(sourceIds), 'queued', JSON.stringify({ total: sourceIds.length, done: 0, doneIds: [] }), now());
  const id = Number(r.lastInsertRowid);
  log('info', 'jobs', `加入队列：${type === 'baseline' ? '建立基线' : '检查更新'} ×${sourceIds.length}（#${id}）`, { topicId });
  push(id); pump();
  return runRow(id);
}

export function pauseRun(id) {
  const r = runRow(id); if (!r) return null;
  if (current?.id === r.id) { current.mode = 'pause'; run("UPDATE runs SET status = 'pausing' WHERE id = ?", id); current.controller.abort(); }
  else if (r.status === 'queued') run("UPDATE runs SET status = 'paused' WHERE id = ?", id);
  push(id); return runRow(id);
}
export function cancelRun(id) {
  const r = runRow(id); if (!r) return null;
  if (current?.id === r.id) { current.mode = 'cancel'; run("UPDATE runs SET status = 'cancelling' WHERE id = ?", id); current.controller.abort(); }
  else if (['queued', 'paused'].includes(r.status)) run("UPDATE runs SET status = 'cancelled', finished_at = ? WHERE id = ?", now(), id);
  push(id); return runRow(id);
}
export function resumeRun(id) {
  const r = runRow(id); if (!r || !['paused', 'failed'].includes(r.status)) return r;
  run("UPDATE runs SET status = 'queued', error = '' WHERE id = ?", id);
  push(id); pump(); return runRow(id);
}

/** After a crash or restart, anything that was running is resumable. */
export function recoverRuns() {
  run("UPDATE runs SET status = 'paused', error = '应用重启中断，可继续' WHERE status IN ('running','pausing')");
  run("UPDATE runs SET status = 'cancelled' WHERE status = 'cancelling'");
  run("UPDATE sources SET status = 'new' WHERE status = 'baselining' AND baseline_at IS NULL");
  run("UPDATE sources SET status = 'ready' WHERE status = 'baselining' AND baseline_at IS NOT NULL");
  setTimeout(pump, 500);
}

async function pump() {
  if (pumping) return; pumping = true;
  try {
    for (;;) {
      const next = get("SELECT id FROM runs WHERE status = 'queued' ORDER BY id LIMIT 1");
      if (!next) break;
      await execute(next.id);
    }
  } finally { pumping = false; }
}

async function execute(id) {
  const r = runRow(id);
  const controller = new AbortController();
  current = { id, controller, mode: null };
  const progress = { ...r.progress, total: r.source_ids.length };
  const stats = { ...r.stats };
  const feed = feeds.get(id) || []; feeds.set(id, feed);
  if (feeds.size > 30) feeds.delete(feeds.keys().next().value);
  run("UPDATE runs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?", now(), id);
  push(id);
  let lastWrite = 0;
  const save = (force) => {
    if (!force && Date.now() - lastWrite < 400) return; lastWrite = Date.now();
    run('UPDATE runs SET progress = ?, stats = ? WHERE id = ?', JSON.stringify(progress), JSON.stringify(stats), id); push(id);
  };

  for (const sid of r.source_ids) {
    if ((progress.doneIds || []).includes(sid)) continue;
    const src = get('SELECT * FROM sources WHERE id = ? AND deleted_at IS NULL', sid);
    if (!src || !src.enabled) { progress.doneIds = [...(progress.doneIds || []), sid]; progress.done = progress.doneIds.length; continue; }
    progress.sourceId = sid; progress.sourceName = src.name;
    const ctx = {
      runId: id, signal: controller.signal,
      progress: (p) => { Object.assign(progress, p); save(); },
      feed: (level, message, url, err) => {
        const e = { seq: (feed.at(-1)?.seq || 0) + 1, time: now(), level, message, url, source: src.name, sourceId: sid };
        feed.push(e); if (feed.length > 400) feed.shift(); emit('run.feed', { runId: id, ...e });
        if (level === 'error') log('error', r.type, `${src.name}: ${message} ${url || ''}`, { topicId: src.topic_id, sourceId: sid, ...(err && err.stack ? { stack: err.stack } : {}) });
        else log('debug', r.type, `${src.name}: ${message} ${url || ''}`, { topicId: src.topic_id, sourceId: sid });
      },
    };
    try {
      ctx.feed('info', r.type === 'baseline' ? '开始建立基线' : '开始检查', src.url);
      const s = r.type === 'baseline' ? await baselineSource(src, ctx) : await checkSource(src, ctx);
      for (const [k, v] of Object.entries(s)) if (typeof v === 'number') stats[k] = (stats[k] || 0) + v;
      progress.doneIds = [...(progress.doneIds || []), sid]; progress.done = progress.doneIds.length;
      save(true);
    } catch (e) {
      if (controller.signal.aborted) {
        const mode = current.mode;
        if (r.type === 'baseline') run("UPDATE sources SET status = CASE WHEN baseline_at IS NULL THEN 'new' ELSE 'ready' END WHERE id = ?", sid);
        run('UPDATE runs SET status = ?, progress = ?, stats = ?, finished_at = ? WHERE id = ?', mode === 'cancel' ? 'cancelled' : 'paused', JSON.stringify(progress), JSON.stringify(stats), mode === 'cancel' ? now() : null, id);
        ctx.feed('warn', mode === 'cancel' ? '已中止' : '已暂停');
        log('info', 'jobs', `#${id} ${mode === 'cancel' ? '已中止' : '已暂停'}`);
        current = null; push(id); return;
      }
      stats.errors = (stats.errors || 0) + 1;
      ctx.feed('error', e.message, src.url, e);
      run("UPDATE sources SET status = CASE WHEN ? = 'baseline' THEN 'error' ELSE status END, last_error = ? WHERE id = ?", r.type, e.message, sid);
      progress.doneIds = [...(progress.doneIds || []), sid]; progress.done = progress.doneIds.length;
      save(true);
    }
  }
  // AI 识别新动态: judge what this check found (only when the feature is on and the model is ready)
  if (r.type === 'check' && (stats.newItems || stats.changed)) {
    try {
      const c = await classifyRun(id, { signal: controller.signal, progress: (p) => { Object.assign(progress, p); save(); } });
      if (c) { stats.aiJudged = c.ok; stats.aiRelevant = c.relevant; save(true); }
    } catch (e) { log('warn', 'classify', `AI 识别新动态失败：${e.message}`); }
  }
  // 每日要闻: refresh today's card of every topic this check touched (and the all-topics card)
  if (r.type === 'check' && (stats.newItems || stats.changed)) {
    progress.stage = '生成每日要闻'; progress.current = ''; save(true);
    try { await digestAfterCheck(r.source_ids.map((sid) => get('SELECT topic_id FROM sources WHERE id = ?', sid)?.topic_id).filter(Boolean), { signal: controller.signal }); } catch (e) { log('warn', 'digest', `生成每日要闻失败：${e.message}`); }
  }
  // 全景图: once a day per task, add the new material (and links) to its panorama — after AI 识别 so relevant items come first
  if (r.type === 'check') {
    progress.stage = '更新全景图'; progress.current = ''; save(true);
    try { const done = await panoramaAfterCheck(r.source_ids.map((sid) => get('SELECT topic_id FROM sources WHERE id = ?', sid)?.topic_id).filter(Boolean), { signal: controller.signal }); if (done.length) { stats.panoramas = done.length; save(true); } } catch (e) { log('warn', 'panorama', `全景图自动更新失败：${e.message}`); }
  }
  progress.stage = '完成'; progress.current = '';
  run("UPDATE runs SET status = 'done', progress = ?, stats = ?, finished_at = ? WHERE id = ?", JSON.stringify(progress), JSON.stringify(stats), now(), id);
  current = null; push(id);
  const topic = r.topic_id ? get('SELECT name FROM topics WHERE id = ?', r.topic_id) : null;
  const label = r.type === 'baseline' ? '基线建立' : '检查';
  const detail = r.type === 'baseline'
    ? `页面 ${stats.pages || 0}，文章 ${stats.articles || 0}，文档 ${stats.docs || 0}`
    : `新内容 ${stats.newItems || 0}，页面更新 ${stats.changed || 0}${stats.aiJudged ? `，AI 识别强相关 ${stats.aiRelevant || 0} 条` : ''}`;
  // keep the task workspace current: manifest, generated files, and a report of what this check found
  const topicIds = [...new Set(r.source_ids.map((sid) => get('SELECT topic_id FROM sources WHERE id = ?', sid)?.topic_id).filter(Boolean))];
  // the every-N-hours news searches stay quiet when they found nothing (no report, no notification)
  const quiet = r.trigger === 'news' && !stats.newItems && !stats.changed;
  for (const tid of topicIds) { touchWorkspace(tid); if (r.type === 'check' && !quiet) try { writeUpdateReport(tid, id); } catch (e) { log('warn', 'workspace', `写入新动态报告失败：${e.message}`, { topicId: tid }); } }
  if (!quiet) notify({ category: r.trigger === 'news' ? '新闻检索' : label, level: stats.errors ? 'warn' : 'info', topicId: r.topic_id, message: `${topic ? `【${topic.name}】` : ''}${r.trigger === 'news' ? '新闻检索' : label}完成：${detail}${stats.errors ? `，错误 ${stats.errors}` : ''}`, target: { view: 'run', runId: id, topicId: r.topic_id } });
}
