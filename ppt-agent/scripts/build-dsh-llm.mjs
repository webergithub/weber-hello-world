// 把 vendor/dsh-llm（DeepSeek Harness 的大模型接入层源码 + PPT_Agent 的精简适配器）编译成主进程使用的 CommonJS：
// electron/core/agent-model/transport.cjs（已提交；修改 vendor 后运行 npm run build:dsh 重新生成）。
// v3.22：vendor/dsh-agent（DeepSeek Harness 的 Agent 循环 / 工具契约 / todo / web 工具移植）→ electron/core/agent-model/agent-loop.cjs。
import { build } from 'rolldown'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const v = (p) => path.join(root, 'vendor/dsh-llm', p)
await build({
  input: v('index.ts'),
  platform: 'node',
  resolve: { alias: {
    '@deepseek-ai/dsh-llm': v('src/shims/dsh-llm.ts'),
    '@deepseek-ai/dsh-brand': v('upstream/brand/index.ts'),
  } },
  output: {
    file: path.join(root, 'electron/core/agent-model/transport.cjs'), format: 'cjs', sourcemap: false,
    banner: '/* 由 scripts/build-dsh-llm.mjs 从 vendor/dsh-llm 生成，请勿手工修改。包含 DeepSeek Harness（MIT，Copyright (c) 2026 DeepSeek）与 eventsource-parser（MIT）的代码。 */',
  },
})
console.log('built electron/core/agent-model/transport.cjs')
await build({
  input: path.join(root, 'vendor/dsh-agent/src/index.ts'),
  platform: 'node',
  output: {
    file: path.join(root, 'electron/core/agent-model/agent-loop.cjs'), format: 'cjs', sourcemap: false,
    banner: '/* 由 scripts/build-dsh-llm.mjs 从 vendor/dsh-agent 生成，请勿手工修改。包含 DeepSeek Harness（MIT，Copyright (c) 2026 DeepSeek）、turndown（MIT）、@joplin/turndown-plugin-gfm（MIT）与 domino（BSD-2-Clause）的代码。 */',
  },
})
console.log('built electron/core/agent-model/agent-loop.cjs')
