'use strict';
// 底座：大模型连接、异步任务、回收站、崩溃日志、外部进程、反馈
const { test, assert, fs, os, path, tmp, P } = require('./helpers');

// 进程是否还在运行（已结束但未被回收的僵尸进程算已结束：容器的 1 号进程可能不回收孤儿进程）
function procAlive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; }
}

// 外部进程的测试用自带的 Node 当命令，Windows / Linux 都能跑；NEST = 再启动一个孙进程、输出它的 PID、两个都不结束
const NODE = (code) => [process.execPath, ['-e', code]];
const NEST = "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000);";
const gone = async (pid) => { for (let i = 0; i < 100; i++) { if (!procAlive(pid)) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test('Windows：只去掉程序自身 exe 的下载标记（Zone.Identifier），其他平台不处理', () => {
  const { clearDownloadMark } = require('../electron/core/base/winmark');
  const calls = [];
  const fake = (code) => ({ unlinkSync: (p) => { calls.push(p); if (code) { const e = new Error(code); e.code = code; throw e; } } });
  assert.deepStrictEqual(clearDownloadMark('C:\\a\\PPT.exe', 'win32', fake()), { result: 'cleared', file: 'C:\\a\\PPT.exe' });
  assert.strictEqual(calls[0], 'C:\\a\\PPT.exe:Zone.Identifier');
  assert.strictEqual(clearDownloadMark('C:\\a\\PPT.exe', 'win32', fake('ENOENT')).result, 'none');
  assert.strictEqual(clearDownloadMark('C:\\a\\PPT.exe', 'win32', fake('EPERM')).result, 'failed');
  calls.length = 0;
  assert.strictEqual(clearDownloadMark('/opt/ppt', 'linux', fake()).result, 'none');
  assert.strictEqual(calls.length, 0);
});

test('AI 调用模块：脚本统一给智能总结、智能搜索（查询扩展）、智能生成（关键词）复用；总结与原文件 / 解析 MD 关联', async () => {
  const { AgentService } = require('../electron/core/service');
  delete process.env.PPTA_FAKE_LLM;
  const svc = new AgentService(path.join(tmp, 'dataai'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  assert.strictEqual(svc.ai.engine().ok, false);
  assert.strictEqual(svc.ai.can('expandQuery'), false);
  const en = await svc.pluginEnable(true, { script: svc.pluginExample(), auto: true });
  assert.ok(en.enabled, en.error);
  assert.ok(svc.ai.can('summarize') && !svc.ai.can('expandQuery') && !svc.ai.can('generate'), '用于搜索 / 生成默认关闭');
  const id = svc.addTask(P('机场运营'));
  const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done;
  for (let i = 0; i < 100; i++) { const st = svc.summary.state(); if (!st.counts.queued && !st.counts.running) break; await new Promise((r) => setTimeout(r, 200)); }
  // 总结与原文件、解析 MD 关联
  const list = svc.summary.list();
  assert.ok(list.length >= 3);
  for (const x of list) {
    const md = fs.readFileSync(x.md_path, 'utf8');
    assert.ok(md.startsWith('---\n原文件: ') && md.includes('解析 Markdown: ') && md.includes(`文档编号: ${x.file_id}`), '总结文件头部写明来源');
    assert.ok(x.src_md && x.src_md === x.file_md, '入库时记录解析 MD');
  }
  const d = await svc.fileDetail(list[0].file_id, { record: false });
  assert.ok(d.summary && d.summary.md_path === list[0].md_path, '文件详情带总结');
  let q = await svc.searchQuery('航班过站', { record: false });
  assert.ok(q.files.some((f) => f.summary), '搜索结果中的文件带总结');
  assert.strictEqual(q.analysis.llmUsed, false, '未勾选“用于智能搜索”时不调用');
  // 勾选“用于智能搜索 / 智能生成”后，同一个脚本参与查询扩展与需求理解
  svc.setConfig({ plugins: { summary: { useForSearch: true, useForGenerate: true } } });
  assert.ok(svc.ai.can('expandQuery') && svc.ai.can('generate'));
  q = await svc.searchQuery('航班 过站 保障', { record: false });
  assert.strictEqual(q.analysis.llmUsed, true, '查询扩展走 AI 脚本');
  const kw = await svc.ai.generateKeywords('航班过站保障 关键里程碑');
  assert.ok(kw && kw.keywords.includes('关键里程碑'));
  const g = await svc.smartCandidates('航班过站保障 关键里程碑', {});
  assert.ok(g.analysis && Array.isArray(g.analysis.aiKeywords), '智能生成使用 AI 关键词');
  assert.ok(svc.ai.state().calls.ok >= 3);
  svc.close();
});

test('反馈邮件：SMTP 客户端（AUTH LOGIN、UTF-8 主题与正文）', async () => {
  const net = require('net');
  const { sendMail } = require('../electron/core/base/mailer');
  const got = { cmds: [], data: '' };
  const server = net.createServer((sock) => {
    let buf = '', inData = false;
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; sock.write('250 queued\r\n'); } else got.data += line + '\n'; continue; }
        got.cmds.push(line);
        if (/^EHLO/.test(line)) sock.write('250-fake\r\n250 AUTH LOGIN PLAIN\r\n');
        else if (line === 'AUTH LOGIN') sock.write('334 VXNlcm5hbWU6\r\n');
        else if (got.cmds.length === 3) sock.write('334 UGFzc3dvcmQ6\r\n');
        else if (got.cmds.length === 4) sock.write('235 ok\r\n');
        else if (line === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await sendMail({ host: '127.0.0.1', port, secure: false, user: 'me@example.com', pass: 'secret', from: 'me@example.com', to: 'dev@example.com', subject: '反馈：测试', text: '你好，世界' });
  server.close();
  assert.ok(got.cmds.includes('MAIL FROM:<me@example.com>'));
  assert.ok(got.cmds.includes('RCPT TO:<dev@example.com>'));
  assert.strictEqual(got.cmds[2], Buffer.from('me@example.com').toString('base64'));
  assert.ok(got.data.includes(`Subject: =?UTF-8?B?${Buffer.from('反馈：测试').toString('base64')}?=`));
  const body = got.data.split('\n\n').slice(1).join('').replace(/\n/g, '');
  assert.strictEqual(Buffer.from(body, 'base64').toString('utf8'), '你好，世界');
});

test('反馈：未配置发件邮箱时保存在本机', async () => {
  const { AgentService } = require('../electron/core/service');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-fb-'));
  const svc = new AgentService(dir);
  const r = await svc.sendFeedback({ type: '建议', text: '希望增加某功能' }, { version: 'test' });
  assert.strictEqual(r.sent, false);
  assert.strictEqual(svc.feedbackStatus().queued, 1);
  await assert.rejects(() => svc.sendFeedback({ text: '  ' }));
  svc.close();
});

test('外部进程（v3.10.1）：超时结束整个进程树；程序退出结束全部登记的进程', async () => {
  const procs = require('../electron/core/base/procs');
  const { run } = require('../electron/core/collect/office');
  procs._reset();
  // 子进程再启动一个孙进程：超时后两个都要结束
  const r = await run(...NODE(NEST), { timeout: 3000, name: 'test' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.timedOut, true);
  const grand = Number(r.stdout.trim());
  assert.ok(grand > 0);
  assert.ok(await gone(grand), '孙进程应已结束');
  assert.strictEqual(procs.state().children.length, 0);
  // 正常结束：返回输出、移出登记
  const ok = await run(...NODE("console.log('hi'); console.error('err')"), { timeout: 20000 });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.stdout.trim(), 'hi');
  assert.match(ok.stderr, /err/);
  const bad = await run(...NODE('process.exit(3)'));
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.code, 3);
  const none = await run('/nonexistent/ppta-cmd', []);
  assert.strictEqual(none.ok, false);
  // 程序退出：运行中的进程（含孙进程）全部结束
  let grand2 = 0; const p = run(...NODE(NEST), { timeout: 0, onLine: (l) => { grand2 = Number(l); } });
  for (let i = 0; i < 200 && !grand2; i++) await new Promise((res) => setTimeout(res, 50));
  assert.ok(grand2 > 0);
  assert.strictEqual(procs.state().children.length, 1);
  const k = procs.killAll('测试退出');
  assert.strictEqual(k.children, 1);
  await p;
  assert.ok(await gone(grand2));
  procs._reset();
});

test('Word / PowerPoint 自动化（v3.10.1）：只关闭自己启动的实例，未正常收尾时按 PID + 启动时间结束，异常退出后下次启动清理', async () => {
  const procs = require('../electron/core/base/procs');
  const { ps, comScript } = require('../electron/core/collect/office');
  const calls = [];
  procs._reset({ runner: (script) => { calls.push(script); const out = (script.match(/Get-Process -Id (\d+)/g) || []).map((m) => `KILLED:${m.match(/\d+/)[0]}`).join('\n'); return Promise.resolve(out); } });
  const state = path.join(tmp, 'office-procs.json');
  procs.configure({ file: state });
  // 脚本报告了新启动的 Word，但被超时结束（没有 PPTA_DONE）→ 核对 PID + 启动时间后结束，记录清除
  let seen = null;
  const fakeRun = (cmd, args, { onLine }) => { onLine('PPTA_PID:1234:133700000000000001:WINWORD'); seen = JSON.parse(fs.readFileSync(state, 'utf8')); return Promise.resolve({ ok: false, timedOut: true, stdout: '', stderr: '' }); };
  await ps('x', {}, 1000, fakeRun);
  assert.strictEqual(seen.length, 1, '运行中先记到文件里（程序异常退出后下次启动清理）');
  assert.strictEqual(seen[0].start, '133700000000000001');
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0], /Get-Process -Id 1234 .*ToFileTimeUtc\(\) -eq 133700000000000001/);
  assert.strictEqual(fs.existsSync(state), false);
  // 脚本正常收尾（PPTA_DONE）→ 不再额外结束
  await ps('x', {}, 1000, (c, a, { onLine }) => { onLine('PPTA_PID:1235:133700000000000002:WINWORD'); onLine('PPTA_DONE'); return Promise.resolve({ ok: true, stdout: 'OK', stderr: '' }); });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(procs.state().office.length, 0);
  // 无效的 PID / 启动时间不会进入脚本
  assert.strictEqual(procs.reapScript([{ pid: '1; Stop-Computer', start: '1' }, { pid: 5, start: '1 -or $true' }]), '');
  // 异常退出后下次启动：读取记录文件并清理
  fs.writeFileSync(state, JSON.stringify([{ pid: 77, start: '133700000000000077', image: 'POWERPNT' }]));
  assert.strictEqual(await procs.cleanupStale(), 1);
  assert.match(calls[1], /Get-Process -Id 77 /);
  assert.strictEqual(fs.existsSync(state), false);
  // 退出时同步结束仍在使用的 Office 进程
  procs._reset({ runner: (script, { sync }) => { calls.push(script); return sync ? 'KILLED:88' : Promise.resolve('KILLED:88'); } });
  procs.addOffice({ pid: 88, start: '133700000000000088', image: 'WINWORD' });
  assert.strictEqual(procs.killAll().office, 1);
  // 自动化脚本：关闭提示框、禁用宏、本次启动的实例一律 Quit 并确认退出，不再因为已有 Word 在运行而跳过 Quit
  const s = comScript({ image: 'WINWORD', progId: 'Word.Application', setup: '$app.DisplayAlerts=0', body: '$doc=1', cleanup: '', idle: '$false' });
  assert.ok(!/\$was/.test(s));
  assert.match(s, /\$quit=\$mine\.Count -gt 0/);
  assert.match(s, /FinalReleaseComObject/);
  assert.match(s, /WaitForExit\(8000\)/);
  assert.match(s, /PPTA_DONE/);
  procs._reset();
  procs.configure({ file: null });
});

test('AI 调用脚本（v3.10.1）：超时结束脚本及其启动的子进程', async () => {
  const runner = require('../electron/core/refine/ppt_agent/scriptRunner');
  const sh = path.join(tmp, 'slow-ai.cjs');
  fs.writeFileSync(sh, NEST.replace('console.log(c.pid)', "require('fs').writeFileSync(process.argv[2], String(c.pid))"));
  const pidFile = path.join(tmp, 'slow-ai.pid');
  const r = await runner.run({ script: sh, args: '"{output}"' }, { output: pidFile }, { timeoutMs: 3000 });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /超时/);
  const grand = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(grand > 0 && await gone(grand));
});

test('agent-model（v3.20）：通用大模型连接模块可脱离应用单独使用（配置 / 加密 Key / 联网开关 / 测试 / 任务网关 / 测试替身）', async () => {
  const http = require('http');
  const am = require('../electron/core/agent-model');
  let hits = 0;
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    hits++;
    if (req.headers.authorization !== 'Bearer k-1') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"bad"}}'); return; }
    const body = JSON.parse(b);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: body.messages[0].role === 'system' ? `[${body.messages[0].content.slice(0, 6)}]${body.messages[1].content}` : 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const store = { ai: { llm: {}, allowNetwork: false } };
    const logs = [];
    const conn = new am.ModelConnection({ getConfig: () => store.ai, log: { info: (m) => logs.push(m), warn: (m) => logs.push(m) }, userAgent: 'demo/1', text: { name: '演示大模型', where: '设置 → 模型' } });
    assert.match(conn.status().reason, /还没有配置演示大模型.*设置 → 模型/, '不默认任何服务商');
    // 界面提交：明文 Key 加密、apiKeyEnc 不可由界面写入
    const { patch } = am.sanitizePatch(conn, { llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'm1', apiKey: 'k-1', apiKeyEnc: 'evil' } });
    assert.ok(patch.llm.apiKeyEnc.startsWith('b64:') && !('apiKey' in patch.llm));
    store.ai = { ...store.ai, ...patch, llm: { ...store.ai.llm, ...patch.llm } };
    assert.ok(!JSON.stringify(am.publicConfig(store.ai)).includes(patch.llm.apiKeyEnc) && am.publicConfig(store.ai).llm.hasApiKey);
    // 默认不联网：不发请求；测试可“仅本次”
    assert.strictEqual(conn.status().ok, false);
    assert.strictEqual((await conn.chat({ user: 'x' })).code, 'NOT_CONFIGURED');
    assert.strictEqual(hits, 0);
    const t = await conn.test({ once: true });
    assert.ok(t.ok && t.checks.length === 5 && hits === 1, JSON.stringify(t));
    store.ai.allowNetwork = true;
    // 任务网关：注册任务 → require
    const gw = new am.TaskGateway({ connection: conn, log: { info() {}, warn() {} } }).register({ echo: { label: '回声', system: 'SYSTEM-echo', maxTokens: 50, user: (i) => i.text } });
    const r = await gw.require('echo', { text: '你好' });
    assert.ok(r.text === '[SYSTEM]你好' && /127\.0\.0\.1.* · m1/.test(r.model), JSON.stringify(r));
    await assert.rejects(gw.require('nope', {}), /未知的 AI 任务/);
    // 中止
    const ac = new AbortController(); ac.abort();
    assert.ok((await gw.run('echo', { text: 'a' }, { signal: ac.signal })).ok === false);
    // 测试替身
    store.ai.allowNetwork = false;
    const fakeGw = new am.TaskGateway({ connection: conn, fake: () => true, fakeRun: (task, i) => `fake:${i.text}`, log: { info() {}, warn() {} } }).register({ echo: { system: 's', user: (i) => i.text } });
    assert.strictEqual((await fakeGw.require('echo', { text: 'b' })).text, 'fake:b');
    assert.ok(am.PROVIDERS.length >= 8 && am.parseJson('xx {"a":1} yy').a === 1);
    assert.ok(logs.every((m) => !m.includes('k-1')), '日志中不出现明文 Key');
  } finally { srv.close(); }
});

