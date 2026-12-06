---
name: agent-model-connection
description: '通用的大模型（LLM）连接与配置模块 agent-model —— 以后任何应用 / 功能要连接大模型（对话、总结、翻译、问答、抽取、生成、Agent），一律使用本模块与本规范，不要另写 HTTP 调用，也不要直接引入某家厂商的 SDK。Use whenever an app or feature needs to call an LLM / AI model (chat, summarize, translate, extract, RAG answer, generation, agents), add model settings (provider, API key, endpoint, model, test connection, 联网开关), per-feature AI switches or a call log, or wire AI tasks — Electron main process, Node / Express background services, React UIs. 复用 DeepSeek Harness（MIT）的连接框架：流式 SSE、空闲看门狗、错误分类、重试；只是复用框架，不依赖 DeepSeek 模型——支持任意 OpenAI 兼容或 Anthropic Messages 兼容接口（通义千问、智谱、Kimi、豆包、硅基流动、OpenAI、Claude、本机 Ollama 等）；不默认任何服务商；API Key 加密保存；默认不联网、需用户确认；随时可点的“🔌 测试”。'
---

# agent-model-connection · 大模型连接与配置（固定做法）

**任何需要连接大模型的地方都用本模块。** 不要在功能代码里直接 `fetch` 大模型接口、不要内置 API Key、不要默认某家服务商。
核心参考实现在 `reference/electron/agent-model/` 与 `reference/react/`（来自 PPT智能体 v3.20，已在生产使用并有单元测试 / 界面测试）；
`reference/node-host/` 是宿主扩展（来自业界动态监测 v0.3，按功能开关、调用记录、无 safeStorage 进程的加密、REST 路由）。

**不依赖 DeepSeek 模型**：transport 复用的是 DeepSeek Harness 的“连接框架”（SSE 分帧、看门狗、错误分类、重试），
请求一律发往用户配置的 `baseURL` 与 `model`；`status()` 在地址或模型为空时直接判定“未配置”，不会落到任何内置默认地址。
DeepSeek 只是服务商预设之一，和通义千问、Ollama 等并列，只用于一键填入。

| 文件 | 作用 |
|---|---|
| `reference/electron/agent-model/transport.cjs` | 连接框架（编译好的单文件，Node ≥ 20）：DeepSeek Harness 的 Messages 传输 + OpenAI 兼容传输、SSE 分帧、空闲看门狗、错误分类（AUTH / QUOTA / RATE_LIMIT / TIMEOUT / TRANSPORT …）、整次请求重试；`PROVIDERS` 服务商预设 |
| `reference/electron/agent-model/connection.js` | `ModelConnection`：读配置、状态检查、`chat()`、`test()`、`state()`；`sanitizePatch` / `publicConfig` |
| `reference/electron/agent-model/gateway.js` | `TaskGateway`：注册任务提示词，功能代码按任务调用；测试替身；可挂额外引擎（如脚本）；`parseJson`（对象与数组回复都能取） |
| `reference/electron/agent-model/keys.js` | API Key 加密（`box` = Electron `safeStorage` 或下面的 AES 盒；都没有时只编码） |
| `reference/node-host/aes-box.cjs` | 宿主扩展：与 safeStorage 同接口的 AES-256-GCM 加密盒，给 Node 后台服务 / Electron 子进程用 |
| `reference/node-host/service.cjs` | 宿主扩展：`createModelService` —— 按功能开关、调用记录 + `onCall` 事件、`status/run/require/state/setConfig/test`、Express 路由 |
| `reference/react/ModelSettings.jsx` + `model-settings.css` | 连接设置面板（受控组件，不依赖宿主模块） |
| `reference/tests/agent-model.test.js` | 单元测试模板（本地 http 模拟接口） |
| `reference/tests/agent-model-host.test.mjs` | 宿主扩展测试：两种协议（非 DeepSeek / 非 Anthropic 地址）、未联网不发请求、仅本次测试、Key 加密、功能开关、调用记录、数组 JSON、中止 |
| `reference/transport-src/` | transport 适配层源码（client / openai / providers，TypeScript）；上游原样代码见 DeepSeek Harness 仓库，许可证 `reference/LICENSE-deepseek-harness.txt` |
| `scripts/install.py` | 把核心 / 宿主扩展 / 界面复制进项目 |

## 1. 接入步骤（新应用）

