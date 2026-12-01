// agent-model-connection · the one gateway every feature uses to call a large model.
//
//   const mc = createModelConnection({ dataDir, log });
//   mc.defineTask('summarize', { label: '摘要', system, user: (input) => '...', parse: (t) => t, mock: (input) => '...' });
//   const { result } = await mc.run('summarize', input, { signal });   // throws ModelNotReady → UI shows "去设置"
//   const r = await mc.tryRun('summarize', input);                      // null on any failure → caller falls back
//
// Features: connection profiles (vendor presets, OpenAI-compatible / Anthropic Messages / local script),
// encrypted keys never returned to the UI, opt-in network switch, per-feature enable + profile routing,
// test with per-check results and fix hints, live call log, abort support.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PROVIDERS, PROTOCOLS, isLocalUrl, hostOf } from './presets.js';
import { createSecretStore } from './secrets.js';
import { ADAPTERS, listModels, hintFor } from './adapters.js';

export { PROVIDERS, PROTOCOLS, hintFor };
export const VERSION = '1.0.0';

export class ModelNotReady extends Error {
  constructor(reason) { super(reason); this.code = 'MODEL_NOT_READY'; }
}

/** Pull the first JSON object/array out of a model reply (tolerates ```json fences and prose). */
export function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error('模型未返回 JSON');
  const close = body[start] === '[' ? ']' : '}';
  return JSON.parse(body.slice(start, body.lastIndexOf(close) + 1));
}

const DEFAULT_CONFIG = { networkAllowed: false, defaultProfile: null, profiles: [], features: {} };
const newId = () => 'p' + crypto.randomBytes(4).toString('hex');