test('异步任务中心（v3.34）：登记 / 排队、暂停 / 继续、强制关闭、重新启动、失败、上次未完成、记录移到回收站', async () => {
  const { AgentService } = require('../electron/core/service');
  const D = path.join(tmp, 'jobs-data');
  fs.rmSync(D, { recursive: true, force: true });
  let svc = new AgentService(D);
  const wait = async (f, what) => { for (let i = 0; i < 300; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('等待超时：' + what); };
  const row = (id) => svc.jobs.list().rows.find((x) => x.id === id);
  try {
    let steps = 0, boom = false;
    const def = { run: async (a, h) => { for (let i = 0; i < a.n; i++) { await h.check(); if (boom) throw new Error('出错了'); steps++; h.update(i + 1, a.n, `第 ${i + 1} 步`); await new Promise((r) => setTimeout(r, 10)); } return `${a.n} 步`; } };
    svc.jobs.register('panoTranslate', def);
    // 排队：同一个 key 不重复加入，一个一个执行
    const a = svc.jobs.enqueue('panoTranslate', { title: 'A', args: { n: 60 }, key: 'a' });
    assert.strictEqual(svc.jobs.enqueue('panoTranslate', { title: 'A', args: { n: 60 }, key: 'a' }), a);
    const b = svc.jobs.enqueue('panoTranslate', { title: 'B', args: { n: 3 }, key: 'b' });
    await wait(() => steps > 3, '开始');
    assert.strictEqual(row(b).status, 'queued');
    assert.ok(row(a).can.pause && row(a).can.stop && row(a).view);
    // 暂停：停在检查点，不再前进；继续后做完，B 接着执行
    assert.ok(await svc.jobs.act(a, 'pause'));
    await wait(() => row(a).status === 'paused', '暂停');
    const s0 = row(a).done; await wait(() => row(b).status === 'done', 'A 暂停时 B 照样执行（v4.4）'); await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(row(a).done, s0, '暂停后不再执行');
    assert.ok(row(a).can.resume && !row(a).can.pause);
    assert.ok(await svc.jobs.act(a, 'resume'));
    await wait(() => row(a).status === 'done', 'A 做完');
    assert.deepStrictEqual([row(a).status, row(a).done, row(a).total, row(b).note], ['done', 60, 60, '3 步']);
    // 排队中的也能暂停 / 关闭；强制关闭正在执行的
    const c = svc.jobs.enqueue('panoTranslate', { title: 'C', args: { n: 500 }, key: 'c' });
    const d = svc.jobs.enqueue('panoTranslate', { title: 'D', args: { n: 1 }, key: 'd' });
    await svc.jobs.act(d, 'pause');
    assert.strictEqual(row(d).status, 'paused');
    await wait(() => row(c).status === 'running', 'C 开始');
    assert.deepStrictEqual(await svc.jobs.actAll([c, d], 'stop'), { ok: 2, errors: [] });
    await wait(() => row(c).status === 'stopped' && row(d).status === 'stopped', '关闭');
    // 重新启动：新的一条任务，旧记录注明；失败的记录原因
    boom = true;
    assert.ok(await svc.jobs.act(d, 'restart'));
    await wait(() => svc.jobs.last('panoTranslate', 'd').status === 'failed', '失败');
    assert.ok(row(d).note === '已重新启动' && row(svc.jobs.last('panoTranslate', 'd').id).error === '出错了');
    boom = false;
    // 模块自己执行的任务（track / run）：强制关闭 → onStop，暂停 → gate；没有 args 的不能重新启动
    let stopped = 0;
    const h = svc.jobs.track('mdExport', { title: 'E', total: 5, onStop: () => stopped++ });
    assert.ok(await h.gate());
    await svc.jobs.act(h.id, 'pause');
    let went = null; h.gate().then((v) => { went = v; });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(went === null && row(h.id).status === 'paused');
    await svc.jobs.act(h.id, 'stop');
    await wait(() => went === false, 'gate 返回 false');
    h.finish('stopped');
    assert.ok(stopped === 1 && row(h.id).status === 'stopped' && !row(h.id).can.restart && row(h.id).can.remove);
    // 逐块执行的循环（ticker）自动成为检查点
    const { ticker } = require('../electron/core/base/yieldy');
    let n = 0;
    const p = svc.jobs.run('library', { title: 'F' }, async () => { const t = ticker(); for (let i = 0; i < 1e6; i++) { n++; const x = t(); if (x) await x; if (i % 50 === 0) await new Promise((r) => setTimeout(r, 1)); } });
    p.catch(() => {});
    await wait(() => n > 100, 'F 开始');
    const f = svc.jobs.list().rows.find((x) => x.title === 'F');
    await svc.jobs.act(f.id, 'stop');
    await assert.rejects(() => p);
    assert.strictEqual(row(f.id).status, 'stopped');
    assert.ok(n < 1e6);
    // quiet 任务很快做完的不记
    const before = svc.jobs.list().rows.length;
    await svc.jobs.run('snap', { title: '很快', quiet: true }, async () => 1);
    assert.strictEqual(svc.jobs.list().rows.length, before);
    // 清除记录 → 回收站 → 还原
    assert.deepStrictEqual(svc.jobs.remove([a, b]), { removed: 2 });
    assert.ok(!row(a) && !row(b));
    const t = svc.trash.list().find((x) => x.kind === 'jobs');
    await svc.trash.restore([t.id]);
    assert.ok(row(a) && row(b));
    // 退出时没做完 → 下次启动标为“上次未完成”，不自动执行，可重新启动
    const g = svc.jobs.enqueue('panoTranslate', { title: 'G', args: { n: 300 }, key: 'g' });
    await wait(() => row(g).status === 'running', 'G 开始');
    svc.close(); steps = 0;
    svc = new AgentService(D);
    svc.jobs.register('panoTranslate', def);
    assert.strictEqual(row(g).status, 'interrupted');
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(steps < 3, `启动时不自动执行 ${steps}`);
    assert.ok(row(g).can.restart);
    assert.strictEqual(svc.jobs.requeueInterrupted(), 1);
    await wait(() => svc.jobs.last('panoTranslate', 'g').status === 'running', '继续');
    await svc.jobs.act(svc.jobs.last('panoTranslate', 'g').id, 'stop');
  } finally { svc.close(); }
});

test('应用回收站（v3.24）：任务、搜索历史、问答会话、技能、记录、词条、标签、规则、日志、通知都先进回收站，可还原、彻底删除', async () => {
  const { AgentService } = require('../electron/core/service');
  const D = path.join(tmp, 'trash-data');
  fs.rmSync(D, { recursive: true, force: true });
  const lib = path.join(tmp, 'trash-lib');
  fs.rmSync(lib, { recursive: true, force: true });
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  const svc = new AgentService(D);
  const events = [];
  svc.on('trash', (e) => events.push(e.count));
  try {
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id); await done;
    const parsed = (await svc.library()).filter((f) => f.status === 'parsed').length;
    assert.ok(parsed > 0);
    // 任务：移到回收站，文档仅从资料库移除；还原后任务与文档都回来；再删后彻底删除
    const del = await svc.deleteTasks([id], true);
    assert.deepStrictEqual(del.deleted, [id]);
    assert.ok(!svc.tasks().some((t) => t.id === id));
    assert.strictEqual((await svc.library()).filter((f) => f.status === 'parsed').length, 0);
    let tt = svc.trash.list().find((x) => x.kind === 'task');
    assert.ok(tt && tt.title && /个文档从资料库移除/.test(tt.detail));
    assert.strictEqual(svc.recycleList().length, parsed, '文档进文档回收站（仅移出资料库）');
    assert.strictEqual((await svc.trash.restore([tt.id])).ok, 1);
    assert.ok(svc.tasks().some((t) => t.id === id), '任务还原');
    assert.strictEqual((await svc.library()).filter((f) => f.status === 'parsed').length, parsed, '文档随任务还原');
    assert.strictEqual(svc.recycleList().length, 0);
    // 搜索历史：记录与结果文件
    await svc.searchQuery('机坪 安全');
    const h = svc.store.db.prepare('SELECT id FROM search_history').all();
    assert.ok(h.length >= 1);
    const hf = path.join(svc.searchDir(), `${h[0].id}.json`);
    assert.ok(fs.existsSync(hf));
    svc.searchHistoryClear();
    assert.ok(!fs.existsSync(hf) && !svc.store.db.prepare('SELECT 1 FROM search_history').get());
    const ts = svc.trash.list().find((x) => x.kind === 'searchHistory');
    await svc.trash.restore([ts.id]);
    assert.ok(fs.existsSync(hf) && svc.searchHistoryResult(h[0].id), '搜索历史与结果文件还原');
    // 讲解技能：文件夹移到回收站；原位置被占用时不能还原
    const cp = svc.notesGen.skillCopy('general-narration');
    svc.notesGen.skillDelete(cp.name);
    assert.ok(!svc.notesGen.state().skills.some((x) => x.name === cp.name));
    const tk = svc.trash.list().find((x) => x.kind === 'notesSkill');
    svc.notesGen.skillCopy('general-narration'); // 同名的又建了一个
    const r1 = await svc.trash.restore([tk.id]);
    assert.ok(r1.ok === 0 && /原位置已有/.test(r1.errors[0]), '冲突时不覆盖');
    svc.notesGen.skillDelete(cp.name);
    const later = svc.trash.list().filter((x) => x.kind === 'notesSkill');
    assert.strictEqual(later.length, 2);
    await svc.trash.restore([tk.id]);
    assert.ok(svc.notesGen.state().skills.some((x) => x.name === cp.name), '讲解技能还原');
    // 自定义词条
    const g = svc.glossarySave({ cat: 'airport', zh: ['回收测试词'], en: ['trash term'] });
    const mine = g.rows.find((x) => (x.zh || []).includes('回收测试词'));
    svc.glossaryDelete([mine.id]);
    const tg = svc.trash.list().find((x) => x.kind === 'glossary');
    await svc.trash.restore([tg.id]);
    assert.ok(svc.glossaryList().rows.some((x) => x.id === mine.id), '词条还原');
    // 标签
    const tag = (await svc.utags.catalog()).find((t) => !t.blocked && t.files > 0).name;
    await svc.tagBlock([tag]);
    const tb = svc.trash.list().find((x) => x.kind === 'tags');
    assert.ok(tb && tb.detail.includes(tag));
    await svc.trash.restore([tb.id]);
    assert.ok((await svc.utags.catalog()).some((x) => x.name === tag && !x.blocked), '标签还原');
    // 自定义转换规则（恢复默认 = 原规则进回收站）
    svc.setConvertRules({ ...svc.getConvertRules(), description: '我的规则' });
    svc.resetConvertRules();
    const tr = svc.trash.list().find((x) => x.kind === 'convertRules');
    await svc.trash.restore([tr.id]);
    assert.strictEqual(svc.getConvertRules().description, '我的规则');
    // 运行日志
    svc.log.info('回收站日志测试行');
    svc.logClear();
    const tl = svc.trash.list().find((x) => x.kind === 'log');
    assert.ok(tl && tl.files === 1);
    await svc.trash.restore([tl.id]);
    // 界面中的通知
    const restored = new Promise((res) => svc.once('trashRestore', res));
    svc.trashPut('notices', '2 条通知', { items: [{ id: 'a', at: 1, msg: 'x' }, { id: 'b', at: 2, msg: 'y' }] });
    assert.throws(() => svc.trashPut('tasks', 'x', {}), /不支持/);
    await svc.trash.restore([svc.trash.list().find((x) => x.kind === 'notices').id]);
    assert.strictEqual((await restored).data.items.length, 2);
    // 彻底删除：清空
    const all = svc.trash.list().map((x) => x.id);
    assert.ok(all.length >= 1);
    assert.strictEqual((await svc.trash.purge(all)).ok, all.length);
    assert.strictEqual(svc.trash.list().length, 0);
    assert.ok(events.length > 0, 'trash 事件');
  } finally { svc.close(); }
});

