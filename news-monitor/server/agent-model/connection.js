'use strict';
// agent-model · 模型连接（ModelConnection）：任何需要连接大模型的功能都用它，不要另写 HTTP 调用。
// 复用 DeepSeek Harness（MIT）的连接框架（./transport.cjs：流式 SSE、空闲看门狗、错误分类、整次请求重试），
// 支持两种协议：messages（Anthropic Messages 兼容）与 openai（OpenAI Chat Completions 兼容）；不默认任何服务商。
// 配置由宿主应用通过 getConfig() 提供（{ llm: { provider, protocol, baseURL, model, apiKeyEnc, reasoningEffort, maxTokens, timeoutSec }, allowNetwork }），
// 默认不联网：只有 allowNetwork = true（用户在设置中确认打开）才发请求；测试连接可用 once = true 只放行这一次。
const transport = require('./transport.cjs');
const { seal, unseal } = require('./keys');

// maxTokens / timeoutSec 为 0 = 不限制：输出上限由服务商按模型决定，请求不设整次超时（仍有空闲看门狗与“中止”）
const DEFAULTS = { provider: '', protocol: '', baseURL: '', model: '', reasoningEffort: 'off', maxTokens: 0, timeoutSec: 0 };
const PROTOCOLS = ['messages', 'openai'];
const EFFORTS = ['off', 'low', 'high', 'max'];
/** 协议：设置中选的；没选时按地址推断（含 anthropic → Messages，否则 OpenAI 兼容） */
const protocolOf = (c) => (PROTOCOLS.includes(c.protocol) ? c.protocol : /anthropic/i.test(c.baseURL || '') ? 'messages' : 'openai');
/** 本机服务（Ollama / vLLM / LM Studio）可以不填 API Key */
const isLocal = (u) => { try { return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(u).hostname); } catch { return false; } };
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };

const CODE_TEXT = { RELAY_UPSTREAM: '中转服务连接上游模型失败', AUTH: 'API Key 无效或没有权限', QUOTA: '账户余额 / 额度不足', RATE_LIMIT: '请求过于频繁（已按策略重试）', CONTEXT_WINDOW_EXCEEDED: '内容超过模型上下文长度', INVALID_REQUEST: '请求被拒绝', SERVER: '大模型服务暂时不可用（已按策略重试）', TIMEOUT: '大模型响应超时', TRANSPORT: '网络连接失败', ABORTED: '已取消', EMPTY_RESPONSE: '大模型没有返回内容', MALFORMED_RESPONSE: '大模型返回的数据格式不正确', MISSING_CREDENTIAL: '没有 API Key' };
const HINT = { RELAY_UPSTREAM: '这是中转服务（New API / One API 等）自己连接上游模型时失败，不是本机网络或本应用的问题：请在中转后台检查该模型所在渠道（上游地址、上游 Key / 余额、网络或代理）是否可用，或换一个模型名 / 稍后再试', AUTH: '检查 API Key 是否正确、是否已过期', QUOTA: '到服务商平台充值或检查额度', RATE_LIMIT: '稍后再试', CONTEXT_WINDOW_EXCEEDED: '', INVALID_REQUEST: '检查模型名称与接口协议是否与服务商一致', SERVER: '服务商暂时不可用，稍后再试', TIMEOUT: '检查网络、代理或接口地址；也可调大超时', TRANSPORT: '检查网络连接、公司代理 / 防火墙，以及接口地址是否正确', MISSING_CREDENTIAL: '请先填写 API Key' };
// 中转网关（New API / One API 及其分支）连接上游失败时返回的特征
const RELAY_RE = /new_api_error|one_api_error|do_request_failed|upstream error/i;
function relayMessage(e) {
  const chain = transport.errorChain(e);
  if (!RELAY_RE.test(chain)) return null;
  const m = chain.match(/"message"\s*:\s*"([^"]{1,300})"/) || chain.match(/(upstream error[^{}"]{0,200})/i);
  return (m ? m[1] : chain).slice(0, 300);
}
function describe(e) {
  const relay = relayMessage(e);
  if (relay) return `${CODE_TEXT.RELAY_UPSTREAM}（中转返回：${relay}）`;
  const base = CODE_TEXT[e && e.code] || '大模型调用失败';
  const detail = e && e.message && !/^(DeepSeek Messages|Model) request failed/.test(String(e.message)) ? `：${transport.errorChain(e).slice(0, 300)}` : e && e.failure && e.failure.status ? `（HTTP ${e.failure.status}）` : '';
  return `${base}${detail}`;
}

/** 界面文字（宿主可覆盖）：where = 设置位置，name = 功能名，network = 联网开关的名称 */
const TEXT = { name: '大模型', where: '设置', network: '允许连接内网大模型' };

