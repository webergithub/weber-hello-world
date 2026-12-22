// AI 识别新动态: send each new item to the model on its own and store how strongly it relates to airports /
// airlines, to their ICT and to AI. Runs automatically after a check (for the items that check found) and on
// demand from the "AI 识别新动态" page (all not-yet-judged items, or a selection, as a background job).
import { all, get, run, now, parseJson } from './db.js';
import { models, tryTask } from './ai.js';
import { termsOf } from './monitor.js';
import { emit } from './events.js';
import { log } from './log.js';

export const TASK = 'classifyUpdate';
export const ready = () => models.status(TASK);

/** Strongly related = the item is mainly about an airport / airline (shown by default). */
const relevantOf = (r) => (r.aviation === 'strong' ? 1 : 0);

const BATCH = 8;
const store = (id, r, engine) => {
  run('UPDATE items SET ai_aviation = ?, ai_ict = ?, ai_ai = ?, ai_relevant = ?, ai_score = ?, ai_category = ?, ai_reason = ?, ai_engine = ?, ai_checked_at = ? WHERE id = ?',
    r.aviation, r.ict, r.ai, relevantOf(r), r.score, r.category, r.reason, engine || '', now(), id);
  return { ...r, relevant: relevantOf(r) };
};
const rowsOf = (ids) => ids.map((id) => get('SELECT i.*, s.name source_name, t.name topic_name FROM items i JOIN sources s ON s.id = i.source_id JOIN topics t ON t.id = i.topic_id WHERE i.id = ?', id)).filter(Boolean);
const input = (i) => ({ id: i.id, title: i.title, source: i.source_name, kind: i.kind, summary: i.summary, text: i.diff_excerpt || i.text });

/** Judge items of one topic in one request; returns Map(id → judgement) for the items the model answered. */
async function classifyBatch(rows, { signal } = {}) {
  const t = rows[0];
  const ai = await tryTask(TASK, { topic: t.topic_name, terms: termsOf(t.topic_id), items: rows.map(input) }, { signal, ctx: { topicId: t.topic_id } });
  const out = new Map(); if (!ai) return out;
  const want = new Set(rows.map((r) => r.id));
  for (const r of ai.result) if (want.has(r.id) && !out.has(r.id)) out.set(r.id, store(r.id, r, ai.engine));
  return out;
}

/** Judge one item; returns the stored judgement or null when the model gave no usable answer. */
export async function classifyItem(id, { signal } = {}) {
  const rows = rowsOf([id]); if (!rows.length) return null;
  return (await classifyBatch(rows, { signal })).get(id) || null;
}

/**
 * Judge several items, up to 8 per request (grouped by topic); an item the model left out of its batch is asked
 * about on its own. onItem is called after each item. Stops when the model is not ready (switched off, no connection).
 */
export async function classifyMany(ids, { signal, onItem } = {}) {
  const st = { done: 0, ok: 0, failed: 0, relevant: 0 };
  const byTopic = new Map();
  for (const r of rowsOf(ids)) byTopic.set(r.topic_id, [...(byTopic.get(r.topic_id) || []), r]);
  const report = (id, r) => { st.done++; if (r) { st.ok++; if (r.relevant) st.relevant++; } else st.failed++; onItem?.(id, r, st); };
  for (const rows of byTopic.values()) {
    for (let i = 0; i < rows.length; i += BATCH) {
      if (signal?.aborted) return st;
      const part = rows.slice(i, i + BATCH);
      const got = await classifyBatch(part, { signal }).catch(() => new Map());
      for (const row of part) {
        let r = got.get(row.id) || null;
        if (!r && got.size && !signal?.aborted) r = await classifyItem(row.id, { signal }).catch(() => null); // left out of the batch
        report(row.id, r);
      }
      if (!got.size && !ready().ready) return st; // switched off / no connection: no point in trying the rest
    }
  }
  return st;
}

// ---------------------------------------------------------------- background job (one at a time)
let job = null;
export const currentJob = () => (job ? { ...job.public } : null);
export function startJob({ topicId, ids, force = false }) {
  const st = ready();
  if (!st.ready) throw Object.assign(new Error(`AI 识别不可用：${st.reason || '大模型未就绪'}。请先在“模型连接”中配置并允许联网。`), { status: 400, code: 'MODEL_NOT_READY' });
  if (job) throw Object.assign(new Error('AI 识别正在进行中'), { status: 409 });
  let list = ids?.length ? ids.map(Number)
    : all(`SELECT i.id FROM items i JOIN sources s ON s.id = i.source_id WHERE i.is_baseline = 0 AND s.deleted_at IS NULL ${topicId ? 'AND i.topic_id = ?' : ''} ${force ? '' : 'AND i.ai_relevant IS NULL'} ORDER BY i.first_seen DESC`, ...(topicId ? [Number(topicId)] : [])).map((r) => r.id);
  if (!list.length) return { started: false, total: 0 };
  const controller = new AbortController();
  job = { controller, public: { id: Date.now(), topicId: topicId || null, total: list.length, done: 0, ok: 0, failed: 0, relevant: 0, current: '', status: 'running', startedAt: now() } };
  const pub = () => emit('classify.progress', { ...job.public });
  pub();
  log('info', 'classify', `AI 识别新动态：${list.length} 条`, { topicId });
  classifyMany(list, {
    signal: controller.signal,
    onItem: (id, r, s) => { Object.assign(job.public, s, { current: get('SELECT title FROM items WHERE id = ?', id)?.title || '' }); pub(); },
  }).then((s) => {
    const p = job.public; p.status = controller.signal.aborted ? 'cancelled' : 'done'; p.current = ''; pub();
    log('info', 'classify', `AI 识别完成：${s.ok} 条（强相关 ${s.relevant}），失败 ${s.failed}${controller.signal.aborted ? '（已中止）' : ''}`, { topicId });
    emit('items.changed', { topicId: topicId || null });
  }).catch((e) => { job.public.status = 'failed'; job.public.error = e.message; pub(); })
    .finally(() => { job = null; });
  return { started: true, total: list.length };
}
export function cancelJob() { if (job) job.controller.abort(); return { ok: true }; }

/** After a check run: judge the items it found (when the feature is on and the model is ready). */
export async function classifyRun(runId, ctx) {
  if (!ready().ready) return null;
  const ids = all('SELECT id FROM items WHERE run_id = ? AND is_baseline = 0 AND ai_relevant IS NULL ORDER BY id', runId).map((r) => r.id);
  if (!ids.length) return null;
  log('info', 'classify', `AI 识别新动态：本次检查的 ${ids.length} 条（每次请求最多 ${BATCH} 条）`);
  const st = await classifyMany(ids, { signal: ctx.signal, onItem: (id, r, s) => ctx.progress?.({ stage: 'AI 识别新动态', current: `${s.done}/${ids.length} ${get('SELECT title FROM items WHERE id = ?', id)?.title || ''}` }) });
  log('info', 'classify', `AI 识别新动态完成：${st.ok} 条（强相关 ${st.relevant}），未识别 ${st.failed}`);
  return st;
}

export const judgement = (r) => ({ aviation: r.ai_aviation, ict: r.ai_ict, ai: r.ai_ai, relevant: r.ai_relevant, score: r.ai_score, category: r.ai_category, reason: r.ai_reason, engine: r.ai_engine, at: r.ai_checked_at, matched: parseJson(r.matched_terms, []) });
