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

test('abort stops an in-flight request immediately', async () => {
  const { svc } = setup({ provider: 'custom', protocol: 'openai', baseURL: `${base}/hang/v1`, model: 'm', apiKey: 'k-good' }, { allowNetwork: true });
  const ac = new AbortController(); setTimeout(() => ac.abort(), 200);
  const t0 = Date.now();
  const r = await svc.run('ping', {}, { signal: ac.signal });
  assert.equal(r.ok, false); assert.ok(r.aborted); assert.ok(Date.now() - t0 < 3000);
});

test('v0.2 settings migrate into ai = { allowNetwork, llm, features } and old DeepSeek defaults without a key are dropped', () => {
  const run = (dir) => execFileSync(process.execPath, ['--input-type=module', '-e', `import('${path.resolve('server/ai.js').replace(/\\/g, '/')}').then(async () => { const s = await import('${path.resolve('server/settings.js').replace(/\\/g, '/')}'); console.log(JSON.stringify(s.getSettings().ai)); })`], { env: { ...process.env, NM_DATA_DIR: dir, NM_AI_MOCK: '' } }).toString().trim().split('\n').pop();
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