class ModelConnection {
  /**
   * @param {object} o
   * @param {() => {llm?: object, allowNetwork?: boolean}} o.getConfig  读取当前配置（宿主保存）
   * @param {{info: Function, warn: Function}} [o.log]
   * @param {string} [o.userAgent]
   * @param {{name?: string, where?: string, network?: string}} [o.text]  提示文字
   */
  constructor({ getConfig, log = console, userAgent = 'agent-model', text = {} } = {}) {
    this.getConfig = getConfig || (() => ({}));
    this.log = log;
    this.userAgent = userAgent;
    this.text = { ...TEXT, ...text };
    this.box = null; // Electron safeStorage（宿主注入；不注入时只做编码）
    this.fetchImpl = null; // 宿主注入的 fetch（Electron 用 net.fetch 走系统代理）；不注入时用全局 fetch
    this.calls = { ok: 0, failed: 0, inputTokens: 0, outputTokens: 0 };
  }

  cfg() { const l = (this.getConfig() || {}).llm || {}; return { ...DEFAULTS, ...l, reasoningEffort: EFFORTS.includes(l.reasoningEffort) ? l.reasoningEffort : DEFAULTS.reasoningEffort }; }
  allowed() { return !!(this.getConfig() || {}).allowNetwork; }
  key() { return unseal(this.box, this.cfg().apiKeyEnc || ''); }
  seal(plain) { return seal(this.box, plain); }
  providers() { return transport.PROVIDERS; }
  providerName(c = this.cfg()) { const p = transport.PROVIDERS.find((x) => x.id === c.provider); return p && p.id !== 'custom' ? p.name : hostOf(c.baseURL); }

  /** 是否可用：{ ok, reason, model, host, protocol, providerName, allowNetwork, hasApiKey } */
  status() {
    const c = this.cfg(), t = this.text;
    const base = { model: c.model, host: hostOf(c.baseURL), baseURL: c.baseURL, protocol: protocolOf(c), provider: c.provider || '', providerName: this.providerName(c), allowNetwork: this.allowed(), hasApiKey: !!c.apiKeyEnc };
    if (!c.baseURL) return { ...base, ok: false, reason: `还没有配置${t.name}：请在“${t.where}”中选择服务商（或填写接口地址）、模型与 API Key` };
    if (!hostOf(c.baseURL)) return { ...base, ok: false, reason: `${t.name}接口地址无效：请在“${t.where}”中检查接口地址` };
    if (!c.apiKeyEnc && !isLocal(c.baseURL)) return { ...base, ok: false, reason: `还没有配置${t.name}接口：请在“${t.where}”中填写 API Key，并打开“${t.network}”` };
    if (c.apiKeyEnc && !this.key()) return { ...base, ok: false, reason: `无法读取保存的 API Key（可能换了电脑或系统账号）：请在“${t.where}”中重新填写` };
    if (!this.allowed()) return { ...base, ok: false, reason: `${t.name}未允许联网：请在“${t.where}”中打开“${t.network}”` };
    if (!c.model) return { ...base, ok: false, reason: `没有设置模型：请在“${t.where}”中选择模型` };
    return { ...base, ok: true };
  }

  options(override = {}) {
    const c = { ...this.cfg(), ...override };
    return { baseURL: c.baseURL, protocol: protocolOf(c), apiKey: override.apiKey !== undefined ? override.apiKey : this.key(), model: c.model, fetch: this.fetchImpl || undefined, userAgent: this.userAgent, maxTokens: Number(c.maxTokens) || undefined, reasoningEffort: c.reasoningEffort };
  }

  /**
   * 一次对话：{ system, user, messages?, maxTokens, signal, timeoutMs, override, force, once, onDelta } → { ok, text, ms, usage, attempts, error, code, aborted }
   * onDelta(text)：流式收到的每段文字（界面可实时显示“模型回复”）；重试时会从头再来一次。
   * signal：调用方的中止信号（例如“⏹ 中止”）；timeoutMs：整次超时（默认配置的 timeoutSec）。
   */
  async chat({ system, user, messages, maxTokens, signal, timeoutMs, override, force = false, once = false, onDelta } = {}) {
    if (!force) { const s = this.status(); if (!s.ok) return { ok: false, error: s.reason, code: 'NOT_CONFIGURED', ms: 0 }; }
    else if (!this.allowed() && !once) return { ok: false, error: `${this.text.name}未允许联网`, code: 'NOT_ALLOWED', ms: 0 };
    const opts = this.options(override);
    const limit = timeoutMs || (Number(this.cfg().timeoutSec) > 0 ? Math.max(10, Number(this.cfg().timeoutSec)) * 1000 : 0);
    const timer = limit ? AbortSignal.timeout(limit) : null;
    const sigs = [...(timer ? [timer] : []), ...(signal ? [signal] : [])];
    const t0 = Date.now();
    this.log.info(`[模型连接] 请求 ${hostOf(opts.baseURL)}（${opts.protocol}，模型 ${opts.model}）`);
    try {
      const r = await transport.complete(opts, { system, messages: messages || [{ role: 'user', text: String(user || '') }], maxTokens, signal: sigs.length ? AbortSignal.any(sigs) : undefined, onDelta });
      this.calls.ok++;
      if (r.usage) { this.calls.inputTokens += r.usage.inputTokens || 0; this.calls.outputTokens += r.usage.outputTokens || 0; }
      return { ok: true, text: r.text, ms: Date.now() - t0, usage: r.usage, attempts: r.attempts };
    } catch (e) {
      this.calls.failed++;
      const timedOut = !!(timer && timer.aborted) && !(signal && signal.aborted);
      const code = timedOut ? 'TIMEOUT' : relayMessage(e) ? 'RELAY_UPSTREAM' : e.code || 'ERROR';
      return { ok: false, error: timedOut ? `大模型请求超时（${Math.round(limit / 1000)} 秒）` : describe(e), code, ms: Date.now() - t0, aborted: !!(signal && signal.aborted) };
    }
  }