1. 复制模块：`python3 <skill>/scripts/install.py <项目根目录> --core electron/core/agent-model [--host electron/core/agent-model-host] --ui src/agent-model`
   （或手工：`reference/electron/agent-model/` 整个复制到主进程 / 服务端代码中，`reference/react/ModelSettings.jsx` 复制到界面代码中，CSS 合入样式表，颜色用宿主的变量）。
   保留 `LICENSE-deepseek-harness.txt`（MIT 要求保留版权声明）。项目 `package.json` 是 `"type": "module"` 时，在复制到的目录里放 `{ "type": "commonjs" }`（脚本会自动放）。
2. 配置结构（宿主保存，默认全空、默认不联网）：
   ```js
   ai: { allowNetwork: false, llm: { provider: '', protocol: '', baseURL: '', model: '', apiKeyEnc: '', reasoningEffort: 'off' }, features: {} }
   ```
   `features` 是宿主扩展的按功能开关（`{ 任务名: false }` 表示该功能不用大模型）。
   不要给用户加“超时 / 最大 tokens”之类的设置项：默认不限制（`maxTokens` / `timeoutSec` 为 0）——OpenAI 兼容接口不发 `max_tokens`，由服务商按模型上限决定；Messages 协议必须带 `max_tokens`，未设置时 Anthropic 官方 32000、其他兼容接口 8192；请求没有整次超时，卡住由空闲看门狗（5 分钟无数据）结束，用户可随时“中止”。
3. 主进程创建连接与网关：
   ```js
   const am = require('./agent-model');
   const conn = new am.ModelConnection({ getConfig: () => config.ai, log, userAgent: `MyApp/${version}`,
     text: { name: '大模型', where: '设置 → 大模型', network: '允许连接内网大模型' } });
   conn.box = safeStorage;                                   // Electron：加密保存 Key（Node 服务见第 4 节）
   conn.fetchImpl = (u, o) => net.fetch(u, o);               // Electron：走系统代理
   const ai = new am.TaskGateway({ connection: conn, log, fake: () => process.env.MYAPP_FAKE_LLM === '1', fakeRun })
     .register({ summarize: { label: '文档总结', system: '…', maxTokens: 4096, user: (i) => i.text } });
   ```
4. 接口（IPC）只暴露这些：`aiState()` → `{ ...ai.engine(), llm: conn.state() }`；`aiSetConfig(patch)` → `setConfig({ ai: am.sanitizePatch(conn, patch).patch })`；`aiTest(form)` → `conn.test(form)`；`getConfig()` 里只给界面 `am.publicConfig(config.ai)`（只有 `hasApiKey`，没有 `apiKeyEnc`）。**界面传来的 `apiKeyEnc` / `hasApiKey` 一律丢弃，明文 `apiKey` 只在保存时加密一次。**
   用了宿主扩展时，直接用 `svc.state() / svc.setConfig() / svc.test()`（已按此规则实现）。
5. 功能代码只按任务调用：
   - 必须用大模型的功能：`const r = await ai.require('translate', input)`（不可用 / 失败时抛出带原因、指向设置位置的错误，界面直接 toast 并给“去设置”链接）。
   - 可选增强（失败也能继续）：`const r = await ai.run('expandQuery', input)`，`r.ok` 为假时走离线逻辑。
   - 需要 JSON：提示词要求“只输出 JSON”，用 `am.parseJson(r.text)` 取，并**校验**（只接受给定候选里的编号等）。
   - 长任务 / 可中止：传 `{ signal: abortController.signal }`，“⏹ 中止”调用 `abort()` 立即结束当前请求。
6. 设置界面用 `ModelSettings`（受控）：宿主持有表单与明文 Key 输入框，点“💾 保存”时提交；面板自带联网开关（打开二次确认，写明会把什么内容发到哪个地址）、服务商预设、协议、地址、模型、推理强度、Key（只写不读、可清除）、“🔌 测试”与逐项检查结果。宿主专有的设置（超时、输出上限、调用方式、提示词、功能开关、调用记录等）通过 `afterNetwork` 或面板下方自己的行加入。

## 2. 必须遵守的规则

