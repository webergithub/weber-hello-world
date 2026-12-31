'use strict';
// 找与问：检索、全局搜索
const { test, assert, fs, path, tmp, P } = require('./helpers');

test('查询解析：中英互译扩展', async () => {
  const { SearchEngine } = require('../electron/core/find/search');
  const se = new SearchEngine(null, () => ({ llm: { enabled: false } }), { warn() {} });
  const a = await se.analyze('机航 turnaround');
  const all = a.groups.flatMap((g) => g.synonyms);
  assert.ok(all.includes('过站'));
  assert.ok(all.includes('aviation'));
  assert.ok(a.zh.length && a.en.length);
});

test('单机版：旧版本保存的大模型设置不生效；搜索推荐词来自文档标签', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-sugg'));
  svc.setConfig({ thumbnails: 'off', llm: { enabled: true, model: 'x' } });
  assert.strictEqual(typeof svc.testLlm, 'undefined', 'v3.16 删除了“其他大模型功能”的测试连接');
  const lib = path.join(tmp, 'lib-sugg');
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  const id = svc.addTask(lib);
  const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
  svc.startTask(id);
  await done;
  const sg = await svc.searchSuggestions({ limit: 10 });
  assert.ok(sg.length >= 3, '应根据文档标签生成推荐词');
  assert.ok(sg.every((x) => !/^(白底|黑底|黑白混合|含视频|含表格|含图表|中文|英文|中英双语)$|页/.test(x.tag)), '不含底色 / 页数 / 语言等属性标签: ' + sg.map((x) => x.tag).join(','));
  for (let i = 1; i < sg.length; i++) assert.ok(sg[i - 1].files >= sg[i].files, '按覆盖文档数排序');
  assert.deepStrictEqual(await svc.searchSuggestions({ taskIds: [999] }), []);
  svc.store.close();
});

test('智能搜索进度：按阶段推送进度，最后为 100% 完成；列表接口返回精简行', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'dataprog'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const id = svc.addTask(P('机场运营'));
  const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done;
  const evs = [];
  svc.on('searchProgress', (p) => evs.push(p));
  const r = await svc.searchQuery('航班过站', { record: false, useLlm: false, progressId: 'p1' });
  assert.ok(r.files.length > 0);
  assert.ok(evs.length >= 6 && evs.every((e) => e.id === 'p1'));
  const last = evs[evs.length - 1];
  assert.ok(last.finished && last.pct === 100);
  assert.deepStrictEqual(last.stages.map((x) => x.key), ['load', 'analyze', 'meta', 'fts', 'vector', 'score', 'rank']);
  assert.ok(last.stages.every((x) => x.status === 'done'), JSON.stringify(last.stages.map((x) => x.status)));
  assert.ok(evs.some((e) => !e.finished && e.stage === 'vector'));
  // 没有 progressId 时不推送
  evs.length = 0;
  await svc.searchQuery('航班', { record: false, useLlm: false });
  assert.strictEqual(evs.length, 0);
  // 精简行：不带检索词、向量、指纹；分类只返回数量
  const lib = await svc.library();
  assert.ok(lib.length && lib.every((f) => f.terms === undefined && f.vec === undefined && f.fingerprint === undefined && f.meta && !('props' in f.meta)));
  const cats = svc.categories({});
  assert.ok(cats.categories.every((c) => typeof c.count === 'number' && !c.files));
  const ov = await svc.overview({ tasksOnly: true });
  assert.strictEqual(ov.files.length, 0);
  assert.ok(ov.tasks[0].fileIds.length >= 1);
  const td = await svc.taskDetail(id);
  assert.ok(td.files.length >= 1 && td.stats.slides > 0);
  svc.close();
});

