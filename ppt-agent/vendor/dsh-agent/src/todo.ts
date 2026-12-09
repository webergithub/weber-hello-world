/**
 * `todo_write` — port of DeepSeek Harness `@deepseek-ai/dsh-tool-todo` (upstream/tool-todo/index.ts).
 * Same description composition, same whole-list replacement semantics and the same `toTodoList`
 * validation; the per-agent session log is replaced by the `onWrite` callback (the work run stores the
 * latest list and the UI renders it).
 */
import { defineTool, type AgentTool } from './tools.ts'

export type TodoStatus = 'pending' | 'in_progress' | 'completed'
export interface TodoItem { content: string; status: TodoStatus }

const STATUSES = ['pending', 'in_progress', 'completed'] as const

const DESCRIPTION_HEAD =
  'Record and update a task list to plan multi-step work and show progress; skip it for trivial '
  + 'single-step tasks. Add one todo per concrete step before you start. '
const DESCRIPTION_PARALLEL =
  'While work remains, keep the todos being worked on `in_progress`, several only when work runs in parallel. '
const DESCRIPTION_SINGLE =
  'While work remains, keep exactly one todo `in_progress`. '
const DESCRIPTION_TAIL = 'Mark each todo `completed` as soon as it is done.'

export function describe(allowParallel: boolean): string {
  return DESCRIPTION_HEAD + (allowParallel ? DESCRIPTION_PARALLEL : DESCRIPTION_SINGLE) + DESCRIPTION_TAIL
}

export function toTodoList(raw: { content: string; status: string }[], allowParallel: boolean): TodoItem[] {
  const todos: TodoItem[] = []
  const seen = new Set<string>()
  let active = 0
  for (const item of raw) {
    const content = item.content.trim()
    if (content.length === 0) throw new Error('invalid todo: `content` must be a non-empty string')
    if (seen.has(content)) throw new Error(`invalid todos: duplicate content ${JSON.stringify(content)}`)
    seen.add(content)
    if (item.status === 'in_progress') active++
    todos.push({ content, status: item.status as TodoStatus })
  }
  if (!allowParallel && active > 1) throw new Error(`invalid todos: at most one task may be in_progress (got ${active})`)
  return todos
}

export function todoTool(opts: { allowParallel?: boolean; onWrite: (todos: TodoItem[]) => void }): AgentTool {
  const allowParallel = !!opts.allowParallel
  return defineTool({
    name: 'todo_write',
    description: describe(allowParallel),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['todos'],
      properties: {
        todos: {
          type: 'array',
          description: 'The COMPLETE task list, replacing any previous list.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['content', 'status'],
            properties: {
              content: { type: 'string', description: 'What the task is — a short imperative line.' },
              status: { type: 'string', enum: [...STATUSES], description: 'pending (not started) | in_progress (now) | completed (done).' },
            },
          },
        },
      },
    },
    execute(args) {
      const todos = toTodoList(args.todos, allowParallel)
      opts.onWrite(todos)
      const count = (s: TodoStatus) => todos.filter((t) => t.status === s).length
      return { content: `Updated todo list: ${count('pending')} pending, ${count('in_progress')} in progress, ${count('completed')} completed.`, meta: { todos } }
    },
  })
}