test('崩溃日志（v3.25）：日志放在程序目录、崩溃报告带原因 / 堆栈 / 状态 / 最近操作、上次没有正常退出的报告、旧日志合并为一份', () => {
  const cl = require('../electron/core/base/crashlog');
  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-crash-'));
  // 日志目录：便携版 exe 目录优先，不可写时退回下一个
  const save = process.env.PORTABLE_EXECUTABLE_DIR;
  process.env.PORTABLE_EXECUTABLE_DIR = path.join(D, 'app');
  assert.strictEqual(cl.logDirFor({ fallback: path.join(D, 'data') }).dir, path.join(D, 'app'));
  if (save === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR; else process.env.PORTABLE_EXECUTABLE_DIR = save;
  assert.strictEqual(cl.logDirFor({ fallback: path.join(D, 'data') }).dir, path.join(D, 'data'));
  // 崩溃报告
  const lines = [];
  const fakeLog = { write: (lv, mod, t) => { lines.push({ lv, mod, t }); return t; } };
  cl.configure({ logger: fakeLog, dir: D, version: '9.9.9', getContext: () => ({ 界面页面: 'wikichat', 正在解析的任务: '#3 测试' }) });
  cl.crumb('接口', 'workStart({"goal":"x"})');
  cl.crumb('界面', '打开页面 wikichat/work');
  const t = cl.report('主进程未捕获的异常', new TypeError('boom'));
  assert.ok(lines.length === 1 && lines[0].lv === 'ERROR' && lines[0].mod === 'crash');
  for (const k of ['崩溃报告：主进程未捕获的异常', 'TypeError: boom', '堆栈', 'v9.9.9', '主进程内存', '界面页面：wikichat', '正在解析的任务：#3 测试', 'workStart', '打开页面 wikichat/work']) assert.ok(t.includes(k), k);
  // 运行标记：正常退出会删除；留下标记说明上次没有正常退出，下次启动写报告
  cl.writeMarker();
  assert.ok(fs.existsSync(path.join(D, cl.MARKER)));
  lines.length = 0;
  const last = cl.checkLastRun();
  assert.ok(last && last.version === '9.9.9');
  assert.ok(/上次运行没有正常退出/.test(lines[0].t) && /打开页面 wikichat\/work/.test(lines[0].t) && /界面页面：wikichat/.test(lines[0].t));
  // 旧位置（数据目录）的日志合并到程序目录的日志，旧文件删除，只剩一份
  const logger = require('../electron/core/base/logger');
  const keep = logger.file;
  const old = path.join(D, 'data', 'ppt-agent.log');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, '[2026-01-01 00:00:00.000] [INFO] [app] 旧日志行\n');
  logger.file = path.join(D, 'ppt-agent.log');
  fs.writeFileSync(logger.file, '[2026-12-10 00:00:00.000] [INFO] [app] 新日志行\n');
  assert.ok(logger.adopt(old));
  const all = fs.readFileSync(logger.file, 'utf8');
  assert.ok(!fs.existsSync(old) && all.indexOf('旧日志行') < all.indexOf('新日志行') && all.includes('以上为旧位置的日志'));
  logger.file = keep;
});

