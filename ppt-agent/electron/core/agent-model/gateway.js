'use strict';
// agent-model · 任务网关（TaskGateway）：功能代码只按“任务”调用大模型，不直接拼请求——
//   gateway.register({ 任务名: { label, system, user(input), maxTokens } })
//   await gateway.run(任务名, input, { signal, timeoutMs })      → { ok, text, ms, usage, engine, error }（失败不抛错）
//   await gateway.require(任务名, input)                         → { text, model, engine, ms }（不可用 / 失败时抛出带原因的错误）
//   gateway.parseJson(text)                                      → 从回复中取出 JSON
// 引擎：llm（ModelConnection）；可选 extra 引擎（例如宿主的“AI 调用脚本”）；fake（测试替身，fakeRun(task, input) 返回文本）。
class TaskGateway {
  /**
   * @param {object} o
   * @param {import('./connection').ModelConnection} o.connection
   * @param {{info: Function, warn: Function}} [o.log]
   * @param {() => boolean} [o.fake]  是否使用测试替身（例如环境变量）
   * @param {(task: string, input: object) => string} [o.fakeRun]
   * @param {{ active: () => boolean, engine: () => object, run: (task, input, opts) => Promise<object> }} [o.extra]  额外引擎（脚本等），active() 为真时优先
   * @param {(task: string) => string|null} [o.systemOverride]  某任务的系统提示词覆盖（用户自定义）
   */
  constructor({ connection, log = console, fake = () => false, fakeRun = null, extra = null, systemOverride = null } = {}) {
    this.conn = connection;
    this.log = log;
    this.fake = fake;
    this.fakeRun = fakeRun || ((task) => `（测试替身）${task}`);
    this.extra = extra;
    this.systemOverride = systemOverride;
    this.prompts = {};
    this.calls = { ok: 0, failed: 0 };
  }
  register(prompts) { Object.assign(this.prompts, prompts); return this; }
  label(task) { return (this.prompts[task] && this.prompts[task].label) || task; }

  /** 当前可用的引擎：{ ok, engine: 'llm' | 'fake' | 其他, model, reason } */
  engine() {
    if (this.extra && this.extra.active()) { const e = this.extra.engine(); if (e.ok || !this.fake()) return e; return { ok: true, engine: 'fake', model: '本地测试替身' }; }
    const s = this.conn.status();
    if (s.ok) return { ok: true, engine: 'llm', model: `${s.providerName} · ${s.model}`, host: s.host };
    if (this.fake()) return { ok: true, engine: 'fake', model: '本地测试替身' };
    return { ok: false, engine: 'llm', reason: s.reason };
  }

  async run(task, input = {}, { timeoutMs, signal, onDelta, ...rest } = {}) {
    const e = this.engine();
    if (!e.ok) return { ok: false, error: e.reason, ms: 0 };
    const t0 = Date.now();
    let r;
    if (e.engine === 'fake') { await new Promise((res) => setTimeout(res, 120)); r = { ok: true, text: this.fakeRun(task, input) }; }
    else if (e.engine === 'llm') r = await this.runLlm(task, input, { timeoutMs, signal, onDelta }).catch((err) => ({ ok: false, error: String(err.message || err) }));
    else r = await this.extra.run(task, input, { timeoutMs, signal, ...rest });
    r = { ...r, ms: Date.now() - t0, engine: e.engine };
    this.calls[r.ok ? 'ok' : 'failed']++;
    this.log[r.ok ? 'info' : 'warn'](`[AI] ${this.label(task)}：${r.ok ? `完成（${r.ms}ms，${e.model}）` : `失败：${r.error}`}`);
    return r;
  }

  async runLlm(task, input, { timeoutMs, signal, onDelta } = {}) {
    const p = this.prompts[task];
    if (!p) return { ok: false, error: `未知的 AI 任务：${task}` };
    const sys = (this.systemOverride && this.systemOverride(task)) || p.system;
    const r = await this.conn.chat({ system: sys, user: p.user(input), maxTokens: p.maxTokens, timeoutMs, signal, onDelta });
    return r.ok ? { ok: true, text: r.text, usage: r.usage } : { ok: false, error: r.error, aborted: r.aborted };
  }

  /**
   * Agent 的一步（v3.22，工具调用）：{ system, messages, tools, onDelta, signal, timeoutMs, label, fakeStep }
   * → { ok, text, toolCalls, usage, ms, model, error, aborted }。只走大模型接口（脚本引擎不支持工具调用）；
   * 测试替身用 fakeStep({ system, messages, tools }) 返回 { text, toolCalls }。
   */
  async agentStep({ system, messages, tools, onDelta, signal, timeoutMs, label = 'Agent', fakeStep = null } = {}) {
    const t0 = Date.now();
    const s = this.conn.status();
    let r;
    if (s.ok) {
      r = await this.conn.chat({ system, messages, tools, onDelta, signal, timeoutMs, maxTokens: Math.max(4096, Number(this.conn.cfg().maxTokens) || 0) });
      r = { ...r, model: `${s.providerName} · ${s.model}`, engine: 'llm' };
    } else if (this.fake() && fakeStep) {
      await new Promise((res) => setTimeout(res, 150));
      const f = await fakeStep({ system, messages, tools });
      if (f.text && onDelta) onDelta(f.text);
      r = { ok: true, text: f.text || '', toolCalls: f.toolCalls || [], usage: { inputTokens: 0, outputTokens: 0 }, model: '本地测试替身', engine: 'fake' };
    } else return { ok: false, error: `${label}需要大模型接口：${s.reason}`, code: 'NOT_CONFIGURED', ms: 0 };
    r.ms = Date.now() - t0;
    this.calls[r.ok ? 'ok' : 'failed']++;
    this.log[r.ok ? 'info' : 'warn'](`[AI] ${label}：${r.ok ? `完成（${r.ms}ms，${r.model}${r.toolCalls && r.toolCalls.length ? `，工具调用 ${r.toolCalls.length} 个` : ''}）` : `失败：${r.error}`}`);
    return r;
  }

  /** 必须用大模型的功能：不可用 / 失败 / 空回复时抛出带原因的错误 */
  async require(task, input, opts = {}) {
    const e = this.engine();
    if (!e.ok) throw new Error(`${this.label(task)}需要大模型：${e.reason}`);
    const r = await this.run(task, input, { timeoutMs: 120000, ...opts });
    if (!r.ok) throw new Error(`${this.label(task)}失败：${r.error}`);
    const text = String(r.text || '').trim();
    if (!text) throw new Error(`${this.label(task)}：大模型没有返回内容`);
    return { text, model: e.model, engine: e.engine, ms: r.ms };
  }

  parseJson(text) { return parseJson(text); }
}

function parseJson(text) {
  const m = String(text || '').match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

module.exports = { TaskGateway, parseJson };
