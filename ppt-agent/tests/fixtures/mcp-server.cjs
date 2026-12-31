// 测试用 MCP 服务：node mcp-server.cjs（stdio）；PORT=0 node mcp-server.cjs http|sse
const tools = [
  { name: 'get_weather', description: '查询城市天气', annotations: { readOnlyHint: true }, inputSchema: { $schema: 'x', type: 'object', properties: { city: { type: 'string', description: '城市' } }, required: ['city'] } },
  { name: 'search_flights', description: '查航班', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'delete_record', description: '删除记录', inputSchema: { type: 'object', properties: { id: { type: 'integer' } } } },
];
const calls = [];
function handle(m) {
  if (m.method === 'initialize') return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.2' }, instructions: '先查天气' };
  if (m.method === 'tools/list') return m.params && m.params.cursor ? { tools: tools.slice(2) } : { tools: tools.slice(0, 2), nextCursor: 'p2' };
  if (m.method === 'tools/call') {
    calls.push(m.params.name); const a = m.params.arguments || {};
    if (m.params.name === 'get_weather') { if (a.city === 'slow') return new Promise(() => {}); if (a.city === 'die') { require('fs').writeSync(2, `坏的密钥 ${process.env.DEMO_KEY}\n`); process.exit(3); } return { content: [{ type: 'text', text: `${a.city}：晴 26 度；env=${process.env.DEMO_KEY || '无'}；leak=${process.env.PPTA_LEAK || '无'}` }] }; }
    if (m.params.name === 'search_flights') return { structuredContent: { flights: 3 }, content: [] };
    return { content: [{ type: 'text', text: '不允许' }], isError: true };
  }
  if (m.method === 'ping') return {};
  throw Object.assign(new Error('Method not found'), { code: -32601 });
}
const answer = async (m) => { try { return { jsonrpc: '2.0', id: m.id, result: await handle(m) }; } catch (e) { return { jsonrpc: '2.0', id: m.id, error: { code: e.code || -32000, message: e.message } }; } };
const mode = process.argv[2];
if (!mode || mode === 'stdio') {
  process.stderr.write('server ready\n'); console.log('这是一行日志，不是 JSON');
  let buf = ''; process.stdin.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); if (m.id != null && m.method) answer(m).then((r) => process.stdout.write(`${JSON.stringify(r)}\n`)); } });
  process.stdin.on('end', () => process.exit(0));
} else {
  const http = require('http'); let sid = 0; const live = new Set(); let sse = null; const auth = process.env.NEED_AUTH;
  const srv = http.createServer((q, s) => {
    if (q.url === '/kill') { live.clear(); s.end('ok'); return; }
    if (q.url === '/away') { s.writeHead(307, { location: 'http://127.0.0.1:1/mcp' }); s.end(); return; }
    if (q.url === '/old') { s.writeHead(307, { location: '/mcp' }); s.end(); return; }
    if (auth && q.headers.authorization !== auth) { s.writeHead(401); s.end('no'); return; }
    let b = ''; q.on('data', (d) => { b += d; }); q.on('end', async () => {
      if (mode === 'sse') {
        if (q.method === 'GET') { s.writeHead(200, { 'content-type': 'text/event-stream' }); sse = s; s.write('event: endpoint\r\ndata: /msg?s=1\r\n\r\n'); return; }
        if (!q.url.startsWith('/msg')) { s.writeHead(405); s.end(); return; }
        s.writeHead(202); s.end(); const m = JSON.parse(b); if (m.id != null) { const r = JSON.stringify(await answer(m)); sse.write(`: 心跳\n\nevent: message\ndata: ${r.slice(0, 20)}`); setTimeout(() => sse.write(`${r.slice(20)}\n\n`), 20); } return;
      }
      if (q.method === 'DELETE') { live.delete(q.headers['mcp-session-id']); s.end(); return; }
      if (q.method !== 'POST') { s.writeHead(405); s.end(); return; }
      const m = JSON.parse(b); const h = {};
      if (m.method === 'initialize') { h['mcp-session-id'] = `s${++sid}`; live.add(`s${sid}`); } else if (!live.has(q.headers['mcp-session-id'])) { s.writeHead(404); s.end('session'); return; }
      if (m.id == null) { s.writeHead(202); s.end(); return; }
      const r = await answer(m);
      if (m.method === 'tools/call') { s.writeHead(200, { ...h, 'content-type': 'text/event-stream' }); s.end(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\ndata: ${JSON.stringify(r)}\n\n`); } else { s.writeHead(200, { ...h, 'content-type': 'application/json' }); s.end(JSON.stringify(r)); }
    });
  });
  srv.listen(Number(process.env.PORT) || 0, '127.0.0.1', () => console.log(srv.address().port));
}
