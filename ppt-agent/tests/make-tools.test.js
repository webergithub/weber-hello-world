'use strict';
// 做 PPT：问答与工作的工具——工具调用、暂停、技能选用、MCP
const { test, assert, fs, path, tmp, P } = require('./helpers');

test('LLMWiki 问答与工作（v3.22）：工具调用（Messages / OpenAI 两种协议）、Harness Agent 循环、按模板生成 PPT、项目归类、联网工具的 URL 策略', async () => {
  const http = require('http');
  const crypto = require('crypto');
  const transport = require('../electron/core/agent-model/transport.cjs');
  const agentLoop = require('../electron/core/agent-model/agent-loop.cjs');
  const pb = require('../electron/core/make/pptbuild');
  const { AgentService } = require('../electron/core/service');
  delete process.env.PPTA_FAKE_LLM;
  // 1) Messages 协议：tools / tool_use / tool_result
  const bodies = [];
  const ev = (type, o) => `event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`;
  const srvM = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      const body = JSON.parse(b); bodies.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const start = ev('message_start', { message: { id: 'm1', type: 'message', role: 'assistant', model: 'mm', content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
      if (bodies.length === 1) res.end(start + ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tu_1', name: 'add', input: {} } }) + ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":2,' } }) + ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '"b":3}' } }) + ev('content_block_stop', { index: 0 }) + ev('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } }) + ev('message_stop', {}));
      else res.end(start + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '结果是 5' } }) + ev('content_block_stop', { index: 0 }) + ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }) + ev('message_stop', {}));
    });
  });
  await new Promise((r) => srvM.listen(0, '127.0.0.1', r));
  try {
    const opts = { baseURL: `http://127.0.0.1:${srvM.address().port}`, protocol: 'messages', apiKey: 'k', model: 'mm', maxTokens: 512 };
    const add = agentLoop.defineTool({ name: 'add', description: 'add', inputSchema: { type: 'object', required: ['a', 'b'], properties: { a: { type: 'number' }, b: { type: 'number' } } }, execute: (x) => String(x.a + x.b) });
    const evs = [];
    const r = await agentLoop.runAgent({ system: 's', messages: [{ role: 'user', text: '2+3' }], tools: [add], onEvent: (e) => evs.push(e.type),
      step: async (i) => { const o = await transport.complete(opts, { system: i.system, messages: i.messages, tools: i.tools, signal: i.signal }); return { text: o.text, toolCalls: o.toolCalls }; } });
    assert.strictEqual(r.reason, 'completed');
    assert.strictEqual(r.text, '结果是 5');
    assert.deepStrictEqual(bodies[0].tools[0], { name: 'add', description: 'add', input_schema: add.inputSchema });
    const m = bodies[1].messages;
    assert.deepStrictEqual(m[1].content.find((c) => c.type === 'tool_use'), { type: 'tool_use', id: 'tu_1', name: 'add', input: { a: 2, b: 3 } }, '回传 assistant 的 tool_use');
    assert.deepStrictEqual(m[2].content[0], { type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: '5' }] }, '工具结果作为 tool_result');
    assert.ok(evs.includes('tool-start') && evs.includes('tool-end') && evs[evs.length - 1] === 'finish');
  } finally { srvM.close(); }

  // 2) 循环：参数校验 / 未知工具 / 工具出错都回给模型；中止；最多步数
  const calls = [];
  const loopR = await agentLoop.runAgent({ system: '', messages: [{ role: 'user', text: 'x' }], maxSteps: 2,
    tools: [agentLoop.defineTool({ name: 't', description: '', inputSchema: { type: 'object', additionalProperties: false, required: ['n'], properties: { n: { type: 'integer' } } }, execute: (a) => { if (a.n === 0) throw new Error('boom'); return 'ok'; } })],
    step: async (i) => { calls.push(i.messages); return { text: '', toolCalls: [{ id: '1', name: 't', arguments: '{"n":"x"}' }, { id: '2', name: 'nope', arguments: '{}' }, { id: '3', name: 't', arguments: '{"n":0}' }, { id: '4', name: 't', arguments: '{bad' }] }; } });
  assert.strictEqual(loopR.reason, 'max-steps');
  const tr = calls[1][calls[1].length - 1].toolResults;
  assert.ok(tr.every((x) => x.isError) && /must be integer/.test(tr[0].content) && /unknown tool/.test(tr[1].content) && tr[2].content === 'boom' && /invalid JSON/.test(tr[3].content));
  const ac = new AbortController(); ac.abort();
  assert.strictEqual((await agentLoop.runAgent({ system: '', messages: [], tools: [], signal: ac.signal, step: async () => ({ text: '', toolCalls: [] }) })).reason, 'cancelled');
  assert.throws(() => agentLoop.toTodoList([{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'in_progress' }], false), /at most one/);
  // 联网工具：URL 策略与 HTML 转 Markdown（隐藏内容去掉）
  assert.throws(() => agentLoop.validateFetchUrl('file:///etc/passwd'), /only http and https/);
  assert.throws(() => agentLoop.validateFetchUrl('http://u:p@example.com/'), /credentials/);
  const md = agentLoop.htmlToMarkdown('<h2>标题</h2><p>正文</p><div style="display:none">隐藏</div><script>x()</script><table><tr><th>a</th></tr><tr><td>1</td></tr></table>');
  assert.ok(md.includes('## 标题') && md.includes('| a') && !md.includes('隐藏') && !md.includes('x()'));
  assert.ok(agentLoop.htmlToMarkdown('<div>'.repeat(600)).includes('unable to convert safely'));
  const web = http.createServer((req, res) => {
    if (req.url === '/r') { res.writeHead(302, { location: '/page' }); res.end(); return; }
    if (req.url === '/x') { res.writeHead(302, { location: 'http://example.com/' }); res.end(); return; }
    if (req.url.startsWith('/search')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ results: [{ title: '结果', url: 'http://a.test/1', content: '摘要' }] })); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<h1>页面</h1><p>内容</p>');
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${web.address().port}`;
    const wopts = { fetchImpl: (u, i) => fetch(u, i), searchUrl: `${base}/search?q={q}` };
    const sig = new AbortController().signal;
    const f = await agentLoop.webFetchTool(wopts).execute({ url: `${base}/r` }, { signal: sig });
    assert.ok(f.content.startsWith(agentLoop.EXTERNAL_WEB_CONTENT_NOTICE) && f.content.includes('# 页面') && f.meta.url.endsWith('/page'), '同源重定向');
    await assert.rejects(agentLoop.webFetchTool(wopts).execute({ url: `${base}/x` }, { signal: sig }), /another origin/);
    const s = await agentLoop.webSearchTool(wopts).execute({ query: '机场' }, { signal: sig });
    assert.ok(s.content.includes('http://a.test/1') && s.meta.results.length === 1);
  } finally { web.close(); }

  // 3) 按模板生成 PPT（版式 / 复用原页 / 表格 / 备注 / 分节），原文件不变
  const tpl = path.join(tmp, 'tpl-v322.pptx');
  fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), tpl);
  const hash = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
  const h0 = hash(tpl);
  const info = await pb.analyzeTemplate(tpl);
  assert.ok(info.layouts.length >= 5 && info.slides.length === 7 && info.slides[0].shapes.length);
  assert.match(pb.describeTemplate(info), /版式/);
  const out = path.join(tmp, 'v322-out.pptx');
  const built = await pb.buildDeck(tpl, { title: 'T', slides: [
    { layout: 'title', title: '封面 & <测试>', subtitle: '副标题', notes: '讲解\n第二行', section: 'A' },
    { layout: 'content', title: '要点', bullets: ['一', '  一点一', { text: '二', level: 0 }], section: 'B' },
    { layout: 'twoContent', title: '对比', bullets: ['左'], bullets2: ['右'] },
    { layout: 'content', title: '表格', table: { header: ['项', '值'], rows: [['a', '1']] } },
    { from: 2, title: '复用第二页' },
    { layout: 99, title: '不存在的序号用默认版式' },
  ] }, out);
  assert.strictEqual(built.slides, 6);
  assert.strictEqual(hash(tpl), h0, '模板不变');
  const ol = await pb.outline(out);
  assert.deepStrictEqual(ol.map((s) => s.title), ['封面 & <测试>', '要点', '对比', '表格', '复用第二页', '不存在的序号用默认版式']);
  assert.ok(ol[0].notes.includes('讲解') && ol[1].text.includes('一点一') && ol[2].text.includes('右'));
  const z = await require('../electron/core/base/zip').openZip(out);
  try {
    const names = z.names();
    assert.ok(!names.some((n) => /slides\/slide7\.xml/.test(n)), '原有页面不带入');
    const pres = await z.text('ppt/presentation.xml');
    assert.ok((pres.match(/<p:sldId /g) || []).length === 6 && /p14:section name="A"/.test(pres));
    assert.ok((await z.text('ppt/slides/slide4.xml')).includes('<a:tbl>'));
    assert.ok((await z.text('[Content_Types].xml')).includes('/ppt/slides/slide6.xml'));
  } finally { z.close(); }
  await assert.rejects(pb.buildDeck(tpl, { slides: [{ from: 50 }] }, path.join(tmp, 'bad.pptx')), /没有第 50 页/);
  await assert.rejects(pb.buildDeck(tpl, { slides: [{}] }, tpl), /不能与模板相同/);

  // 4) 服务：项目 + 工作模式（OpenAI 兼容协议的工具调用，脚本化的模拟大模型）
  const reqs = [];
  const srvO = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      const body = JSON.parse(b); reqs.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const d = (o) => `data: ${JSON.stringify(o)}\n\n`;
      const tc = (id, name, args) => d({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] } }] }) + d({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] });
      const n = reqs.length;
      if (n === 1) res.end(tc('c1', 'template_info', {}) + 'data: [DONE]\n\n');
      else if (n === 2) res.end(tc('c2', 'create_deck', { title: '机场方案', slides: [{ layout: 'title', title: '机场方案' }, { layout: 'content', title: '要点', bullets: ['a', 'b'], notes: '来源：测试' }] }) + 'data: [DONE]\n\n');
      else res.end(d({ choices: [{ delta: { content: '已生成 2 页。' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
    });
  });
  await new Promise((r) => srvO.listen(0, '127.0.0.1', r));
  const svc = new AgentService(path.join(tmp, 'data-v322'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    // 项目
    assert.deepStrictEqual(svc.wiki.projects().map((p) => p.name), ['default']);
    const { id: pid } = svc.wiki.projectSave({ name: '机场项目' });
    assert.throws(() => svc.wiki.projectSave({ name: '机场项目' }), /同名/);
    assert.throws(() => svc.wiki.projectDelete(1), /不能删除/);
    const q1 = await svc.wiki.query('过站保障', {});
    const q2 = await svc.wiki.query('行李', { projectId: pid });
    assert.strictEqual(q1.project_id, 1);
    assert.strictEqual(q2.project_id, pid);
    const q3 = await svc.wiki.query('追问一下', { threadId: q2.thread_id });
    assert.strictEqual(q3.project_id, pid, '追问留在原项目');
    assert.deepStrictEqual(svc.wiki.threads({ projectId: pid }).map((t) => t.id), [q2.thread_id]);
    svc.wiki.moveToProject({ threads: [q1.thread_id], projectId: pid });
    assert.strictEqual(svc.wiki.threads({ projectId: pid }).length, 2);
    // 挑选现有页面的记录与工作记录一样属于项目
    const g1 = svc.genHistorySave({ mode: 'match', desc: '行李系统', data: {} }), g2 = svc.genHistorySave({ mode: 'match', desc: '安检', data: {}, project_id: pid });
    const cnt = () => svc.wiki.projects().map((p) => p.runs);
    assert.deepStrictEqual(cnt(), [1, 1]);
    svc.wiki.moveToProject({ gens: [g1], projectId: pid }); assert.deepStrictEqual(cnt(), [0, 2]);
    svc.wiki.projectDelete(pid); assert.deepStrictEqual(cnt(), [2], '删除项目后移到 default');
    await svc.trash.restore([svc.trash.list().find((x) => x.kind === 'wikiProject').id]); assert.deepStrictEqual(cnt(), [0, 2], '还原项目时移回');
    svc.deck.historyDelete([g1, g2]);
    // 没有大模型时工作模式给出原因
    await assert.rejects(svc.workStart({ prompt: 'x', template: tpl }), /需要大模型/);
    svc.pptAgentSetConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${srvO.address().port}/v1`, model: 'm', apiKey: 'k' }, allowNetwork: true });
    await assert.rejects(svc.workStart({ prompt: 'x', template: path.join(tmp, '没有这个文件.pptx') }), /找不到/); // v3.42 起可以不上传 PPT，但选了的文件必须存在
    const finished = new Promise((res) => svc.on('work', (e) => { if (e.ev.type === 'finish') res(e); }));
    const { runId } = await svc.workStart({ prompt: '做一份机场方案', template: tpl, projectId: pid, mode: 'agent' });
    await assert.rejects(svc.workStart({ prompt: 'y', template: tpl, mode: 'agent' }), /进行中/);
    const fin = await finished;
    assert.strictEqual(fin.ev.status, 'done', JSON.stringify(fin.ev));
    const run = svc.work.run(runId);
    assert.strictEqual(run.project_id, pid);
    assert.strictEqual(run.answer, '已生成 2 页。');
    assert.strictEqual(run.outputs.length, 1, JSON.stringify(run.feed.filter((x) => x.type === 'tool')));
    assert.ok(fs.existsSync(run.outputs[0].path) && run.outputs[0].path.startsWith(path.join(svc.dataDir, 'work')), '输出在数据目录 work 下');
    assert.ok(fs.existsSync(path.join(svc.dataDir, run.dir, '工作记录.md')));
    assert.strictEqual(hash(tpl), h0, '上传的文件不变');
    assert.ok(reqs[0].tools.some((t) => t.function.name === 'create_deck') && !reqs[0].tools.some((t) => t.function.name === 'web_fetch'), '默认不提供联网工具');
    const m2 = reqs[1].messages;
    assert.ok(m2.some((x) => x.role === 'assistant' && x.tool_calls && x.tool_calls[0].function.name === 'template_info'));
    assert.ok(m2.some((x) => x.role === 'tool' && x.tool_call_id === 'c1' && /版式/.test(x.content)), '工具结果以 role: tool 回传');
    assert.ok(run.feed.some((x) => x.type === 'tool' && x.name === 'create_deck' && x.ok));
    assert.strictEqual(svc.wiki.projects().find((p) => p.id === pid).runs, 1);
    // 追问：在同一条记录上继续（带上之前的对话）
    reqs.length = 0;
    const fin2 = new Promise((res) => svc.on('work', (e) => { if (e.ev.type === 'finish') res(e); }));
    await svc.workStart({ runId, prompt: '再加一页总结' });
    await fin2;
    assert.ok(reqs[0].messages.filter((x) => x.role === 'user').length >= 2, '追问带上之前的对话');
    assert.strictEqual(svc.work.run(runId).turns.length, 2);
    assert.strictEqual(svc.work.run(runId).outputs.length, 2, '第二版');
    // 联网开关
    assert.throws(() => svc.work.setConfig({ searchUrl: 'ftp://x' }), /http/);
    svc.work.setConfig({ allowWeb: true, searchUrl: 'http://127.0.0.1:1/s?q={q}' });
    // 删除项目：内容移回 default
    const del = svc.wiki.projectDelete(pid);
    assert.ok(del.moved >= 2 && del.runs === 1);
    assert.strictEqual(svc.work.run(runId).project_id, 1);
    // v3.24：项目与工作记录先进回收站，还原时移回
    const tp = svc.trash.list().find((x) => x.kind === 'wikiProject');
    assert.ok(tp && tp.kindLabel === 'LLMWiki 项目');
    assert.strictEqual((await svc.trash.restore([tp.id])).ok, 1);
    assert.strictEqual(svc.work.run(runId).project_id, pid, '还原项目时内容移回');
    const runDir = path.join(svc.dataDir, svc.work.run(runId).dir);
    assert.ok(fs.existsSync(runDir));
    assert.strictEqual(svc.work.deleteRuns([runId]).deleted, 1);
    assert.ok(!fs.existsSync(runDir) && !svc.work.run(runId), '工作文件夹移到回收站');
    const tw = svc.trash.list().find((x) => x.kind === 'workRun');
    await svc.trash.restore([tw.id]);
    assert.ok(fs.existsSync(runDir) && svc.work.run(runId).outputs.length === 2, '还原工作记录与文件夹');
    assert.strictEqual(svc.work.deleteRuns([runId]).deleted, 1);
    await svc.trash.purge(svc.trash.list().filter((x) => x.kind === 'workRun').map((x) => x.id));
    assert.ok(!fs.existsSync(runDir) && !svc.trash.list().some((x) => x.kind === 'workRun'), '彻底删除');
    // 测试替身
    svc.pptAgentSetConfig({ allowNetwork: false });
    process.env.PPTA_FAKE_LLM = '1';
    const fin3 = new Promise((res) => svc.on('work', (e) => { if (e.ev.type === 'finish') res(e); }));
    const r3 = await svc.workStart({ prompt: '测试替身', template: tpl, mode: 'agent' });
    const e3 = await fin3;
    assert.strictEqual(e3.ev.status, 'done');
    assert.strictEqual(svc.work.run(r3.runId).outputs[0].slides, 5);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); srvO.close(); }
});

