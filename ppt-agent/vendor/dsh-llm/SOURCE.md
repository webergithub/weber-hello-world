# vendor/dsh-llm — DeepSeek Harness 大模型接入层（拷贝复用）

- 来源：https://github.com/deepseek-ai/deepseek-harness ，commit `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（2026-11-04），MIT License（见 `LICENSE`，Copyright (c) 2026 DeepSeek）。
- `upstream/` 下为**原样拷贝**的文件（未修改）：
  - `llm-deepseek/`：`messages-api.ts`、`transport.ts`、`sse.ts`、`translate.ts`、`replay.ts`、`wire-types.ts`、`defaults.ts`（packages/llm/llm-deepseek/src）
  - `llm/error.ts`、`llm/brand.ts`（packages/llm/llm/src）；`llm/llm-error.ts` 为 packages/llm/llm/src/index.ts 第 80–131 行（`LlmErrorOptions` / `LlmError`）的原样摘录，另补了 import 与本地 `LlmFailure` 类型声明
  - `timeout/index.ts`（packages/util/timeout/src/index.ts）、`brand/index.ts`（packages/util/brand/src/index.ts）
- `src/` 为 PPT_Agent 的适配代码：
  - `shims/dsh-llm.ts`：代替 `@deepseek-ai/dsh-llm`，只导出拷贝文件用到的符号
  - `retry.ts`：重试默认值来自 `packages/llm/llm/src/retry-policy.ts`，`localDelay` 原样来自 `packages/llm/llm-retry/src/index.ts`
  - `client.ts`：按 `packages/llm/llm-deepseek/src/adapter.ts` 的 `generate()` / `request()` 裁剪出的纯文本客户端（去掉 cordis 插件装配、Files API / 图片、请求扩展、工具调用、账号鉴权；增加整次请求的重试）
  - `openai.ts`（v3.15）：OpenAI Chat Completions 兼容协议的流式请求，复用上面同一套看门狗 / SSE 分帧 / 错误分类 / 重试；`providers.ts`：常见服务商预设（只用于界面一键填入，不作为默认值）。PPT_Agent 不默认任何服务商，只复用 Harness 的连接框架。
- 构建：`npm run build:dsh`（`scripts/build-dsh-llm.mjs`，rolldown）→ `electron/core/agent-model/transport.cjs`（已提交，主进程直接 require）。`eventsource-parser`（MIT）一并打包进去。
- 升级：重新拷贝 `upstream/` 中的文件后运行 `npm run build:dsh` 与 `npm test`。
