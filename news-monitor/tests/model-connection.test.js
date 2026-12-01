// Unit tests for the agent-model-connection module, against a fake OpenAI-compatible server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModelConnection, extractJson } from '../server/model-connection/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-test-'));
let base; const seen = [];
const srv = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; });
  req.on('end', () => {
    seen.push({ url: req.url, auth: req.headers.authorization, body });
    if (req.headers.authorization !== 'Bearer sk-good') { res.writeHead(401); return res.end('{"error":"invalid api key"}'); }
    if (req.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"data":[{"id":"fake-1"},{"id":"fake-2"}]}'); }
    const j = JSON.parse(body);
    if (j.model !== 'fake-1') { res.writeHead(404); return res.end('model not found'); }
    const reply = j.messages[1].content === 'ping' ? 'OK' : '```json\n{"echo":' + JSON.stringify(j.messages[1].content) + '}\n```';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }], usage: { total_tokens: 42 } }));
  });
});
before(async () => { await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${srv.address().port}/v1`; });
after(() => srv.close());

const mk = () => createModelConnection({ dataDir: dir, mock: () => false })
  .defineTask('echo', { label: '回声', system: 's', user: (x) => x.text, parse: (t) => extractJson(t) });

test('not configured → ModelNotReady, tryRun returns null', async () => {
  const mc = mk();
  assert.equal(mc.status('echo').ready, false);
  await assert.rejects(mc.run('echo', { text: 'hi' }), (e) => e.code === 'MODEL_NOT_READY');
  assert.equal(await mc.tryRun('echo', { text: 'hi' }), null);
});

test('test() reports per-check results with hints, also for unsaved values', async () => {
  const mc = mk();
  const bad = await mc.test({ protocol: 'openai', baseUrl: base, model: 'fake-1' }, 'sk-wrong');
  assert.equal(bad.ok, false);
  assert.match(bad.checks.find((c) => c.name === '模型回复').hint, /Key/);
  const wrongModel = await mc.test({ protocol: 'openai', baseUrl: base, model: 'nope' }, 'sk-good');
  assert.match(wrongModel.checks.find((c) => c.name === '模型回复').hint, /模型名/);
  const good = await mc.test({ protocol: 'openai', baseUrl: base, model: 'fake-1' }, 'sk-good');
  assert.equal(good.ok, true, JSON.stringify(good.checks));
  assert.deepEqual(await mc.listModels({ protocol: 'openai', baseUrl: base }, 'sk-good'), ['fake-1', 'fake-2']);
});

test('profile + key: key is encrypted at rest and never in state; localhost needs no network switch', async () => {
  const mc = mk();
  const p = mc.saveProfile({ name: '测试', provider: 'custom', protocol: 'openai', baseUrl: base, model: 'fake-1' }, 'sk-good');
  const raw = fs.readFileSync(path.join(dir, 'model-connection.secrets.json'), 'utf8');
  assert.ok(!raw.includes('sk-good'), 'key must not be stored in plain text');
  assert.ok(!JSON.stringify(mc.getState()).includes('sk-good'), 'key must not be returned');
  assert.equal(mc.getState().profiles[0].hasKey, true);
  const r = await mc.run('echo', { text: 'hello' });
  assert.deepEqual(r.result, { echo: 'hello' });
  assert.equal(r.tokens, 42);
  assert.equal(mc.calls()[0].ok, true);
  assert.equal(p.local, true);
});

test('remote endpoints need the network switch; feature switch disables a task', async () => {
  const mc = mk();
  const remote = mc.saveProfile({ name: '远程', protocol: 'openai', baseUrl: 'https://api.example.invalid/v1', model: 'm' }, 'sk-x');
  mc.setConfig({ defaultProfile: remote.id });
  assert.equal(mc.status('echo').reason, '未允许连接模型接口');
  mc.setConfig({ networkAllowed: true });
  assert.equal(mc.status('echo').ready, true);
  mc.setConfig({ features: { echo: { enabled: false } } });
  assert.equal(mc.status('echo').reason, '此功能已关闭大模型');
  mc.setConfig({ features: { echo: { enabled: true, profileId: mc.getState().profiles[0].id } } });
  assert.equal(mc.status('echo').ready, true);
  assert.deepEqual(mc.getState().hosts, ['api.example.invalid']);
});

test('local script protocol', async () => {
  const mc = mk();
  const script = path.join(dir, 'llm.mjs');
  fs.writeFileSync(script, 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(JSON.stringify({echo:"script:"+j.user}))})');
  const p = mc.saveProfile({ name: '脚本', protocol: 'command', command: `"${process.execPath}" "${script}"` });
  mc.setConfig({ features: { echo: { profileId: p.id } } });
  const r = await mc.run('echo', { text: 'abc' });
  assert.deepEqual(r.result, { echo: 'script:abc' });
});

test('abort stops an in-flight call', async () => {
  const mc = mk();
  const slow = http.createServer(() => { /* never answers */ }); await new Promise((ok) => slow.listen(0, '127.0.0.1', ok));
  const p = mc.saveProfile({ name: '慢', protocol: 'openai', baseUrl: `http://127.0.0.1:${slow.address().port}/v1`, model: 'm' }, 'k');
  mc.setConfig({ features: { echo: { profileId: p.id } } });
  const ac = new AbortController(); setTimeout(() => ac.abort(), 200);
  const t0 = Date.now();
  await assert.rejects(mc.run('echo', { text: 'x' }, { signal: ac.signal }));
  assert.ok(Date.now() - t0 < 3000);
  slow.closeAllConnections(); slow.close();
});
