# Integration guide

## Contents
1. Backend wiring (Express)
2. Defining tasks
3. Calling from features
4. Live events and job feeds
5. Electron: protect keys with safeStorage
6. Migrating a legacy single-model setting
7. Front-end page
8. REST API (for ports to other stacks)

## 1. Backend wiring (Express)

```js
import express from 'express';
import { createModelConnection, createModelRouter } from './model-connection/index.js';

export const mc = createModelConnection({
  dataDir: DATA_DIR,                       // model-connection.json + model-connection.secrets.json live here
  log,                                     // (level, module, message, ctx) → app's single log file
  mock: () => process.env.MY_APP_AI_MOCK === '1',
});
app.use('/api/model', createModelRouter(mc, express));
```

Return the module's not-ready error to the UI with a recognisable code:

```js
if (e.code === 'MODEL_NOT_READY') return res.status(409).json({ error: e.message, code: 'MODEL_NOT_READY' });
```

## 2. Defining tasks

Register every AI feature once, at startup. `label` and `description` appear in 功能使用.

```js
import { extractJson } from './model-connection/index.js';

mc.defineTask('expandTerms', {
  label: '跟踪词解析', description: '新建主题时补全关键词',
  system: '你是业界情报分析助手……只输出 JSON。',
  user: ({ input }) => `关键词：${input}\n请输出 JSON：{"terms":[…]}`,
  parse: (t) => extractJson(t),
  mock: ({ input }) => ({ terms: [{ term: input }] }),
  maxTokens: 4000,
});
```

## 3. Calling from features

```js
// No offline method: surface the reason ("未配置 API Key", "未允许连接模型接口", "此功能已关闭大模型")
const { result, engine } = await mc.run('expandTerms', { input }, { signal, ctx: { topicId } });

// Has an offline method: fall back silently (the failure is logged as warn)
const ai = await mc.tryRun('summarize', { title, text }, { signal });
const summary = ai ? ai.result : extractiveSummary(text);
```

`mc.status(task)` → `{ ready, reason?, engine? }` for enabling buttons or showing the current engine.

## 4. Live events and job feeds

```js
mc.onCall((entry) => sse.emit('model.call', entry));   // entry: time, task, label, profile, model, ok, ms, tokens, error, hint, preview
```

In long jobs, also write a feed line per call (send → reply with ms / tokens) so the user sees the conversation live.

## 5. Electron: protect keys with safeStorage

The module encrypts keys with a 32-byte master key. In Electron, keep that master key in the OS keychain / DPAPI:

```js
// main process
import { app, safeStorage } from 'electron';
const f = path.join(app.getPath('userData'), 'master.key.enc');
let master;
if (fs.existsSync(f)) master = safeStorage.decryptString(fs.readFileSync(f));
else { master = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, safeStorage.encryptString(master)); }
// pass to the backend process (or to createModelConnection({ masterKey: master }) in-process)
spawn(process.execPath, [serverEntry], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MC_MASTER_KEY: master } });
```

If `safeStorage.isEncryptionAvailable()` is false (some Linux desktops), omit `MC_MASTER_KEY`; the module falls back to
an owner-only key file. `getState().keysHealthy === false` means the master key changed — the panel asks to re-enter keys.

## 6. Migrating a legacy single-model setting

```js
mc.importLegacy({ name, provider, protocol, baseUrl, model, timeoutSec, enabled }, legacyKey); // no-op when profiles exist
```

## 7. Front-end page

```tsx
import { ModelConnectionPanel } from './model-connection/ModelConnectionPanel';

<ModelConnectionPanel
  apiBase="/api/model"
  confirm={(m) => appConfirm(m)}                        // app's styled confirm dialog
  toast={(level, m) => appToast(level, m)}              // stored in 通知管理 like every toast
  subscribeCalls={(fn) => onServerEvent('model.call', fn)}
  renderCalls={(rows) => <DataTable id="model-calls" rows={rows} columns={callColumns} rowKey={(r) => r.id} />}
/>
```

The panel uses the design-system classes of the desktop-app UI conventions (`card`, `btn`, `btn primary`, `input`, `seg`,
`switch`, `tag`, `st st-ok/st-wait`, `callout`, `field`, `row`, `muted`, `small`, `section-rule`, `src-row`, `suggest-row`, `dot`).
Place it on a page titled **🔌 模型连接**, add a page “?” guide, and point every AI “去设置” button there.

## 8. REST API (for ports to other stacks)

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| GET | `/providers` | — | `{ providers: Preset[], protocols: {id: label} }` |
| GET | `/state` | — | `{ version, networkAllowed, defaultProfile, profiles[] (hasKey, local), features[] (name, label, description, enabled, profileId, status), hosts[], mock, keysHealthy }` |
| POST | `/profiles` | `{ profile, key? }` (`key: ''` clears) | saved profile |
| DELETE | `/profiles/:id` | — | state |
| PUT | `/config` | `{ networkAllowed?, defaultProfile?, features?: { [task]: { enabled?, profileId? } } }` | state |
| POST | `/test` | `{ profile, key? }` | `{ ok, checks: [{ name, ok, detail, hint }] }` |
| POST | `/models` | `{ profile, key? }` | `{ models: string[] }` |
| GET | `/calls` | — | recent calls, newest first |

Errors: `{ error, hint }` with status 400/500.