test('暂停真实的流式请求（v3.37）：暂停断开连接，继续重新请求，工作模式与问答得到完整回答', async () => {
  const http = require('http');
  const { AgentService } = require('../electron/core/service');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 15000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('等待超时'); await wait(20); } };
  let n = 0, cut = 0; // 奇数次请求：只发一半就停住；偶数次：完整回答
  const srv = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      const k = ++n; const d = (c, fin) => `data: ${JSON.stringify({ choices: [{ delta: { content: c }, ...(fin ? { finish_reason: 'stop' } : {}) }] })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.on('close', () => { if (!res.writableEnded) cut++; });
      if (k % 2) res.write(d('说到一半')); else res.end(d('完整的回答', true) + 'data: [DONE]\n\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const svc = new AgentService(path.join(tmp, 'data-v337b'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    svc.pptAgentSetConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'm', apiKey: 'sk-t' }, allowNetwork: true });
    const evs = []; let fin = null; svc.on('work', (e) => { evs.push(e.ev); if (e.ev.type === 'finish') fin = e; });
    const { runId } = await svc.workStart({ prompt: '问个问题', template: path.join(__dirname, 'fixtures/insight/模板-客户洞察.pptx'), mode: 'agent' });
    await until(() => evs.some((e) => e.type === 'delta' && /说到一半/.test(e.text)));
    svc.work.pause(); await until(() => svc.work.state().job.pausedAt); await until(() => cut === 1); await wait(200); assert.strictEqual(n, 1);
    svc.work.resume(); await until(() => n >= 2); await until(() => (svc.work.run(runId).feed || []).some((x) => x.text === '完整的回答') || evs.some((e) => e.type === 'feed' && e.item.text === '完整的回答'));
    assert.ok(!evs.some((e) => e.type === 'feed' && /一半/.test(e.item.text || '')), '中断的半截回答不进过程'); assert.ok(evs.filter((e) => e.type === 'delta-reset').length >= 2);
    if (!fin) svc.work.cancel(); await until(() => fin);
    // 问答
    const lib = path.join(tmp, 'v337b-lib'); fs.mkdirSync(lib, { recursive: true }); fs.copyFileSync(path.join(__dirname, 'fixtures/insight/白云年报摘录.docx'), path.join(lib, '白云年报摘录.docx'));
    const tid = svc.addTask(lib); svc.startTask(tid); await until(() => ['done', 'failed'].includes(svc.store.getTask(tid).status));
    await svc.wikiIngest({ mode: 'all' }); await until(() => !svc.wiki.job); svc.setConfig({ llmwiki: { ...(svc.config.llmwiki || {}), useAi: true } });
    if (n % 2) n++; const n0 = n, c0 = cut; const q = svc.wiki.query('白云机场年报', {}); await until(() => n === n0 + 1); await wait(100);
    svc.wiki.askAct('pause'); await until(() => cut === c0 + 1); await wait(150); assert.strictEqual(n, n0 + 1); svc.wiki.askAct('resume');
    assert.strictEqual((await q).answer, '完整的回答'); assert.strictEqual(n, n0 + 2);
  } finally { srv.closeAllConnections && srv.closeAllConnections(); srv.close(); svc.close(); }
});

test('问答与工作模式暂停（v3.37）：暂停立即中断请求、继续后重发、中止不留记录、暂停不计用时', async () => {
  const { pausable, track, Jobs } = require('../electron/core/base/jobs');
  const { AgentService } = require('../electron/core/service');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 15000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('等待超时'); await wait(20); } };
  assert.ok(Jobs);
  process.env.PPTA_FAKE_LLM = '1'; process.env.PPTA_FAKE_DELAY = '500';
  const svc = new AgentService(path.join(tmp, 'data-v337'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    // pausable：暂停中断、继续重发；失败原样返回；抛错原样抛出；中止
    const h = track(svc, 'wikiAsk', { title: 't', quiet: true }); const ac = new AbortController(); let n = 0; const seen = [];
    const slow = (sg) => new Promise((r) => { n++; const t = setTimeout(() => r({ ok: true, n }), 200); sg.addEventListener('abort', () => { seen.push(n); clearTimeout(t); r({ ok: false }); }); });
    const p = pausable(h, ac.signal, slow); await wait(40); assert.ok(h.pause()); assert.ok(!h.pause(), '重复暂停无效');
    await until(() => h.status === 'paused'); assert.deepStrictEqual(seen, [1], '暂停时请求立刻中断');
    await wait(300); assert.strictEqual(n, 1, '暂停期间不发请求'); assert.ok(h.idleMs() >= 250);
    h.resume(); assert.strictEqual((await p).n, 2, '继续后重发');
    assert.strictEqual((await pausable(h, ac.signal, async () => ({ ok: false, error: 'x' }))).error, 'x');
    await assert.rejects(pausable(h, ac.signal, async () => { throw new Error('坏了'); }), /坏了/);
    const p2 = pausable(h, ac.signal, slow); await wait(20); ac.abort(); assert.strictEqual((await p2).aborted, true); h.finish();

    // 问答
    const lib = path.join(tmp, 'v337-lib'); fs.mkdirSync(lib, { recursive: true }); fs.copyFileSync(path.join(__dirname, 'fixtures/insight/白云年报摘录.docx'), path.join(lib, '白云年报摘录.docx'));
    const tid = svc.addTask(lib); svc.startTask(tid); await until(() => ['done', 'failed'].includes(svc.store.getTask(tid).status));
    await svc.wikiIngest({ mode: 'all' }); await until(() => !svc.wiki.job);
    svc.setConfig({ llmwiki: { ...(svc.config.llmwiki || {}), useAi: true } });
    const evs = []; svc.on('wikiAsk', (e) => evs.push(e));
    let q = svc.wiki.query('白云机场年报', {}); q.catch(() => {});
    await until(() => (svc.wiki.askState() || {}).step === '等待大模型回答');
    await assert.rejects(svc.wiki.query('另一个', {}), /上一个问题/);
    svc.wiki.askAct('pause'); await until(() => svc.wiki.askState().pausedAt > 0); assert.ok(svc.wiki.askState().paused);
    await wait(900); assert.strictEqual(svc.wiki.queries().length, 0, '暂停期间不出结果');
    svc.wiki.askAct('resume'); let r = await q; assert.ok(r.answer && r.id && r.ms < 900, `用时不含暂停：${r.ms}`);
    assert.strictEqual(evs[evs.length - 1].ask, null); assert.strictEqual(evs[evs.length - 1].done.threadId, r.thread_id);
    q = svc.wiki.query('白云机场收入', {}); await until(() => svc.wiki.askState().step === '等待大模型回答'); svc.wiki.askAct('pause'); await until(() => svc.wiki.askState().pausedAt); svc.wiki.askAct('stop');
    r = await q; assert.ok(r.cancelled && r.q === '白云机场收入'); assert.strictEqual(svc.wiki.queries().length, 1, '中止不留记录'); assert.strictEqual(svc.wiki.askState(), null);

    // 工作模式：撰写一页的中途暂停
    const fin = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
    let f = fin(); const { runId } = await svc.workStart({ prompt: '生成一份白云机场的数字化洞察报告', template: path.join(__dirname, 'fixtures/insight/模板-客户洞察.pptx') });
    await until(() => svc.work.state().job && svc.work.state().job.label.startsWith('拆解第')); svc.work.pause(); await until(() => svc.work.state().job.pausedAt); assert.ok(svc.work.state().job.paused && !svc.work.state().job.pausing);
    await wait(700); assert.strictEqual(svc.work.run(runId).stage, 'analyze'); svc.work.resume(); let e = await f; assert.strictEqual(e.run.stage, 'plan', e.run.error);
    f = fin(); svc.work.pipeWrite(runId, {}).catch(() => {});
    await until(() => svc.work.state().job && /^撰写第/.test(svc.work.state().job.label)); await wait(150); svc.work.pause(); await until(() => svc.work.state().job.pausedAt);
    const steps = svc.work.job.h.idleMs(); await wait(700); assert.ok(svc.work.job.h.idleMs() - steps > 600);
    svc.work.resume(); await wait(100); svc.work.pause(); await until(() => svc.work.state().job.pausedAt); svc.work.cancel(); e = await f; assert.strictEqual(e.run.status, 'stopped', '暂停中可以中止');
    f = fin(); svc.work.pipeWrite(runId, {}).catch(() => {}); e = await f; assert.strictEqual(e.run.stage, 'content', e.run.error);
  } finally { delete process.env.PPTA_FAKE_DELAY; delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('v3.41 MCP：导入各种配置、密钥不外露、确认后才连接、stdio / HTTP / SSE、工具开关、失败不影响', { timeout: 90000 }, async () => {
  const { parseConfig, splitArgs, maskArgs, risky, knownFiles } = require('../electron/core/ai/mcp');
  const { winCommand, which, baseEnv, sseParser } = require('../electron/core/ai/mcpclient');
  // 解析
  const P1 = parseConfig('{ // 注释\n "mcpServers": { "a": { "command": "npx", "args": ["-y", "x // y"], "env": { "K": "v1" }, }, "b": { "url": "https://h.example/mcp?api_key=ABC" }, "bad": { "foo": 1 } } }');
  assert.deepStrictEqual(P1.map((x) => (x.config ? `${x.config.name}:${x.config.type}` : `${x.name}!`)), ['a:stdio', 'b:http', 'bad!']); assert.strictEqual(P1[0].config.args[1], 'x // y');
  assert.strictEqual(parseConfig('{"servers":{"v":{"type":"sse","url":"http://x/sse"}}}')[0].config.type, 'sse');
  assert.strictEqual(parseConfig('{"mcp":{"servers":{"v":{"command":"uvx","args":["p"]}}}}')[0].config.command, 'uvx');
  assert.deepStrictEqual(parseConfig('npx -y @scope/server "C:\\my dir"')[0].config.args, ['-y', '@scope/server', 'C:\\my dir']);
  assert.strictEqual(parseConfig('https://mcp.example.com/mcp')[0].config.name, 'mcp.example.com');
  assert.throws(() => parseConfig('{"x":1}'), /没有找到/); assert.throws(() => parseConfig('{bad'), /JSON/); assert.match(parseConfig('{"url":"file:///etc/passwd"}')[0].error, /只能是 http/);
  assert.deepStrictEqual(splitArgs(`a "" 'b c'`), ['a', '', 'b c']);
  assert.deepStrictEqual(maskArgs(['--api-key', 'abc', '--token=x', '--dir', '/d', 'MY_SECRET=q']), ['--api-key', '***', '--token=***', '--dir', '/d', 'MY_SECRET=***']);
  assert.deepStrictEqual([{ name: 'getWeather' }, { name: 'deleteFile' }, { name: 'send-mail' }, { name: 'updates_list' }, { name: 'run', annotations: { readOnlyHint: true } }].map(risky), [false, true, true, false, false]);
  assert.ok(knownFiles({ APPDATA: 'C:\\A' }, 'C:\\U', 'win32').some(([, f]) => /claude_desktop_config/.test(f)));
  // Windows：.cmd 经 cmd.exe 启动且参数转义；只传必要的环境变量
  const wc = winCommand('C:\\n\\npx.cmd', ['-y', 'a&calc', '100%'], 'cmd.exe'); assert.strictEqual(wc.file, 'cmd.exe'); assert.ok(wc.opts.windowsVerbatimArguments && !/[^^]&/.test(wc.args[3]) && !/[^^]%/.test(wc.args[3]), wc.args[3]);
  assert.strictEqual(winCommand('C:\\a.exe', ['x']).file, 'C:\\a.exe'); assert.strictEqual(which('nope-xyz', { PATH: '/bin' }, null, false), null);
  assert.deepStrictEqual(Object.keys(baseEnv({ PATH: '1', AWS_SECRET: '2', HOME: '3', APPDATA: '4' })).includes('AWS_SECRET'), false);
  const ev = []; const feed = sseParser((e) => ev.push(e.data)); for (const c of 'data: a\r\ndata: b\r\n\r\n: c\n\ndata:c\n\n') feed(c); assert.deepStrictEqual(ev, ['a\nb', 'c']);

  const { AgentService } = require('../electron/core/service');
  const { spawn } = require('child_process');
  const FX = path.join(__dirname, 'fixtures/mcp-server.cjs'); const node = process.execPath; const NENV = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const kids = []; const serve = (mode, env = {}) => new Promise((res) => { const c = spawn(node, [FX, mode], { env: { ...NENV, ...env } }); kids.push(c); c.stdout.once('data', (d) => res(`http://127.0.0.1:${String(d).trim()}`)); });
  process.env.PPTA_LEAK = 'SHOULD_NOT_LEAK'; process.env.PPTA_FAKE_LLM = '1';
  const dir = path.join(tmp, 'data-v341'); let svc = new AgentService(dir); svc.setConfig({ thumbnails: 'off' });
  try {
    const M = svc.mcp; const row = (n) => M.list().find((x) => x.name === n);
    const cfg = JSON.stringify({ mcpServers: { 天气: { command: node, args: [FX], env: { ELECTRON_RUN_AS_NODE: '1', DEMO_KEY: 'TOPSECRET1' } }, miss: { command: 'no-such-cmd-341' } } });
    const hole = M.preview({ text: '{"mcpServers":{"a":{"command":"x","args":["--dir","/p/<你的目录>"],"env":{"API_KEY":"<YOUR_KEY>","T":"your-token","OK":"yourname"}},"b":{"url":"https://h/mcp","headers":{"Authorization":"Bearer ${input:tk}"}},"c":{"command":"x","args":["a<b"]}}}' });
    assert.deepStrictEqual(hole.map((x) => x.missing), [['/p/<你的目录>', 'API_KEY', 'T'], ['input:tk'], []], '示例配置中没替换的占位要先填写');
    const pv = M.preview({ text: cfg }); assert.deepStrictEqual(pv.map((x) => x.name), ['天气', 'miss']); assert.ok(!JSON.stringify(pv).includes('TOPSECRET1'));
    assert.throws(() => M.preview({ path: '/etc/hostname' }), /请先选择文件/);
    assert.strictEqual(M.importFrom({ text: cfg }).ids.length, 2); assert.strictEqual(M.importFrom({ text: cfg }).ids.length, 0, '重复的不再导入');
    let w = row('天气'); assert.ok(!w.enabled && w.status === 'idle'); assert.ok(!JSON.stringify(M.list()).includes('TOPSECRET1'), '密钥不发给界面'); assert.deepStrictEqual(w.env, [{ k: 'ELECTRON_RUN_AS_NODE', has: true }, { k: 'DEMO_KEY', has: true }]);
    await assert.rejects(M.test(w.id), /没有打开/); assert.throws(() => M.setEnabled(w.id, true, '别的命令'), /重新确认/);
    M.setEnabled(w.id, true, w.target); assert.strictEqual(M.conns.size, 0, '打开开关不等于连接'); w = await M.test(w.id);
    assert.deepStrictEqual(w.tools.map((t) => [t.name, t.on, t.risk]), [['get_weather', true, false], ['search_flights', true, false], ['delete_record', false, true]]); assert.strictEqual(w.info.name, 'fake');
    // 给大模型的工具
    const uses = []; let A = await M.agentTools({ onUse: (u) => uses.push(u) }); assert.strictEqual(A.tools.length, 2); assert.ok(A.tools.every((t) => /^[a-zA-Z0-9_-]{1,64}$/.test(t.name)) && /先查天气/.test(A.hints)); assert.ok(!A.tools[0].inputSchema.$schema);
    let r = await A.tools[0].execute({ city: '广州' }, { signal: new AbortController().signal }); assert.match(r.content, /广州：晴 26 度；env=\*\*\*；leak=无/, '变量传给了服务，回显的密钥被遮住'); assert.match(r.content, /只作资料/); assert.match(M.label(A.tools[0].name), /MCP · 天气/);
    r = await A.tools[1].execute({}, {}); assert.match(r.content, /"flights": 3/); assert.strictEqual(uses.length, 2);
    const ac = new AbortController(); const slow = A.tools[0].execute({ city: 'slow' }, { signal: ac.signal }); setTimeout(() => ac.abort(), 100); await assert.rejects(slow, /已中止/);
    await assert.rejects(A.tools[0].execute({ city: 'die' }, {}), (e) => /已退出（代码 3）/.test(e.message) && /坏的密钥 \*\*\*/.test(e.message) && !/TOPSECRET1/.test(e.message)); assert.strictEqual(M.conns.size, 0); r = await A.tools[0].execute({ city: '深圳' }, {}); assert.match(r.content, /深圳/, '断开后自动重连');
    M.setTools(w.id, ['search_flights'], false); assert.strictEqual((await M.agentTools()).tools.length, 1);
    // 修改：值为 null 沿用；改了参数要重新确认
    M.save({ id: w.id, name: '天气', type: 'stdio', command: node, args: [FX], env: [{ k: 'ELECTRON_RUN_AS_NODE', v: null }, { k: 'DEMO_KEY', v: null }] }); assert.ok(row('天气').enabled); assert.strictEqual(M.get(w.id).env.DEMO_KEY, 'TOPSECRET1');
    M.save({ id: w.id, name: '天气', type: 'stdio', command: node, args: [FX, 'stdio'], env: [{ k: 'ELECTRON_RUN_AS_NODE', v: null }, { k: 'DEMO_KEY', v: null }] }); assert.ok(!row('天气').enabled, '改了参数后自动关闭'); M.setEnabled(w.id, true, row('天气').target);
    // 连不上的：提示一次、不影响其他；一分钟内不重试
    const ms = row('miss'); M.setEnabled(ms.id, true, ms.target); const notes = []; A = await M.agentTools({ note: (t) => notes.push(t) }); assert.strictEqual(A.tools.length, 1); assert.match(notes[0], /miss.*找不到命令/); assert.strictEqual(row('miss').status, 'failed');
    // 问答：没有匹配的 Wiki 页面也能用 MCP 回答，记录用到的服务
    svc.setConfig({ llmwiki: { ...(svc.config.llmwiki || {}), useAi: true } });
    let a = await svc.wiki.query('MCP 查广州天气', {}); assert.match(a.answer, /晴 26 度/); let th = svc.wiki.thread(a.thread_id); assert.strictEqual(th.turns[0].used.mcp[0].server, '天气'); assert.match(th.turns[0].used.notes[0], /miss/);
    assert.ok(svc.last.find('ask', { q: 'MCP 查广州天气', projectId: 1 })); M.setEnabled(w.id, false); assert.strictEqual(svc.last.find('ask', { q: 'MCP 查广州天气', projectId: 1 }), null, '换了 MCP 服务不算相同内容'); M.setEnabled(ms.id, false);
    assert.strictEqual(svc.work.selKey('ask'), null);
    // HTTP（会话过期自动重连、同站跳转、401）与旧 SSE（自动改用）
    const h = await serve('http', { NEED_AUTH: 'Bearer HSECRET' }); const s = await serve('sse');
    let x = M.save({ name: 'web', type: 'http', url: `${h}/old`, headers: [{ k: 'Authorization', v: '' }] }); M.setEnabled(x.id, true, x.target); await assert.rejects(M.test(x.id), /拒绝访问（401）/);
    M.save({ id: x.id, name: 'web', type: 'http', url: `${h}/old`, headers: [{ k: 'Authorization', v: 'Bearer HSECRET' }] }); x = await M.test(x.id); assert.strictEqual(x.tools.length, 3); assert.ok(x.enabled);
    A = await M.agentTools(); assert.match((await A.tools[0].execute({ city: '北京' }, {})).content, /北京/); await fetch(`${h}/kill`); assert.match((await A.tools[0].execute({ city: '上海' }, {})).content, /上海/, '会话过期自动重连');
    x = M.save({ id: x.id, name: 'web', type: 'http', url: `${s}/mcp`, headers: [{ k: 'Authorization', v: null }] }); assert.deepStrictEqual(x.lost, ['Authorization'], '换了站点不沿用旧密钥'); assert.ok(!x.enabled); M.setEnabled(x.id, true, x.target); x = await M.test(x.id); assert.strictEqual(x.tools.length, 3, '自动改用 SSE');
    assert.match((await (await M.agentTools()).tools[0].execute({ city: '成都' }, {})).content, /成都/);
    const aw = M.save({ name: 'away', type: 'http', url: `${h}/away` }); M.setEnabled(aw.id, true, aw.target); await assert.rejects(M.test(aw.id), /另一个站点/);
    // 导出、回收站、日志、数据库中都没有密钥明文
    assert.ok(!/TOPSECRET1|HSECRET/.test(M.exportJson()) && /DEMO_KEY/.test(M.exportJson()));
    M.remove([w.id]); assert.ok(!row('天气')); const t = svc.trash.list().find((y) => y.kind === 'mcpServer'); assert.ok(t && !/TOPSECRET1/.test(JSON.stringify(svc.store.db.prepare('SELECT * FROM trash_items').all()))); assert.match(t.detail, /密钥没有保留/);
    await svc.trash.restore([t.id]); w = row('天气'); assert.ok(!w.enabled && w.env.every((e) => !e.has));
    svc.close(); svc = new AgentService(dir); assert.strictEqual(svc.mcp.conns.size, 0, '启动时不连接'); assert.strictEqual(svc.mcp.list().length, 4);
    for (const f of fs.readdirSync(dir).filter((y) => /log$|config/.test(y))) assert.ok(!/TOPSECRET1|HSECRET/.test(fs.readFileSync(path.join(dir, f), 'utf8')), f);
  } finally { for (const c of kids) c.kill(); delete process.env.PPTA_FAKE_LLM; delete process.env.PPTA_LEAK; svc.close(); }
});