- **不默认任何服务商**：地址、协议、模型默认为空；服务商预设（Anthropic、DeepSeek、通义千问、智谱、Kimi、豆包、硅基流动、OpenAI、本机 Ollama、自定义）只用于一键填入，都可修改。旧版本写入的默认值在“没有保存过 Key”时清空。
- **两种协议**：`openai`（Chat Completions 兼容，Bearer）与 `messages`（Anthropic Messages 兼容；非 anthropic.com 同时带 `x-api-key` 与 Bearer）；没选时按地址推断。本机地址（localhost / 127.0.0.1）可不填 Key。
- **默认不联网**：`allowNetwork` 为假时任何请求都不发（`chat` 返回 `NOT_CONFIGURED` / `NOT_ALLOWED`）；开关文案用宿主的说法（如“允许连接内网大模型”）。“🔌 测试”随时可点：未允许联网时确认“只为这次测试连接一次”（`test({ ..., once: true })`），不改开关。
- **Key 安全**：只存 `apiKeyEnc`（`safe:` / `b64:`），不写日志、不发界面、不进配置文件明文；代码里不得内置任何 Key。没有 safeStorage 的进程用 `node-host/aes-box.cjs`，不要停在 `b64:`。
- **超时 / 重试 / 中止**：不设整次超时（`timeoutSec` 默认 0），由空闲看门狗兜底；限流 / 服务繁忙按策略自动重试；用户中止立即生效。
- **测试**：用 `fake`（环境变量开启的测试替身）跑界面与流程测试，用本地 http 模拟接口跑协议测试（见模板）；两种协议都要测，未允许联网时必须断言“没有发出请求”。
- **界面**：失败提示带服务商错误码的中文说明与建议（Key 无效、额度不足、模型名不对、网络 / 代理不通）；测试结果显示接口地址与协议、Key、模型、联网、模型回复与耗时；不在界面堆说明文字（放帮助）。
- **一个应用只有一个连接配置**：所有大模型功能共用同一个 `ModelConnection` / `TaskGateway`，不要每个功能各配一套。按功能只做“用 / 不用大模型”的开关。

## 3. 改 transport

`transport.cjs` 由 DeepSeek Harness 的 `llm-deepseek`（原样拷贝的 upstream）+ 适配层（`transport-src/`）用 rolldown 打包而成。需要改动协议细节时修改适配层源码并重新打包（参考 PPT智能体 仓库 `scripts/build-dsh-llm.mjs` 与 `vendor/dsh-llm/SOURCE.md`），然后跑单元测试。不要修改上游原样拷贝的文件。

## 4. 宿主扩展：Node 后台服务 / Web 应用

**Electron 应用里，把后台服务直接放在主进程中运行**（不要用 `ELECTRON_RUN_AS_NODE` 子进程）：这样 `conn.box = safeStorage`、`conn.fetchImpl = net.fetch` 与 PPT智能体完全一致——`net.fetch` 走系统代理、信任 Windows 证书库（公司网络常用的 HTTPS 拦截证书），子进程里的 Node fetch 做不到，常见的“公司电脑连不上大模型”就是这个原因。
注意：`net.fetch` 返回的 `response.url` 可能为空，宿主自己的抓取代码要用 `response.url || 请求地址`。

纯 Node 服务（没有 Electron）里，没有 `safeStorage`、也没有 IPC，用 `reference/node-host/`：

```js
const am = require('./agent-model');
const { createAesBox } = require('./agent-model-host/aes-box.cjs');
const { createModelService } = require('./agent-model-host/service.cjs');

const conn = new am.ModelConnection({ getConfig: () => settings.ai, log, userAgent: `MyApp/${version}`, text: { where: '工具 → 模型连接', network: '允许连接大模型' } });
// 桌面版：主进程用 safeStorage 保护一个 32 字节主密钥，通过环境变量 MC_MASTER_KEY 传给子进程；否则用数据目录里仅本人可读的密钥文件
conn.box = createAesBox({ masterKey: process.env.MC_MASTER_KEY, keyFile: path.join(dataDir, '.mc-master.key') });
const gw = new am.TaskGateway({ connection: conn, log, fake: () => process.env.MYAPP_FAKE_LLM === '1', fakeRun }).register(PROMPTS);
const svc = createModelService({ connection: conn, gateway: gw, getConfig: () => settings.ai, saveConfig: (ai) => saveSection('ai', ai),
  tasks: { summarize: { label: '摘要', description: '每日新内容' } }, log });
app.use('/api/model', svc.router(express));      // GET /state · PUT /config · POST /test · GET /calls
svc.onCall((c) => sse.emit('model.call', c));     // 调用记录实时推给界面

await svc.require('summarize', input, { signal }); // 必须用：未配置 / 已关闭 → err.code = 'MODEL_NOT_READY'
const r = await svc.run('summarize', input);       // 可选增强：r.ok 为假时走离线逻辑
```

