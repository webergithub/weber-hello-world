# vendor/dsh-agent — DeepSeek Harness Agent 框架（移植复用，v3.22）

- 来源：https://github.com/deepseek-ai/deepseek-harness ，commit `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`，MIT License（见 `LICENSE`，Copyright (c) 2026 DeepSeek）。
- `upstream/` 为**原样拷贝**（未修改，作为移植依据，不参与编译）：
  - `agent-loop/`：packages/agent/agent-loop/src（`agent.ts` ReAct 循环、`assistant-stream.ts`、`constants.ts`、`inbox.ts`、`runtime-context.ts`、`index.ts`）
  - `tools/`：packages/tools/tools/src 的 `contracts.ts`、`pipeline.ts`、`batch.ts`、`executor.ts`
  - `tool-todo/`：packages/tools/tool-todo/src（`todo_write`）
  - `tool-web/`：packages/tools/tool-web/src（`web_fetch` / `web_search`、`trust.ts`）
  - `web-fetch-http/`：packages/web/web-fetch-http/src 的 `policy.ts`、`provider.ts`
- `src/` 为 PPT智能体 的移植代码（去掉 cordis 插件装配、会话日志 / 回放、inbox、压缩、权限钩子、PTC 运行时）：
  - `loop.ts`：`runAgent` —— 每一步把完整对话 + 工具声明发给模型；有工具调用就逐个执行、把结果作为下一条 user 消息（tool_result）再进入下一步；结束原因 completed / max-steps / cancelled / error / stopped（交付工具成功）。工具失败以 `isError` 结果回给模型，不中断。
  - `tools.ts`：`ToolResult { content, isError, meta }` 契约、JSON Schema 参数校验、输出截断（不拆代理对）、超时为部署策略。
  - `todo.ts`：`todo_write`，`describe` / `toTodoList` 与上游一致。
  - `web.ts`：`web_fetch`（turndown + GFM、隐藏内容移除、表格规则、`exceedsConversionDepth`、`EXTERNAL_WEB_CONTENT_NOTICE`、http/https、无凭据、URL 长度、同源重定向、内容类型 / 字符集）与 `web_search`（用户设置的搜索地址，JSON 或 HTML 结果）。
- 工具调用的传输：`vendor/dsh-llm/src/client.ts`（Messages 协议 `tools` / `tool_use` / `tool_result`，沿用上游 `translate.ts` 的 `block-end tool-call`）与 `openai.ts`（`tools` / `tool_calls` / `role: tool`）。
- 构建：`npm run build:dsh` → `electron/core/agent-model/agent-loop.cjs`（已提交；turndown / gfm / domino 一并打包）。