export function createModelConnection({
  dataDir, file = path.join(dataDir, 'model-connection.json'), secretsFile = path.join(dataDir, 'model-connection.secrets.json'),
  masterKey, log = () => {}, mock = () => process.env.MC_MOCK === '1', maxLog = 300,
} = {}) {
  const secrets = createSecretStore({ file: secretsFile, masterKey });
  const tasks = new Map();
  const calls = [];
  const listeners = new Set();

  const load = () => { try { return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return { ...DEFAULT_CONFIG }; } };
  const save = (c) => { fs.writeFileSync(file, JSON.stringify(c, null, 2)); return c; };
  let config = load();

  const publicProfile = (p) => ({ ...p, hasKey: secrets.has(p.id), local: p.protocol === 'command' || isLocalUrl(p.baseUrl) });
  const profileById = (id) => config.profiles.find((p) => p.id === id);
  const profileFor = (task) => profileById(config.features[task]?.profileId) || profileById(config.defaultProfile) || config.profiles[0];

  function profileStatus(p) {
    if (!p) return { ready: false, reason: '未配置模型连接' };
    if (p.protocol === 'command') return p.command ? { ready: true } : { ready: false, reason: '未填写脚本命令' };
    if (!p.baseUrl || !p.model) return { ready: false, reason: '未填写接口地址或模型' };
    const local = isLocalUrl(p.baseUrl);
    if (!local && !secrets.has(p.id)) return { ready: false, reason: '未配置 API Key' };
    if (!local && !config.networkAllowed) return { ready: false, reason: '未允许连接模型接口' };
    return { ready: true };
  }

  function record(entry) {
    calls.push(entry); if (calls.length > maxLog) calls.shift();
    for (const f of listeners) { try { f(entry); } catch { /* listener errors are not ours */ } }
  }

  async function call(p, { system, user, maxTokens = 4000, signal, timeoutSec }) {
    const adapter = ADAPTERS[p.protocol]; if (!adapter) throw new Error(`不支持的协议 ${p.protocol}`);
    const timeout = AbortSignal.timeout((timeoutSec || p.timeoutSec || 90) * 1000);
    const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const t0 = Date.now();
    const r = await adapter({ profile: p, key: secrets.get(p.id), system, user, maxTokens: p.maxTokens || maxTokens, signal: sig });
    return { ...r, ms: Date.now() - t0 };
  }

  const api = {
    VERSION,
    /** Register a task. def: { label, description?, system, user(input) → string, parse?(text) → any, mock?(input) → any, maxTokens? } */
    defineTask(name, def) { tasks.set(name, { parse: (t) => t.trim(), maxTokens: 4000, ...def }); if (!config.features[name]) { config.features[name] = { enabled: true, profileId: null }; save(config); } return api; },
    tasks: () => [...tasks.entries()].map(([name, d]) => ({ name, label: d.label || name, description: d.description || '', ...config.features[name], status: api.status(name) })),

    status(task) {
      if (mock()) return { ready: true, engine: 'mock' };
      if (task && config.features[task]?.enabled === false) return { ready: false, reason: '此功能已关闭大模型' };
      const p = profileFor(task); const st = profileStatus(p);
      return st.ready ? { ready: true, engine: `${p.name} · ${p.model || p.command}` } : st;
    },

    /** Run a registered task. Throws ModelNotReady when the feature cannot use a model right now. */
    async run(task, input, { signal, ctx = {} } = {}) {
      const def = tasks.get(task); if (!def) throw new Error(`未注册的任务 ${task}`);
      if (mock()) return { result: def.mock ? def.mock(input) : '', engine: 'mock', ms: 0, tokens: 0 };
      const st = api.status(task); if (!st.ready) throw new ModelNotReady(st.reason);
      const p = profileFor(task);
      const user = def.user(input);
      const entry = { id: crypto.randomUUID(), time: new Date().toISOString(), task, label: def.label || task, profile: p.name, model: p.model || p.command, inChars: user.length, ...ctx };
      log('debug', 'model', `发送 ${entry.label}（${p.name}/${entry.model}，${user.length} 字）`, ctx);
      try {
        const r = await call(p, { system: def.system, user, maxTokens: def.maxTokens, signal });
        const result = def.parse(r.text);
        record({ ...entry, ok: true, ms: r.ms, tokens: r.tokens, outChars: r.text.length, preview: r.text.slice(0, 200) });
        log('info', 'model', `${entry.label} 完成：${r.ms} ms，${r.tokens} tokens`, ctx);
        return { result, engine: `${p.name}/${entry.model}`, ms: r.ms, tokens: r.tokens };
      } catch (e) {
        if (e.name !== 'AbortError') record({ ...entry, ok: false, ms: Date.now() - Date.parse(entry.time), error: String(e.message).slice(0, 300), hint: hintFor(e) });
        throw e;
      }
    },

    /** Same as run() but returns null on any failure so callers can fall back to an offline method. */
    async tryRun(task, input, opts = {}) {
      try { return await api.run(task, input, opts); } catch (e) {
        if (e.code !== 'MODEL_NOT_READY' && e.name !== 'AbortError') log('warn', 'model', `${task} 失败，改用离线方法：${e.message}`, opts.ctx);
        return null;
      }
    },

    // ---- configuration (keys are write-only)
    getState: () => ({
      version: VERSION, networkAllowed: config.networkAllowed, defaultProfile: config.defaultProfile,
      profiles: config.profiles.map(publicProfile), features: api.tasks(), mock: mock(),
      hosts: [...new Set(config.profiles.filter((p) => p.protocol !== 'command' && !isLocalUrl(p.baseUrl)).map((p) => hostOf(p.baseUrl)))],
      keysHealthy: secrets.healthy(),
    }),
    saveProfile(input, key) {
      const p = { id: input.id || newId(), name: input.name || input.provider || '连接', provider: input.provider || 'custom', protocol: input.protocol || 'openai',
        baseUrl: (input.baseUrl || '').trim(), model: (input.model || '').trim(), command: input.command || '', timeoutSec: Number(input.timeoutSec) || 90, maxTokens: Number(input.maxTokens) || 0 };
      const i = config.profiles.findIndex((x) => x.id === p.id);
      if (i >= 0) config.profiles[i] = p; else config.profiles.push(p);
      if (!config.defaultProfile) config.defaultProfile = p.id;
      if (key !== undefined && key !== null) secrets.set(p.id, String(key).trim());
      save(config); log('info', 'model', `保存模型连接：${p.name}${key ? '（Key 已更新）' : ''}`);
      return publicProfile(p);
    },
    deleteProfile(id) {
      config.profiles = config.profiles.filter((p) => p.id !== id); secrets.set(id, '');
      if (config.defaultProfile === id) config.defaultProfile = config.profiles[0]?.id || null;
      for (const f of Object.values(config.features)) if (f.profileId === id) f.profileId = null;
      save(config);
    },
    setConfig(patch) {
      if (patch.networkAllowed !== undefined) config.networkAllowed = !!patch.networkAllowed;
      if (patch.defaultProfile !== undefined) config.defaultProfile = patch.defaultProfile;
      if (patch.features) for (const [k, v] of Object.entries(patch.features)) config.features[k] = { ...config.features[k], ...v };
      save(config); log('info', 'model', `模型连接设置已更新${patch.networkAllowed !== undefined ? `（联网：${config.networkAllowed ? '允许' : '关闭'}）` : ''}`);
      return api.getState();
    },
    calls: () => [...calls].reverse(),
    onCall(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Test the (possibly unsaved) form values. Works while networking is off: an explicit, one-time connection. */
    async test(form, keyOverride) {
      const p = { timeoutSec: 30, ...(profileById(form.id) || {}), ...form };
      const key = keyOverride || (form.id ? secrets.get(form.id) : '');
      const local = p.protocol === 'command' || isLocalUrl(p.baseUrl);
      const checks = []; const add = (name, ok, detail, hint = '') => checks.push({ name, ok, detail, hint });
      if (p.protocol === 'command') add('脚本命令', !!p.command, p.command || '请填写命令');
      else {
        add('接口地址与协议', !!p.baseUrl && /^https?:\/\//.test(p.baseUrl), p.baseUrl ? `${PROTOCOLS[p.protocol] || p.protocol} · ${p.baseUrl}` : '请填写接口地址', p.baseUrl && !/^https?:\/\//.test(p.baseUrl) ? '地址需以 http:// 或 https:// 开头' : '');
        add('API Key', !!key || local, key ? `已填写（${key.length} 位）` : local ? '本地接口无需 Key' : '未填写', key || local ? '' : '在服务商控制台创建 API Key 后粘贴到这里');
        add('模型', !!p.model, p.model || '请填写模型名', p.model ? '' : '可点“获取模型列表”');
      }
      if (checks.some((c) => !c.ok)) return { ok: false, checks };
      const t0 = Date.now();
      try {
        const adapter = ADAPTERS[p.protocol];
        const r = await adapter({ profile: p, key, system: '你是连接测试助手。只回复：OK', user: 'ping', maxTokens: 64, signal: AbortSignal.timeout((p.timeoutSec || 30) * 1000) });
        add('网络', true, local ? '本地' : `已连接 ${hostOf(p.baseUrl)}`);
        add('模型回复', !!r.text, r.text ? `“${r.text.trim().slice(0, 60)}”` : '空回复', r.text ? '' : '模型返回为空，检查模型名');
        add('耗时', true, `${Date.now() - t0} ms${r.tokens ? ` · ${r.tokens} tokens` : ''}`);
        log('info', 'model', `测试连接成功：${p.name || p.baseUrl}（${Date.now() - t0} ms）`);
      } catch (e) {
        const net = /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN|timeout|certificate|socket/i.test(String(e.message)) && !e.status;
        add('网络', !net, net ? String(e.cause?.message || e.message).slice(0, 200) : `已连接 ${hostOf(p.baseUrl)}`, net ? hintFor(e.cause || e) || hintFor(e) : '');
        if (!net) add('模型回复', false, String(e.message).slice(0, 240), hintFor(e));
        add('耗时', true, `${Date.now() - t0} ms`);
        log('warn', 'model', `测试连接失败：${p.name || p.baseUrl}：${e.message}`);
      }
      return { ok: checks.every((c) => c.ok), checks };
    },
    async listModels(form, keyOverride) {
      const p = { ...(profileById(form.id) || {}), ...form };
      return listModels({ profile: p, key: keyOverride || (form.id ? secrets.get(form.id) : ''), signal: AbortSignal.timeout(20000) });
    },
    /** One-off import of a legacy single-model setting. */
    importLegacy({ name, provider, protocol, baseUrl, model, timeoutSec, enabled }, key) {
      if (config.profiles.length) return false;
      api.saveProfile({ name: name || provider, provider, protocol, baseUrl, model, timeoutSec }, key || '');
      if (enabled) api.setConfig({ networkAllowed: true });
      return true;
    },
  };
  return api;
}

/** Express router exposing the module under one prefix (default /api/model). */
export function createModelRouter(mc, express) {
  const r = express.Router();
  const wrap = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(e.status && e.status < 500 ? 400 : 500).json({ error: e.message, hint: hintFor(e) }); } };
  r.get('/providers', wrap(() => ({ providers: PROVIDERS, protocols: PROTOCOLS })));
  r.get('/state', wrap(() => mc.getState()));
  r.post('/profiles', wrap((req) => mc.saveProfile(req.body.profile || {}, req.body.key)));
  r.delete('/profiles/:id', wrap((req) => { mc.deleteProfile(req.params.id); return mc.getState(); }));
  r.put('/config', wrap((req) => mc.setConfig(req.body || {})));
  r.post('/test', wrap((req) => mc.test(req.body.profile || {}, req.body.key)));
  r.post('/models', wrap(async (req) => ({ models: await mc.listModels(req.body.profile || {}, req.body.key) })));
  r.get('/calls', wrap(() => mc.calls()));
  return r;
}
