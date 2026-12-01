---
name: agent-model-connection
description: 'The standard, reusable module for connecting any app or agent to a large language model (大模型连接 / AI 接口 / 模型配置). Use this skill whenever an app you build or change needs to call an LLM — summaries, extraction, classification, query expansion, chat, agents — or needs a model / API-key settings page, provider presets (DeepSeek, 通义千问, Kimi, 智谱, 豆包, OpenAI, Claude, Azure, Ollama, LM Studio), a "测试连接" button, an AI on/off switch, or per-feature model routing. Use it even when the user only says "接入大模型", "加 AI 功能", "让它调用 DeepSeek", "配置 API Key" or names one vendor: install this module instead of writing a vendor client directly, so every app shares one tested gateway and one settings UI.'
---

# agent-model-connection

One gateway for every model call, one settings panel for every app. Ships as working code in `assets/`
(Node ESM backend + React panel + tests), extracted from the 业界动态监测 app and following the
model-connection rules of the PPT agent / desktop-app UI conventions.

## Why a fixed module

Every app that talks to a model needs the same things: vendor presets, keys stored safely, a switch
that keeps the app offline until the user opts in, a test button that says *what* is wrong, a way to
turn the model off per feature, and graceful fallback when the model is unavailable. Rewriting this per
app produces subtly different behaviour and leaks (keys in front-end code, silent canned fallbacks).
Reusing this module keeps behaviour identical across apps and lets fixes land once.

## What it provides

- **Profiles** (多个连接): provider preset → editable name, protocol, base URL, model, timeout. One default.
- **Protocols**: OpenAI-compatible `/chat/completions` (DeepSeek, Qwen, Kimi, GLM, 豆包, OpenAI, Azure, Ollama, LM Studio…),
  Anthropic Messages via the official `@anthropic-ai/sdk` (server-side refusal fallback on the official API),
  and a local script protocol (stdin JSON → stdout text) for anything else.
- **Keys**: AES-256-GCM at rest, master key from the host (Electron `safeStorage` → `MC_MASTER_KEY`) or an owner-only key file.
  Write-only: the API and UI only ever see `hasKey`.
- **Opt-in network**: remote endpoints are not called until “允许连接模型接口” is on (confirm dialog lists the hosts).
  Local endpoints (localhost, script) work regardless.
- **Tasks**: the app registers each AI feature once (`defineTask`), gets a per-feature *使用大模型* switch and connection choice.
- **Uniform contract**: `run(task, input)` → `{ result, engine, ms, tokens }`, throws `ModelNotReady` (UI shows “去设置”);
  `tryRun()` returns `null` on any failure so callers fall back to an offline method. Abort signals pass to the HTTP call.
- **🔌 测试**: always clickable, tests the *unsaved* form, per-check results (地址与协议 / Key / 模型 / 网络 / 模型回复 / 耗时)
  with a 💡 fix hint; works while networking is off as an explicit one-time connection.
- **获取模型列表**, live **调用记录** (time, task, connection, ms, tokens, error + hint), test-mode engine (`mock()`).

## Install into a project

1. Copy the module (adjust target folders to the project layout):
   ```bash
   python3 <skill>/scripts/install.py <project-root> --server server/model-connection --web web/src/model-connection
   ```
   The script copies `assets/server/model-connection/*` and `assets/web/ModelConnectionPanel.tsx`, and the test
   into `tests/` (rewriting its import path). Copy verbatim — do not fork the files per app; improve them here instead.
2. Dependencies: Node ≥ 22 (uses `fetch`, `AbortSignal.any`), `express` (router), `@anthropic-ai/sdk` (Anthropic protocol only).
3. Wire the backend — see `references/integration.md` (server, Electron master key, events, migration).
4. Add the page: render `<ModelConnectionPanel …/>` on a page named **🔌 模型连接** in the app's 工具 / settings area,
   and make every “AI not configured” prompt jump there.
5. Run the bundled test (`node --test tests/model-connection.test.js`) — it uses a fake OpenAI server, no network.

For a non-Node backend, keep the same contract and REST shape (`references/integration.md` → “REST API”) so the
React panel works unchanged; port `index.js` logic, don't invent a different behaviour.

## Rules when using it

- **Never call a model client directly from a feature.** Define a task and call `mc.run` / `mc.tryRun`.
  A feature that has an offline method (extractive summary, rule-based parsing) uses `tryRun` and falls back;
  a feature that has none uses `run` and shows the `ModelNotReady` reason with a “去设置” button — never a canned
  template pretending to be AI output.
- **Never default to one vendor**, never embed a key, never send a key to the renderer or log it.
- **Prompts**: `system` holds the role and output format; `user(input)` builds the request text. Ask for JSON in the prompt
  and parse with `extractJson` (tolerates fences and prose). Keep inputs bounded (slice long texts) rather than relying on errors.
- **Model ids**: presets carry current ids; users can type any id. For Anthropic the default is `claude-opus-5-5`.
- **Opt-in**: keep `networkAllowed` default off. Enabling it shows the hosts that will receive content.
- **Long jobs**: pass the job's `AbortSignal` into `run` so 中止 stops the in-flight call; show calls in the job's
  live feed by subscribing to `mc.onCall`.
- **Test mode**: pass `mock: () => process.env.X === '1'` and give each task a `mock(input)` so UI and e2e tests run offline.

## Files

| Path | What |
| --- | --- |
| `assets/server/model-connection/index.js` | `createModelConnection`, `createModelRouter`, `ModelNotReady`, `extractJson` |
| `assets/server/model-connection/adapters.js` | OpenAI-compatible / Anthropic SDK / script adapters, model listing, error → hint |
| `assets/server/model-connection/presets.js` | provider presets and protocol labels |
| `assets/server/model-connection/secrets.js` | encrypted key store |
| `assets/web/ModelConnectionPanel.tsx` | the 模型连接 panel (profiles, test, feature routing, call log) |
| `assets/tests/model-connection.test.js` | offline tests (fake endpoint, script protocol, abort, encryption) |
| `references/integration.md` | wiring examples (Express, Electron, events, legacy migration, REST API) |
| `scripts/install.py` | copy the module into a project |

When you improve the module inside an app, copy the change back into `assets/` and bump `VERSION` in `index.js`,
so the next app gets it.