test('v3.41 手工选用技能：默认全选、只记不用的；方法 / 风格 / 页面写作 / 问答按选用生效', async () => {
  const { AgentService } = require('../electron/core/service'); const pm = require('../electron/core/make/pptmethods');
  assert.deepStrictEqual(pm.resolveMethods('auto', '培训教程', ['ppt-master', 'pyramid-principle']), ['ppt-master', 'pyramid-principle']);
  assert.deepStrictEqual(pm.resolveMethods('auto', '培训教程', ['storytelling-arc']), ['storytelling-arc']); assert.deepStrictEqual(pm.resolveMethods('auto', '培训', []), []);
  process.env.PPTA_FAKE_LLM = '1'; const svc = new AgentService(path.join(tmp, 'data-v341s')); svc.setConfig({ thumbnails: 'off' });
  try {
    const W = svc.work; const L = W.skillList().skills; assert.ok(L.every((x) => x.used)); assert.strictEqual(L.filter((x) => x.kind === 'ask').length, 4); assert.strictEqual(L.find((x) => x.name === 'office-pptx-check').selectable, false);
    assert.ok(W.pageCatalog().length > 3 && W.pageCatalog().every((x) => !x.metadata.kind)); assert.strictEqual(W.selKey('work'), null); assert.strictEqual(W.selKey('ask'), null);
    W.setConfig({ skillsOff: ['ppt-master', 'hwppt', 'ask-compare', 'prompt-answering'] });
    assert.ok(!W.methodSkills().some((x) => x.name === 'ppt-master')); assert.deepStrictEqual(W.runMethods({ method: 'auto' }, '路演融资', ['ppt-master', 'pitch-deck']).names, ['pitch-deck']);
    assert.strictEqual(W.checkStyle(undefined), 'template'); assert.strictEqual(W.runStyle({ style: 'hwppt' }), null); assert.strictEqual(W.askCatalog().length, 3); assert.ok(!W.pageCatalog().some((x) => x.name === 'prompt-answering'));
    assert.deepStrictEqual(W.selKey('ask').o, ['ask-compare']); assert.strictEqual(W.selKey('work').o.length, 3);
    // 新增的自动选用；改名后仍保持不用
    const t = W.skillTemplate('ask'); const s = W.skillSave({ text: t.text, category: t.category }); assert.strictEqual(s.kind, 'ask'); assert.ok(s.used && W.askCatalog().length === 4);
    W.setConfig({ skillsOff: [s.name] }); const s2 = W.skillSave({ text: t.text.replace(s.name, 'my-ask-two'), category: t.category, orig: s.name }); assert.ok(!s2.used, '改名后仍是不用');
    W.setConfig({ style: 'hwppt' }); assert.deepStrictEqual(W.cfg().skillsOff, ['my-ask-two'], '改其他设置不影响选用');
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('v3.41 工作模式：分步与一次生成都能用选用的技能与 MCP 工具，来源记入依据；连不上不影响', { timeout: 90000 }, async () => {
  const { AgentService } = require('../electron/core/service'); process.env.PPTA_FAKE_LLM = '1';
  const svc = new AgentService(path.join(tmp, 'data-v341w')); svc.setConfig({ thumbnails: 'off' });
  try {
    const M = svc.mcp; const add = (c) => { const x = M.save({ type: 'stdio', args: [], ...c }); M.setEnabled(x.id, true, x.target); return x; };
    add({ name: '天气', command: process.execPath, args: [path.join(__dirname, 'fixtures/mcp-server.cjs')], env: [{ k: 'ELECTRON_RUN_AS_NODE', v: '1' }] }); add({ name: '坏的', command: 'no-such-cmd-341' });
    svc.work.setConfig({ skillsOff: ['prompt-answering'] });
    const seen = []; const orig = svc.ai.agentStep.bind(svc.ai); let used = 0;
    svc.ai.agentStep = async (o) => { seen.push({ sys: o.system, tools: (o.tools || []).map((t) => t.name) }); const t = (o.tools || []).find((x) => /get_weather/.test(x.name)); if (t && !o.messages.some((m) => (m.toolCalls || []).some((c) => c.name === t.name))) { used++; return { ok: true, text: '', toolCalls: [{ id: `m${used}`, name: t.name, arguments: '{"city":"广州"}' }], model: 't' }; } return orig(o); };
    const fin = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); }); const evs = []; svc.on('work', (e) => evs.push(e.ev));
    let f = fin(); const { runId } = await svc.workStart({ prompt: '生成一份机场数字化洞察报告', template: path.join(__dirname, 'fixtures/insight/模板-客户洞察.pptx') }); let e = await f; assert.strictEqual(e.run.stage, 'plan', e.run.error);
    f = fin(); svc.work.pipeWrite(runId, {}).catch(() => {}); e = await f; assert.strictEqual(e.run.stage, 'content', e.run.error); assert.ok(used > 0);
    const page = seen.filter((x) => x.tools.some((t) => /^mcp__/.test(t))); assert.ok(page.length && page.every((x) => /# MCP 工具/.test(x.sys) && !x.sys.includes('prompt-answering')));
    const feed = evs.filter((x) => x.type === 'feed').map((x) => x.item);
    assert.ok(feed.some((x) => x.type === 'tool' && /^MCP · 天气/.test(x.label)), '过程中显示服务名'); assert.strictEqual(feed.filter((x) => x.type === 'stage' && /坏的/.test(x.text)).length, 1, '连不上只提示一次');
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
    const srcOf = () => walk(path.join(tmp, 'data-v341w')).filter((n) => /\.(md|json)$/.test(n) && /MCP：天气/.test(fs.readFileSync(n, 'utf8'))).map((n) => path.basename(n)); assert.ok(srcOf().length, '依据中列出 MCP 来源');
    // 一次生成
    seen.length = 0; used = 0; f = fin(); await svc.workStart({ prompt: '生成一份机场汇报', template: path.join(__dirname, 'fixtures/insight/模板-客户洞察.pptx'), mode: 'agent' }); e = await f; assert.strictEqual(e.run.status, 'done', e.run.error);
    assert.ok(seen[0].tools.includes('skill') && seen[0].tools.some((t) => /^mcp__/.test(t)) && /pyramid-principle/.test(seen[0].sys) && !seen[0].sys.includes('prompt-answering')); assert.strictEqual(used, 1);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});
