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

  async run(task, input = {}, { timeoutMs, signal, ...rest } = {}) {
    const e = this.engine();
    if (!e.ok) return { ok: false, error: e.reason, ms: 0 };
    const t0 = Date.now();
    let r;
    if (e.engine === 'fake') { await new Promise((res) => setTimeout(res, 120)); r = { ok: true, text: this.fakeRun(task, input) }; }
    else if (e.engine === 'llm') r = await this.runLlm(task, input, { timeoutMs, signal, onDelta: rest.onDelta }).catch((err) => ({ ok: false, error: String(err.message || err) }));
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

  /** 必须用大模型的功能：不可用 / 失败 / 空回复时抛出带原因的错误 */
  async require(task, input, opts = {}) {
    const e = this.engine();
    if (!e.ok) throw new Error(`${this.label(task)}需要大模型：${e.reason}`);
    const r = await this.run(task, input, opts);
    if (!r.ok) throw new Error(`${this.label(task)}失败：${r.error}`);
    const text = String(r.text || '').trim();
    if (!text) throw new Error(`${this.label(task)}：大模型没有返回内容`);
    return { text, model: e.model, engine: e.engine, ms: r.ms };
  }

  parseJson(text) { return parseJson(text); }
}

function parseJson(text) {
  // 先去掉 ```json 围栏，从第一个 { 或 [（谁在前取谁）截到对应的最后一个 } 或 ]：数组回复 [{…},{…}] 也能取出
  const s = String(text || '');
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : s;
  const i = body.search(/[[{]/);
  if (i < 0) return null;
  const j = body.lastIndexOf(body[i] === '[' ? ']' : '}');
  try { return JSON.parse(body.slice(i, j + 1)); } catch { /* 退回原来的匹配 */ }
  const m = body.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

module.exports = { TaskGateway, parseJson };
