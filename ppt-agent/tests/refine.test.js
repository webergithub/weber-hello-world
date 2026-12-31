'use strict';
// 炼知识：文档总结、LLMWiki 炼丹、写作经验、全景图
const { test, assert, fs, path, tmp, P } = require('./helpers');

test('插件·智能总结：单机版不可用；工作线程异步生成 Markdown 总结，另存 .md 并入库，可被检索', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'datasum'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const id = svc.addTask(P('机场运营'));
  const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done;
  // 单机版（不联网）：插件不可用，给出原因
  delete process.env.PPTA_FAKE_LLM;
  assert.strictEqual(svc.summary.state().available.ok, false);
  assert.throws(() => svc.summaryStart({ all: true }), /设置/);
  // 测试替身：在工作线程中执行，主线程只排队与保存
  process.env.PPTA_FAKE_LLM = '1';
  const updates = [];
  svc.summary.on('update', (st) => updates.push(st.counts));
  const finished = new Promise((res) => svc.summary.on('update', (st) => { if (!st.counts.queued && !st.counts.running && st.counts.done) res(st); }));
  const r = svc.summaryStart({ taskIds: [id] });
  assert.ok(r.added >= 3);
  const st = await finished;
  assert.ok(updates.some((c) => c.running === 1 && c.queued > 0), '逐个处理并推送进度');
  assert.strictEqual(st.counts.done, r.added);
  const list = svc.summary.list();
  assert.strictEqual(list.length, r.added);
  for (const x of list) { assert.ok(fs.existsSync(x.md_path) && x.md_path.endsWith('_总结.md')); assert.ok(fs.readFileSync(x.md_path, 'utf8').includes('## 核心要点')); }
  // 已有总结的再次加入时跳过
  assert.strictEqual(svc.summaryStart({ taskIds: [id] }).skipped, r.added);
  // 检索：智能搜索结果带“文档总结”命中
  const q = await svc.searchQuery('航班过站', { record: false, useLlm: false });
  assert.ok(q.summaries.length >= 1 && q.summaries[0].snippet.length > 0, '总结内容可被检索');
  delete process.env.PPTA_FAKE_LLM;
  svc.close();
});