test('v261224 两套版本号：发布名与语义化版本在各处一致', () => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const v = require('../electron/core/base/version');
  assert.match(pkg.release, /^v\d{6}$/); assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.strictEqual(v.label, `${pkg.release} · v${pkg.version}`);
  for (const a of [pkg.build.artifactName, pkg.build.portable.artifactName]) assert.ok(a.startsWith(`PPT-Agent-${pkg.release}-\${version}-`), a);
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.strictEqual(lock.version, pkg.version); assert.strictEqual(lock.packages[''].version, pkg.version);
  const doc = fs.readFileSync(path.join(root, 'docs/需求文档.md'), 'utf8');
  assert.ok(doc.includes(`| v${pkg.version} / ${pkg.release} |`), '需求文档的版本记录里没有当前版本');
});

test('v261224 菜单布局：旧布局换成新的默认分组、隐藏的仍隐藏，可恢复旧分组；合并的菜单不丢', async () => {
  const M = await import(require('url').pathToFileURL(path.join(__dirname, '../src/app/menuLayout.js')).href);
  const all = (m) => m.groups.flatMap((g) => g.items).sort();
  const keys = Object.keys(M.MENU_ITEMS).sort();
  assert.deepStrictEqual(all(M.DEFAULT_MENU), keys, '默认布局包含全部菜单，且不重复');
  const old = { groups: [
    { key: 'over', title: '我的总览', icon: '📊', color: 'over', items: ['search', 'analytics', 'alllib', 'monitor', 'groups', 'tags', 'notesreview'] },
    { key: 'custom1', title: '常用', icon: '📁', color: 'over', items: ['wikichat', 'mdexport'] },
    { key: 'smart', title: '智能模块', icon: '🤖', color: 'smart', items: ['basket', 'pptproc', 'generate', 'merge', 'llmwiki', 'panorama', 'plugins'] },
    { key: 'maint', title: '维护', icon: '🧰', color: 'maint', items: ['recycle', 'logs', 'notices'] },
  ], hidden: ['merge', 'wikichat', 'tags', 'mdexport', 'basket'] };
  const n = M.normalizeMenu(old);
  assert.deepStrictEqual(n.groups, M.DEFAULT_MENU.groups);
  assert.deepStrictEqual(n.hidden.sort(), ['basket', 'tags'], '合并的菜单全部隐藏过才隐藏');
  const k = M.normalizeMenu(old, true);
  assert.deepStrictEqual(all(k), keys); assert.strictEqual(k.rev, M.MENU_REV);
  assert.strictEqual(k.groups[0].title, '我的总览'); assert.deepStrictEqual(k.groups[1].items, ['ask', 'basket']);
  assert.deepStrictEqual(M.normalizeMenu(k), k, '保存后再读取不变');
  assert.strictEqual(M.menuOf('work'), 'ask'); assert.strictEqual(M.menuOf('notesreview'), 'pptproc'); assert.strictEqual(M.menuOf('analytics'), 'alllib'); assert.strictEqual(M.menuOf('task'), 'task');
  // 第 2 代布局（4.0 – 4.2）：查找问答 + 生成 PPT 合成一组，其余顺序不变
  const g = (key, title, icon, items, x = {}) => ({ key, title, icon, color: 'over', hidden: false, items, ...x });
  const r2 = (x = {}, hidden = [], make = '生成 PPT') => ({ rev: 2, hidden, groups: [g('maint', '维护', '🧰', ['recycle', 'logs', 'notices']), g('make', make, '⑤', ['work', 'generate'], x), g('find', '查找问答', '④', ['search', 'ask']), g('deliver', '处理交付', '⑥', ['pptproc', 'notesreview', 'basket']), g('organize', '整理资料', '②', ['alllib', 'groups', 'tags']), g('refine', '提炼知识', '③', ['plugins', 'llmwiki', 'panorama'])] });
  const a = M.normalizeMenu(r2()); assert.deepStrictEqual(all(a), keys);
  assert.deepStrictEqual(a.groups.map((x) => `${x.icon}${x.title}`), ['🧰维护', '④查找与生成', '⑤PPT处理', '②整理资料', '③提炼知识']); assert.deepStrictEqual(a.hidden, []);
  assert.deepStrictEqual(a.groups[1].items, ['search', 'ask']);
  assert.deepStrictEqual(M.normalizeMenu(r2({ hidden: true })).hidden, [], '只隐藏了生成，问答仍在用');
  assert.deepStrictEqual(M.normalizeMenu(r2({ hidden: true }, ['ask'])).hidden, ['ask'], '合并前的都隐藏过');
  const own = M.normalizeMenu(r2({}, [], '做汇报')); assert.deepStrictEqual(own.groups[1].title, '做汇报'); assert.deepStrictEqual(all(own), keys, '改过名称的分组保留');
});

