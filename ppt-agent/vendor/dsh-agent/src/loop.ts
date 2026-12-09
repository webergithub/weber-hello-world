/**
 * PPT_Agent work mode — ReAct agent loop, a port of DeepSeek Harness `@deepseek-ai/dsh-agent-loop`
 * (upstream/agent-loop/agent.ts `ReactLoopAgent`): a turn is a sequence of steps; each step sends the
 * whole conversation plus the declared tools, streams the assistant message, and — when the model asked
 * for tools — executes the tool batch, appends the results as the next user message and starts another
 * step. The turn ends with `completed` (assistant answered without tool calls), `max-steps`, `cancelled`
 * (abort signal) or `error`. Tool failures never end the turn: they come back to the model as
 * `isError` results (upstream ToolBatchExecutionError → tool_result is_error).
 * Removed versus upstream: cordis scopes, session log / replay, inbox steering, compaction, model switching.
 */
import type { AgentTool, ToolOutput } from './tools.ts'
import { truncate, validateArgs } from './tools.ts'

export interface ToolCall { id: string; name: string; arguments: string }
export interface ChatMessage { role: 'user' | 'assistant'; text?: string; toolCalls?: ToolCall[]; toolResults?: { id: string; content: string; isError?: boolean }[] }
export interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }

export interface StepInput { system: string; messages: ChatMessage[]; tools: ToolSpec[]; signal: AbortSignal; onDelta: (text: string) => void; step: number }
export interface StepOutput { text: string; toolCalls: ToolCall[]; usage?: { inputTokens: number; outputTokens: number }; finish?: string; ms?: number; model?: string }

export type AgentEvent =
  | { type: 'step-start'; step: number }
  | { type: 'text-delta'; step: number; text: string }
  | { type: 'assistant'; step: number; text: string; toolCalls: ToolCall[]; usage?: StepOutput['usage']; ms?: number; model?: string }
  | { type: 'tool-start'; step: number; id: string; name: string; args: unknown }
  | { type: 'tool-progress'; step: number; id: string; name: string; event: Record<string, unknown> }
  | { type: 'tool-end'; step: number; id: string; name: string; ok: boolean; content: string; meta?: unknown; ms: number }
  | { type: 'finish'; reason: EndReason; steps: number; error?: string }

export type EndReason = 'completed' | 'max-steps' | 'cancelled' | 'error' | 'stopped'

export interface AgentRunOptions {
  system: string
  /** Prior conversation (a follow-up continues the same turn history). */
  messages: ChatMessage[]
  tools: AgentTool[]
  /** One model request: the connection's tool-capable chat. */
  step: (input: StepInput) => Promise<StepOutput>
  maxSteps?: number
  signal?: AbortSignal
  onEvent?: (event: AgentEvent) => void
  /** Upstream default tool deadline (policy, not model argument). */
  toolTimeoutMs?: number
  /** Max characters of one tool result sent back to the model. */
  maxToolOutput?: number
  /** On the last allowed step only these tools are declared (e.g. the tool that delivers the result). */
  finalTools?: string[]
  /** A tool whose successful call ends the turn (the deliverable). */
  stopTools?: string[]
}

export interface AgentRunResult { reason: EndReason; steps: number; messages: ChatMessage[]; text: string; error?: string }

function parseArgs(raw: string): { ok: true; value: Record<string, any> } | { ok: false; error: string } {
  try {
    const v = JSON.parse(raw || '{}')
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'tool input must be a JSON object' }
    return { ok: true, value: v }
  } catch (_invalidToolJson) { return { ok: false, error: 'tool input is invalid JSON' } }
}

/** Run one turn of the ReAct loop. Never throws for tool failures; model/transport failures end with `error`. */
export async function runAgent(opts: AgentRunOptions): Promise<AgentRunResult> {
  const maxSteps = Math.max(1, opts.maxSteps ?? 24)
  const emit = (e: AgentEvent) => { try { opts.onEvent?.(e) } catch (_listenerError) { /* UI listeners never break the loop */ } }
  const messages = [...opts.messages]
  const byName = new Map(opts.tools.map((t) => [t.name, t]))
  const specs = (names?: string[]) => opts.tools.filter((t) => !names || names.includes(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
  let lastText = ''
  const abort = opts.signal ?? new AbortController().signal
  const end = (reason: EndReason, steps: number, error?: string): AgentRunResult => { emit({ type: 'finish', reason, steps, error }); return { reason, steps, messages, text: lastText, error } }
  for (let step = 1; step <= maxSteps; step++) {
    if (abort.aborted) return end('cancelled', step - 1)
    emit({ type: 'step-start', step })
    let out: StepOutput
    try {
      const last = step === maxSteps && opts.finalTools?.length
      out = await opts.step({ system: opts.system, messages, tools: specs(last ? opts.finalTools : undefined), signal: abort, onDelta: (text) => emit({ type: 'text-delta', step, text }), step })
    } catch (error: any) {
      if (abort.aborted) return end('cancelled', step)
      return end('error', step, String(error?.message || error))
    }
    lastText = out.text || lastText
    messages.push({ role: 'assistant', text: out.text || '', toolCalls: out.toolCalls })
    emit({ type: 'assistant', step, text: out.text || '', toolCalls: out.toolCalls, usage: out.usage, ms: out.ms, model: out.model })
    if (!out.toolCalls.length) return end('completed', step)
    const results: { id: string; content: string; isError?: boolean }[] = []
    let stop = false
    for (const call of out.toolCalls) {
      if (abort.aborted) { results.push({ id: call.id, content: 'cancelled by the user', isError: true }); continue }
      const t0 = Date.now()
      const tool = byName.get(call.name)
      const parsed = parseArgs(call.arguments)
      emit({ type: 'tool-start', step, id: call.id, name: call.name, args: parsed.ok ? parsed.value : call.arguments })
      let res: ToolOutput
      if (!tool) res = { content: `unknown tool ${call.name}; available: ${[...byName.keys()].join(', ')}`, isError: true }
      else if (!parsed.ok) res = { content: parsed.error, isError: true }
      else {
        const invalid = validateArgs(tool.inputSchema, parsed.value)
        if (invalid) res = { content: `invalid arguments: ${invalid}`, isError: true }
        else {
          const deadline = AbortSignal.timeout(tool.timeoutMs ?? opts.toolTimeoutMs ?? 120000)
          const signal = AbortSignal.any([abort, deadline])
          try {
            const r = await Promise.race([
              Promise.resolve(tool.execute(parsed.value, { signal, callId: call.id, emit: (event) => emit({ type: 'tool-progress', step, id: call.id, name: call.name, event }) })),
              new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error(deadline.aborted ? `tool ${call.name} timed out` : 'cancelled by the user')), { once: true })),
            ])
            res = typeof r === 'string' ? { content: r } : r
          } catch (error: any) { res = { content: String(error?.message || error), isError: true } }
        }
      }
      const content = truncate(res.content ?? '', opts.maxToolOutput ?? 24000)
      results.push({ id: call.id, content, isError: !!res.isError })
      emit({ type: 'tool-end', step, id: call.id, name: call.name, ok: !res.isError, content, meta: res.meta, ms: Date.now() - t0 })
      if (!res.isError && opts.stopTools?.includes(call.name)) stop = true
    }
    messages.push({ role: 'user', toolResults: results })
    if (abort.aborted) return end('cancelled', step)
    if (stop) return end('stopped', step)
  }
  return end('max-steps', maxSteps)
}
