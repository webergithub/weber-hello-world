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
    const r = await gateway.run(task, input, opts);
    if (!r.aborted && (r.ok || e.ok)) {
      const c = connection.cfg();
      record({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time: new Date().toISOString(), task, label: gateway.label(task),
        engine: r.engine || e.engine, model: e.engine === 'fake' ? '测试替身' : `${connection.providerName(c)} · ${c.model}`,
        ok: !!r.ok, ms: r.ms || 0, tokens: usageTokens(r.usage), inChars: String((gateway.prompts[task] && gateway.prompts[task].user(input)) || '').length,
        outChars: r.ok ? String(r.text || '').length : 0, preview: r.ok ? String(r.text || '').slice(0, 200) : '', error: r.ok ? '' : String(r.error || '') });
    }
    return r;
  }
  /** 必须用大模型：不可用 / 失败时抛出带原因、指向设置位置的错误（err.code = 'MODEL_NOT_READY' 表示未配置 / 已关闭） */
  async function require_(task, input = {}, opts = {}) {
    const s = status(task);
    if (!s.ready) throw Object.assign(new Error(s.reason), { code: 'MODEL_NOT_READY' });
    const r = await run(task, input, { timeoutMs: 120000, ...opts });
    if (!r.ok) throw Object.assign(new Error(`${gateway.label(task)}失败：${r.error}`), { aborted: !!r.aborted });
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
    r.post('/test', wrap((req) => connection.test(req.body || {})));
    r.get('/calls', wrap(() => calls));
    return r;
  }

  return { status, run, require: require_, state, setConfig, test: (form) => connection.test(form), calls: () => calls, onCall: (f) => { listeners.add(f); return () => listeners.delete(f); }, router };
}

module.exports = { createModelService };