test('插件·智能总结脚本：检查后生效；解析完成自动异步总结并入库；失败只通知、连续失败自动暂停，不影响解析；手动暂停立即停止', async () => {
  const { AgentService } = require('../electron/core/service');
  delete process.env.PPTA_FAKE_LLM;
  const svc = new AgentService(path.join(tmp, 'datascript'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const notices = [];
  svc.summary.on('notice', (n) => notices.push(n));
  // 未设置脚本：不可用，给出去设置的提示
  assert.strictEqual(svc.summary.available().ok, false);
  assert.ok(/设置/.test(svc.summary.available().reason));
  // 不存在的脚本：检查不通过，不能生效
  const bad0 = await svc.pluginEnable(true, { script: path.join(tmp, '不存在.js') });
  assert.strictEqual(bad0.enabled, false);
  assert.strictEqual(svc.getConfig().plugins.summary.enabled, false);
  // 示例脚本：检查通过 → 生效
  const example = svc.pluginExample();
  assert.ok(fs.existsSync(example));
  const ok = await svc.pluginEnable(true, { script: example, auto: true });
  assert.ok(ok.ok && ok.enabled, ok.error);
  assert.ok(svc.summary.available().ok && svc.summary.available().engine === 'script');
  // 解析任务：每解析完一个文档自动加入总结队列，脚本在子进程中执行
  const id = svc.addTask(P('机场运营'));
  const parsed = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await parsed;
  const nParsed = svc.store.getTask(id).parsed;
  for (let i = 0; i < 100; i++) { const st = svc.summary.state(); if (!st.counts.queued && !st.counts.running) break; await new Promise((r) => setTimeout(r, 200)); }
  const list = svc.summary.list();
  assert.strictEqual(list.length, nParsed, '每个解析出的文档都有总结');
  assert.ok(list.every((x) => fs.readFileSync(x.md_path, 'utf8').includes('## 核心要点')));
  const q = await svc.searchQuery('航班过站', { record: false, useLlm: false });
  assert.ok(q.summaries.length >= 1, '总结内容可被检索');
  // 失败的脚本：只通知，连续 3 次失败自动暂停；解析任务照常完成
  const failJs = path.join(tmp, 'fail-summary.js');
  fs.writeFileSync(failJs, "console.error('模型接口不可用'); process.exit(3);");
  svc.setConfig({ plugins: { summary: { script: failJs, enabled: true } } });
  const id2 = svc.addTask(P('技术方案'));
  const parsed2 = new Promise((res) => { const h = (t) => { if (t.id === id2 && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id2);
  await parsed2;
  assert.strictEqual(svc.store.getTask(id2).status, 'done', '脚本失败不影响解析任务');
  svc.summaryStart({ taskIds: [id2], force: true });
  for (let i = 0; i < 100 && !svc.summary.paused; i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(svc.summary.paused, '连续失败后自动暂停');
  assert.ok(notices.some((n) => /失败/.test(n.msg) && /退出码 3/.test(n.msg)), '失败原因写进通知');
  assert.ok(notices.some((n) => /自动暂停/.test(n.msg)));
  // 手动暂停：正在运行的脚本立即结束，文档放回队列；继续后完成
  const slowJs = path.join(tmp, 'slow-summary.js');
  fs.writeFileSync(slowJs, "const fs=require('fs');setTimeout(()=>{fs.writeFileSync(process.argv[3],'# 慢 · 总结 ## 核心要点');},1500);");
  svc.setConfig({ plugins: { summary: { script: slowJs, enabled: true } } });
  svc.summary.cancel(); svc.summary.clearFinished();
  svc.summaryStart({ taskIds: [id2], force: true });
  for (let i = 0; i < 50 && !svc.summary.state().counts.running; i++) await new Promise((r) => setTimeout(r, 50));
  svc.summary.pause();
  await new Promise((r) => setTimeout(r, 300));
  let st = svc.summary.state();
  assert.strictEqual(st.counts.running, 0, '暂停后没有正在运行的脚本');
  assert.ok(st.counts.queued >= 1 && st.counts.failed === 0, '被打断的文档放回队列，不算失败');
  svc.summary.resume();
  for (let i = 0; i < 100; i++) { st = svc.summary.state(); if (!st.counts.queued && !st.counts.running) break; await new Promise((r) => setTimeout(r, 200)); }
  assert.ok(st.counts.done >= 1 && st.counts.failed === 0, JSON.stringify(st.counts) + ' ' + st.jobs.filter((j) => j.error).map((j) => j.error).slice(0, 2).join(' | '));
  // 失效：不再自动总结
  await svc.pluginEnable(false);
  assert.strictEqual(svc.summary.available().ok, false);
  svc.close();
});

test('PPT_Agent（v3.11）：DeepSeek Harness 大模型接入层 + harness 轮询总结入库；默认不联网，API Key 不发给界面', async () => {
  const http = require('http');
  const { AgentService } = require('../electron/core/service');
  delete process.env.PPTA_FAKE_LLM;
  let calls = 0, lastBody = null, lastHeaders = null;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      calls++; lastBody = JSON.parse(b); lastHeaders = req.headers;
      if (req.headers['x-api-key'] !== 'sk-test') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"type":"authentication_error","message":"invalid key"}}'); return; }
      const ev = (e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
      const title = (lastBody.messages[0].content[0].text.match(/文件：(.*)/) || [])[1] || '';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end([{ type: 'message_start', message: { usage: { input_tokens: 5 } } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `# ${title} 总结\n\n## 一句话概要\n航班保障。` } }, { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }, { type: 'message_stop' }].map(ev).join(''));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/anthropic`;
  const svc = new AgentService(path.join(tmp, 'dataagent'));
  try {
    svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'], split: { enabled: false } });
    const id = svc.addTask(P('机场运营'));
    const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
    svc.startTask(id);
    await done;
    // 默认：调用方式为大模型接口，未填 API Key → 不可用；不会发出任何请求
    assert.strictEqual(svc.ai.mode(), 'llm');
    assert.strictEqual(svc.summary.available().ok, false);
    svc.pptAgentSetConfig({ llm: { baseURL: base, model: 'deepseek-flash', apiKey: 'sk-test' } });
    const cfg = svc.getConfig();
    assert.strictEqual(cfg.pptAgent.llm.hasApiKey, true);
    assert.ok(!('apiKeyEnc' in cfg.pptAgent.llm) && !JSON.stringify(cfg).includes('sk-test'), 'API Key 不发给界面');
    assert.ok(!fs.readFileSync(path.join(tmp, 'dataagent', 'config.json'), 'utf8').includes('sk-test'), '配置文件中不保存明文 API Key');
    assert.strictEqual(svc.summary.available().ok, false, '没有允许联网时不可用');
    assert.match(svc.summary.available().reason, /允许连接内网大模型/);
    assert.strictEqual(calls, 0);
    // 测试连接（允许联网前拒绝）
    const pre = await svc.pptAgentTest();
    assert.strictEqual(pre.ok, false);
    assert.strictEqual(pre.code, 'PRECHECK');
    assert.strictEqual(calls, 0, '未允许联网且未确认时不发请求');
    // v3.14：用户确认“仅本次测试连接”时可以测试，不改变联网开关
    const once = await svc.pptAgentTest({ once: true });
    assert.ok(once.ok && once.checks.every((c) => c.ok), once.error);
    assert.strictEqual(svc.getConfig().pptAgent.allowNetwork, false);
    assert.strictEqual(svc.summary.available().ok, false, '测试后仍不允许其他调用');
    const noKey = await svc.pptAgentTest({ once: true, model: '' , baseURL: 'not a url' });
    assert.ok(!noKey.ok && /接口地址/.test(noKey.error));
    svc.pptAgentSetConfig({ allowNetwork: true });
    const t = await svc.pptAgentTest();
    assert.ok(t.ok, t.error);
    assert.strictEqual(lastHeaders['anthropic-version'], '2023-06-01');
    assert.strictEqual(lastBody.model, 'deepseek-flash');
    assert.strictEqual((await svc.pptAgentTest({ apiKey: 'wrong' })).ok, false, '错误的 Key 给出失败');
    // 管理界面：任务列表带数量；对任务启动解析入库并加入轮询范围
    const before = svc.pptAgentTasks().find((x) => x.id === id);
    assert.ok(before.docs > 0 && before.summarized === 0 && before.pending === before.docs);
    const finished = new Promise((res) => { const h = (st) => { if (!st.counts.queued && !st.counts.running && st.counts.done) { svc.summary.off('update', h); res(st); } }; svc.summary.on('update', h); });
    const r = svc.pptAgentRun({ taskIds: [id] });
    assert.strictEqual(r.added, before.docs);
    const st = await finished;
    assert.strictEqual(st.counts.failed, 0);
    assert.deepStrictEqual(st.harness.scopes, [id]);
    assert.deepStrictEqual(st.harness.pipeline.sinks, ['sink.markdown', 'sink.database']);
    const list = svc.summary.list();
    assert.strictEqual(list.length, before.docs);
    assert.ok(list.every((x) => /· deepseek-flash$/.test(x.model)), list.map((x) => x.model).join());
    const md = fs.readFileSync(list[0].md_path, 'utf8');
    assert.match(md, /^---\n原文件: /);
    assert.match(md, /一句话概要/);
    const after = svc.pptAgentTasks().find((x) => x.id === id);
    assert.strictEqual(after.summarized, before.docs);
    assert.strictEqual(after.inScope, true);
    assert.strictEqual(svc.pptAgentTaskFiles(id, 'pending').length, 0);
    assert.strictEqual(svc.pptAgentTaskFiles(id, 'done').length, before.docs);
    // 轮询：删除一份总结后，下一次轮询自动补上
    svc.store.db.prepare('DELETE FROM doc_summaries WHERE file_id = ?').run(list[0].file_id);
    const again = new Promise((res) => { const h = (st2) => { if (!st2.counts.queued && !st2.counts.running && st2.counts.done > st.counts.done) { svc.summary.off('update', h); res(st2); } }; svc.summary.on('update', h); });
    assert.strictEqual(svc.summary.poll(), 1, '轮询发现 1 个待总结文档');
    await again;
    assert.strictEqual(svc.summary.list().length, before.docs);
    // 插件可替换：自定义 sink 收到结果
    const seen = [];
    svc.summary.use('sinks', [...svc.summary.pipeline.sinks, { name: 'sink.test', write: (ctx) => { seen.push(ctx.fileId); } }]);
    const third = new Promise((res) => { const h = (st3) => { if (!st3.counts.queued && !st3.counts.running && seen.length) { svc.summary.off('update', h); res(); } }; svc.summary.on('update', h); });
    svc.summaryStart({ fileIds: [list[1].file_id], force: true });
    await third;
    assert.deepStrictEqual(seen, [list[1].file_id]);
    // 关闭联网：立即不可用
    svc.pptAgentSetConfig({ allowNetwork: false });
    assert.strictEqual(svc.summary.available().ok, false);
  } finally { svc.close(); srv.close(); }
});

test('LLMWiki 炼丹：增量吸收资料生成资料 / 概念 / 分类页与总目录、问答可存为页面、体检与修复', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-wiki'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    const lib = path.join(tmp, 'lib-wiki');
    fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id);
    await done;
    const w = svc.wiki;
    const st0 = w.state();
    assert.ok(st0.counts.candidates > 0 && st0.counts.pending === st0.counts.candidates, '已解析的资料都待炼化');
    const r = await w.ingest();
    assert.strictEqual(r.ok, st0.counts.candidates);
    const st = w.state();
    assert.strictEqual(st.counts.pending, 0);
    assert.ok(st.counts.concepts > 0, '生成概念页');
    const pages = await w.pages();
    const src = pages.find((p) => p.type === 'source');
    assert.ok(src && src.inbound > 0, '资料页被概念 / 分类页链接');
    const idx = await w.readPage('index');
    assert.ok(idx.text.includes('# 总目录') && idx.text.includes(src.slug));
    assert.ok(fs.readFileSync(path.join(w.dir, 'log.md'), 'utf8').includes('炼丹 | 增量炼化'));
    assert.ok(fs.existsSync(path.join(w.dir, 'schema.md')));
    const concept = pages.find((p) => p.type === 'concept');
    const cp = await w.readPage(concept.slug);
    assert.ok(cp.backlinks.length > 0, '概念页有反向链接');
    // 日志等级（v3.14）：逐个文档为调试日志，汇总为信息；调试日志不写 log.md
    const lg = w.logs({ level: 'debug' });
    assert.strictEqual(lg.rows.filter((r) => /读取《/.test(r.title)).length, st0.counts.candidates, JSON.stringify(lg.counts));
    assert.ok(w.logs({ level: 'info' }).rows.filter((r) => /写入资料页《/.test(r.title) && r.slug).length === st0.counts.candidates, '每份资料写入后有一条信息日志（可点击打开资料页）');
    const feed = w.state().feed;
    assert.deepStrictEqual([...new Set(feed.map((x) => x.kind))].filter((k) => ['start', 'read', 'extract', 'write', 'compile', 'done'].includes(k)), ['start', 'read', 'extract', 'write', 'compile', 'done'], '炼丹过程按步骤记录');
    assert.ok(!fs.readFileSync(path.join(w.dir, 'log.md'), 'utf8').includes('吸收：'));
    // 探索：知识地图与推荐问题
    const ex = await w.explore();
    assert.ok(ex.concepts.length > 0 && ex.questions.length > 0 && fs.existsSync(path.join(w.dir, ex.concepts[0].slug + '.md')), '知识地图的概念页存在');
    assert.ok(svc.fileDetail(src.file_id, { record: false }).wiki === src.slug, '文件详情带 Wiki 资料页');
    // 炼化记录（v3.19）：已炼化资料、每份的结果与处理记录、炼丹批次
    const srcs = await w.sourcesList();
    assert.strictEqual(srcs.length, st0.counts.candidates);
    assert.ok(srcs.every((x) => x.state === 'ok' && x.summary && x.name));
    const sd = w.sourceDetail(srcs[0].file_id);
    assert.ok(sd.summary && Array.isArray(sd.points) && sd.logs.some((l) => /写入资料页/.test(l.title)));
    const runs = w.runs();
    assert.ok(runs.length >= 1 && runs[0].ok === st0.counts.candidates && !runs[0].cancelled);
    // 体检结果保存为“上次体检”
    const lt = await w.lint();
    assert.deepStrictEqual(w.lastLint().summary, lt.summary);
    // 增量：没有变化时不重新炼化
    const r2 = await w.ingest();
    assert.strictEqual(r2.ok, 0);
    // 问答（离线摘录）并存为页面
    const q = await w.query('航班过站保障');
    assert.ok(q.pages.length > 0 && q.answer.includes('[['));
    const { slug } = await w.archiveThread(q.thread_id, true);
    assert.ok(fs.existsSync(path.join(w.dir, slug + '.md')));
    assert.ok((await w.readPage('index')).text.includes(slug), '问答页加入总目录');
    // 体检：资料重新解析后标记为需要更新，修复后恢复
    let lint = await w.lint();
    assert.ok(!lint.issues.some((i) => ['stale', 'broken', 'removed', 'missing'].includes(i.kind)), JSON.stringify(lint.issues.filter((i) => i.kind === 'broken')));
    svc.store.db.prepare('UPDATE files SET parsed_at = parsed_at + 1 WHERE id = ?').run(src.file_id);
    lint = await w.lint();
    assert.ok(lint.issues.some((i) => i.kind === 'stale' && i.file_id === src.file_id));
    const fx = await w.fix(['stale']);
    assert.ok(!fx.lint.issues.some((i) => i.kind === 'stale'));
    // 会话与归档（v3.16）：追问进入同一会话；归档写成问答页；取消归档删除页面
    const q3 = await w.query('航班过站保障有哪些要点');
    const q4 = await w.query('准点率呢', { threadId: q3.thread_id });
    assert.strictEqual(q4.thread_id, q3.thread_id);
    let th = w.thread(q3.thread_id);
    assert.strictEqual(th.turns.length, 2);
    th = await w.archiveThread(q3.thread_id, true);
    assert.ok(th.archived && fs.readFileSync(path.join(w.dir, th.slug + '.md'), 'utf8').includes('追问：准点率呢'));
    assert.ok(w.threads({ archived: true }).some((t) => t.id === q3.thread_id && t.turns === 2));
    const slug3 = th.slug;
    await w.archiveThread(q3.thread_id, false);
    assert.ok(!fs.existsSync(path.join(w.dir, slug3 + '.md')) && w.threads({ archived: false }).some((t) => t.id === q3.thread_id));
    await w.deleteThreads([q3.thread_id]);
    assert.strictEqual(w.thread(q3.thread_id), null);
    // 无意义词语过滤（v3.16）：标题为“PowerPoint 演示文稿”时改用页标题 / 文件名；过滤词出现在句中时去掉
    const flt = w.cfg();
    assert.ok(flt.stopPhrases.includes('PowerPoint 演示文稿'));
    svc.store.db.prepare("UPDATE files SET title = 'PowerPoint 演示文稿' WHERE id = ?").run(src.file_id);
    svc.store.db.prepare("UPDATE slides SET text = 'PowerPoint 演示文稿 航班过站保障是机场运营的核心环节之一' || char(10) || text WHERE file_id = ? AND idx = 1").run(src.file_id);
    await w.ingest({ ids: [src.file_id] });
    const row = svc.store.db.prepare('SELECT title, summary, points FROM wiki_sources WHERE file_id = ?').get(src.file_id);
    assert.ok(!/PowerPoint|演示文稿/.test(row.title + row.summary + row.points), JSON.stringify(row));
    // 修改过滤词后全部资料标记为待重新炼化
    w.setConfig({ stopPhrases: [...flt.stopPhrases, '测试过滤词'] });
    assert.strictEqual(w.state().counts.pending, w.state().counts.candidates);
    w.setConfig({ stopPhrases: flt.stopPhrases });
    // 中止（v3.16）：大模型调用进行中也能立即中止，已完成的资料保留
    process.env.PPTA_FAKE_LLM = '1';
    w.setConfig({ useAi: true });
    const running = w.ingest({ force: true });
    await new Promise((r) => setTimeout(r, 60));
    w.cancel();
    const rc = await running;
    assert.ok(rc.cancelled && rc.ok < st0.counts.candidates, JSON.stringify(rc));
    assert.ok(w.state().feed.some((x) => x.kind === 'cancel') && w.meta('needsCompile') === '1');
    w.setConfig({ useAi: false });
    delete process.env.PPTA_FAKE_LLM;
    // 待炼化队列（v3.17）：任务里所选的文件夹 / 文件；文件夹展开为其中已解析的文档；炼化后清空
    const anyDir = svc.store.getFile(src.file_id).dir;
    let qq = w.queueAdd([{ type: 'dir', path: anyDir, taskId: id }, { type: 'file', id: src.file_id }]);
    assert.strictEqual(qq.items.length, 2);
    assert.ok(qq.items[0].files >= 1 && qq.total >= 1);
    assert.ok(svc.wikiQueueFiles(qq.items[0].key).length === qq.items[0].files, '队列项可下钻');
    qq = w.queueAdd([{ type: 'file', id: src.file_id }]);
    assert.strictEqual(qq.items.length, 2, '重复加入不重复');
    const rq = await w.ingestQueue();
    assert.strictEqual(rq.ok, qq.total);
    assert.strictEqual(w.queue().items.length, 0);
    // 炼丹中推送的是轻量状态（不重新统计全部文档），每份文档只预加载下一份
    let loads = 0; const origLoad = w.load.bind(w); w.load = (fid) => { loads++; return origLoad(fid); };
    let lightCalls = 0; const origState = w.state.bind(w); w.state = (light) => { if (light) lightCalls++; return origState(light); };
    await w.ingest({ force: true });
    w.load = origLoad; w.state = origState;
    assert.strictEqual(loads, st0.counts.candidates, '每份文档只读取一次（当前 + 预加载下一份）');
    assert.ok(lightCalls > 0);
    // 大模型模式（测试替身）
    process.env.PPTA_FAKE_LLM = '1';
    w.setConfig({ useAi: true });
    const r3 = await w.ingest({ force: true });
    assert.strictEqual(r3.ok, st0.counts.candidates);
    assert.ok((await w.pages()).some((p) => p.type === 'concept' && /测试实体/.test(p.title)), '大模型提取的实体生成概念页');
    const q2 = await w.query('航班过站');
    assert.strictEqual(q2.engine, '本地测试替身');
    delete process.env.PPTA_FAKE_LLM;
  } finally { svc.close(); }
});

test('PPT_Agent（v3.15）：不默认任何服务商；OpenAI 兼容协议走同一套 Harness 连接框架；旧版默认 DeepSeek 配置升级时清空', async () => {
  const http = require('http');
  const { AgentService } = require('../electron/core/service');
  delete process.env.PPTA_FAKE_LLM;
  let last = null;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      last = { url: req.url, headers: req.headers, body: JSON.parse(b) };
      if (req.headers.authorization !== 'Bearer sk-oa') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"bad key","type":"invalid_request_error"}}'); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const d = (o) => `data: ${JSON.stringify(o)}\n\n`;
      res.end(d({ choices: [{ delta: { reasoning_content: '想一想' } }] }) + d({ choices: [{ delta: { content: 'O' } }] }) + d({ choices: [{ delta: { content: 'K' }, finish_reason: 'stop' }] }) + d({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }) + 'data: [DONE]\n\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const dir = path.join(tmp, 'data-provider');
  fs.mkdirSync(dir, { recursive: true });
  // 旧版本写入的默认 DeepSeek 配置（没有保存过 Key）→ 升级后清空
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ pptAgent: { llm: { baseURL: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash' } } }));
  const svc = new AgentService(dir);
  try {
    const st = svc.ai.llm.state();
    assert.strictEqual(st.baseURL, '');
    assert.strictEqual(st.ok, false);
    assert.match(st.reason, /选择服务商/);
    assert.ok(st.providers.length >= 8 && st.providers.some((p) => p.protocol === 'openai') && st.providers.some((p) => p.protocol === 'messages'));
    // OpenAI 兼容协议
    svc.pptAgentSetConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'test-model', apiKey: 'sk-oa', reasoningEffort: 'high' }, allowNetwork: true });
    const t = await svc.pptAgentTest();
    assert.ok(t.ok, t.error);
    assert.strictEqual(t.reply, 'OK');
    assert.strictEqual(last.url, '/v1/chat/completions');
    assert.strictEqual(last.body.model, 'test-model');
    assert.strictEqual(last.body.reasoning_effort, 'high');
    assert.strictEqual(last.body.messages[0].role, 'system');
    assert.strictEqual(svc.ai.engine().model, `127.0.0.1:${srv.address().port} · test-model`);
    const bad = await svc.pptAgentTest({ apiKey: 'wrong' });
    assert.ok(!bad.ok && bad.code === 'AUTH' && /bad key/.test(bad.error), JSON.stringify(bad));
    // 本机服务可以不填 Key
    svc.pptAgentSetConfig({ llm: { apiKey: '' } });
    assert.strictEqual(svc.ai.llm.status().ok, true, '本机服务不需要 API Key');
  } finally { svc.close(); srv.close(); }
});

test('全景图（v3.29 / v3.30 业务与技术架构）：主题词 → 检索资料 → 按维度整理（每条有来源、没有资料的维度留白）；离线 / 大模型；中英文切换；增量更新与重建；导出；回收站', async () => {
  const { AgentService } = require('../electron/core/service');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const D = path.join(tmp, 'pano-data');
  fs.rmSync(D, { recursive: true, force: true });
  const lib = path.join(tmp, 'pano-lib');
  fs.rmSync(lib, { recursive: true, force: true });
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  const svc = new AgentService(D);
  const fake = process.env.PPTA_FAKE_LLM;
  try {
    svc.setConfig({ thumbnails: 'off' });
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id); await done;
    const check = (p) => {
      const refs = new Set(p.sources.map((s) => s.ref));
      for (const d of p.dims) for (const it of d.items) assert.ok(it.refs.length && it.refs.every((r) => refs.has(r)), `条目必须有来源：${JSON.stringify(it)}`);
      assert.ok(p.sources.every((s) => s.slideId && s.fileName && s.idx), '来源指向资料库中的页面');
      // v3.30 业务 / 技术架构：5 层业务、6 层技术；组件与解读都有有效来源
      assert.ok(p.arch && p.arch.biz.layers.length === 5 && p.arch.tech.layers.length === 6, '有业务 / 技术架构');
      for (const k of ['biz', 'tech']) {
        for (const l of p.arch[k].layers) for (const it of l.items) assert.ok(it.name && it.refs.length && it.refs.every((r) => refs.has(r)), `组件必须有来源：${JSON.stringify(it)}`);
        for (const n of p.arch[k].notes) assert.ok(n.refs.length && n.refs.every((r) => refs.has(r)), '解读必须有来源');
      }
    };
    // 1. 离线（大模型不可用）：按维度关键词归类，页标题即条目
    delete process.env.PPTA_FAKE_LLM;
    let p = await svc.pano.build({ topic: '航班过站 保障', lang: 'zh' });
    assert.strictEqual(p.engine, '离线整理');
    assert.strictEqual(p.dims.length, 10);
    assert.ok(p.stats.items > 0 && p.stats.blanks > 0 && p.stats.blanks < 10, JSON.stringify(p.stats));
    check(p);
    assert.ok(fs.existsSync(path.join(p.dir, 'panorama.json')) && fs.existsSync(path.join(p.dir, '全景图.md')));
    assert.ok(fs.readFileSync(path.join(p.dir, '全景图.md'), 'utf8').includes('待补充（留白）'));
    await assert.rejects(() => svc.pano.translate(p.id, 'en'), /需要大模型/);
    const offId = p.id;
    // 2. 大模型（测试替身）：没有有效来源编号的条目被丢弃；后 4 个维度留白
    process.env.PPTA_FAKE_LLM = '1';
    p = await svc.pano.build({ topic: '机场协同决策', lang: 'zh' });
    assert.ok(/测试/.test(p.title.zh) && p.engine !== '离线整理');
    check(p);
    assert.ok(!p.dims.some((d) => d.items.some((it) => /没有依据/.test(it.text.zh))), '没有依据的条目应被丢弃');
    assert.ok(svc.pano.feed.some((x) => /没有注明有效的来源编号/.test(x.text)));
    assert.strictEqual(p.dims.slice(6).filter((d) => !d.items.length).length, 4);
    // 架构（测试替身）：业务前 3 层、技术前 4 层有组件，其余层留白；没有依据的解读被丢弃
    assert.ok(p.arch.biz.layers.slice(0, 3).every((l) => l.items.length) && p.arch.biz.layers.slice(3).every((l) => !l.items.length), JSON.stringify(p.stats.biz));
    assert.ok(p.arch.tech.layers.slice(0, 4).every((l) => l.items.length) && p.arch.tech.layers.slice(4).every((l) => !l.items.length));
    assert.ok(p.arch.biz.notes.length === 2 && !p.arch.tech.notes.some((n) => /没有依据/.test(n.text.zh)));
    assert.ok(p.arch.biz.layers[0].items[0].desc.zh.startsWith('测试说明'));
    assert.ok(p.stats.hasArch && p.stats.biz.blanks === 2 && p.stats.tech.blanks === 2);
    assert.ok(svc.pano.feed.some((x) => /业务 \/ 技术架构整理完成/.test(x.text)) && svc.pano.feed.some((x) => /架构中有 \d+ 个/.test(x.text)));
    assert.ok(fs.readFileSync(path.join(p.dir, '全景图.md'), 'utf8').includes('## 业务架构'));
    assert.ok(p.title.en, '主题的英文名来自理解主题');
    assert.deepStrictEqual(p.langs, ['zh']);
    // v3.34 提前翻译：生成完自动加入后台队列（不用打开、不用点切换），译文保存后直接切换；框架维度名称内置双语
    const waitTr = async (pid) => { for (let i = 0; i < 200; i++) { const j = svc.jobs.last('panoTranslate', svc.pano.trKey ? svc.pano.trKey(pid) : String(pid)); if (j && ['done', 'failed', 'stopped'].includes(j.status)) return j; await new Promise((r) => setTimeout(r, 50)); } throw new Error('翻译任务没有结束'); };
    const tj = await waitTr(p.id);
    assert.strictEqual(tj.status, 'done', tj.error);
    let pe = svc.pano.get(p.id);
    assert.strictEqual(pe.tr, null, '翻译完整后没有待翻译状态');
    assert.ok(pe.langs.includes('en') && pe.langs.includes('zh'));
    assert.ok(pe.dims[0].name.en === 'Definition & Scope' && pe.dims[0].items.every((it) => /^\[English\]/.test(it.text.en)));
    assert.ok(fs.existsSync(path.join(pe.dir, 'panorama.en.md')));
    assert.ok(pe.arch.biz.layers[0].name.en === 'Stakeholders & Customers' && pe.arch.tech.layers[0].items.every((it) => /^\[English\]/.test(it.name.en) && /^\[English\]/.test(it.desc.en)));
    assert.ok(pe.arch.biz.notes.every((n) => /^\[English\]/.test(n.text.en)));
    const tr0 = svc.pano.feed.length;
    assert.deepStrictEqual(await svc.pano.translate(p.id, 'en'), { left: 0, done: 0 }, '已翻译过的不再调用大模型');
    assert.strictEqual(svc.pano.feed.length, tr0);
    assert.ok(!svc.pano.translateLater(p.id), '两种语言都有时不再加入队列');
    // 增量更新：没有新资料时保持不变；全部重建备份旧版本
    const up = await svc.pano.build({ id: p.id, mode: 'update' });
    assert.ok(svc.pano.feed.some((x) => /没有新的资料/.test(x.text)) && up.stats.items === pe.stats.items);
    const rb = await svc.pano.build({ id: p.id, mode: 'rebuild', lang: 'zh' });
    assert.strictEqual(rb.id, p.id);
    assert.ok(fs.readdirSync(path.join(rb.dir, '历史版本')).length >= 1);
    assert.ok(rb.runs.length >= 2);
    // 导出
    const out = path.join(tmp, 'pano-out');
    fs.mkdirSync(out, { recursive: true });
    for (const f of ['md', 'html', 'pptx', 'docx']) {
      const r = svc.pano.export(p.id, { format: f, lang: 'en', out: path.join(out, `p.${f}`) });
      assert.ok(fs.statSync(r.path).size > 200, f);
    }
    assert.ok(/<html/.test(fs.readFileSync(path.join(out, 'p.html'), 'utf8')) && /Definition &amp; Scope/.test(fs.readFileSync(path.join(out, 'p.html'), 'utf8')));
    assert.ok(/Business Architecture/.test(fs.readFileSync(path.join(out, 'p.html'), 'utf8')) && /Technical Architecture/.test(fs.readFileSync(path.join(out, 'p.md'), 'utf8')));
    // v3.31 架构图：HTML 内嵌 SVG（浅色 / 深色变量）；单独导出 SVG（带标题）/ PNG（只接受 PNG 数据）；界面按面板大小挑画布宽度
    const ph = fs.readFileSync(path.join(out, 'p.html'), 'utf8');
    assert.ok((ph.match(/<svg /g) || []).length === 2 && /--ad-c1:/.test(ph) && /prefers-color-scheme:dark/.test(ph) && /data-node="b\d+i\d+"/.test(ph), 'HTML 内嵌两张架构图');
    const sv = svc.pano.export(p.id, { format: 'svg', kind: 'tech', lang: 'zh', out: path.join(out, 'a.svg') });
    const svt = fs.readFileSync(sv.path, 'utf8');
    assert.ok(/^<\?xml/.test(svt) && /技术架构/.test(svt) && !/var\(--ad-/.test(svt) && /待补充（留白）/.test(svt), 'SVG 独立文件、颜色固定');
    assert.throws(() => svc.pano.export(p.id, { format: 'png', kind: 'biz', lang: 'zh', out: path.join(out, 'a.png'), data: 'data:image/png;base64,AAAA' }), /图片数据不正确/);
    assert.throws(() => svc.pano.export(p.id, { format: 'svg', kind: 'x', lang: 'zh', out: path.join(out, 'x.svg') }), /未知的架构/);
    const png = Buffer.alloc(200); png.writeUInt32BE(0x89504e47, 0);
    const pr = svc.pano.export(p.id, { format: 'png', kind: 'biz', lang: 'zh', out: path.join(out, 'a.png'), data: 'data:image/png;base64,' + png.toString('base64') });
    assert.strictEqual(fs.statSync(pr.path).size, 200);
    const ui = svc.pano.archSvg(p.id, 'biz', 'zh');
    assert.ok(/var\(--ad-bg/.test(ui.svg) && ui.w === 1200);
    const narrow = svc.pano.archSvg(p.id, 'biz', 'zh', { fit: { w: 400, h: 600 } });
    const wide = svc.pano.archSvg(p.id, 'biz', 'zh', { fit: { w: 1600, h: 400 } });
    assert.ok(narrow.w < wide.w, `窄面板用更窄的画布 ${narrow.w} < ${wide.w}`);
    const ex = svc.pano.archSvg(p.id, 'tech', 'en', { exportMode: true });
    assert.ok(/Technical Architecture/.test(ex.svg) && !/var\(--ad-/.test(ex.svg));
    const zmd = svc.pano.export(p.id, { format: 'md', lang: 'zh', out: path.join(out, 'z.md') });
    assert.ok(/## 技术架构[\s\S]*### 架构解读/.test(fs.readFileSync(zmd.path, 'utf8')) && /待补充（留白）/.test(fs.readFileSync(zmd.path, 'utf8')));
    const zdoc = svc.pano.export(p.id, { format: 'docx', lang: 'zh', out: path.join(out, 'z.docx') });
    assert.ok(fs.statSync(zdoc.path).size > 1000);
    const pp = await parsePptx(path.join(out, 'p.pptx'), { mediaDir: path.join(tmp, 'pano-media') });
    const nonblank = rb.dims.length;
    assert.ok(pp.slides.length >= 1 + 2 + nonblank + 1, `pptx 页数 ${pp.slides.length}`);
    assert.ok(pp.slides.some((s) => /Business Architecture/.test(JSON.stringify(s))) && pp.slides.some((s) => /Architecture notes/.test(JSON.stringify(s))), 'pptx 有业务 / 技术架构页');
    assert.ok(pp.slides.some((s) => /Definition & Scope/.test(JSON.stringify(s))), 'pptx 有维度名');
    // 增量补充：模拟上次只用了前 3 页资料，其余为新资料 → 只整理新的，新条目标为未读（红色角标），可逐条 / 全部标为已读
    const old = svc.pano.load(p.id);
    const keep = new Set(old.sources.slice(0, 3).map((x) => x.ref));
    old.sources = old.sources.filter((x) => keep.has(x.ref));
    for (const d of old.dims) d.items = d.items.filter((it) => it.refs.some((r) => keep.has(r))).map((it) => ({ ...it, refs: it.refs.filter((r) => keep.has(r)) }));
    for (const k of ['biz', 'tech']) { for (const l of old.arch[k].layers) l.items = l.items.filter((it) => it.refs.some((r) => keep.has(r))); old.arch[k].notes = old.arch[k].notes.filter((n) => n.refs.some((r) => keep.has(r))); }
    svc.pano.save(old);
    const itemsBefore = svc.pano.get(p.id).stats.items;
    const inc = await svc.pano.build({ id: p.id, mode: 'update' });
    assert.ok(inc.stats.unread > 0 && inc.stats.items > itemsBefore, `增量补充 ${inc.stats.unread} 条`);
    assert.ok(inc.dims.some((d) => d.items.some((it) => !it.unread)), '原有条目不是未读');
    assert.ok(inc.sources.some((x) => x.unread) && inc.sources.filter((x) => keep.has(x.ref)).every((x) => !x.unread), '只有新资料标为未读');
    assert.strictEqual(inc.runs[inc.runs.length - 1].newItems, inc.stats.unread);
    assert.strictEqual(svc.pano.list().find((r) => r.id === p.id).unread, inc.stats.unread);
    assert.ok(inc.stats.unreadBiz > 0 && inc.stats.unreadTech > 0 && inc.stats.unread === inc.stats.unreadMap + inc.stats.unreadBiz + inc.stats.unreadTech, '架构的新组件也是未读');
    assert.ok(inc.sources.every((x) => inc.dims.some((d) => d.items.some((it) => it.refs.includes(x.ref))) || ['biz', 'tech'].some((k) => inc.arch[k].layers.some((l) => l.items.some((it) => it.refs.includes(x.ref))) || inc.arch[k].notes.some((n) => n.refs.includes(x.ref)))), '来源都被引用');
    const bl = inc.arch.biz.layers.findIndex((l) => l.items.some((it) => it.unread));
    const bj = inc.arch.biz.layers[bl].items.findIndex((it) => it.unread);
    const r0 = svc.pano.markRead(p.id, [`b${bl}i${bj}`]);
    assert.strictEqual(r0.stats.unreadBiz, inc.stats.unreadBiz - 1);
    inc.stats.unread = r0.stats.unread;
    const di = inc.dims.findIndex((d) => d.items.some((it) => it.unread));
    const dj = inc.dims[di].items.findIndex((it) => it.unread);
    const r1 = svc.pano.markRead(p.id, [`d${di}i${dj}`]);
    assert.strictEqual(r1.stats.unread, inc.stats.unread - 1);
    assert.strictEqual(r1.updated, inc.updated, '标为已读不改更新时间');
    const r2 = svc.pano.markRead(p.id);
    assert.ok(r2.stats.unread === 0 && !r2.sources.some((x) => x.unread) && svc.pano.list().find((r) => r.id === p.id).unread === 0);
    const rb2 = await svc.pano.build({ id: p.id, mode: 'rebuild', lang: 'zh' });
    assert.strictEqual(rb2.stats.unread, 0, '全部重建不标未读');
    // 旧的全景图（v3.29 生成，没有架构）：“生成架构图”用已有的来源补出业务 / 技术架构
    const o29 = svc.pano.load(p.id); delete o29.arch; svc.pano.save(o29);
    assert.ok(!svc.pano.get(p.id).stats.hasArch);
    const ga = await svc.pano.build({ id: p.id, mode: 'arch' });
    check(ga);
    assert.ok(ga.stats.hasArch && ga.stats.biz.items > 0 && ga.runs[ga.runs.length - 1].mode === 'arch' && ga.stats.items === rb2.stats.items);
    // 列表与回收站
    assert.strictEqual(svc.pano.list().length, 2);
    const n0 = svc.trash.count();
    svc.pano.remove([offId]);
    assert.strictEqual(svc.pano.list().length, 1);
    assert.strictEqual(svc.trash.count(), n0 + 1);
    const item = svc.trash.list().find((x) => x.kind === 'panorama');
    await svc.trash.restore([item.id]);
    assert.strictEqual(svc.pano.list().length, 2);
    assert.ok(svc.pano.get(offId).dims.length === 10, '还原后可读取');
  } finally {
    if (fake === undefined) delete process.env.PPTA_FAKE_LLM; else process.env.PPTA_FAKE_LLM = fake;
    svc.close();
  }
});

test('v3.40 写作经验：炼丹提炼页型 / 版面 / 骨架（隐去数字与对象名）；资料越多范例越近、故事线越稳；拆解与撰写会带上；采用加分、重写减分、手工改过的页存成范例；Wiki 检索按稀有度加权', async () => {
  const { AgentService } = require('../electron/core/service');
  const cr = require('../electron/core/refine/craft');
  const wp = require('../electron/core/make/workplan');
  // 页型：结论式标题里顺带出现的词不误判
  for (const [t, l, want] of [['目标：两年内放行正常率达到行业前列', ['指标：改善 10 个百分点'], 'goal'], ['请批准首期试点范围与预算', [], 'next'], ['同类机场上线协同平台后，延误明显改善', ['挑战：割裂', '做法：平台', '结果：下降'], 'case'], ['三个阶段完成建设，首期 6 个月见效', ['一期（0-6 个月）：打通', '二期（6-12 个月）：优化'], 'roadmap'], ['信息安全保障体系', [], 'risk'], ['机场行业发展趋势', [], 'background'], ['随便一句话', [], 'other']]) assert.strictEqual(cr.scoreRole({ title: t, lines: l }), want, t);
  assert.strictEqual(cr.scoreRole({ title: '运行情况', table: { rows: [['月份', '正常率'], ['1 月', '70%'], ['2 月', '74%']] } }), 'data', '数字表格按数据页');
  assert.strictEqual(cr.mask('滨海机场 2023 年旅客 2850 万人次，增长 3%-5%', ['滨海机场']), '〔对象〕 N 年旅客 N 万人次，增长 N%-N%'.replace('N%-N%', cr.mask('3%-5%')));
  assert.deepStrictEqual([cr.formOf('放行正常率提升到 88%'), cr.formOf('为什么现在做'), cr.formOf('总体架构')], ['claim', 'question', 'topic']);
  const svc = new AgentService(path.join(tmp, 'data-v340')); svc.setConfig({ thumbnails: 'off' }); process.env.PPTA_FAKE_LLM = '1';
  const db = svc.store.db;
  const next = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  const T = [['机场运行协同', '机场', '放行正常率', '航班'], ['银行信贷风控', '银行', '不良贷款率', '贷款'], ['医院信息集成', '医院', '候诊时间', '患者']];
  let no = 0;
  const add = (t, extra = {}) => {
    const i = ++no; const name = `${t[0]}汇报${i}.pptx`;
    const sl = [[`${t[0]}汇报`, '信息部'], [`${t[2]}仅 ${60 + i}%，瓶颈在${t[3]}信息不同步`, `滨海${t[1]}数据分散：分布在 5 个系统\n滨海${t[1]}响应滞后：平均 30 分钟`], [`以数据平台为核心，解决${t[3]}协同问题`, '数据：统一口径\n流程：异常自动派单\n看板：全局可视'], [`${t[0]}采用三层架构`, '接入层：对接系统\n平台层：数据中台\n应用层：协同看板'], ['三个阶段完成建设', '一期（0-6 个月）：打通数据\n二期（6-12 个月）：流程优化'], [`预计每年减少损失 ${300 + i} 万元`, `效率：${t[2]}改善\n成本：人力减少 12%`], ['谢谢', '']];
    const fid = Number(db.prepare("INSERT INTO files(path, name, kind, status, size, mtime, slide_count) VALUES (?, ?, 'ppt', 'parsed', 1, 1, ?)").run(`/x/${name}`, name, sl.length).lastInsertRowid);
    sl.forEach((x, k) => db.prepare("INSERT INTO slides(file_id, idx, title, text, notes, hidden) VALUES (?, ?, ?, ?, '', 0)").run(fid, k + 1, x[0], x[1]));
    db.prepare("INSERT INTO wiki_sources(file_id, fp, slug, title, summary, points, concepts, extra, tags, category, kind, path, engine, at) VALUES (?, 'f', ?, ?, ?, ?, '[]', '{}', '[]', '', 'ppt', ?, 'x', 1)").run(fid, `sources/${fid}`, extra.title || name, extra.summary || sl[1][0], JSON.stringify(sl.slice(2, 6).map((x) => x[0])), `/x/${name}`);
    return fid;
  };
  try {
    svc.wiki.init(); svc.craft.init();
    const pg = { no: 3, title: '放行正常率的现状与痛点', focus: '说明延误原因', layout: 'content' };
    assert.strictEqual(svc.craft.brief(pg, { topic: '机场运行协同' }), null, '没有资料时不加内容'); assert.strictEqual(svc.craft.storyline('机场运行协同'), null);
    add(T[1]); await svc.craft.backfill(); const far = svc.craft.brief(pg, { topic: '机场运行协同' }); assert.ok(far && /银行/.test(far.list[0].doc), '资料少：只能借鉴别的主题的同类页');
    const p1 = svc.craft.probe('机场运行协同');
    const a1 = add(T[0]); add(T[2]); for (let i = 0; i < 8; i++) add(T[i % 3]);
    assert.strictEqual(svc.craft.pending().length, 10); assert.deepStrictEqual(await svc.craft.backfill(), { done: 10, total: 10 }); assert.strictEqual(svc.craft.pending().length, 0);
    const b = svc.craft.brief(pg, { topic: '机场运行协同' });
    assert.ok(/机场运行协同/.test(b.list[0].doc) && b.role === 'pain', '资料多了：换成同主题范例'); assert.ok(!/滨海机场/.test(b.text.split('## 范例')[1].split('\n').slice(1).join('')) && !/\d 个系统/.test(b.text) && /不得写进本页/.test(b.text), '数字与对象名已隐去');
    assert.strictEqual(new Set(b.list.map((x) => x.file_id)).size, b.list.length); assert.ok(/同类 \d+ 页/.test(b.text));
    const p2 = svc.craft.probe('机场运行协同'); assert.ok(p2.fit > p1.fit, `匹配度随资料上升 ${p1.fit} → ${p2.fit}`); assert.ok(p2.curve.every((x, i, l) => !i || x.fit >= l[i - 1].fit) && p2.curve[0].fit === 0, JSON.stringify(p2.curve));
    // 模板自己不算范例；停用、进回收站的不用
    assert.ok(!svc.craft.brief(pg, { topic: '机场运行协同', skip: new Set([cr.flat('机场运行协同汇报2')]) }).list.some((x) => x.file_id === a1));
    const id0 = b.list[0].id; svc.craft.toggle({ ids: [id0], on: false }); assert.ok(!svc.craft.brief(pg, { topic: '机场运行协同' }).ids.includes(id0)); svc.craft.put(svc.craft.detail(id0).file_id, 'f'); assert.strictEqual(svc.craft.overview().off, 1, '重新提炼后仍保持停用');
    db.prepare("UPDATE craft_pages SET off = 0").run();
    db.prepare("UPDATE files SET status = 'recycled' WHERE name LIKE '机场%'").run(); assert.ok(!/机场/.test(svc.craft.brief(pg, { topic: '机场运行协同' }).list.map((x) => x.doc).join())); db.prepare("UPDATE files SET status = 'parsed'").run();
    // 故事线与空模板
    const st = svc.craft.storyline('机场运行协同 汇报'); assert.ok(st.n >= 3 && st.docs[0].doc.startsWith('机场')); const order = svc.craft.common(st).map((x) => x.role); assert.ok(order.indexOf('pain') < order.indexOf('solution') && order.indexOf('solution') < order.indexOf('roadmap'), order.join());
    const lp = svc.craft.pagesFrom(st, '机场运行协同'); assert.ok(lp.length >= 7 && lp[0].layout === 'title' && lp[lp.length - 1].layout === 'end');
    const plan = wp.heuristicDecompose({ name: 'x', slides: [], layouts: [], slideCount: 0 }, { topic: '机场', learned: lp }); assert.deepStrictEqual(wp.parsePlanMd(wp.planToMd(plan)).plan.pages.map((p) => p.title), plan.pages.map((p) => p.title));
    // 整条流程：空模板 → 按故事线规划 → 撰写时带范例 → 手工改过的页存成范例 → 重写减分
    const seen = []; const ask = svc.work.askAi; svc.work.askAi = function (job, task, input, ms) { seen.push([task, input]); return ask.call(this, job, task, input, ms); };
    const steps = []; const as = svc.ai.agentStep; svc.ai.agentStep = function (o) { steps.push(o.messages[0].text); return as.call(this, o); };
    const tpl = path.join(__dirname, 'fixtures', 'tpl-blank.pptx');
    let fin = next(); const { runId } = await svc.workStart({ prompt: '机场运行协同汇报\n面向高层', template: tpl }); let e = await fin; assert.strictEqual(e.ev.status, 'review', JSON.stringify(e.ev));
    assert.deepStrictEqual(seen.map((x) => x[0]), ['workOutline', 'workFramework']); assert.ok(/常见故事线/.test(seen[0][1].craft) && seen[0][1].hint.length === lp.length);
    assert.ok(e.run.feed.some((x) => /参考了 \d+ 份同类 PPT 的故事线/.test(x.text || ''))); const n = svc.work.doc(runId, 'plan').pages.length; assert.strictEqual(n, lp.length);
    fin = next(); await svc.work.pipeWrite(runId, {}); e = await fin; assert.strictEqual(e.ev.status, 'review', JSON.stringify(e.ev));
    assert.ok(steps.some((x) => /# 同类页面的写法/.test(x)) && e.run.feed.some((x) => /借鉴 《/.test(x.text || ''))); assert.ok(svc.craft.overview().uses > 0);
    const use = db.prepare("SELECT * FROM craft_use WHERE run_id = ? AND no = 2").all(runId); assert.ok(use.length);
    fin = next(); await svc.work.pipeWrite(runId, { pages: [2] }); await fin; const w0 = db.prepare('SELECT weight, redo FROM craft_pages WHERE id = ?').get(use[0].craft_id); assert.ok(w0.weight < 0 && w0.redo === 1, '重写 → 减分');
    const c = svc.work.doc(runId, 'content'); const cp = wp.parseContentMd(c.text).content.pages[2]; cp.title = '三项数据断点拖慢放行'; cp.bullets = [{ text: '计划断点：航班计划靠人工录入', level: 0 }, { text: '保障断点：节点时间靠电话上报', level: 0 }, { text: '放行断点：排序规则不透明', level: 0 }]; cp.visual = 'cards';
    svc.work.docSave(runId, 'content', wp.replacePageBlock(c.text, cp));
    fin = next(); await svc.work.pipeBuild(runId, {}); e = await fin; assert.strictEqual(e.ev.status, 'done', JSON.stringify(e.ev));
    const o = svc.craft.overview(); assert.strictEqual(o.own, 1, '只有手工改过的页存成范例'); assert.ok(o.kept > 0);
    const mine = svc.craft.list().find((x) => x.run_id === runId); assert.strictEqual(mine.title, '三项数据断点拖慢放行'); assert.ok(svc.craft.match({ title: '放行的数据断点', focus: '航班计划人工录入', layout: 'content', topic: '机场' }).slice(0, 3).some((x) => x.id === mine.id));
    assert.ok(svc.craft.detail(use[0].craft_id).runs.some((x) => x.run_id === runId));
    // Wiki 检索：到处都有的词不压过少见的词
    for (let i = 0; i < 40; i++) add(T[0], { title: `系统建设汇报 ${i}`, summary: '机场系统建设汇报' }); const rare = add(T[0], { title: '行李错运', summary: '错运率下降的办法' });
    assert.strictEqual((await svc.wiki.retrieve('机场系统建设 错运', 5))[0].file_id, rare);
    // 移出资料库 → 写法一并移除；后台任务
    svc.craft.dropFile(a1); assert.ok(!svc.craft.list().some((x) => x.file_id === a1)); const r = await svc.craft.build(); assert.ok(r.done === r.total && svc.jobs.list().rows.some((j) => j.kind === 'craft' && j.status === 'done'));
  } finally { svc.close(); delete process.env.PPTA_FAKE_LLM; }
});
