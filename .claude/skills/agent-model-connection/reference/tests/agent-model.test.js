// agent-model 单元测试模板（node:test）：本地 http 模拟 OpenAI 兼容接口，验证配置 / 加密 Key / 联网开关 / 测试连接 / 任务网关 / 测试替身
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const am = require('../electron/agent-model');

test('agent-model', async () => {
  let hits = 0;
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    hits++;
    if (req.headers.authorization !== 'Bearer k-1') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"bad"}}'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const store = { ai: { llm: {}, allowNetwork: false } };
    const conn = new am.ModelConnection({ getConfig: () => store.ai, log: { info() {}, warn() {} }, userAgent: 'demo/1' });
    assert.strictEqual(conn.status().ok, false); // 不默认任何服务商
    const { patch } = am.sanitizePatch(conn, { llm: { protocol: 'openai', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'm1', apiKey: 'k-1' } });
    store.ai = { ...store.ai, ...patch, llm: { ...store.ai.llm, ...patch.llm } };
    assert.strictEqual((await conn.chat({ user: 'x' })).code, 'NOT_CONFIGURED'); // 未允许联网：不发请求
    assert.strictEqual(hits, 0);
    assert.ok((await conn.test({ once: true })).ok); // 仅本次测试连接
    store.ai.allowNetwork = true;
    const gw = new am.TaskGateway({ connection: conn, log: { info() {}, warn() {} } }).register({ ping: { label: 'Ping', system: 's', user: () => 'ping' } });
    assert.strictEqual((await gw.require('ping', {})).text, 'OK');
  } finally { srv.close(); }
});
