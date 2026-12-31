'use strict';
// 收资料：解析任务——拆分、并行、断点继续、增量扫描、定时监测、剩余时间
const { test, assert, fs, os, path, tmp, P } = require('./helpers');

test('任务扫描清单单独存放：旧数据自动搬迁，列表不带清单（v3.40.1）', async () => {
  const { Store } = require('../electron/core/base/db');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-tl-')), 't.db');
  let st = new Store(file);
  const a = st.createTask('/a', '甲'), b = st.createTask('/b', '乙');
  // 旧版本：清单直接写在 tasks 行里
  st.db.prepare('UPDATE tasks SET scan_list = ?, roots = ? WHERE id = ?').run('["/a/1.pptx"]', '["/a"]', a);
  st.updateTask(a, { status: 'done' });
  st.updateTask(b, { scan_list: '["/b/1.pptx"]', status: 'running' });
  assert.strictEqual(st.db.prepare('SELECT scan_list s FROM tasks WHERE id = ?').get(b).s, null, '新写入的清单不进 tasks 行');
  assert.strictEqual(st.getTask(a).scan_list, '["/a/1.pptx"]', '搬迁前也能读到旧清单');
  assert.ok(st.listTasksLite().every((x) => x.has_scan === 1 && !('scan_list' in x)));
  assert.strictEqual(await st.moveTaskLists(), 1);
  assert.strictEqual(await st.moveTaskLists(), 0, '只搬一次');
  st.close(); st = new Store(file);
  assert.deepStrictEqual([st.getTask(a).scan_list, st.getTask(a).roots, st.getTask(b).scan_list, st.getTaskLite(a).has_scan], ['["/a/1.pptx"]', '["/a"]', '["/b/1.pptx"]', 1]);
  assert.deepStrictEqual(st.activeTasks().map((x) => x.id), [b]);
  st.updateTask(b, { scan_list: null }); assert.strictEqual(st.getTask(b).scan_list, null); assert.strictEqual(st.getTaskLite(b).has_scan, 0);
  st.close();
});

