'use strict';
// agent-model 宿主扩展 · 模型服务：在 ModelConnection + TaskGateway 之上加
//   · 按功能开关（ai.features[任务] = false 时该功能不用大模型，走离线逻辑）
//   · 调用记录（最近 N 次：功能、模型、耗时、Tokens、错误）与实时事件 onCall
//   · REST 路由（Web / 子进程架构用；Electron 主进程可改用 IPC 暴露同样的方法）
// 配置仍是技能规定的一份：ai = { allowNetwork, llm: {…}, features: {…} }，宿主负责读写保存。
// the core module sits next to this folder (app layout: agent-model/ + agent-model-host/; skill layout: electron/agent-model + node-host)
function loadCore() {
  for (const p of ['../agent-model', '../electron/agent-model']) { try { return require(p); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes(p)) throw e; } }
  throw new Error('agent-model-host: 找不到 agent-model 核心模块（可通过 createModelService({ am }) 传入）');
}

function createModelService({ connection, gateway, getConfig, saveConfig, tasks = {}, log = console, maxCalls = 300, am = loadCore() }) {
  const calls = [];
  const listeners = new Set();
  // ---- AI trace: callers pass { traceId }; the UI shows a coarse progress bar and, folded by default, the
  // interaction log (request → streamed reply → parse → done). Events go to onTrace listeners.
  const traceListeners = new Set();
  const trace = (traceId, data) => { if (!traceId) return; const e = { traceId, time: new Date().toISOString(), ...data }; for (const f of traceListeners) { try { f(e); } catch { /* ignore */ } } };

  // ---- request recorder: wraps the connection's fetch so every call (tests and real tasks alike) records what was
  // actually sent — address, model, protocol, size, key tail, status, relay request id — without the key or the content.
  const requests = [];
  const keyTail = (h) => { const v = String(h['x-api-key'] || (h.authorization || '').replace(/^Bearer\s+/i, '') || ''); return v ? `…${v.slice(-4)}` : '（无）'; };
  const baseFetch = connection.fetchImpl || ((u, o) => fetch(u, o));
  connection.fetchImpl = async (url, init = {}) => {
    const h = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    let body = {}; try { body = JSON.parse(init.body || '{}'); } catch { /* not JSON */ }
    const rec = { time: new Date().toISOString(), url: String(url), model: body.model || '', bytes: Buffer.byteLength(String(init.body || '')), maxTokens: body.max_tokens ?? null,
      stream: !!body.stream, messages: Array.isArray(body.messages) ? body.messages.length : 0, key: keyTail(h), status: null, ms: null, requestId: '', error: '' };
    requests.unshift(rec); if (requests.length > 100) requests.pop();
    const t0 = Date.now();
    try {
      const res = await baseFetch(url, init);
      rec.status = res.status; rec.ms = Date.now() - t0;
      rec.requestId = res.headers.get('x-oneapi-request-id') || res.headers.get('x-new-api-request-id') || res.headers.get('request-id') || res.headers.get('x-request-id') || '';
      if (!res.ok) {
        const text = await res.clone().text().catch(() => '');
        rec.error = text.slice(0, 400);
        const m = text.match(/request id:\s*([\w-]+)/i); if (m && !rec.requestId) rec.requestId = m[1];
      }
      return res;
    } catch (e) { rec.ms = Date.now() - t0; rec.error = String(e && e.message || e).slice(0, 400); throw e; }
  };
  const requestsSince = (t0) => requests.filter((r) => Date.parse(r.time) >= t0).reverse();
  const ai = () => getConfig() || {};
  const enabled = (task) => (ai().features || {})[task] !== false;
  const usageTokens = (u) => (u ? (u.inputTokens || 0) + (u.outputTokens || 0) : 0);

  function status(task) {
    if (task && !enabled(task)) return { ready: false, reason: '此功能已关闭大模型' };
    const e = gateway.engine();
    return e.ok ? { ready: true, engine: e.model, kind: e.engine } : { ready: false, reason: e.reason };
  }
  function record(entry) {
    calls.unshift(entry); if (calls.length > maxCalls) calls.pop();
    for (const f of listeners) { try { f(entry); } catch { /* listener errors are not ours */ } }
  }

  /** 可选增强：失败不抛错，返回 { ok, text, ms, usage, engine, error } */
  async function run(task, input = {}, opts = {}) {
    if (!enabled(task)) return { ok: false, error: '此功能已关闭大模型', ms: 0 };
    const e = gateway.engine();
    const t0 = Date.now();
    const { traceId, ...gopts } = opts;
    if (traceId) {
      const p = gateway.prompts[task] || {}; const c = connection.cfg(); let userText = '';
      try { userText = String(p.user ? p.user(input) : ''); } catch { /* ignore */ }
      trace(traceId, { phase: 'request', task, label: gateway.label(task), engine: e.engine, model: e.engine === 'llm' ? `${connection.providerName(c)} · ${c.model}` : e.model,
        url: e.engine === 'llm' ? c.baseURL : '', protocol: am.protocolOf(c), system: String(p.system || '').slice(0, 2000), user: userText.slice(0, 4000), inChars: userText.length });
      let got = ''; let last = 0;
      gopts.onDelta = (d) => { got += d; if (Date.now() - last > 200) { last = Date.now(); trace(traceId, { phase: 'stream', chars: got.length, text: got.slice(-1500) }); } };
    }
    const r = await gateway.run(task, input, gopts);
    if (traceId) trace(traceId, { phase: 'reply', ok: !!r.ok, ms: r.ms || 0, chars: r.ok ? String(r.text || '').length : 0, text: r.ok ? String(r.text || '').slice(0, 6000) : '', error: r.ok ? '' : String(r.error || ''), tokens: r.usage ? (r.usage.inputTokens || 0) + (r.usage.outputTokens || 0) : 0, requests: requestsSince(t0) });
    if (!r.aborted && (r.ok || e.ok)) {
      const c = connection.cfg();
      record({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time: new Date().toISOString(), task, label: gateway.label(task),
        engine: r.engine || e.engine, model: e.engine === 'fake' ? '测试替身' : `${connection.providerName(c)} · ${c.model} · ${am.hostOf(c.baseURL)}`,
        ok: !!r.ok, ms: r.ms || 0, tokens: usageTokens(r.usage), inChars: String((gateway.prompts[task] && gateway.prompts[task].user(input)) || '').length,
        outChars: r.ok ? String(r.text || '').length : 0, preview: r.ok ? String(r.text || '').slice(0, 200) : '', error: r.ok ? '' : String(r.error || ''), requests: requestsSince(t0) });
    }
    return r;
  }
  /** 必须用大模型：不可用 / 失败时抛出带原因、指向设置位置的错误（err.code = 'MODEL_NOT_READY' 表示未配置 / 已关闭） */
  async function require_(task, input = {}, opts = {}) {
    const s = status(task);
    if (!s.ready) throw Object.assign(new Error(s.reason), { code: 'MODEL_NOT_READY' });
    const r = await run(task, input, opts);
    if (!r.ok) {
      // say which saved connection was used, so a failure can be traced to the settings on the model page
      const c = connection.cfg(); const via = r.engine === 'llm' ? `（连接：${connection.providerName(c)} · ${c.model} · ${am.hostOf(c.baseURL)}）` : '';
      throw Object.assign(new Error(`${gateway.label(task)}失败${via}：${r.error}`), { aborted: !!r.aborted });
    }
    const text = String(r.text || '').trim();
    if (!text) throw new Error(`${gateway.label(task)}：大模型没有返回内容`);
    return { text, ms: r.ms, tokens: usageTokens(r.usage), engine: s.engine };
  }

  function state() {
    return {
      config: am.publicConfig(ai()),
      llm: connection.state(),
      engine: gateway.engine(),
      features: Object.entries(tasks).map(([name, t]) => ({ name, label: t.label || gateway.label(name), description: t.description || '', enabled: enabled(name), status: status(name) })),
    };
  }
  /** 界面提交：{ allowNetwork?, llm?: { …, apiKey? 明文 }, features?: { 任务: bool } } —— apiKeyEnc / hasApiKey 一律丢弃 */
  function setConfig(patch = {}) {
    const cur = ai();
    const { patch: p, keyChanged, keyCleared } = am.sanitizePatch(connection, { llm: patch.llm || {} });
    const next = { ...cur, llm: { ...(cur.llm || {}), ...p.llm } };
    if (patch.allowNetwork !== undefined) next.allowNetwork = !!patch.allowNetwork;
    if (patch.features) next.features = { ...(cur.features || {}), ...patch.features };
    saveConfig(next);
    log.info(`[模型连接] 设置已保存${keyChanged ? (keyCleared ? '（已清除 API Key）' : '（API Key 已更新）') : ''}${patch.allowNetwork !== undefined ? `（联网：${next.allowNetwork ? '允许' : '关闭'}）` : ''}`);
    return state();
  }

  function router(express) {
    const r = express.Router();
    const wrap = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(500).json({ error: e.message }); } };
    r.get('/state', wrap(() => state()));
    r.put('/config', wrap((req) => setConfig(req.body || {})));
    r.post('/test', wrap((req) => test(req.body || {})));
    r.get('/calls', wrap(() => calls));
    return r;
  }

  /** 🔌 测试 also goes into the call log, with the request it actually sent (so tests and real calls can be compared) */
  async function test(form = {}) {
    const t0 = Date.now();
    const r = await connection.test(form);
    const reqs = requestsSince(t0);
    record({ id: `${Date.now()}-t`, time: new Date().toISOString(), task: '__test', label: '🔌 连接测试', engine: 'llm', model: `${r.model || ''} · ${r.host || ''}`,
      ok: !!r.ok, ms: r.ms || 0, tokens: r.usage ? (r.usage.inputTokens || 0) + (r.usage.outputTokens || 0) : 0, inChars: 4, outChars: (r.reply || '').length,
      preview: r.reply || '', error: r.ok ? '' : String(r.error || ''), requests: reqs, unsaved: !!(form.apiKey || ['baseURL', 'model', 'protocol', 'reasoningEffort'].some((k) => form[k] !== undefined && String(form[k]) !== String(connection.cfg()[k] || ''))) });
    return r;
  }

  /**
   * 🩺 诊断：按“实际功能”的方式、只用已保存的设置调用两次（短请求 + 一个真实大小的任务），并与最近一次成功的连接测试比较
   * 发出的请求（地址 / 模型 / Key 尾号 / 协议），找出“测试能通、实际不行”的原因。
   */
  async function diagnose({ task, input, label } = {}) {
    const c = connection.cfg(); const s = connection.status();
    const report = { saved: { provider: connection.providerName(c), protocol: am.protocolOf(c), baseURL: c.baseURL, model: c.model, hasKey: !!c.apiKeyEnc, allowNetwork: !!ai().allowNetwork, ready: s.ok, reason: s.reason || '' }, steps: [] };
    if (!s.ok) { report.steps.push({ step: '已保存的设置', ok: false, detail: s.reason }); return report; }
    let t0 = Date.now();
    const a = await connection.chat({ system: '只回复 OK', user: 'ping', maxTokens: am.protocolOf(c) === 'messages' ? 1024 : undefined });
    report.steps.push({ step: '短请求（已保存的设置）', ok: a.ok, detail: a.ok ? `${a.ms}ms 回复：${String(a.text).trim().slice(0, 40)}` : a.error, requests: requestsSince(t0) });
    if (task) {
      t0 = Date.now();
      const b = await run(task, input || {}, {});
      report.steps.push({ step: `实际功能：${label || gateway.label(task)}`, ok: !!b.ok, detail: b.ok ? `${b.ms}ms，回复 ${String(b.text || '').length} 字` : b.error, requests: requestsSince(t0) });
    }
    const lastTest = calls.find((x) => x.task === '__test' && x.ok);
    const used = report.steps.flatMap((x) => x.requests || []).at(-1);
    if (lastTest && lastTest.requests && lastTest.requests.length && used) {
      const t = lastTest.requests.at(-1); const diff = [];
      if (t.url !== used.url) diff.push(`地址：测试 ${t.url} ≠ 实际 ${used.url}`);
      if (t.model !== used.model) diff.push(`模型：测试 ${t.model} ≠ 实际 ${used.model}`);
      if (t.key !== used.key) diff.push(`API Key：测试 ${t.key} ≠ 实际 ${used.key}（测试用了输入框里未保存的 Key？）`);
      report.compare = { lastTest: t.time, diff };
    }
    return report;
  }

  return { status, run, require: require_, state, setConfig, test, diagnose, trace, onTrace: (f) => { traceListeners.add(f); return () => traceListeners.delete(f); }, requests: () => requests, calls: () => calls, onCall: (f) => { listeners.add(f); return () => listeners.delete(f); }, router };
}

module.exports = { createModelService };