**AI 进度与交互日志**：调用时带上 `traceId`（界面生成的唯一 id），服务会按阶段发出 trace 事件——`request`（引擎 / 模型 / 地址、系统提示词、发送内容）、`stream`（流式回复，节流 200 ms）、`reply`（完整回复、耗时、请求 / 重试记录）；宿主解析后再补 `parse` / `done`。界面统一用一个组件显示：粗略进度条 + 默认折叠的“详情（交互日志）”。

```js
svc.onTrace((e) => sse.emit('ai.trace', e));                 // e = { traceId, phase, …, at }
const r = await svc.run('expandTerms', input, { traceId });   // 流式文字通过 connection.chat 的 onDelta 回调传出
```

Electron 主进程里运行同一个服务时，在加载服务前注入：`conn.box = safeStorage; conn.fetchImpl = (u, o) => net.fetch(u, o);`（业界动态监测通过 `globalThis.__nmDesktop` 传入）。
纯 Node 服务需要公司代理时，启动时设 `NODE_USE_ENV_PROXY=1`，由用户设置 `HTTPS_PROXY`。

界面：`ModelSettings` 放在“🔌 模型连接”页（或设置页的“大模型”分组）上，下面加宿主行：“功能使用”（每个任务一个“使用大模型”开关 + 状态）、“调用记录”（时间、功能、模型、结果、耗时、Tokens、错误 / 回复预览，用宿主的统一表格）。所有“AI 未配置”提示的“去设置”都跳到这一页。

## 5. 参考接入

- **PPT智能体 v3.20**：Electron 主进程直接用核心模块 + IPC（第 1 节）。
- **业界动态监测 v0.4.0**（仓库 `news-monitor/`）：Electron 主进程内运行 Express 服务（`safeStorage` + `net.fetch`），用宿主扩展（第 4 节）；`server/ai.js` 注册 4 个任务并把旧版配置一次性迁移成 `ai = { allowNetwork, llm, features }`；`web/src/pages/ModelPage.tsx` 是页面示例；`tests/skill-sync.test.js` 保证应用里的模块与本技能逐字一致。

## 6. 版本记录

- **2026-12（交互日志）**：`connection.chat` / `gateway.run` 支持 `onDelta`（流式文字回调，透传给 transport）；宿主服务 `run(task, input, { traceId })` 发出 trace 事件，`svc.onTrace(fn)` 订阅，`svc.trace(traceId, data)` 供宿主补充解析阶段。业界动态监测 v0.4.0 用它实现“AI 解析：粗略进度条 + 默认折叠的交互日志”。
- **2026-12（连接修正）**：
  - Anthropic 官方接口：推理“关闭”时不再发送 `thinking: {type: "disabled"}`（Claude Opus 5.5 / Sonnet 5.5 等当前模型会直接返回 400，导致连不上）；开启时用 `thinking: {type: "adaptive"}` + `output_config.effort`。其他 Messages 兼容接口（如 DeepSeek）保持原写法。
  - “🔌 测试”的 `maxTokens: 16` 会让推理模型（DeepSeek-R1、Qwen3、Claude 自适应思考）只思考不回答而判为失败：改为 OpenAI 兼容不限、Messages 1024，测试超时 90 秒。
  - 去掉默认限制：`maxTokens` / `timeoutSec` 默认 0（不限）；OpenAI 兼容不再默认发 `max_tokens: 4096`（新版 OpenAI 推理模型不接受该参数）；`gateway.require` 不再强加 120 秒超时。
  - transport 的改动只在适配层（`src/openai.ts`、`src/client.ts` 对应段），`transport-src/` 已同步；上游原样代码未改。
  - 测试：全部 9 个服务商预设按真实地址校验请求 URL / 头 / 请求体；真实调用 api.anthropic.com 验证到鉴权（错误 Key → “API Key 无效或没有权限”）。

- **合并版（2026-12）**：以 PPT智能体 的实现为核心（原样保留 transport / connection / gateway / keys / ModelSettings）；并入业界动态监测的宿主扩展（`node-host/`：AES 加密盒、按功能开关、调用记录、REST 路由）与测试；`parseJson` 修正：回复是对象数组（`[{…},{…}]`）时原匹配会取到 `{…},{…}` 而解析失败，现在按第一个 `{` 或 `[` 取完整 JSON（原写法保留为回退）。业界动态监测早先自写的多连接 / 自有传输 / 厂商 SDK 方案已废弃，不再使用。
- **PPT智能体 v3.20**：初版。
