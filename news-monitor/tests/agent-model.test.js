// agent-model (DeepSeek Harness transport + ModelConnection + TaskGateway) and the host extras, against local mock
// endpoints for BOTH protocols. Nothing here talks to DeepSeek: the module is provider-neutral.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const am = require('../server/agent-model');
const { createAesBox } = require('../server/agent-model-host/aes-box.cjs');
const { createModelService } = require('../server/agent-model-host/service.cjs');
const quiet = { info() {}, warn() {} };

const hits = [];
const sse = (res, events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(events.map(([ev, data]) => `${ev ? `event: ${ev}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('')); };
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    hits.push({ url: req.url, auth: req.headers.authorization, xkey: req.headers['x-api-key'], body: b });
    if (req.url.includes('/hang')) return; // never answers (abort test)
    const key = req.headers['x-api-key'] || (req.headers.authorization || '').replace('Bearer ', '');
    if (key !== 'k-good') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"invalid api key"}}'); }
    if (req.url.endsWith('/chat/completions')) {
      return sse(res, [[null, { choices: [{ delta: { content: 'OK' } }] }], [null, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 1 } }], [null, '[DONE]']]);
    }
    if (req.url.endsWith('/messages')) {
      return sse(res, [
        ['message_start', { type: 'message_start', message: { id: 'm1', type: 'message', role: 'assistant', model: 'any-model', content: [], stop_reason: null, usage: { input_tokens: 9, output_tokens: 0 } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '[{"a":1},{"b":2}]' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }],
        ['message_stop', { type: 'message_stop' }],
      ]);
    }
    res.writeHead(404); res.end('not found');
  });
});
let base;
before(async () => { await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`; });
after(() => { srv.closeAllConnections(); srv.close(); });

function setup(llm = {}, extra = {}) {
  const store = { ai: { allowNetwork: false, llm: {}, features: {}, ...extra } };
  const conn = new am.ModelConnection({ getConfig: () => store.ai, log: quiet, userAgent: 'test/1' });
  conn.box = createAesBox({ masterKey: crypto.randomBytes(32).toString('hex') });
  const gw = new am.TaskGateway({ connection: conn, log: quiet }).register({
    ping: { label: 'Ping', system: 's', user: () => 'ping' },
    list: { label: '列表', system: '只输出 JSON', user: () => 'list' },
  });
  const svc = createModelService({ connection: conn, gateway: gw, getConfig: () => store.ai, saveConfig: (n) => { store.ai = n; }, tasks: { ping: {}, list: {} }, log: quiet });
  if (Object.keys(llm).length) svc.setConfig({ llm });
  return { store, conn, gw, svc };
}

test('no vendor is preselected; nothing is sent until configured', async () => {
  const { svc, conn } = setup();
  assert.equal(conn.cfg().baseURL, ''); assert.equal(conn.cfg().provider, ''); assert.equal(conn.cfg().model, '');
  assert.equal(svc.status('ping').ready, false);
  const n = hits.length;
  assert.equal((await svc.run('ping')).ok, false);
  assert.equal(hits.length, n);
  assert.ok(am.PROVIDERS.some((p) => p.id === 'deepseek') && am.PROVIDERS.some((p) => p.id === 'ollama'), 'DeepSeek is only one preset among others');
});

test('OpenAI-compatible endpoint: network switch, once-only test, key sealed, call log, feature switch', async () => {
  const { store, svc, conn } = setup({ provider: 'custom', protocol: 'openai', baseURL: `${base}/v1`.replace('127.0.0.1', 'localhost'), model: 'any-model', apiKey: 'k-good' });
  // localhost needs no key, but we saved one: it must be sealed and never exposed
  assert.match(store.ai.llm.apiKeyEnc, /^safe:/);
  assert.ok(!JSON.stringify(store.ai).includes('k-good'));
  assert.ok(!JSON.stringify(svc.state()).includes('k-good') && !('apiKeyEnc' in svc.state().config.llm));
  const n = hits.length;
  assert.equal((await svc.run('ping')).ok, false, 'not allowed to connect yet');
  assert.equal(hits.length, n, 'no request while networking is off');
  const t = await svc.test({ once: true });
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.ok(t.checks.every((c) => c.ok));
  assert.equal(store.ai.allowNetwork, false, 'a one-time test does not flip the switch');
  svc.setConfig({ allowNetwork: true });
  const r = await svc.require('ping');
  assert.equal(r.text, 'OK');
  assert.equal(hits.at(-1).auth, 'Bearer k-good');
  assert.ok(hits.at(-1).url.endsWith('/v1/chat/completions'));
  assert.equal(JSON.parse(hits.at(-1).body).model, 'any-model');
  assert.equal(svc.calls()[0].ok, true);
  svc.setConfig({ features: { ping: false } });
  assert.equal(svc.status('ping').reason, '此功能已关闭大模型');
  await assert.rejects(svc.require('ping'), (e) => e.code === 'MODEL_NOT_READY');
  const bad = await conn.test({ apiKey: 'k-wrong', once: true });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'AUTH'); assert.ok(bad.hint);
});

test('Anthropic-Messages-compatible endpoint (non-Anthropic host) + JSON array replies', async () => {
  const { svc, gw } = setup({ provider: 'custom', protocol: 'messages', baseURL: base, model: 'any-model', apiKey: 'k-good' }, { allowNetwork: true });
  const r = await svc.require('list');
  assert.ok(hits.at(-1).url.endsWith('/messages'), hits.at(-1).url);
  assert.equal(hits.at(-1).xkey, 'k-good');
  assert.deepEqual(gw.parseJson(r.text), [{ a: 1 }, { b: 2 }]);
  assert.ok(svc.calls()[0].tokens > 0);
});

test('trace: run(task, input, { traceId }) reports request → stream → reply for the AI progress / interaction log', async () => {
  const { svc } = setup({ provider: 'custom', protocol: 'messages', baseURL: base, model: 'any-model', apiKey: 'k-good' }, { allowNetwork: true });
  const seen = []; const off = svc.onTrace((e) => seen.push(e));
  const r = await svc.run('list', null, { traceId: 'tr-1' });
  assert.equal(r.ok, true);
  const phases = seen.filter((e) => e.traceId === 'tr-1').map((e) => e.phase);
  assert.equal(phases[0], 'request'); assert.ok(phases.includes('reply'), phases.join(','));
  const req = seen.find((e) => e.phase === 'request'); assert.equal(req.system, '只输出 JSON'); assert.match(req.model, /any-model/);
  const rep = seen.find((e) => e.phase === 'reply'); assert.equal(rep.text, '[{"a":1},{"b":2}]'); assert.equal(rep.ok, true);
  const n = seen.length; await svc.run('list'); assert.equal(seen.length, n, 'no trace events without a traceId');
  off();
});

test('abort stops an in-flight request immediately', async () => {
  const { svc } = setup({ provider: 'custom', protocol: 'openai', baseURL: `${base}/hang/v1`, model: 'm', apiKey: 'k-good' }, { allowNetwork: true });
  const ac = new AbortController(); setTimeout(() => ac.abort(), 200);
  const t0 = Date.now();
  const r = await svc.run('ping', {}, { signal: ac.signal });
  assert.equal(r.ok, false); assert.ok(r.aborted); assert.ok(Date.now() - t0 < 3000);
});

test('v0.2 settings migrate into ai = { allowNetwork, llm, features } and old DeepSeek defaults without a key are dropped', () => {
  const run = (dir) => execFileSync(process.execPath, ['--input-type=module', '-e', `import('${path.resolve('server/ai.js').replace(/\\/g, '/')}').then(async () => { const s = await import('${path.resolve('server/settings.js').replace(/\\/g, '/')}'); console.log(JSON.stringify(s.getSettings().ai)); })`], { env: { ...process.env, NM_DATA_DIR: dir, NM_AI_MOCK: '', NM_LOG_FILE: path.join(dir, 'NewsMonitor.log'), NM_SETTINGS_FILE: path.join(dir, 'NewsMonitor.settings.json'), NM_WORKSPACE_ROOT: path.join(dir, 'ws') } }).toString().trim().split('\n').pop();
  // v0.2: profile + key encrypted with the data-dir master key
  const d1 = fs.mkdtempSync(path.join(os.tmpdir(), 'am-mig-'));
  const mk = crypto.randomBytes(32); fs.writeFileSync(path.join(d1, '.mc-master.key'), mk.toString('hex'));
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', mk, iv); const data = Buffer.concat([c.update('k-old'), c.final()]);
  fs.writeFileSync(path.join(d1, 'model-connection.secrets.json'), JSON.stringify({ p1: `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}` }));
  fs.writeFileSync(path.join(d1, 'model-connection.json'), JSON.stringify({ networkAllowed: true, defaultProfile: 'p1', profiles: [{ id: 'p1', provider: 'qwen', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', timeoutSec: 90 }], features: { summarize: { enabled: false } } }));
  const a = JSON.parse(run(d1));
  assert.equal(a.allowNetwork, true); assert.equal(a.llm.provider, 'qwen'); assert.equal(a.llm.model, 'qwen-plus'); assert.match(a.llm.apiKeyEnc, /^safe:/);
  assert.deepEqual(a.features, { summarize: false });
  // v0.1 defaults (DeepSeek address) with no saved key → nothing preselected
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'am-mig-'));
  const b = JSON.parse(run(d2));
  assert.equal(b.llm.baseURL, undefined); assert.equal(b.allowNetwork, false);
});

test('relay gateway (New API / One API) upstream failures are explained, and errors name the saved connection', async () => {
  const { svc, conn } = setup({ provider: 'custom', protocol: 'openai', baseURL: 'https://relay.example.com/v1', model: 'gpt-4o-mini', apiKey: 'k' }, { allowNetwork: true });
  conn.fetchImpl = async () => new Response(JSON.stringify({ error: { message: 'upstream error: do request failed (request id: 202612021151)', type: 'new_api_error', param: '', code: 'do_request_failed' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  const t = await conn.test({});
  assert.equal(t.code, 'RELAY_UPSTREAM');
  assert.match(t.error, /中转服务连接上游模型失败（中转返回：upstream error: do request failed \(request id: 202612021151\)）/);
  assert.match(t.hint, /中转后台/);
  await assert.rejects(svc.require('ping'), (e) => /Ping失败（连接：relay\.example\.com · gpt-4o-mini · relay\.example\.com）：中转服务连接上游模型失败/.test(e.message));
  assert.match(svc.calls()[0].model, /gpt-4o-mini · relay\.example\.com/);
});

test('diagnose: test OK but real calls fail — shows saved vs tested request and the size effect', async () => {
  const store = { ai: { allowNetwork: true, llm: {}, features: {} } };
  const conn = new am.ModelConnection({ getConfig: () => store.ai, log: quiet, userAgent: 'test/1' });
  conn.box = createAesBox({ masterKey: crypto.randomBytes(32).toString('hex') });
  // a relay that answers small requests but fails large ones, and only accepts key k-test
  conn.fetchImpl = async (url, init) => {
    const key = (init.headers.authorization || '').replace('Bearer ', '');
    if (key !== 'k-test' || init.body.length > 3000) return new Response(JSON.stringify({ error: { message: 'upstream error: do request failed (request id: RID42)', type: 'new_api_error', code: 'do_request_failed' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    return new Response(sseOpenAIBody(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const gw = new am.TaskGateway({ connection: conn, log: quiet }).register({ big: { label: '大任务', system: 's', user: (i) => i.text } });
  const svc = createModelService({ connection: conn, gateway: gw, getConfig: () => store.ai, saveConfig: (n) => { store.ai = n; }, tasks: { big: {} }, log: quiet });
  svc.setConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: 'https://relay.example.com/v1', model: 'm1', apiKey: 'k-saved' } });
  const t = await svc.test({ apiKey: 'k-test' });            // tested with an unsaved key → OK
  assert.equal(t.ok, true);
  assert.equal(svc.calls()[0].label, '🔌 连接测试'); assert.equal(svc.calls()[0].unsaved, true); assert.equal(svc.calls()[0].requests[0].key, '…test');
  const d = await svc.diagnose({ task: 'big', input: { text: 'x'.repeat(5000) } });
  assert.equal(d.steps[0].ok, false, 'saved key fails even for a short request');
  assert.ok(d.compare.diff.some((x) => /API Key：测试 …test ≠ 实际 …aved/.test(x)), JSON.stringify(d.compare));
  svc.setConfig({ llm: { apiKey: 'k-test' } });              // save the tested key
  const d2 = await svc.diagnose({ task: 'big', input: { text: 'x'.repeat(5000) } });
  assert.equal(d2.steps[0].ok, true);
  assert.equal(d2.steps[1].ok, false, 'large real request still fails at the relay');
  assert.equal(d2.steps[1].requests.at(-1).requestId, 'RID42');
  assert.ok(d2.steps[1].requests.at(-1).bytes > 5000);
  assert.deepEqual(d2.compare.diff, []);
});

// ---------------------------------------------------------------- every preset, with its real address
// conn.fetchImpl captures the request (no network): URL, headers and body must be what each real service expects.
const sseOpenAIBody = () => `data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`;
const sseMessagesBody = () => [
  ['message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } }],
  ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }],
  ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }],
  ['message_stop', { type: 'message_stop' }],
].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');

const EXPECTED_URL = {
  anthropic: 'https://api.anthropic.com/v1/messages',
  deepseek: 'https://api.deepseek.com/anthropic/v1/messages',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  kimi: 'https://api.moonshot.cn/v1/chat/completions',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
  siliconflow: 'https://api.siliconflow.cn/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
  ollama: 'http://localhost:11434/v1/chat/completions',
};

for (const preset of am.PROVIDERS.filter((p) => p.baseURL)) {
  test(`preset ${preset.id}: connection test + task call reach ${EXPECTED_URL[preset.id] || preset.baseURL}`, async () => {
    const local = am.isLocal(preset.baseURL);
    const { svc, conn } = setup({ provider: preset.id, protocol: preset.protocol, baseURL: preset.baseURL, model: preset.models[0] || 'claude-opus-5-5', ...(local ? {} : { apiKey: 'k-real' }) }, { allowNetwork: true });
    const seen = [];
    conn.fetchImpl = async (url, init) => {
      seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(preset.protocol === 'messages' ? sseMessagesBody() : sseOpenAIBody(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const t = await svc.test({});
    assert.equal(t.ok, true, JSON.stringify(t));
    const r = await svc.require('ping');
    assert.equal(r.text, 'OK');
    for (const s of seen) {
      assert.equal(s.url, EXPECTED_URL[preset.id]);
      assert.equal(s.body.model, preset.models[0] || 'claude-opus-5-5');
      assert.equal(s.body.stream, true);
      if (preset.protocol === 'openai') {
        assert.ok(!('max_tokens' in s.body), 'no artificial output cap on OpenAI-compatible services');
        assert.equal(s.headers.authorization, local ? undefined : 'Bearer k-real');
      } else if (preset.id === 'anthropic') {
        assert.ok(!('thinking' in s.body), 'Claude: no thinking:disabled (rejected by current models)');
        assert.equal(s.headers['x-api-key'], 'k-real'); assert.equal(s.headers.authorization, undefined);
        assert.equal(s.headers['anthropic-version'], '2023-06-01');
      } else {
        assert.deepEqual(s.body.thinking, { type: 'disabled' });
        assert.equal(s.headers['x-api-key'], 'k-real'); assert.equal(s.headers.authorization, 'Bearer k-real');
      }
    }
    if (preset.protocol === 'messages') {
      assert.equal(seen[0].body.max_tokens, 1024, 'connection test leaves room for reasoning models');
      assert.equal(seen.at(-1).body.max_tokens, preset.id === 'anthropic' ? 32000 : 8192);
    }
  });
}

test('Claude with reasoning on: adaptive thinking + effort; no whole-request timeout by default', async () => {
  const { conn } = setup({ provider: 'anthropic', protocol: 'messages', baseURL: 'https://api.anthropic.com', model: 'claude-opus-5-5', reasoningEffort: 'high', apiKey: 'k' }, { allowNetwork: true });
  let body; conn.fetchImpl = async (u, init) => { body = JSON.parse(init.body); return new Response(sseMessagesBody(), { status: 200, headers: { 'content-type': 'text/event-stream' } }); };
  assert.equal((await conn.chat({ user: 'x' })).ok, true);
  assert.deepEqual(body.thinking, { type: 'adaptive' }); assert.deepEqual(body.output_config, { effort: 'high' });
  assert.equal(am.DEFAULTS.timeoutSec, 0); assert.equal(am.DEFAULTS.maxTokens, 0);
  // a slow (2.5 s) but healthy stream completes: no whole-request cut-off
  conn.fetchImpl = async () => new Response(new ReadableStream({ async start(c) { await new Promise((r) => setTimeout(r, 2500)); c.enqueue(new TextEncoder().encode(sseMessagesBody())); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  assert.equal((await conn.chat({ user: 'x' })).ok, true);
});
