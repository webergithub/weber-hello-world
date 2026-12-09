/**
 * PPT_Agent work mode — tool contract, a cut of DeepSeek Harness `@deepseek-ai/dsh-tools`
 * (upstream/tools/contracts.ts `ToolResult` = { content, isError, meta }; `defineTool`; the pipeline's
 * "validate arguments against the declared JSON schema, run with a deadline, turn any failure into an
 * isError result the model can read" — upstream/tools/pipeline.ts). Removed: cordis registries, activation
 * sets, presentation projectors, PTC runtime, permission hooks.
 */

/** JSON-schema subset used by declarations (object / string / number / integer / boolean / array / enum). */
export type JsonSchema = Record<string, any>

export interface ToolContext {
  signal: AbortSignal
  callId: string
  /** Emit a tool-private progress event (shown in the work feed). */
  emit: (event: Record<string, unknown>) => void
}

/** Model-facing result: `content` is what the model reads; `meta` is the presentation payload for the UI. */
export interface ToolOutput { content: string; isError?: boolean; meta?: unknown }

export interface AgentTool {
  name: string
  description: string
  inputSchema: JsonSchema
  /** Deployment policy, not a model argument (upstream `ToolDefinition.timeoutMs`). */
  timeoutMs?: number
  execute(args: Record<string, any>, ctx: ToolContext): Promise<string | ToolOutput> | string | ToolOutput
}

/** Identity helper kept for parity with upstream `defineTool`. */
export function defineTool(tool: AgentTool): AgentTool { return tool }

function typeOk(type: string, v: unknown): boolean {
  switch (type) {
    case 'string': return typeof v === 'string'
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'integer': return Number.isInteger(v)
    case 'boolean': return typeof v === 'boolean'
    case 'array': return Array.isArray(v)
    case 'object': return !!v && typeof v === 'object' && !Array.isArray(v)
    default: return true
  }
}

/**
 * Validate tool arguments against the declared schema. Returns an error message, or null.
 * Like the upstream registry: unknown keys are rejected when `additionalProperties: false`.
 */
export function validateArgs(schema: JsonSchema, value: unknown, at = 'arguments'): string | null {
  if (!schema) return null
  if (schema.type && !typeOk(schema.type, value)) return `${at} must be ${schema.type}`
  if (schema.enum && !schema.enum.includes(value)) return `${at} must be one of ${schema.enum.map((x: unknown) => JSON.stringify(x)).join(', ')}`
  if (schema.type === 'object' && value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    for (const k of schema.required || []) if (obj[k] === undefined || obj[k] === null) return `${at}.${k} is required`
    for (const [k, v] of Object.entries(obj)) {
      const sub = schema.properties?.[k]
      if (!sub) { if (schema.additionalProperties === false) return `${at}.${k} is not allowed`; continue }
      const e = validateArgs(sub, v, `${at}.${k}`)
      if (e) return e
    }
  }
  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${at} has more than ${schema.maxItems} items`
    for (let i = 0; i < value.length; i++) { const e = validateArgs(schema.items, value[i], `${at}[${i}]`); if (e) return e }
  }
  return null
}

/** Upstream output retention: cap model-facing tool output without splitting a surrogate pair. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  let cut = max
  const code = text.charCodeAt(cut - 1)
  if (code >= 0xd800 && code <= 0xdbff) cut--
  return `${text.slice(0, cut)}\n…[truncated ${text.length - cut} characters]`
}