test('v3.39 全局搜索：词库覆盖所有菜单与设置；三部分索引增量更新、可定位；相同内容默认用上次结果；后台任务互斥', { timeout: 90000 }, async () => {
  const { AgentService } = require('../electron/core/service');
  const { ENTRIES } = require('../electron/core/find/lexicon');
  const root = path.join(__dirname, '..');
  // 词库：编号不重复；每个菜单、每个设置分区都有条目；要点的按钮、要高亮的文字在界面源码中都存在
  assert.strictEqual(new Set(ENTRIES.map((e) => e.id)).size, ENTRIES.length);
  const ml = fs.readFileSync(path.join(root, 'src/app/menuLayout.js'), 'utf8');
  const menus = [...ml.slice(ml.indexOf('MENU_ITEMS'), ml.indexOf('MENU_COLORS')).matchAll(/^\s+([a-z]+): (?:\{|\[)/gm)].map((m) => m[1]);
  const st = fs.readFileSync(path.join(root, 'src/pages/system/SettingsView.jsx'), 'utf8');
  const secs = [...st.slice(st.indexOf('SET_SECS'), st.indexOf('];', st.indexOf('SET_SECS'))).matchAll(/\['([a-z]+)',/g)].map((m) => m[1]);
  assert.ok(secs.length > 10);
  for (const k of secs) assert.ok(ENTRIES.some((e) => e.view && e.view.type === 'settings' && e.view.focus === k), `设置分区 ${k} 没有词库条目`);
  for (const k of menus) assert.ok(ENTRIES.some((e) => e.id === `menu.${k}` || (e.view && e.view.type === k)), `菜单 ${k} 没有词库条目`);
  const norm = (s) => s.replace(/\s+/g, '');
  const src = norm(fs.readdirSync(path.join(root, 'src'), { recursive: true }).filter((f) => /\.jsx?$/.test(f)).map((f) => fs.readFileSync(path.join(root, 'src', f), 'utf8')).join('\n'));
  const parts = (t) => t.split(/[（）()]/)[0];
  const lost = ENTRIES.flatMap((e) => [...(e.click || []), ...(e.find ? [e.find] : [])].filter((t) => !src.includes(norm(parts(t))) && !src.includes(norm(parts(t)).replace(/^\p{Extended_Pictographic}\uFE0F?/u, ''))).map((t) => `${e.id}:${t}`));
  assert.deepStrictEqual(lost, []);

  const dir = path.join(tmp, 'data-v339');
  process.env.PPTA_FAKE_LLM = '1';
  const svc = new AgentService(dir);
  try {
    // 1. 应用菜单（多语言）
    const push = { notice: [{ ref: 'n1', title: '测试通知甲', text: '内容' }], folder: [] };
    await svc.gs.sync(push);
    const hit = async (q, o) => Object.values((await svc.gs.search(q, o)).parts).flatMap((x) => x.rows);
    assert.ok((await hit('回收站')).some((x) => x.ref === 'menu.recycle' || /recycle/.test(x.ref)), JSON.stringify((await hit('回收站'))).slice(0, 300));
    assert.ok((await hit('Recycle')).length > 0, '英文名也能搜到');
    // 2. 清单数据：新增、改名、删除后跟着变
    svc.wiki.projectSave({ name: '紫金港专项' }); {await svc.gs.sync(push); assert.ok((await hit('紫金港')).some((x) => x.kind === 'project')); }
    svc.store.db.prepare("INSERT INTO wiki_queries(q, answer, pages, engine, at, thread_id, project_id, archived) VALUES ('紫金港的吞吐量是多少？', '答案', '[]', 'm', 1000, 1, 1, 0)").run();
    svc.store.db.prepare('UPDATE wiki_queries SET thread_id = id').run();
    await svc.gs.sync(push);
    const qa = (await hit('吞吐量')).find((x) => x.kind === 'qa');
    assert.ok(qa, '动态生成的内容能搜到');
    const to = svc.gs.open({ part: qa.part, kind: 'qa', ref: qa.ref });
    assert.ok(to && to.view.type === 'ask' && to.view.threadId, JSON.stringify(to));

    // 3. 相同内容 → 上次的结果；大小写、空白、句末标点不同也算相同；换项目不同
    const L = svc.last;
    assert.strictEqual(L.find('ask', { q: ' 紫金港的吞吐量 是多少' }), null);
    const a = L.find('ask', { q: '紫金港的吞吐量是多少' });
    assert.ok(a && a.data.threadId === Number(qa.ref) && a.at === 1000, '以前的问答没有登记也能找到');
    assert.strictEqual(L.find('ask', { q: '紫金港的吞吐量是多少', projectId: 9 }), null);
    svc.store.db.prepare('DELETE FROM wiki_queries').run();
    assert.strictEqual(L.find('ask', { q: '紫金港的吞吐量是多少' }), null, '记录删除后不再显示');
    await svc.gs.sync(push);
    assert.ok(!(await hit('吞吐量')).some((x) => x.kind === 'qa'), '删除后索引同步去掉');
    // 源文件变化、选项变化 = 不同内容；结果文件不在了 = 重新执行
    const f = path.join(dir, 'a.pptx'), out = path.join(dir, 'b.pptx'); fs.writeFileSync(f, 'x'); fs.writeFileSync(out, 'y');
    const o = { items: [{ path: f, pages: null }], convert: { direction: 'auto' }, out: { mode: 'each', file: '' } };
    const task = Number(svc.store.db.prepare("INSERT INTO proc_tasks(at, title, opts, steps, status, out) VALUES (1, 'a', '{}', '[\"convert\"]', 'done', ?)").run(out).lastInsertRowid);
    L.save('proc', o, { task });
    assert.strictEqual(L.find('proc', { out: { file: 'z.pptx', mode: 'each' }, convert: { direction: 'auto' }, items: [{ pages: null, path: f }] }).data.task, task, '键的顺序与输出文件名不影响');
    assert.strictEqual(L.find('proc', { ...o, convert: { direction: 'toDark' } }), null);
    fs.writeFileSync(f, 'xx'); assert.strictEqual(L.find('proc', o), null, '原文件改过');
    L.save('proc', o, { task }); fs.rmSync(out); assert.strictEqual(L.find('proc', o), null, '结果已删除');
    assert.strictEqual(L.find('nothing', {}), null);
    // 搜索：资料库没变才用上次的
    fs.writeFileSync(path.join(svc.searchDir(), '7.json'), '{}');
    L.save('search', { q: '机场', taskIds: [2, 1], useLlm: false }, 7);
    assert.strictEqual(L.find('search', { q: '机场 ', taskIds: [1, 2], useLlm: false }).data.historyId, 7);
    svc.store.db.prepare("INSERT INTO files(path, name, status, parsed_at) VALUES ('/x', 'x', 'parsed', ?)").run(Date.now());
    assert.strictEqual(L.find('search', { q: '机场', taskIds: [1, 2], useLlm: false }), null, '资料库变了要重新搜索');

    // 4. 依赖的动作没做完：后端同样拦住
    svc.wiki.job = { op: 'x' }; assert.throws(() => svc.wikiFree(), /炼丹正在进行中/); svc.wiki.job = null;
    svc.wiki.fixing = true; assert.throws(() => svc.wikiFree(), /正在修复/); svc.wiki.fixing = false; svc.wikiFree();
    const h = svc.jobs.track('work', { title: '甲' }); assert.throws(() => svc.assertIdle('切换数据目录'), /还在进行/); h.finish('done'); svc.assertIdle('切换数据目录');
    let free; const name = Object.keys(require('../electron/core/make/workagent').PREP).find((k) => k !== 'start'); assert.ok(name); { svc.work[name] = () => new Promise((r) => { free = r; }); const run = svc.work.step(name, 5, {}); await assert.rejects(svc.work.step('pipeWrite', 5), /完成后再继续/); free(1); assert.strictEqual(await run, 1); assert.strictEqual(svc.work.preps.size, 0); }
  } finally { svc.close(); delete process.env.PPTA_FAKE_LLM; }
});

test('搜索结果排序：多个词时先看匹配到几个词；最近打开按时间；含有所有词的页面不会漏', async () => {
  const { sortResults } = await import('../src/pages/find/sortResults.js');
  const s = (id, file_id, matched, score, exact = 0) => ({ id, file_id, matched, score, exact });
  const f = (id, nameScore) => ({ file: { id }, nameScore });
  const groups = ['航班', '过站'].map((term) => ({ term, required: true })).concat({ term: 'llm', required: false });
  const r = { analysis: { groups }, files: [f(1, 0.5), f(2, 0), f(3, 0)], slides: { light: [s(11, 1, ['航班'], 0.9), s(21, 2, ['航班', '过站'], 0.4), s(31, 3, ['过站'], 0.6), s(22, 2, ['航班', '过站'], 0.5)], dark: [] } };
  const rel = sortResults(r, 'rel');
  assert.deepStrictEqual(rel.files.map((x) => x.file.id), [2, 1, 3]);
  assert.deepStrictEqual(rel.pages.light.map((x) => x.id), [22, 21, 11, 31]);
  assert.deepStrictEqual([rel.total, rel.fileFit(2).words, rel.fileFit(1).words], [2, 2, 1]);
  // 所有查询词原样出现的在最前，靠同义词匹配的在后；以前保存的结果按文字判断
  const ex = sortResults({ analysis: { groups }, files: [f(1, 0), f(2, 0), f(3, 0)], slides: { light: [s(11, 1, ['航班', '过站'], 0.9, 1), s(21, 2, ['航班', '过站'], 0.2, 2), { id: 31, file_id: 3, matched: ['航班', '过站'], score: 0.3, text: '航班的过站' }] } }, 'rel');
  assert.deepStrictEqual(ex.pages.light.map((x) => x.id), [31, 21, 11]); assert.deepStrictEqual(ex.files.map((x) => x.file.id), [2, 3, 1]);
  assert.deepStrictEqual([ex.fit({ id: 31 }).full, ex.fit({ id: 11 }).full], [true, false]);
  const rec = sortResults(r, 'recent', { 3: 200, 1: 100 });
  assert.deepStrictEqual(rec.files.map((x) => x.file.id), [3, 1, 2], '没有打开过的在后面');
  assert.deepStrictEqual(rec.pages.light.map((x) => x.id), [31, 11, 22, 21]);
  // 只有一个词：保持原来的相关性顺序
  const one = sortResults({ ...r, analysis: { groups: groups.slice(0, 1) } }, 'rel');
  assert.deepStrictEqual(one.files.map((x) => x.file.id), [1, 2, 3]);
  assert.deepStrictEqual(one.pages.light.map((x) => x.id), [11, 31, 22, 21]);

  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-sort'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const id = svc.addTask(P('机场运营'));
  const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id); await done;
  // 普通召回什么都没找到时，也能列出同时含有所有词的页面
  const fts = svc.store.ftsSearch.bind(svc.store);
  const all = await svc.searchQuery('航班 过站', { record: false, useLlm: false });
  const both = (x) => Object.values(x.slides).flat().filter((p) => p.matched.length === 2).map((p) => p.id).sort();
  assert.ok(both(all).length > 0);
  const en = await svc.searchQuery('flight 过站', { record: false, useLlm: false });
  const bi = await svc.searchQuery('过站 turnaround', { record: false, useLlm: false });
  assert.strictEqual(bi.analysis.words, 2, '同义的两个词仍按两个词');
  const bp = sortResults(bi, 'rel').pages.light, hay = (p) => `${p.title}\n${p.text}\n${p.notes}`.toLowerCase(), full = bp.map((p) => hay(p).includes('过站') && hay(p).includes('turnaround'));
  assert.ok(full[0] && full.includes(false) && full.lastIndexOf(true) < full.indexOf(false), `两个词都出现的页面全部在前 ${full}`);
  assert.ok(Object.values(en.slides).flat().some((p) => p.matched.length === 2 && p.exact < 2), '同义词匹配不算完全匹配');
  svc.store.ftsSearch = (m, n) => (m.includes(' AND ') ? fts(m, n) : []);
  assert.deepStrictEqual(both(await svc.searchQuery('航班 过站', { record: false, useLlm: false })), both(all));
  svc.store.ftsSearch = fts;
  // 最近打开：10 分钟内再次打开也更新时间，次数不重复计
  const [a, b] = all.files.map((x) => x.file.id);
  const now = Date.now(); const real = Date.now;
  try { Date.now = () => now; svc.recordView(a); Date.now = () => now + 1000; svc.recordView(b); Date.now = () => now + 2000; svc.recordView(a); } finally { Date.now = real; }
  assert.deepStrictEqual(svc.store.lastOpened([a, b, 99999]), { [a]: now + 2000, [b]: now + 1000 });
  assert.strictEqual(svc.store.viewStats().find((v) => v.file_id === a).views, 1);
  // 超过条数上限时，最近打开的文件仍在结果中
  const few = await svc.searchQuery('航班 过站', { record: false, useLlm: false, fileLimit: 1 });
  assert.ok(few.files.some((x) => x.file.id === a) && few.files.some((x) => x.file.id === b));
  svc.close();
});

test('搜索结果过滤：原文语言与底色可多选；命中页数随之变化；结果很多时各类都有候选', async () => {
  const { langsOf, filterResults, filtering } = await import('../src/pages/find/filterResults.js');
  assert.deepStrictEqual(langsOf('航班过站保障 Aircraft Turnaround 概述，涉及加油、配餐、清洁等 20 余个保障节点'), ['zh']);
  assert.deepStrictEqual(langsOf('Smart Airport AI Platform: data, models and operations 内部资料'), ['en']);
  assert.deepStrictEqual(langsOf('保障节点流程 turnaround process of aircraft'), ['zh', 'en']);
  assert.deepStrictEqual(langsOf('2024 35%'), []);
  const p = (id, file_id, theme, text) => ({ id, file_id, theme, text });
  const f = (id, mainLang, theme = 'light') => ({ file: { id, theme, lang: 'mixed' }, mainLang, hits: 9 });
  const r = { files: [f(1, 'zh'), f(2, 'en', 'dark'), f(3, 'en')], summaries: [{ file_id: 1 }, { file_id: 3 }], slides: {
    light: [p(11, 1, 'light', '机场运行指标'), p(12, 1, 'light', '')], dark: [p(21, 2, 'dark', 'airport operations')], word: [], pdf: [p(22, 2, 'dark', '机场运行')] } };
  const ids = (x) => Object.values(x.slides).flat().map((s) => s.id), files = (x) => x.files.map((y) => [y.file.id, y.hits]);
  assert.strictEqual(filterResults(r, {}), r); assert.strictEqual(filterResults(r, { langs: ['zh', 'en'], themes: ['dark', 'light'] }), r, '全选等于不限'); assert.ok(!filtering({ langs: ['zh', 'en'] }));
  const zh = filterResults(r, { langs: ['zh'] });
  assert.deepStrictEqual([ids(zh), files(zh), zh.summaries.length], [[11, 12, 22], [[1, 2], [2, 1]], 1], '没有文字的页按文件的语言');
  const ed = filterResults(r, { langs: ['en'], themes: ['dark'] });
  assert.deepStrictEqual([ids(ed), files(ed), ed.summaries.length], [[21], [[2, 1]], 0]);
  assert.deepStrictEqual(files(filterResults(r, { themes: ['light'] })), [[1, 2], [3, 0]]);

  // 很多中文白底页时，英文黑底页仍在结果里
  const { SearchEngine } = require('../electron/core/find/search');
  const n = 3000, V = Array.from({ length: n + 5 }, (_, i) => { const en = i >= n; return { id: i + 1, file_id: en ? 2 : 1, idx: i + 1, theme: en ? 'dark' : 'light', cjk: !en, title: '', text: en ? 'airport' : '机场 airport', notes: '', vec: new Float32Array(256) }; });
  const store = { ftsSearch: (m, k) => V.slice(0, k).map((v) => ({ id: v.id })), getSlides: (l) => l.map((i) => V[i - 1]), counterparts: () => new Map(), lastOpened: () => ({}) };
  const se = new SearchEngine(store, () => ({}), { warn() {} });
  se.cache = { files: [], fileMap: null, vecs: V }; se.cache.files = [1, 2].map((id) => ({ id, name: `f${id}`, dir: '', tags: [], lang: 'mixed', kind: 'ppt' })); se.cache.fileMap = new Map(se.cache.files.map((x) => [x.id, x]));
  const out = await se.search('airport', { useLlm: false });
  assert.strictEqual(out.slides.dark.length, 5); assert.deepStrictEqual(out.files.map((x) => [x.file.id, x.mainLang]).sort(), [[1, 'zh'], [2, 'en']]);
});