test('大模型设置（v4.9）：不被别的设置盖掉；换数据目录仍用最近保存的；config.json 损坏时用备份；请求到时限一定返回', async () => {
  const { AgentService } = require('../electron/core/service'); const http = require('http');
  const user = path.join(tmp, 'llm-user'), A = path.join(tmp, 'llm-a'), B = path.join(tmp, 'llm-b'), C = path.join(tmp, 'llm-c'); const open = (d) => new AgentService(d, { userDir: user }); const llm = (s) => s.getConfig().pptAgent.llm;
  let s = open(A); const old = s.getConfig(); s.pptAgentSetConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: 'http://127.0.0.1:1/v1', model: 'new', apiKey: 'sk-secret' }, allowNetwork: true });
  // 界面的 setConfig 带着旧的大模型设置：忽略
  const src = fs.readFileSync(path.join(__dirname, '../electron/ipc/system.js'), 'utf8'); assert.match(src, /setConfig: \(patch\) => \{ const \{ pptAgent, llmAt, ai, \.\.\.rest \}/);
  { const { pptAgent, llmAt, ai, ...rest } = old; s.setConfig({ ...rest, closeAction: 'quit' }); assert.ok(pptAgent); } assert.deepStrictEqual([llm(s).model, llm(s).hasApiKey, s.config.closeAction], ['new', true, 'quit']); s.close();
  assert.ok(!fs.readFileSync(path.join(user, 'llm.json'), 'utf8').includes('sk-secret'), 'Key 加密保存');
  s = open(A); assert.strictEqual(llm(s).model, 'new'); s.close();
  // 另一个数据目录：直接能用；在那里改了，回来也是新的
  s = open(B); assert.deepStrictEqual([llm(s).model, llm(s).hasApiKey, s.getConfig().pptAgent.allowNetwork], ['new', true, true]); s.pptAgentSetConfig({ llm: { model: 'newer' } }); s.close(); s = open(A); assert.strictEqual(llm(s).model, 'newer');
  // 写坏了：用备份
  s.setConfig({ closeAction: 'tray' }); s.close(); fs.writeFileSync(path.join(A, 'config.json'), '{"closeAc'); s = open(A); assert.deepStrictEqual([llm(s).model, s.config.closeAction], ['newer', 'quit']); s.close();
  // 没有用户目录（单独使用）时只存在数据目录
  s = new AgentService(C); assert.strictEqual(llm(s).model, '');
  // 服务器一直不回复：到时限返回错误
  const srv = http.createServer(() => {}); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    s.pptAgentSetConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'm', apiKey: 'k' }, allowNetwork: true }); s.ai.llm.fetchImpl = () => new Promise((r, no) => setTimeout(() => no(new Error('晚到的结果')), 1500)); // 不理会中断的请求
    const t = Date.now(); const r = await s.ai.llm.chat({ user: 'x', timeoutMs: 400 }); assert.ok(!r.ok && r.code === 'TIMEOUT' && Date.now() - t < 3000, JSON.stringify(r));
  } finally { srv.closeAllConnections(); srv.close(); s.close(); }
});