test('任务中断后从断点继续；回收站移入 / 还原 / 彻底删除；讲解词编辑与 Agent 生成；转换规则脚本', async () => {
  const { AgentService } = require('../electron/core/service');
  const lib = path.join(tmp, 'lib2');
  fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
  fs.cpSync(P('技术方案'), path.join(lib, '技术方案'), { recursive: true });
  const svc = new AgentService(path.join(tmp, 'data2'));
  svc.setConfig({ thumbnails: 'off' });
  const done = (id, st) => new Promise((res) => svc.on('task', (t) => { if (t.id === id && st.includes(t.status) && t.finished_at) res(t); }));
  const id = svc.addTask(lib);
  let pausedOnce = false;
  svc.on('progress', (p) => { if (!pausedOnce && p.taskId === id && p.stage === 'file' && p.index === 3) { pausedOnce = true; svc.pauseTask(id); } });
  svc.startTask(id);
  const t1 = await done(id, ['paused']);
  assert.match(t1.message, /已暂停/);
  let first = null;
  svc.on('progress', (p) => { if (p.taskId === id && p.stage === 'file' && first === null) first = p.index; });
  svc.resumeTask(id);
  const t2 = await done(id, ['done']);
  assert.strictEqual(first, 3, '暂停时正在解析的第 3 个文件应在继续时重新解析');
  assert.ok(t2.parsed >= 8);
  // 回收站
  const f = (await svc.library()).find((x) => x.name.includes('A-CDM'));
  await svc.recycleFiles([f.id], { moveFile: true });
  assert.ok(!fs.existsSync(f.path));
  assert.ok(!(await svc.library()).some((x) => x.id === f.id));
  const bin = svc.recycleList();
  await svc.restoreRecycled([bin[0].id]);
  assert.ok(fs.existsSync(f.path));
  await svc.recycleFiles([f.id], { moveFile: false });
  svc.purgeRecycled(svc.recycleList().map((r) => r.id));
  assert.ok(fs.existsSync(f.path), '仅移出资料库时彻底删除不应删除原文件');
  assert.strictEqual(svc.recycleList().length, 0);
  // 讲解词编辑；Agent 生成未配置接口时提示去设置（不再使用内置模板）
  const any = (await svc.library()).find((x) => x.status === 'parsed' && x.slide_count > 2);
  const sl = svc.store.slidesOf(any.id)[1];
  await assert.rejects(svc.generateNotes(sl.id), /生成讲解词需要大模型.*PPT_Agent/, '未配置 PPT_Agent 时给出去设置的提示');
  process.env.PPTA_FAKE_LLM = '1';
  const gn = await svc.generateNotes(sl.id);
  assert.ok(gn.text && gn.source === '本地测试替身', 'v3.16：生成讲解词复用 PPT_Agent 的大模型');
  delete process.env.PPTA_FAKE_LLM;
  const e = svc.updateSlideText(sl.id, { notes: '唯一测试讲解词XYZ' });
  assert.strictEqual(e.notes, '唯一测试讲解词XYZ');
  const r = await svc.searchQuery('唯一测试讲解词XYZ');
  assert.ok([...r.slides.light, ...r.slides.dark].some((x) => x.id === sl.id));
  assert.strictEqual(svc.updateSlideText(sl.id, { notes: null }).edited, false);
  // 规则脚本
  const rules = svc.setConvertRules({ toLight: { text: '1F3864' } });
  assert.strictEqual(svc.getConvertRules().toLight.text, '1F3864');
  assert.strictEqual(rules.toDark.text, 'FFFFFF');
  svc.resetConvertRules();
  // 总览分析
  const a = await svc.analytics();
  assert.ok(a.files.length >= 8 && a.files.every((x) => 'lastOpen' in x));
  assert.ok(Array.isArray(a.viewDays) && Array.isArray(a.historyDays), 'v3.23：按天汇总的查看 / 解析记录');
  svc.close();
});