  /**
   * 测试连接（界面“🔌 测试”随时可点）：用界面上当前填写、尚未保存的设置（apiKey 为明文；不传则用已保存的）；
   * once = 用户确认“只为这次测试连接一次”（未打开联网开关时），不改变联网开关。返回逐项检查 checks 与建议 hint。
   */
  async test(patch = {}) {
    const override = {};
    for (const k of ['baseURL', 'model', 'reasoningEffort', 'protocol', 'provider']) if (patch[k]) override[k] = patch[k];
    if (patch.apiKey) override.apiKey = String(patch.apiKey).trim();
    const c = { ...this.cfg(), ...override };
    const host = hostOf(c.baseURL);
    const base = { at: Date.now(), host, baseURL: c.baseURL, model: c.model, protocol: protocolOf(c), reasoningEffort: c.reasoningEffort };
    const checks = [
      { item: '接口地址', ok: !!host, detail: host ? `${host}（${protocolOf(c) === 'messages' ? 'Messages 协议' : 'OpenAI 兼容协议'}）` : c.baseURL ? '地址无效' : '未填写' },
      { item: 'API Key', ok: !!(override.apiKey || this.key() || isLocal(c.baseURL)), detail: override.apiKey ? '使用输入框中的 Key（未保存）' : this.key() ? '使用已保存的 Key' : isLocal(c.baseURL) ? '本机服务，不需要' : '未填写' },
      { item: '模型', ok: !!c.model, detail: c.model || '未填写' },
      { item: '联网', ok: this.allowed() || !!patch.once, detail: this.allowed() ? `已${this.text.network}` : patch.once ? '仅本次测试连接' : '未允许' },
    ];
    const bad = checks.find((x) => !x.ok);
    if (bad) return { ...base, ok: false, checks, error: `${bad.item}：${bad.detail}`, code: 'PRECHECK', hint: bad.item === '联网' ? `确认“仅本次测试连接”，或打开“${this.text.network}”` : `请先填写${bad.item}` };
    // 推理模型（DeepSeek-R1、Qwen3、Claude 自适应思考等）的思考也计入输出：不能用很小的 maxTokens，否则只有思考没有回复
    const r = await this.chat({ system: '只回复 OK', user: 'ping', maxTokens: protocolOf(c) === 'messages' ? 1024 : undefined, timeoutMs: 90000, override, force: true, once: !!patch.once });
    this.log.info(`[模型连接] 测试 ${host}（模型 ${c.model}）：${r.ok ? `成功 ${r.ms}ms` : `失败 ${r.error}`}`);
    checks.push({ item: '模型回复', ok: r.ok, detail: r.ok ? `${r.text.trim().slice(0, 60)}（${r.ms}ms）` : r.error });
    return r.ok ? { ...base, ok: true, ms: r.ms, reply: r.text.trim().slice(0, 60), usage: r.usage || null, checks } : { ...base, ok: false, ms: r.ms, error: r.error, code: r.code, checks, hint: HINT[r.code] || '' };
  }

  /** 给界面的状态（不含任何 Key） */
  state() { const s = this.status(), c = this.cfg(); return { ...s, reasoningEffort: c.reasoningEffort, maxTokens: c.maxTokens, timeoutSec: c.timeoutSec, providers: transport.PROVIDERS, calls: this.calls }; }
}

/**
 * 处理界面提交的配置修改：明文 apiKey → apiKeyEnc（加密），界面传来的 apiKeyEnc / hasApiKey 一律丢弃；
 * 返回可以直接合并进宿主配置的 patch。
 */
function sanitizePatch(conn, patch = {}) {
  const p = { ...patch, llm: { ...(patch.llm || {}) } };
  const key = p.llm.apiKey;
  delete p.llm.apiKey; delete p.llm.apiKeyEnc; delete p.llm.hasApiKey;
  if (key !== undefined) p.llm.apiKeyEnc = key ? conn.seal(key) : '';
  return { patch: p, keyChanged: key !== undefined, keyCleared: key === '' };
}
/** 给界面的配置：去掉 apiKeyEnc，只给 hasApiKey */
function publicConfig(cfg = {}) { const llm = { ...(cfg.llm || {}) }; const has = !!llm.apiKeyEnc; delete llm.apiKeyEnc; return { ...cfg, llm: { ...llm, hasApiKey: has } }; }

module.exports = { ModelConnection, DEFAULTS, PROTOCOLS, protocolOf, isLocal, hostOf, describe, sanitizePatch, publicConfig, transport };