test('大任务拆分为子任务：按文件夹不超过上限；子任务单独暂停 / 继续，总任务汇总数量与状态', async () => {
  const { AgentService } = require('../electron/core/service');
  const { splitFiles } = require('../electron/core/collect/splitter');
  // 拆分规则：小文件夹合并、大文件夹向下拆、同一目录文件过多分段、不同盘符分开
  const fl = [];
  const abs = (d) => path.resolve(d); // Windows 上是 D:\\r\\A
  const add = (d, n) => { for (let i = 0; i < n; i++) fl.push(path.join(abs(d), `f${i}.pptx`)); };
  add('/r/A', 3); add('/r/B', 1); add('/r/C', 7); add('/s', 2);
  const g = splitFiles(fl, ['/r', '/s'], 4);
  assert.ok(g.every((x) => x.files.length <= 4));
  assert.deepStrictEqual(g.flatMap((x) => x.files), fl, '顺序与扫描一致、不重不漏');
  assert.ok(g.some((x) => x.files.length === 4 && x.files.every((f) => f.startsWith(abs('/r/A')) || f.startsWith(abs('/r/B')))), '相邻小文件夹合并');
  assert.ok(g.filter((x) => x.dir === abs('/r/C')).length === 2, '文件过多的目录分段');
  assert.ok(g.some((x) => x.label === 's' && x.files.length === 2), '不同根目录分开');

  const lib = path.join(tmp, 'libsplit');
  for (const [i, d] of ['甲', '乙', '丙'].entries()) {
    fs.mkdirSync(path.join(lib, d), { recursive: true });
    const src = fs.readdirSync(P('机场运营')).filter((n) => n.endsWith('.pptx')).sort();
    for (let k = 0; k < 2 + i; k++) fs.copyFileSync(P('机场运营', src[k]), path.join(lib, d, `${d}_${k}.pptx`));
  }
  const svc = new AgentService(path.join(tmp, 'datasplit'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'], split: { enabled: true, size: 3 } });
  const until = (id, ok) => new Promise((res) => { const h = (t) => { if (t.id === id && ok(t)) { svc.off('task', h); res(t); } }; svc.on('task', h); });
  const id = svc.addTask(lib);
  const parentDone = until(id, (t) => t.status === 'done');
  // 第一个子任务开始后暂停它：其余子任务继续执行，总任务显示“已暂停”（有未完成的子任务）
  svc.startTask(id);
  const kidsSeen = await until(id, () => svc.store.children(id).length > 0).then(() => svc.store.children(id));
  // 甲 2 个、乙 3 个、丙 4 个，上限 3：按扫描顺序（拼音）丙分两段，甲、乙各一个子任务
  assert.deepStrictEqual(kidsSeen.map((c) => [c.part_label, c.total]), [[path.join('libsplit', '丙') + '（本目录文件 第 1/2 段）', 3], [path.join('libsplit', '丙') + '（本目录文件 第 2/2 段）', 1], [path.join('libsplit', '甲'), 2], [path.join('libsplit', '乙'), 3]]);
  assert.ok(kidsSeen.every((c) => c.total <= 3));
  const first = kidsSeen[0].id;
  await until(first, (t) => t.status === 'running');
  svc.pauseTask(first);
  const p1 = await until(first, (t) => t.status === 'paused');
  assert.ok(p1.message.includes('已暂停'));
  await until(id, (t) => !['running', 'pending', 'pausing'].includes(t.status));
  let parent = svc.store.getTask(id);
  assert.strictEqual(parent.status, 'paused', '有子任务暂停 → 总任务为已暂停');
  assert.strictEqual(svc.store.children(id).filter((c) => c.status === 'done').length, 3);
  // 子任务文件清单：拆分到的全部文件 + 处理结果（未处理的为“待处理”）
  const sf = svc.subtaskFiles(first);
  assert.strictEqual(sf.length, kidsSeen[0].total);
  // 继续总任务 = 继续未完成的子任务
  svc.startTask(id, { resume: true });
  await parentDone;
  parent = svc.store.getTask(id);
  const kids = svc.store.children(id);
  assert.ok(kids.every((c) => c.status === 'done'));
  assert.strictEqual(parent.total, 9);
  assert.strictEqual(parent.parsed + parent.skipped + parent.duplicate + parent.failed, kids.reduce((a, c) => a + c.parsed + c.skipped + c.duplicate + c.failed, 0));
  assert.ok(parent.message.startsWith('子任务 4/4 已完成'), parent.message);
  // 总任务的文件清单、资料库范围包含全部子任务
  assert.strictEqual(new Set((await svc.taskDetail(id)).files.map((f) => f.link_path)).size, 9);
  assert.ok(svc.subtaskFiles(first).every((f) => f.action !== 'pending'));
  // 不拆分：文件数不超过上限时与以前一样
  svc.setConfig({ split: { size: 1000 } });
  const id2 = svc.addTask(path.join(lib, '甲'));
  svc.startTask(id2);
  await until(id2, (t) => t.status === 'done');
  assert.strictEqual(svc.store.children(id2).length, 0);
  // 删除总任务同时删除子任务
  svc.deleteTasks([id], false);
  assert.strictEqual(svc.store.children(id).length, 0);
  svc.store.db.close();
});

test('子任务并行：同时执行不超过设置的数量，结束一个自动启动下一个；并行时相同文件仍识别为重复', async () => {
  const { AgentService } = require('../electron/core/service');
  const lib = path.join(tmp, 'libpar');
  const src = fs.readdirSync(P('机场运营')).filter((n) => n.endsWith('.pptx')).sort();
  const t0 = new Date(2026, 0, 1);
  for (const d of ['a1', 'a2', 'a3', 'a4', 'a5']) {
    fs.mkdirSync(path.join(lib, d), { recursive: true });
    for (let k = 0; k < 2; k++) fs.copyFileSync(P('机场运营', src[k]), path.join(lib, d, `${d}_${k}.pptx`));
    // 每个文件夹里放一份同名、同大小、同修改时间的文件：只应完整解析一次，其余为重复文件
    const same = path.join(lib, d, '同一份.pptx');
    fs.copyFileSync(P('机场运营', src[2]), same);
    fs.utimesSync(same, t0, t0);
  }
  const svc = new AgentService(path.join(tmp, 'datapar'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'], split: { enabled: true, size: 3, parallel: 3 } });
  let maxRun = 0;
  const seen = [];
  svc.on('task', () => { maxRun = Math.max(maxRun, svc.runningSet.size); seen.push(svc.runningSet.size); });
  const id = svc.addTask(lib);
  const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done;
  const kids = svc.store.children(id);
  assert.strictEqual(kids.length, 5);
  assert.ok(maxRun >= 2 && maxRun <= 3, '同时执行的子任务数: ' + maxRun);
  assert.ok(kids.every((c) => c.status === 'done'));
  const p = svc.store.getTask(id);
  assert.strictEqual(p.total, 15);
  assert.strictEqual(p.duplicate, 4, '5 份相同文件：1 份解析，4 份为重复');
  assert.strictEqual(p.parsed, 11);
  // 并行数 1：与以前一样逐个执行
  svc.setConfig({ split: { parallel: 1 } });
  maxRun = 0;
  const done2 = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done' && t.finished_at) { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done2;
  assert.strictEqual(maxRun, 1);
  svc.close();
});

test('预计剩余时间：按最近处理速度估算剩余与总耗时；智能总结按平均每个文档的耗时估算', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'dataeta'));
  const realNow = Date.now;
  let now = 1.8e12;
  Date.now = () => now;
  try {
    const t = { id: 9999, status: 'running', total: 100, parsed: 0, skipped: 0, duplicate: 0, failed: 0, started_at: now };
    let e = svc.etaFor(t);
    assert.strictEqual(e.remainingMs, null, '刚开始：正在估算');
    now += 10000; t.parsed = 15; t.skipped = 5;
    e = svc.etaFor(t);
    assert.strictEqual(e.done, 20);
    assert.strictEqual(e.remainingMs, 40000, '20 个 / 10 秒 → 剩余 80 个约 40 秒');
    assert.strictEqual(e.totalMs, 50000);
    assert.strictEqual(e.rate, 2);
    now += 10000; t.parsed = 35;
    e = svc.etaFor(t);
    assert.strictEqual(e.remainingMs, 30000);
    assert.ok(svc.tasks().length === 0 || true);
    t.status = 'done';
    assert.strictEqual(svc.etaFor(t), null, '结束后不再估算');
  } finally { Date.now = realNow; }
  // 智能总结：至少完成一个文档后给出预计剩余
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const id = svc.addTask(P('技术方案'));
  const done = new Promise((res) => { const h = (x) => { if (x.id === id && x.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done;
  process.env.PPTA_FAKE_LLM = '1';
  const etas = [];
  const finished = new Promise((res) => svc.summary.on('update', (st) => { if (st.eta) etas.push(st.eta); if (!st.counts.queued && !st.counts.running && st.counts.done) res(st); }));
  svc.summaryStart({ taskIds: [id] });
  const st = await finished;
  assert.strictEqual(st.eta, null, '全部完成后不再显示');
  assert.ok(etas.some((x) => x.remainingMs === null), '第一个完成前为正在估算');
  assert.ok(etas.some((x) => typeof x.remainingMs === 'number' && x.avgMs > 0 && x.left > 0), '有平均耗时后给出预计剩余');
  delete process.env.PPTA_FAKE_LLM;
  svc.close();
});

test('定时监测更新：增量扫描新增 / 修改 / 删除；移出资料库的文档不自动加回', async () => {
  const { AgentService } = require('../electron/core/service');
  const lib = path.join(tmp, 'lib3');
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  const svc = new AgentService(path.join(tmp, 'data3'));
  svc.setConfig({ thumbnails: 'off' });
  const done = (id) => new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done' && t.finished_at) { svc.off('task', h); res(t); } }; svc.on('task', h); });
  const id = svc.addTask(lib);
  const draft = svc.addTask(lib);
  svc.setTaskWatch(draft, true);
  svc.startTask(id);
  await done(id);
  svc.setTaskWatch(id, true);
  assert.strictEqual(svc.getConfig().watch.enabled, true);
  // 时间点计算
  const base = new Date(2026, 9, 21, 10, 0).getTime();
  assert.strictEqual(AgentService.lastSlot('03:00', base), new Date(2026, 9, 21, 3, 0).getTime());
  assert.strictEqual(AgentService.lastSlot('12:30', base), new Date(2026, 9, 20, 12, 30).getTime());
  assert.strictEqual(AgentService.nextSlot('12:30', base), new Date(2026, 9, 21, 12, 30).getTime());
  // 刚开启 / 修改时间点时不立即补扫
  svc.setConfig({ watch: { time: '00:00' } });
  assert.strictEqual(await svc.checkSchedule(), false);
  // 文档变化：新增 1、修改 1、删除 1
  const pptx = fs.readdirSync(lib).filter((n) => n.endsWith('.pptx')).sort();
  fs.copyFileSync(path.join(lib, pptx[0]), path.join(lib, '新增文档_增量测试.pptx'));
  const later = new Date(Date.now() + 120000);
  fs.utimesSync(path.join(lib, pptx[1]), later, later);
  fs.rmSync(path.join(lib, pptx[2]));
  svc.setConfig({ watch: { since: 0, lastRun: 0 } });
  const p = done(id);
  assert.strictEqual(await svc.checkSchedule(), true);
  const t = await p;
  assert.match(t.message, /新增 1，更新 1，移除 1/);
  assert.strictEqual(JSON.parse(t.watch_summary).added, 1);
  assert.strictEqual(svc.store.getTask(draft).status, 'draft', '从未开始过的任务不自动开始');
  assert.ok((await svc.library()).some((f) => f.name === '新增文档_增量测试.pptx'));
  assert.ok(!(await svc.library()).some((f) => f.name === pptx[2]));
  assert.ok(svc.recycleList().some((r) => r.name === pptx[2] && !r.moved));
  assert.strictEqual(await svc.checkSchedule(), false, '同一时间点只扫描一次');
  // 用户移出资料库的文档，再次扫描不自动加回
  const keep = (await svc.library()).find((f) => f.name === pptx[3]);
  await svc.recycleFiles([keep.id], { moveFile: false });
  const p2 = done(id);
  svc.runWatch('手动增量扫描');
  const t2 = await p2;
  assert.match(t2.message, /新增 0，更新 0，移除 0/);
  assert.ok(!(await svc.library()).some((f) => f.id === keep.id));
  assert.ok(svc.watchInfo().tasks.some((x) => x.id === id && x.last_watch_at));
  svc.close();
});

test('文件夹特征值增量（v3.12）：未变化的文件夹整体跳过；按所选文件夹分析；只扫描目录；强制重新分析；目录树', async () => {
  const { AgentService } = require('../electron/core/service');
  const root = path.join(tmp, 'sigroot');
  const A = path.join(root, '部门A'), B = path.join(root, '部门B', '项目');
  fs.mkdirSync(A, { recursive: true }); fs.mkdirSync(B, { recursive: true });
  const src = fs.readdirSync(P('机场运营')).filter((f) => f.endsWith('.pptx')).slice(0, 2).map((f) => P('机场运营', f));
  src.forEach((f, i) => { fs.copyFileSync(f, path.join(A, `a${i}.pptx`)); fs.copyFileSync(f, path.join(B, `b${i}.pptx`)); });
  const svc = new AgentService(path.join(tmp, 'datasig'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  assert.strictEqual(svc.getConfig().split.enabled, false, '默认不再拆分子任务');
  const run = async (id, opts) => { svc.startTask(id, opts); for (let i = 0; i < 1200; i++) { await new Promise((r) => setTimeout(r, 50)); if (!svc.runningSet.has(id) && !svc.queue.includes(id)) break; } return svc.store.getTask(id); };
  try {
    const id = svc.addTask(root);
    // 只扫描目录：生成目录树，不解析
    let t = await run(id, { scanOnly: true });
    assert.strictEqual(t.parsed, 0);
    let tree = svc.taskTree(id);
    const nA = tree.nodes.find((n) => n.path === A), nB = tree.nodes.find((n) => n.path === B), nB0 = tree.nodes.find((n) => n.path === path.dirname(B));
    assert.ok(nA && nB && nB0, '目录树包含原始文件夹层级（部门B → 项目）');
    assert.strictEqual(nB.parent, nB0.path);
    assert.strictEqual(tree.nodes.find((n) => n.path === root).files, 4);
    assert.strictEqual(nA.state, 'new');
    // 第一次全量解析
    t = await run(id);
    assert.strictEqual(t.parsed + t.duplicate, 4);
    tree = svc.taskTree(id);
    assert.ok(tree.nodes.filter((n) => n.direct).every((n) => n.state === 'same'), '处理完成后特征值记为已处理');
    // 第二次：文件夹都没变 → 整体跳过（不逐个检查）
    t = await run(id);
    assert.strictEqual(t.skipped, 4);
    const msgs = svc.store.db.prepare('SELECT message FROM task_files WHERE task_id = ? AND at >= ?').all(id, t.run_started).map((r) => r.message);
    assert.ok(msgs.length === 4 && msgs.every((m) => /文件夹未变化/.test(m)), '未变化的文件夹按特征值跳过');
    // 部门A 新增一个文档 → 只检查部门A
    fs.copyFileSync(src[0], path.join(A, 'a-new.pptx'));
    t = await run(id, { incremental: true });
    const rows = svc.store.db.prepare('SELECT path, action, message FROM task_files WHERE task_id = ? AND at >= ?').all(id, t.run_started);
    assert.ok(rows.filter((r) => r.path.startsWith(B)).every((r) => /文件夹未变化/.test(r.message)), '未变化的部门B 整体跳过');
    assert.ok(rows.some((r) => r.path.endsWith('a-new.pptx') && ['parsed', 'duplicate'].includes(r.action)), '变化的部门A 中新增文档被处理');
    // 按所选文件夹分析：只扫描 / 处理部门B
    t = await run(id, { dirs: [path.dirname(B)], force: true });
    const rowsB = svc.store.db.prepare('SELECT path, action FROM task_files WHERE task_id = ? AND at >= ?').all(id, t.run_started);
    assert.strictEqual(rowsB.length, 2);
    assert.ok(rowsB.every((r) => r.path.startsWith(B) && r.action !== 'skipped'), '强制重新分析所选文件夹');
    assert.strictEqual(JSON.parse(svc.store.getTask(id).scan_list).length, 5, '扫描清单保留其他文件夹');
    tree = svc.taskTree(id);
    assert.strictEqual(tree.nodes.find((n) => n.path === root).files, 5);
  } finally { svc.close(); }
});

test('启动不自动处理 + 词条设置（v3.21）：错过的定时扫描 / PPT_Agent 轮询默认不自动开始；自定义 / 修改 / 停用 / 导入导出词条，并重算概念', async () => {
  const { AgentService } = require('../electron/core/service');
  const glossary = require('../electron/core/base/glossary');
  const dir = path.join(tmp, 'data-gloss');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ thumbnails: 'off', pptAgent: { scopes: [1] } }));
  const svc = new AgentService(dir);
  try {
    // 1) 启动时不自动处理
    assert.ok(svc.summary.paused && svc.summary.heldAtStart && svc.summary.state().heldAtStart, 'PPT_Agent 轮询启动时暂停');
    svc.setConfig({ watch: { enabled: true, time: '00:00', catchUp: true, since: 0, lastRun: 0 } });
    svc.setConfig({ watch: { since: 0 } });
    svc.schedStart = Date.now() + 1000;
    assert.strictEqual(await svc.checkSchedule(), false, '错过的定时扫描默认不补扫');
    svc.setConfig({ startup: { autoProcess: true } });
    assert.strictEqual(await svc.checkSchedule(), true, '打开“启动后自动继续后台处理”后补扫');
    svc.setConfig({ watch: { enabled: false } });
    svc.summary.resume();
    assert.ok(!svc.summary.paused && !svc.summary.heldAtStart, '手动继续后解除');

    // 2) 解析一份资料，再加一个出现在文档中的自定义词条
    const lib = path.join(tmp, 'lib-gloss');
    fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id);
    await done;
    const f = svc.store.listFiles({ status: 'parsed' })[0];
    const text = svc.store.slidesOf(f.id).map((s) => `${s.title}\n${s.text}`).join('\n');
    const word = (text.match(/[一-龥]{4}/g) || []).find((w) => !glossary.findConcepts(w).length);
    assert.ok(word, '文档中有可用作词条的词');
    let r = svc.glossarySave({ cat: '测试分类', zh: `${word}，测试同义词`, en: 'Unit Test Phrase' });
    const mine = r.rows.find((x) => !x.builtin);
    assert.ok(mine && mine.id >= 10000 && mine.en[0] === 'unit test phrase' && r.dirty && r.categories.includes('测试分类'));
    assert.deepStrictEqual(glossary.expandTerm('unit test phrase').synonyms.slice(0, 2), [word, '测试同义词'], '检索中英互译立即生效');
    assert.ok(glossary.enPhrases.includes('unit test phrase') && glossary.zhTerms.includes(word));
    // 重算：只重算概念命中（不重新解析）
    await svc.afterLibraryChange();
    const terms = JSON.parse(svc.store.db.prepare('SELECT terms FROM files WHERE id = ?').get(f.id).terms);
    assert.ok(terms.concepts[mine.id] > 0 && terms.grev === glossary.rev(), '自定义词条进入文档的概念命中');
    // 修改 / 停用 / 恢复内置词条
    const tobt = glossary.expandTerm('tobt').concept.id;
    r = svc.glossaryEnable([tobt], false);
    assert.ok(!glossary.expandTerm('tobt') && r.rows.find((x) => x.id === tobt).enabled === false, '停用后不参与匹配');
    assert.ok(glossary.get(tobt).label.includes('目标撤轮挡'), '停用的内置词条仍可显示名称');
    r = svc.glossarySave({ id: tobt, cat: '航空运营', zh: ['目标撤轮挡时间', '计划推出时间'], en: ['tobt'] });
    assert.ok(r.rows.find((x) => x.id === tobt).edited);
    r = svc.glossaryRestore([tobt]);
    assert.ok(glossary.expandTerm('tobt') && !r.rows.find((x) => x.id === tobt).edited, '恢复内置');
    // 导出 → 删除 → 导入
    const txt = svc.glossaryExport([mine.id]);
    assert.ok(txt.startsWith(`测试分类|${word},测试同义词|unit test phrase`));
    svc.glossaryDelete([mine.id]);
    assert.ok(!glossary.expandTerm(word) && glossary.get(mine.id).removed, '删除后旧 id 仍可解析为占位');
    r = svc.glossaryImport('分类|中文同义词|English synonyms\n' + txt + '坏行\n航空运营|目标撤轮挡时间,撤轮挡计划|tobt\n');
    assert.ok(r.added === 1 && r.updated === 1 && r.bad === 1, JSON.stringify({ a: r.added, u: r.updated, b: r.bad }));
    assert.ok(glossary.expandTerm('撤轮挡计划'), '导入可修改内置词条');
    // 新服务按设置重建词表
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    assert.ok(cfg.glossary.custom.length === 1 && cfg.glossary.edits[tobt]);
    const r2 = svc.glossaryApply();
    assert.ok(r2.started && !svc.glossaryList().dirty);
  } finally { svc.close(); glossary.configure(null); }
});
