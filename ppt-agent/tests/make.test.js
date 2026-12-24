'use strict';
// 做 PPT：智能生成、工作模式（分步 / 一次生成、方法、模板、版面、附件）
const { test, assert, fs, path, tmp, P } = require('./helpers');

test('智能生成：版式意图识别与相似聚类', () => {
  const gen = require('../electron/core/make/generate');
  const it = gen.parseIntent('需要一个对比格式的模板页面');
  assert.deepStrictEqual(it.formats.map((f) => f.key), ['compare']);
  assert.strictEqual(it.topic, '');
  const t = gen.parseIntent('航班过站保障的时间线');
  assert.ok(t.formats.some((f) => f.key === 'timeline'));
  assert.match(t.topic, /航班过站保障/);
  const v = (a) => Float32Array.from(a);
  const rows = gen.cluster([{ s: { id: 1 }, vec: v([1, 0]) }, { s: { id: 2 }, vec: v([0.99, 0.141]) }, { s: { id: 3 }, vec: v([0, 1]) }], 0.9);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].variants.length, 1);
  const two = gen.slideFeatures({ idx: 3, title: 'A', text: 'x', layout: { items: [{ t: 'text', x: 0.05, y: 0.3, w: 0.42, h: 0.5, paras: [{ text: '左' }] }, { t: 'text', x: 0.53, y: 0.3, w: 0.42, h: 0.5, paras: [{ text: '右' }] }] } });
  assert.strictEqual(two.twoCol, true);
});

test('AI 智能生成（v3.18）：PPT Skill 管理与导入；大模型 + Wiki + 页面库规划大纲并选页；生成说明', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-deck'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    const lib = path.join(tmp, 'lib-deck');
    fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
    fs.cpSync(P('技术方案'), path.join(lib, '技术方案'), { recursive: true });
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id);
    await done;
    // Skill：内置自动装载；新建 / 复制 / 设为当前 / 导入 .md 与 .skill / 删除；内置不能改
    let sk = svc.deck.skills();
    assert.ok(sk[0].id === 'builtin-report' && sk[0].builtin && sk[0].active && sk.every((x) => x.builtin), '内置：报告 + v3.26 的整体方法');
    // v3.33 内置可以修改（存为数据目录中的同 id 文件）并恢复；修改移到回收站
    const ed = svc.deck.saveSkill({ id: 'builtin-report', name: '我改过的汇报', description: 'd', body: '# 改过' });
    assert.ok(ed.builtin && ed.modified && ed.body === '# 改过' && svc.deck.skills().filter((x) => x.id === 'builtin-report').length === 1);
    const back = svc.deck.restoreSkill('builtin-report');
    assert.ok(!back.modified && back.body.includes('## 结构') && svc.trash.list().some((x) => /修改过的内置 Skill/.test(x.title)));
    assert.ok(sk.some((x) => x.id === 'builtin-hwppt'), 'HW PPT 也在智能生成中');
    const mine = svc.deck.saveSkill({ text: svc.deck.template().replace('我的 PPT Skill', '培训课件') });
    assert.strictEqual(mine.name, '培训课件');
    const cp = svc.deck.copySkill('builtin-report');
    assert.ok(/副本/.test(cp.name) && cp.body.includes('## 结构'));
    svc.deck.setActive(mine.id);
    assert.ok(svc.deck.skills().find((x) => x.id === mine.id).active);
    const md = path.join(tmp, 'imp-SKILL.md');
    fs.writeFileSync(md, '---\nname: 导入的 Skill\ndescription: 测试\n---\n# 规则\n- 10 页\n');
    assert.strictEqual((await svc.deck.importSkill(md)).name, '导入的 Skill');
    const { ZipWriter } = require('../electron/core/base/zipwriter');
    const zp = path.join(tmp, 'imp.skill');
    const zw = new ZipWriter(zp); zw.addBuffer('my-skill/SKILL.md', Buffer.from('---\nname: 压缩包 Skill\n---\n正文')); zw.finish();
    assert.strictEqual((await svc.deck.importSkill(zp)).name, '压缩包 Skill');
    svc.deck.deleteSkill(mine.id);
    assert.ok(svc.deck.skills().find((x) => x.id === 'builtin-report').active, '删除当前 Skill 后回到内置');
    // 没有大模型时给出去设置的提示
    delete process.env.PPTA_FAKE_LLM;
    await assert.rejects(svc.deck.plan('航班过站保障汇报', {}), /智能生成需要大模型/);
    // 测试替身：理解需求 → Wiki → 检索 → 规划 → 校验
    process.env.PPTA_FAKE_LLM = '1';
    await svc.wiki.ingest();
    const plan = await svc.deck.plan('航班过站保障 汇报 准点率', { pages: 5 });
    assert.ok(plan.rows.length >= 3 && plan.rows.every((r) => r.items.length >= 1 && r.pick === r.items[0].id));
    assert.ok(plan.rows[0].section && plan.title && plan.sources.length > 0, '用到了 Wiki 资料');
    assert.strictEqual(new Set(plan.rows.map((r) => r.pick)).size, plan.rows.length, '每页只用一次');
    const feed = svc.deck.state().feed.map((x) => x.kind);
    for (const k of ['start', 'understand', 'wiki', 'search', 'reply', 'missing', 'done']) assert.ok(feed.includes(k), k);
    const out = path.join(tmp, 'deck-out.pptx');
    const g = await svc.generateDeck(plan.rows.map((r) => r.pick), out);
    assert.strictEqual(g.slides, plan.rows.length);
    // 按组分节（v3.19）：同一章节的页面放在同一节，节内页面相邻
    const secMap = Object.fromEntries(plan.rows.map((r) => [r.pick, r.section]));
    const out2 = path.join(tmp, 'deck-sec.pptx');
    await svc.generateDeck(plan.rows.map((r) => r.pick), out2, { sections: secMap });
    const { openZip } = require('../electron/core/base/zip');
    const z2 = await openZip(out2);
    const presX = await z2.text('ppt/presentation.xml'); z2.close();
    const secNames = [...presX.matchAll(/<p14:section name="([^"]+)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(secNames, [...new Set(plan.rows.map((r) => r.section))]);
    assert.strictEqual((presX.match(/<p14:sldId /g) || []).length, plan.rows.length);
    const back2 = await require('../electron/core/collect/pptx').parsePptx(out2, { mediaDir: tmp });
    assert.strictEqual(back2.slides.length, plan.rows.length, '分节后的 PPT 可正常解析');
    // 生成历史（v3.19）
    const hid = svc.genHistorySave({ mode: 'ai', desc: '航班过站保障', title: plan.title, skill: plan.skill.name, engine: plan.engine, data: { data: { intent: {} }, rows: plan.rows } });
    svc.genHistorySave({ id: hid, out_path: out2, slides: plan.rows.length, sections: 2, made_at: Date.now() });
    const hl = svc.deck.history();
    assert.ok(hl[0].id === hid && hl[0].exists && hl[0].rows === plan.rows.length && hl[0].sections === 2);
    assert.strictEqual(svc.deck.historyGet(hid).data.rows.length, plan.rows.length);
    svc.deck.historyDelete([hid]);
    assert.strictEqual(svc.deck.history().length, 0);
    const rep = svc.deck.writeReport(out, { title: plan.title, desc: '航班过站保障', skill: plan.skill.name, engine: plan.engine, rows: plan.rows.map((r) => ({ ...r.items[0], section: r.section, title: r.title, purpose: r.purpose })), sources: plan.sources });
    assert.ok(fs.readFileSync(rep, 'utf8').includes('## ' + plan.rows[0].section));
    delete process.env.PPTA_FAKE_LLM;
  } finally { svc.close(); }
});

test('LLMWiki 工作模式分步生成（v3.25）：拆解 → plan.md（可改）→ 逐页撰写（技能 + 查资料）→ content.md（可改、单页重写）→ 生成 PPT 并检查', async () => {
  const { AgentService } = require('../electron/core/service');
  const wp = require('../electron/core/make/workplan');
  const pb = require('../electron/core/make/pptbuild');
  // Markdown 往返
  const c0 = { title: 'T', pages: [{ no: 1, title: '封面', subtitle: 's', layout: 'title', visual: '', section: '开篇', bullets: [], cases: [], table: null, notes: '', sources: [], fill: [], ref: null }, { no: 2, title: 'A', subtitle: '', layout: 'content', visual: 'cards', section: '正文', bullets: [{ text: 'a', level: 0 }, { text: 'a1', level: 1 }], cases: [{ text: '某客户', level: 0 }], table: { header: ['x', 'y'], rows: [['1', '2']] }, notes: '讲\n两行', sources: ['Wiki：x'], fill: [], ref: null }] };
  assert.deepStrictEqual(wp.parseContentMd(wp.contentToMd(c0)).content, c0, 'content.md 往返');
  assert.deepStrictEqual(wp.parseContentMd(wp.replacePageBlock(wp.contentToMd(c0), { ...c0.pages[1], no: 5, title: 'E' })).content.pages.map((x) => x.no), [1, 2, 5]);
  assert.strictEqual(wp.normLayout('两栏内容'), 'twoContent');
  assert.strictEqual(wp.normLayout('标题和内容（content）'), 'content');
  const tpl = path.join(tmp, 'tpl-v325.pptx');
  fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), tpl);
  const hash = (p) => require('crypto').createHash('md5').update(fs.readFileSync(p)).digest('hex');
  const h0 = hash(tpl);
  const info = await pb.analyzeTemplate(tpl);
  const plan0 = wp.heuristicDecompose(info, { topic: '智慧机场', requirement: '面向高层' });
  const rp = wp.parsePlanMd(wp.planToMd(plan0));
  assert.deepStrictEqual(rp.plan.pages.map((p) => Object.fromEntries(Object.keys(plan0.pages[0]).map((k) => [k, p[k]]))), plan0.pages, 'plan.md 往返');
  assert.deepStrictEqual(rp.plan.sections, plan0.sections);
  assert.ok(wp.parsePlanMd('# x').warnings.length, '没有页面时提醒');
  const svc = new AgentService(path.join(tmp, 'data-v325'));
  svc.setConfig({ thumbnails: 'off' });
  process.env.PPTA_FAKE_LLM = '1';
  const next = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  try {
    // ① 拆解 → plan.md，停在计划等确认
    let fin = next();
    const { runId } = await svc.workStart({ prompt: '智慧机场运行方案\n面向机场高层，10 页左右', template: tpl });
    let e = await fin;
    assert.strictEqual(e.ev.status, 'review', JSON.stringify(e.ev));
    assert.strictEqual(e.run.stage, 'plan');
    assert.strictEqual(e.run.mode, 'pipeline');
    let d = svc.work.doc(runId, 'plan');
    assert.strictEqual(d.pages.length, 7);
    assert.ok(/## 一、PPT 框架/.test(d.text) && /## 二、每页重心与要求/.test(d.text) && /## 三、每页对应的案例/.test(d.text));
    assert.ok(e.run.feed.some((x) => x.type === 'stage' && /已拆解第 1~7 页/.test(x.text)), '分批拆解');
    // 手工修改计划：改第 2 页标题、删掉第 7 页
    const edited = d.text.replace(/### 第 2 页｜.*/, '### 第 2 页｜数据与对比').replace(/### 第 7 页[\s\S]*?(?=## 三)/, '');
    assert.throws(() => svc.work.docSave(runId, 'plan', '# 空'), /页/);
    d = svc.work.docSave(runId, 'plan', edited);
    assert.strictEqual(d.pages.length, 6);
    assert.strictEqual(d.versions.length, 1, '旧版本存进历史版本');
    // ② 逐页撰写 → content.md
    fin = next();
    await svc.work.pipeWrite(runId, {});
    e = await fin;
    assert.strictEqual(e.ev.status, 'review', JSON.stringify(e.run.feed.filter((x) => x.type === 'page' && !x.ok)));
    assert.strictEqual(e.run.stage, 'content');
    let c = svc.work.doc(runId, 'content');
    assert.deepStrictEqual(c.pages.map((x) => x.no), [1, 2, 3, 4, 5, 6]);
    assert.strictEqual(c.pages[1].title, '数据与对比');
    const feed = svc.work.run(runId).feed;
    assert.ok(feed.some((x) => x.type === 'tool' && x.name === 'skill' && x.ok && x.page === 2), '加载写作技能');
    assert.ok(feed.some((x) => x.type === 'tool' && x.name === 'write_page' && x.ok));
    assert.strictEqual(feed.filter((x) => x.type === 'page' && x.ok).length, 6);
    assert.ok(/### 表格/.test(c.text), '数据页写了表格');
    await assert.rejects(svc.work.pipeWrite(runId, {}), /都已写好/);
    // 手工改第 3 页，再单页重写第 2 页：第 3 页的修改保留
    const ct = c.text.replace(/## 第 3 页｜.*/, '## 第 3 页｜手工改的标题');
    svc.work.docSave(runId, 'content', ct);
    fin = next();
    await svc.work.pipeWrite(runId, { pages: [2], extra: '加上数据来源' });
    await fin;
    c = svc.work.doc(runId, 'content');
    assert.strictEqual(c.pages[2].title, '手工改的标题');
    assert.ok(svc.work.run(runId).feed.some((x) => x.type === 'tool' && x.name === 'write_page' && x.page === 2 && x.seq > feed.length));
    // ④ 生成 PPT 并检查
    fin = next();
    await svc.work.pipeBuild(runId, {});
    e = await fin;
    assert.strictEqual(e.ev.status, 'done', JSON.stringify(e.ev));
    const run = svc.work.run(runId);
    assert.strictEqual(run.stage, 'done');
    assert.strictEqual(run.outputs.length, 1);
    assert.strictEqual(run.outputs[0].slides, 6);
    const ol = await pb.outline(run.outputs[0].path);
    assert.strictEqual(ol[2].title, '手工改的标题');
    assert.ok(run.checks && Array.isArray(run.checks.items) && run.checks.titles.length === 6);
    assert.ok(run.feed.some((x) => x.type === 'check'));
    assert.ok(fs.existsSync(path.join(svc.dataDir, run.dir, '检查报告.md')) && fs.existsSync(path.join(svc.dataDir, run.dir, '工作记录.md')));
    assert.strictEqual(hash(tpl), h0, '上传的文件不变');
    // 补充要求：内容之后 → 全部重写（旧 content.md 进历史版本）并停在内容
    fin = next();
    await svc.workStart({ runId, prompt: '语气更正式' });
    e = await fin;
    assert.strictEqual(e.run.stage, 'content');
    assert.strictEqual(e.run.turns.length, 2);
    assert.ok(svc.work.doc(runId, 'content').versions.length >= 1);
    // 中止：停在撰写，可接着写
    fin = next();
    await svc.work.pipeWrite(runId, { redo: true });
    svc.work.cancel();
    e = await fin;
    assert.strictEqual(e.ev.status, 'stopped');
    assert.strictEqual(e.run.stage, 'write');
    // 全部历史：列表带 mode / stage
    const list = svc.work.runs({});
    assert.ok(list.some((x) => x.id === runId && x.mode === 'pipeline' && x.stage === 'write'));
    assert.ok(svc.work.skillList().skills.some((x) => x.name === 'case-story') && svc.work.skillList().skills.find((x) => x.name === 'office-pptx-check').modelInvocable === false);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('PPT 整体方法技能（v3.26）：PPT Master 等内置方法 → plan.md（方法 / 阅读模式 / 沟通契约 / 节奏）→ 逐页撰写带方法 → 按方法检查；智能生成也可选', async () => {
  const { AgentService } = require('../electron/core/service');
  const wp = require('../electron/core/make/workplan');
  const pm = require('../electron/core/make/pptmethods');
  assert.deepStrictEqual(pm.resolveMethods('auto', '向投资人融资路演'), ['ppt-master', 'pitch-deck']);
  assert.deepStrictEqual(pm.resolveMethods('briefing-report', ''), ['ppt-master', 'briefing-report']);
  assert.deepStrictEqual(pm.resolveMethods('ppt-master', ''), ['ppt-master']);
  assert.deepStrictEqual(pm.resolveMethods('nope', '新员工培训'), ['ppt-master', 'instructional-teaching'], '不存在的方法按主题自动选');
  // 按方法检查
  const pages = [
    { no: 1, title: '封面', subtitle: '', layout: 'title', bullets: [], cases: [], table: null, notes: '', sources: [] },
    { no: 2, title: '方案概述', subtitle: '', layout: 'content', bullets: [{ text: '效率提升 30%', level: 0 }], cases: [], table: null, notes: 'n', sources: [] },
    { no: 3, title: '谢谢', subtitle: '', layout: 'end', bullets: [], cases: [], table: null, notes: '', sources: [] },
  ];
  const ol = pages.map((p) => ({ no: p.no, title: p.title, text: p.bullets.map((x) => x.text).join('\n'), notes: p.notes }));
  const plain = wp.checkDeck(ol, { pages });
  const chk = wp.checkDeck(ol, { pages }, { methods: ['ppt-master', 'pyramid-principle'], methodTitles: { 'pyramid-principle': '金字塔原理' } });
  assert.ok(chk.items.length > plain.items.length);
  assert.ok(chk.items.some((x) => x.no === 1 && /封面没有钩子/.test(x.text)));
  assert.ok(chk.items.some((x) => x.no === 2 && x.level === 'warn' && /有数字但没有写依据/.test(x.text)));
  assert.ok(chk.items.some((x) => x.no === 2 && /话题而不是结论/.test(x.text) && /金字塔原理/.test(x.text)));
  assert.ok(chk.items.some((x) => x.no === 3 && /结尾只有致谢/.test(x.text)));
  const tpl = path.join(tmp, 'tpl-v326.pptx');
  fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), tpl);
  const svc = new AgentService(path.join(tmp, 'data-v326'));
  svc.setConfig({ thumbnails: 'off' });
  process.env.PPTA_FAKE_LLM = '1';
  const next = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  try {
    const sl = svc.work.skillList().skills;
    const ms = sl.filter((x) => x.kind === 'method');
    assert.strictEqual(ms.length, 10, ms.map((x) => x.name).join());
    const master = ms.find((x) => x.name === 'ppt-master');
    assert.ok(master && master.license === 'MIT' && /hugohe3\/ppt-master/.test(master.source) && master.modelInvocable === false);
    assert.ok(!svc.work.workSkills().modelCatalog().some((x) => x.name === 'ppt-master'), '方法不进逐页的技能目录');
    assert.ok(sl.some((x) => x.name === 'roadmap-timeline' && x.kind === 'page'));
    // 指定方法：汇报简报
    let fin = next();
    const seen = [];
    const orig = svc.ai.agentStep.bind(svc.ai);
    svc.ai.agentStep = (o) => { seen.push(JSON.stringify(o.messages)); return orig(o); };
    const { runId } = await svc.workStart({ prompt: '智慧机场季度进展\n面向机场高层', template: tpl, method: 'briefing-report' });
    let e = await fin;
    assert.strictEqual(e.run.stage, 'plan');
    let d = svc.work.doc(runId, 'plan');
    assert.ok(/- 方法：ppt-master（PPT Master 方法） \+ briefing-report（汇报简报（进展 \/ 参考资料））/.test(d.text), d.text.slice(0, 400));
    assert.ok(/- 阅读模式：平衡型/.test(d.text) && /## 〇、沟通契约/.test(d.text) && /- 受众：测试受众/.test(d.text));
    const pl = wp.parsePlanMd(d.text).plan;
    assert.deepStrictEqual(pl.methods, ['ppt-master', 'briefing-report']);
    assert.ok(pl.pages.every((p) => p.rhythm));
    assert.ok(pl.pages.some((p) => p.rhythm === '留白页'), '大模型调整的节奏');
    assert.ok(pl.pages[0].asks.some((a) => /封面钩子/.test(a)) && pl.pages[pl.pages.length - 1].asks.some((a) => /结尾收束/.test(a)));
    assert.deepStrictEqual(svc.work.run(runId).methods, ['ppt-master', 'briefing-report']);
    assert.ok(e.run.feed.some((x) => x.type === 'stage' && /整体方法：PPT Master 方法 \+ 汇报简报/.test(x.text)));
    // 手工把方法改成金字塔原理，重新拆解后保留
    svc.work.docSave(runId, 'plan', d.text.replace(/- 方法：.*/, '- 方法：ppt-master + pyramid-principle'));
    fin = next(); await svc.work.pipeAnalyze(runId); await fin;
    assert.deepStrictEqual(wp.parsePlanMd(svc.work.doc(runId, 'plan').text).plan.methods, ['ppt-master', 'pyramid-principle']);
    // 逐页撰写：整体方法直接放进 <skill_content>
    fin = next(); await svc.work.pipeWrite(runId, { pages: [2] }); e = await fin;
    assert.strictEqual(e.ev.status, 'review');
    assert.ok(seen.some((t) => t.includes('<skill_content name=\\"ppt-master\\">') && t.includes('<skill_content name=\\"pyramid-principle\\">') && t.includes('节奏：')), '撰写时带上整体方法');
    svc.ai.agentStep = orig;
    // 自动：大模型（测试替身）从可选方法中选了故事线
    fin = next();
    const r2 = await svc.workStart({ prompt: '客户故事：某机场的转型之路', template: tpl });
    await fin;
    assert.deepStrictEqual(svc.work.run(r2.runId).methods, ['ppt-master', 'storytelling-arc']);
    // 智能生成的 PPT Skill 也内置这些方法
    const ds = svc.deck.skills();
    assert.ok(ds.some((x) => x.id === 'builtin-ppt-master' && x.builtin) && ds.some((x) => x.id === 'builtin-pitch-deck'));
    assert.throws(() => svc.deck.deleteSkill('builtin-ppt-master'), /内置/);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('按模板提示词写洞察报告（v3.35）：识别蓝色提示词 → 内外部检索写 资料.md → 逐槽位作答并校验 → 在模板原页上填充', async () => {
  const { AgentService } = require('../electron/core/service');
  const wp = require('../electron/core/make/workplan'), wi = require('../electron/core/make/workinsight'), pb = require('../electron/core/make/pptbuild'), pf = require('../electron/core/make/pptfill');
  // 颜色：常用提示蓝 / 主题蓝；深红、灰、黑不是
  assert.deepStrictEqual(['0000FF', '0070C0', '4472C4', '9B1C1C', '262D3A', '808080', '00B050'].map(pf.blueOf), ['bright', 'bright', 'bright', '', '', '', '']);
  const src = path.join(__dirname, 'fixtures', 'tpl-insight.pptx');
  const info = await pb.analyzeTemplate(src);
  assert.deepStrictEqual([info.promptCount, info.promptPages], [24, 7]);
  const s3 = info.slides[2];
  assert.ok(s3.prompts.some((p) => p.label === '旅客吞吐量 · 最新值') && s3.slots.find((x) => x.label === '战略定位').example.includes('海湾国际机场'), '栏目名、提示词、案例内容分开');
  assert.deepStrictEqual(s3.slots.find((x) => x.label === '近三年关键变化').leads, ['航线网络：', '基础设施：']);
  assert.ok(info.slides[5].slots.filter((x) => x.kind === 'case').length === 3 && info.slides[3].slots.some((x) => x.kind === 'chart'));
  for (const f of ['tpl-corp.pptx', 'tpl-bar.pptx']) assert.strictEqual((await pb.analyzeTemplate(path.join(__dirname, 'fixtures', f))).promptCount, 0, '没有提示词的模板不误判');
  // 检索词 / 对象 / 数字出处
  assert.strictEqual(wi.promptQuery({ text: '请搜索官网与年报，说明该机场的定位、所有权与运营主体，以及战略目标' }), '定位、所有权与运营主体');
  assert.strictEqual(wi.guessSubject('生成一份新加坡樟宜机场的数字化洞察报告，面向销售'), '新加坡樟宜机场');
  assert.deepStrictEqual(wi.guessCaseSubjects(info, '樟宜机场'), ['海湾国际机场（示例）', '海湾国际机场']);
  assert.ok(wi.hasNumber('6980', '旅客 69.8 million') && !wi.hasNumber('6980', '旅客 4200 万'));
  const iss = wi.pageIssues({ title: '海湾国际机场概况', fill: [{ slot: '4', lines: [{ text: '年旅客 4200 万人次', level: 0 }] }] }, { slots: s3.slots, prompts: s3.prompts, evidence: '旅客 6980 万', caseText: s3.caseText + '4200', caseSubjects: ['海湾国际机场'], subject: '樟宜机场', fillMode: true });
  assert.deepStrictEqual(iss.filter((x) => x.level === 'error').map((x) => x.code), ['case', 'slot', 'casenum']);
  const cp = { title: '客流 6980 万 [S3-1]', fill: [{ slot: '4', lines: [{ text: '恢复到 104%（S3-2、S3-3）。', level: 0 }] }], notes: '' };
  assert.deepStrictEqual([wi.takeCites(cp), cp.title, cp.fill[0].lines[0].text], [['S3-1', 'S3-2', 'S3-3'], '客流 6980 万', '恢复到 104%。']);
  // 资料.md 往返
  const rm = wi.researchToMd({ title: 't', subject: 's', pages: [{ no: 3, title: 'x', items: [{ id: 'S3-1', kind: '内部', title: '《a》第 1 页', ref: '资料库《a》第 1 页', query: 'q', text: '第一行\n第二行' }], gaps: ['缺少投资额'] }] });
  const back = wi.parseResearchMd(rm);
  assert.deepStrictEqual([back.pages[0].items[0].text, back.pages[0].gaps, back.pages[0].items[0].ref], ['第一行\n第二行', ['缺少投资额'], '资料库《a》第 1 页']);
  // 必应结果页：还原跳转链接、取摘要
  const loop = require('../electron/core/agent-model/agent-loop.cjs');
  const enc = 'a1' + Buffer.from('https://example.org/annual-report').toString('base64url');
  const serp = `<ol><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=1&amp;u=${enc}&amp;ntb=1">樟宜机场 年报</a></h2><p>樟宜机场 2025 财年旅客吞吐量 6980 万人次</p></li></ol>`;
  assert.deepStrictEqual(loop.parseSearchHtml(serp, 'https://cn.bing.com/search'), [{ title: '樟宜机场 年报', url: 'https://example.org/annual-report', snippet: '樟宜机场 2025 财年旅客吞吐量 6980 万人次' }]);

  const tpl = path.join(tmp, 'v335', '洞察模板.pptx');
  fs.mkdirSync(path.dirname(tpl), { recursive: true });
  fs.copyFileSync(src, tpl);
  const svc = new AgentService(path.join(tmp, 'data-v335'));
  svc.setConfig({ thumbnails: 'off' });
  process.env.PPTA_FAKE_LLM = '1';
  const next = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  try {
    const lib = path.join(tmp, 'v335-lib'); fs.mkdirSync(lib, { recursive: true });
    fs.copyFileSync(P('机场运营', 'A-CDM机场协同决策介绍.pptx'), path.join(lib, 'A-CDM机场协同决策介绍.pptx'));
    fs.copyFileSync(src, path.join(lib, '洞察模板.pptx')); // 模板自己也在资料库里：不能当成资料
    const tid = svc.addTask(lib);
    svc.startTask(tid); await new Promise((res) => { const k = setInterval(() => { if (['done', 'failed'].includes(svc.store.getTask(tid).status)) { clearInterval(k); res(); } }, 50); });
    const pv = await svc.work.templatePrompts({ file: tpl });
    assert.deepStrictEqual([pv.count, pv.pages, pv.total], [24, 7, 8]);
    const urls = [];
    svc.ai.llm.fetchImpl = async (u) => { urls.push(String(u)); const html = /search/.test(u) ? serp : '<html><body><p>樟宜机场 2025 财年旅客吞吐量 6980 万人次，同比增长 3.1%，A-CDM 建设情况良好，定位为亚洲枢纽。</p></body></html>'; return new Response(html, { headers: { 'content-type': 'text/html' } }); };
    svc.setConfig({ wikiWork: { allowWeb: true, searchUrl: 'https://search.example.com/search?q={q}' } });
    let fin = next();
    const { runId } = await svc.workStart({ prompt: '生成一份新加坡樟宜机场的数字化洞察报告', template: tpl });
    let e = await fin;
    assert.strictEqual(e.run.stage, 'plan', e.run.error);
    assert.strictEqual(e.run.style, 'template', '带提示词的模板默认在原页上填充');
    const od = svc.work.doc(runId, 'original').text;
    assert.ok(/- 🔵 请搜索官网|🔵 请搜索官网/.test(od) && /\| 旅客吞吐量 \| 🔵 请填写最近一年数据/.test(od), 'original.md 标出提示词');
    let plan = wp.parsePlanMd(svc.work.doc(runId, 'plan').text).plan;
    assert.deepStrictEqual([plan.subject, plan.caseSubjects, plan.methods], ['新加坡樟宜机场', ['海湾国际机场（示例）', '海湾国际机场'], ['ppt-master', 'insight-report']]);
    assert.ok(plan.pages[2].prompts.length === 10 && plan.pages[4].queries.external.some((q) => /A-CDM/.test(q)));
    // 检索 + 撰写
    fin = next(); await svc.work.pipeWrite(runId); e = await fin;
    assert.strictEqual(e.run.stage, 'content', e.run.error || '');
    const rd = svc.work.doc(runId, 'research');
    assert.ok(/内部 · .*A-CDM/.test(rd.text) && /外部 · 樟宜机场 年报/.test(rd.text) && !/洞察模板/.test(rd.text), '内外部资料都有，且不含模板自身');
    assert.ok(urls.some((u) => /annual-report/.test(u)) && urls.filter((u) => /annual-report/.test(u)).length === 1, '网页只读取一次');
    const feed = e.run.feed;
    assert.ok(feed.some((x) => x.type === 'tool' && x.name === 'write_page' && x.ok === false && /还留着提示词原文/.test(x.content)), '残留提示词时退回修改');
    const order = feed.filter((x) => x.type === 'page').map((x) => x.no);
    assert.ok(order.indexOf(2) > order.indexOf(7) && order.indexOf(1) > order.indexOf(7), `摘要页与封面最后写：${order}`);
    const c = wp.parseContentMd(svc.work.doc(runId, 'content').text).content;
    assert.ok(c.pages[2].visual === 'fill' && c.pages[2].ref === 3 && c.pages[2].fill.length === 4 && c.pages[2].sources.some((x) => /^\[S3-\d+\]/.test(x)));
    // 手工补充的资料重新检索后保留
    svc.work.docSave(runId, 'research', rd.text.replace(/(## 第 3 页[^\n]*\n)/, '$1\n### [S3-99] 补充 · 访谈\n客户说 2026 年启动 T5\n'));
    fin = next(); await svc.work.pipeResearch(runId, { pages: [3] }); e = await fin;
    assert.ok(/补充 · 访谈/.test(svc.work.doc(runId, 'research').text) && e.run.stage === 'content');
    // 生成
    fin = next(); await svc.work.pipeBuild(runId); e = await fin;
    assert.strictEqual(e.run.stage, 'done', e.run.error);
    const o = e.run.outputs[0];
    const out = await pb.analyzeTemplate(o.path);
    const txt = JSON.stringify(out.slides.map((s) => s.shapes.map((x) => x.text)));
    assert.strictEqual(out.slides.length, 8);
    assert.strictEqual(out.promptCount, 0, '成品里没有提示词：' + JSON.stringify(out.slides.flatMap((s) => s.prompts)).slice(0, 300));
    assert.ok(!/海湾国际机场/.test(txt) && !/请搜索|请填写|请收集/.test(txt), '没有提示词原文与案例对象名');
    assert.ok(/战略定位/.test(txt) && /航线网络：/.test(txt) && /谢谢/.test(txt), '栏目名与固定页保留');
    assert.ok(!e.run.checks.items.some((x) => x.level === 'error' && /提示词|案例对象/.test(x.text)));
    assert.ok(!(await pb.analyzeTemplate(o.path)).slides[3].shapes.some((x) => /4040|4200/.test(x.text || '')), '案例图表的数据已替换');
    assert.ok(fs.readFileSync(tpl).equals(fs.readFileSync(src)), '模板原文件不变');
    // 换成 hwppt 风格：同一份内容按风格重新排版
    svc.work.setStyle(runId, 'hwppt');
    fin = next(); await svc.work.pipeBuild(runId); e = await fin;
    assert.ok(e.run.stage === 'done' && e.run.outputs[1].slides === 8 && !/海湾/.test(JSON.stringify(await pb.outline(e.run.outputs[1].path))), e.run.error);
    // 去掉 original.md 中的 🔵 → 不再当作提示词
    svc.work.docSave(runId, 'original', svc.work.doc(runId, 'original').text.replace('🔵 请搜索官网', '请搜索官网'));
    const i2 = await svc.work.tplInfo(svc.work.tplPath(svc.work.row(runId)), svc.work.row(runId));
    assert.strictEqual(i2.promptCount, 23);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('工作模式上传与原始内容（v3.27）：上传的 PPT 保存到会话、按所选页面生成 original.md（可编辑）、拆解与撰写以它为准', async () => {
  const { AgentService } = require('../electron/core/service');
  const wp = require('../electron/core/make/workplan');
  const o = wp.parseOriginalMd('# 原始内容：x\n\n## 第 3 页：背景\n<sub>白底</sub>\n\n- 要点一\n- 要点二\n\n### 🗣 备注（讲解词）\n讲解\n\n## 第 5 页：方案\n正文');
  assert.deepStrictEqual(o.pages.map((p) => [p.no, p.title]), [[3, '背景'], [5, '方案']]);
  assert.ok(o.pages[0].body.includes('要点二') && !o.pages[0].body.includes('<sub>') && o.pages[0].notes === '讲解');
  assert.strictEqual(wp.mdPlain('- a\n  - **b**\n#### c'), 'a\nb\nc');
  const tmpl = path.join(tmp, 'v327-src');
  fs.mkdirSync(tmpl, { recursive: true });
  const tpl = path.join(tmpl, '参考.pptx');
  fs.copyFileSync(P('机场运营', 'A-CDM机场协同决策介绍.pptx'), tpl);
  const before = fs.readFileSync(tpl);
  const svc = new AgentService(path.join(tmp, 'data-v327'));
  svc.setConfig({ thumbnails: 'off' });
  process.env.PPTA_FAKE_LLM = '1';
  const next = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  try {
    // 新建前查看文件的页面
    const pre = await svc.work.uploadSlides({ file: tpl });
    assert.ok(pre.total >= 3 && pre.slides[0].no === 1 && pre.picked === null, JSON.stringify(pre).slice(0, 200));
    const one2 = await svc.work.uploadSlide({ file: tpl, no: 2 });
    assert.ok(one2.layout && /## 第 2 页/.test(one2.md));
    // 只用第 1、3 页
    let fin = next();
    const { runId } = await svc.workStart({ prompt: '智慧机场协同\n面向高层', template: tpl, pages: [1, 3] });
    let e = await fin;
    assert.strictEqual(e.run.stage, 'plan');
    const run = svc.work.run(runId);
    assert.ok(run.upload && /上传/.test(run.upload));
    const copy = path.join(svc.dataDir, run.upload);
    assert.ok(fs.existsSync(copy) && fs.readFileSync(copy).equals(before), '会话中保存了上传文件的副本');
    let od = svc.work.doc(runId, 'original');
    assert.deepStrictEqual(od.pages.map((p) => p.no), [1, 3]);
    let pl = wp.parsePlanMd(svc.work.doc(runId, 'plan').text).plan;
    assert.deepStrictEqual(pl.pages.map((p) => [p.no, p.ref]), [[1, 1], [2, 3]], '按 original.md 拆解：重新编号、参考原页码');
    assert.ok(e.run.feed.some((x) => /按 original\.md 拆解：2 页/.test(x.text || '')));
    // 原文件移走后仍可用会话中的副本
    fs.renameSync(tpl, tpl + '.bak');
    const sl = await svc.work.uploadSlides({ runId });
    assert.deepStrictEqual(sl.picked, [1, 3]);
    assert.ok(sl.inSession && sl.path === copy);
    // 编辑 original.md：改第 3 页标题 → 重新拆解后计划随之变化
    svc.work.docSave(runId, 'original', od.text.replace(/## 第 3 页：.*/, '## 第 3 页：手工改过的标题'));
    fin = next(); await svc.work.pipeAnalyze(runId); await fin;
    pl = wp.parsePlanMd(svc.work.doc(runId, 'plan').text).plan;
    assert.ok(pl.pages.some((p) => p.ref === 3 && /手工改过的标题/.test(p.title + p.focus + p.asks.join())), JSON.stringify(pl.pages[1]));
    assert.throws(() => svc.work.docSave(runId, 'original', '没有页面'), /没有找到/);
    // 换成全部页面（旧的进历史版本）
    od = await svc.work.makeOriginal(runId, []);
    assert.strictEqual(od.pages.length, sl.total);
    assert.ok(od.versions.length >= 2);
    // 逐页撰写带上原始内容
    fin = next();
    await svc.work.pipeAnalyze(runId); await fin;
    const seen = [];
    const orig = svc.ai.agentStep.bind(svc.ai);
    svc.ai.agentStep = (x) => { seen.push(JSON.stringify(x.messages)); return orig(x); };
    fin = next(); await svc.work.pipeWrite(runId, { pages: [2] }); await fin;
    svc.ai.agentStep = orig;
    assert.ok(seen.some((t) => t.includes('参考页的原始内容（original.md')), '撰写时带上 original.md 中该页的文字');
    // 生成 PPT 用会话中的副本
    fin = next(); await svc.work.pipeWrite(runId, {}); await fin;
    fin = next(); await svc.work.pipeBuild(runId); e = await fin;
    assert.strictEqual(e.run.stage, 'done');
    // 图片按 key 从副本读取
    const key = svc.work.mediaKeyOf(copy);
    assert.strictEqual(svc.mediaSource(key), copy);
    fs.renameSync(tpl + '.bak', tpl);
    assert.ok(fs.readFileSync(tpl).equals(before), '原文件不改');
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('工作模式 PPT 版面组件（v3.31）：按内容自动选择卡片 / 数字 / 流程 / 时间线 / 分层 / 案例 / 表格；“呈现”可指定；版面不超出页面；深色背景换文字色；检查能识别重排后的要点', async () => {
  const pb = require('../electron/core/make/pptbuild');
  const pv = require('../electron/core/make/pptvisual');
  const wp = require('../electron/core/make/workplan');
  const { openZip } = require('../electron/core/base/zip');
  // 数字识别
  assert.deepStrictEqual(pv.kpiOf('放行正常率 78%，低于行业均值 86%'), { value: '78%', label: '放行正常率', note: '低于行业均值 86%' });
  assert.strictEqual(pv.kpiOf('放行正常率从 79% 提升到 88%').value, '79% → 88%');
  assert.match(pv.kpiOf('放行正常率从 79% 提升到 88%').note, /提升 9 个百分点/);
  assert.strictEqual(pv.kpiOf('资源调度粗放：机位、廊桥冲突每月 30 余次').value, '30+ 次');
  assert.strictEqual(pv.kpiOf('早高峰 7:00-9:00 延误占全天 42%').value, '42%');
  assert.strictEqual(pv.kpiOf('信息孤岛：塔台、航司、地服各用一套系统'), null);
  assert.strictEqual(pv.normVisual('卡片（cards）'), 'cards');
  assert.strictEqual(pv.normVisual('时间线'), 'timeline');
  assert.strictEqual(pv.normVisual('乱写'), '');
  // content.md → 自动版面
  const md = fs.readFileSync(path.join(__dirname, 'content-acdm.md'), 'utf8');
  const { content } = wp.parseContentMd(md);
  assert.ok(wp.contentToMd(content).includes('- 呈现：自动（auto）'), 'content.md 写出“呈现”');
  const tplA = P('机场运营', 'A-CDM机场协同决策介绍.pptx');
  const info = await pb.analyzeTemplate(tplA, { maxSlides: 1 });
  const out = path.join(tmp, 'v331-design.pptx');
  const b = await pb.buildDeck(tplA, wp.contentToSpec(content, info), out);
  assert.deepStrictEqual(b.visuals, ['cover', 'agenda', 'kpi', 'cards', 'layers', 'flow', 'timeline', 'case', 'table', 'end']);
  // 所有形状都在页面内
  const z = await openZip(out);
  try {
    for (let i = 1; i <= 10; i++) {
      const x = await z.text(`ppt/slides/slide${i}.xml`);
      assert.ok(!/<p:style>/.test(x) && !/normAutofit/.test(x), `第 ${i} 页不用形状样式 / 自动缩放`);
      for (const m of x.matchAll(/<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)) {
        const [X, Y, W, H] = m.slice(1).map(Number);
        assert.ok(X >= 0 && Y >= 0 && X + W <= 9144000 + 2 && Y + H <= 5143500 + 2, `第 ${i} 页形状超出页面：${m[0]}`);
      }
    }
  } finally { z.close(); }
  const chk = wp.checkDeck(await pb.outline(out), content, { visuals: b.visuals });
  assert.strictEqual(chk.warns, 0, JSON.stringify(chk.items.filter((x) => x.level === 'warn')));
  assert.ok((await pb.outline(out))[8].text.includes('先到先服务'), '检查读取表格文字');
  // “呈现”指定：要点改画成卡片；不适合的指定改用自动并提示
  const c2 = JSON.parse(JSON.stringify(content));
  c2.pages[2].visual = 'bullets'; c2.pages[6].visual = 'table';
  const b2 = await pb.buildDeck(tplA, wp.contentToSpec(c2, info), path.join(tmp, 'v331-b.pptx'));
  assert.strictEqual(b2.visuals[2], 'bullets');
  assert.strictEqual(b2.visuals[6], 'timeline');
  assert.ok(b2.warnings.some((w) => /第 7 页.*不适合/.test(w)));
  // 关闭版面组件：回到只填写占位符
  const b3 = await pb.buildDeck(tplA, wp.contentToSpec(content, info, { design: false }), path.join(tmp, 'v331-plain.pptx'), { design: false });
  assert.ok(b3.visuals.every((v) => v === 'plain'));
  // 深色背景（母版背景为深色、文字仍是 dk1）：正文与标题用浅色文字
  const tplD = P('技术方案', 'Smart Airport AI Platform_dark.pptx');
  const outD = path.join(tmp, 'v331-dark.pptx');
  await pb.buildDeck(tplD, wp.contentToSpec(content, await pb.analyzeTemplate(tplD, { maxSlides: 1 })), outD);
  const zd = await openZip(outD);
  try { const x = await zd.text('ppt/slides/slide4.xml'); assert.ok(/srgbClr val="F3F5F9"/.test(x) && /srgbClr val="FFFFFF"/.test(x)); } finally { zd.close(); }
  // 模型交稿：visual 与第二栏
  const pg = wp.pageFromTool({ title: 'A', visual: 'compare', bullets: ['左', '  1'], bullets2: ['右', '  2'], notes: 'n' }, { no: 3, title: 'A', layout: 'content' });
  assert.strictEqual(pg.visual, 'compare');
  assert.strictEqual(pg.bullets.length, 4);
  assert.strictEqual(wp.pageFromTool({ title: 'A', visual: 'auto', bullets: ['x'], notes: '' }, { no: 1 }).visual, '');
  // 版面单一的提醒
  const flat = wp.checkDeck([], { pages: [1, 2, 3, 4, 5].map((no) => ({ no, title: `t${no}`, layout: 'content', bullets: [{ text: 'x', level: 0 }] })) }, { visuals: ['bullets', 'bullets', 'bullets', 'bullets', 'bullets'] });
  assert.ok(flat.items.some((x) => /文字列表/.test(x.text)));
});

test('工作模式 PPT 图表与企业模板（v3.32）：数据表画成原生图表（内嵌工作簿）；避开模板的标题线 / 色条 / 封面图；宽屏放大；原图表数据可读出', async () => {
  const pb = require('../electron/core/make/pptbuild');
  const pv = require('../electron/core/make/pptvisual');
  const pc = require('../electron/core/make/pptchart');
  const wp = require('../electron/core/make/workplan');
  const { openZip } = require('../electron/core/base/zip');
  // 能不能画图
  const T = (header, ...rows) => pc.chartOf({ header, rows });
  assert.strictEqual(T(['月份', '正常率（%）'], ['5 月', '82'], ['6 月', '84'], ['7 月', '87'], ['8 月', '89']).type, 'line');
  assert.strictEqual(T(['原因', '占比'], ['衔接', '38%'], ['流控', '27%'], ['其他', '35%']).type, 'bar');
  const two = T(['基地', '实际（分钟）', '目标（分钟）'], ['北京', '38', '35'], ['上海', '41', '35'], ['广州', '44', '36']);
  assert.deepStrictEqual([two.type, two.unit, two.series.map((x) => x.name)], ['column', '分钟', ['实际', '目标']]);
  assert.strictEqual(T(['基地', '架次'], ['北京', '1,044'], ['上海', '900'], ['广州', '800']).series[0].values[0], 1044);
  assert.strictEqual(T(['基地', '架次', '人数'], ['北京', '9', '1044'], ['上海', '9', '900'], ['广州', '8', '800']), null, '量级差太多');
  assert.strictEqual(T(['项目', '值'], ['a', '1'], ['b', '待补充'], ['c', '3']), null, '有待补充：保留表格');
  assert.strictEqual(T(['项目', '人数（人）', '费用（万元）'], ['a', '1', '2'], ['b', '2', '3'], ['c', '3', '4']), null, '单位不同不共用一条轴');
  assert.strictEqual(T(['项目', '说明'], ['a', '快'], ['b', '慢'], ['c', '中']), null);
  // 序号 / 日期不当作指标；数字在句中时标签保留原句
  assert.strictEqual(pv.kpiOf('上线 A-CDM 后第 3 个月起突破 87%').value, '87%');
  assert.strictEqual(pv.kpiOf('上线 A-CDM 后第 3 个月起突破 87%').label, '上线 A-CDM 后第 3 个月起突破');
  assert.strictEqual(pv.kpiOf('2026 年完成试点'), null);
  assert.strictEqual(pv.normVisual('图表（chart）'), 'chart');

  const { content } = wp.parseContentMd(fs.readFileSync(path.join(__dirname, 'content-ops.md'), 'utf8'));
  const build = async (tpl, name) => {
    const f = path.join(__dirname, 'fixtures', tpl), out = path.join(tmp, name);
    const b = await pb.buildDeck(f, wp.contentToSpec(content, await pb.analyzeTemplate(f, { maxSlides: 1 })), out);
    return { b, out };
  };
  const { b, out } = await build('tpl-corp.pptx', 'v332-corp.pptx');
  assert.deepStrictEqual(b.visuals, ['cover', 'chart', 'chart', 'chart', 'bullets', 'section', 'bullets', 'compare', 'table', 'statement', 'end']);
  const z = await openZip(out);
  try {
    const W = 12191695, H = 6858000;
    const boxes = (x) => [...x.matchAll(/name="([^"]*)"[\s\S]*?<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)].slice(1).map((m) => ({ name: m[1], x: +m[2], y: +m[3], w: +m[4], h: +m[5] }));
    const ct = await z.text('[Content_Types].xml');
    for (let i = 1; i <= 11; i++) {
      const x = await z.text(`ppt/slides/slide${i}.xml`);
      assert.ok(!/@chart\d+@/.test(x));
      for (const o of boxes(x)) {
        assert.ok(o.x >= 0 && o.y >= 0 && o.x + o.w <= W + 400 && o.y + o.h <= H, `第 ${i} 页超出页面：${o.name}`);
        if (![1, 6, 11].includes(i) && !/编号|页码/.test(o.name)) {
          if (/^标题 /.test(o.name)) assert.ok(o.y + o.h <= H * 0.136, `第 ${i} 页标题在模板标题线上方`);
          else assert.ok(o.y >= H * 0.135 && o.y + o.h <= H * 0.955, `第 ${i} 页“${o.name}”压在模板的标题线 / 页脚上`);
        }
      }
    }
    // 封面与结束页沿用模板整幅图片：只有占位符，不画自己的色块
    for (const i of [1, 11]) assert.ok(!/name="色块"/.test(await z.text(`ppt/slides/slide${i}.xml`)), `第 ${i} 页保留模板封面`);
    // 宽屏按比例放大：正文字号 ≥ 16 磅
    const sizes = [...(await z.text('ppt/slides/slide5.xml')).matchAll(/ sz="(\d+)"/g)].map((m) => +m[1]).filter((v) => v > 1300);
    assert.ok(Math.max(...sizes) >= 2000 && sizes.length >= 5);
    // 图表部件、内嵌工作簿、关系与内容类型
    for (let k = 1; k <= 3; k++) {
      assert.ok(ct.includes(`/ppt/charts/chart${k}.xml`));
      const rel = await z.text(`ppt/charts/_rels/chart${k}.xml.rels`);
      assert.ok(rel.includes('Microsoft_Excel_Sheet'));
    }
    assert.ok(/Extension="xlsx"/.test(ct));
    assert.ok((await z.text('ppt/charts/chart1.xml')).includes('<c:lineChart>'));
    assert.ok(/barDir val="bar"/.test(await z.text('ppt/charts/chart2.xml')));
    const xl = path.join(tmp, 'v332.xlsx');
    fs.writeFileSync(xl, await z.buffer('ppt/embeddings/Microsoft_Excel_Sheet1.xlsx'));
    const xz = await openZip(xl);
    try { assert.ok(/<v>82<\/v>/.test(await xz.text('xl/worksheets/sheet1.xml'))); } finally { xz.close(); }
  } finally { z.close(); }
  // 图表数据能读回来（检查 / 拆解原 PPT 都用得到）
  const ol = await pb.outline(out);
  assert.ok(ol[1].text.includes('5 月 | 82%'), ol[1].text);
  assert.strictEqual(wp.checkDeck(ol, content, { visuals: b.visuals }).errors, 0);
  // 标题条上的白字标题：封面 / 章节页白底时改用正文色；浅色主题色块上用深色字
  const { out: o2 } = await build('tpl-bar.pptx', 'v332-bar.pptx');
  const z2 = await openZip(o2);
  try {
    const title = (x) => /<p:ph type="(?:ctrTitle|title)"[\s\S]*?<\/p:sp>/.exec(x)[0];
    assert.ok(/schemeClr val="tx1"/.test(title(await z2.text('ppt/slides/slide1.xml'))));
    assert.ok(/schemeClr val="tx1"/.test(title(await z2.text('ppt/slides/slide6.xml'))));
    assert.ok(!/solidFill/.test(title(await z2.text('ppt/slides/slide2.xml')).split('<p:txBody>')[1]), '标题条内沿用模板颜色');
    assert.ok(/srgbClr val="1F2937"/.test(await z2.text('ppt/slides/slide6.xml')));
  } finally { z2.close(); }
});

test('视觉风格与技能编辑（v3.33）：内置 HW PPT；内置技能可修改 / 恢复；按风格参数画版面，三色三字号、来源在备注', async () => {
  const { AgentService } = require('../electron/core/service');
  const ps = require('../electron/core/make/pptstyle'), wp = require('../electron/core/make/workplan'), pb = require('../electron/core/make/pptbuild');
  const { openZip } = require('../electron/core/base/zip');
  const D = path.join(tmp, 'v333-data');
  const svc = new AgentService(D);
  try {
    const W = svc.work;
    // 默认内置
    let l = W.skillList();
    const hw = l.skills.find((x) => x.name === 'hwppt');
    assert.ok(hw && hw.builtin && hw.kind === 'style' && !hw.modelInvocable && l.defaultStyle === 'hwppt');
    assert.deepStrictEqual([hw.style.primary, hw.style.fill, hw.style.titleSize, hw.style.bodySize, hw.style.fontZh, hw.style.summary], ['9B1C1C', 'EBEBEB', 24, 14, '微软雅黑', true]);
    assert.deepStrictEqual(hw.style.warnings, []);
    // 修改内置：名字锁定、颜色校验、覆盖生效、恢复后进回收站
    const g = W.skillGet('hwppt');
    assert.throws(() => W.skillSave({ text: g.text.replace('9B1C1C', 'red'), category: g.category, orig: 'hwppt' }), /不是 6 位十六进制颜色/);
    assert.throws(() => W.skillSave({ text: g.text.replace('name: hwppt', 'name: hw2'), category: g.category, orig: 'hwppt' }), /标识/);
    assert.throws(() => W.skillSave({ text: g.text, category: g.category }), /内置技能的名字/);
    const m = W.skillSave({ text: g.text.replace('9B1C1C', '0B5CAD'), category: g.category, orig: 'hwppt' });
    assert.ok(m.builtin && m.modified && m.style.primary === '0B5CAD' && fs.existsSync(m.path));
    assert.strictEqual(W.skillList().skills.filter((x) => x.name === 'hwppt').length, 1);
    assert.throws(() => W.skillDelete('hwppt'), /不能删除/);
    // 覆盖文件写坏时仍用内置，并列出原因
    const good = fs.readFileSync(m.path, 'utf8');
    fs.writeFileSync(m.path, good.replace(/^description:.*$/m, 'description:'));
    l = W.skillList();
    assert.ok(l.bad.length === 1 && l.skills.find((x) => x.name === 'hwppt').style.primary === '9B1C1C');
    fs.writeFileSync(m.path, good);
    assert.strictEqual(W.skillRestore('hwppt').style.primary, '9B1C1C');
    const tr = svc.trash.list().find((x) => x.kind === 'workSkill');
    assert.ok(tr && !fs.existsSync(m.path));
    svc.trash.restore([tr.id]);
    assert.strictEqual(W.skillGet('hwppt').style.primary, '0B5CAD', '还原修改');
    W.skillRestore('hwppt');
    // 复制 / 改名（默认设置跟着改）/ 删除；整体方法也可修改
    const cp = W.skillCopy('hwppt');
    svc.work.setConfig({ style: cp.name });
    const rn = W.skillSave({ text: cp.text.replace(`name: ${cp.name}`, 'name: blue-style'), category: cp.category, orig: cp.name });
    assert.ok(rn.name === 'blue-style' && W.cfg().style === 'blue-style' && !fs.existsSync(cp.path));
    W.skillDelete('blue-style');
    assert.strictEqual(W.cfg().style, 'hwppt');
    assert.strictEqual(svc.work.setConfig({ style: 'template' }).style, 'template');
    assert.strictEqual(svc.work.setConfig({ style: '不存在' }).style, 'hwppt');
    const pm = W.skillGet('ppt-master');
    assert.ok(W.skillSave({ text: `${pm.text}\n- 我加的一条`, category: pm.category, orig: 'ppt-master' }).modified && W.methodSkills().find((x) => x.name === 'ppt-master').body.includes('我加的一条'));
    for (const k of ['style', 'method', 'page']) { const t = W.skillTemplate(k); assert.strictEqual(W.skillSave({ text: t.text, category: t.category }).kind, k); }
    // 旧的工作记录（没有风格）沿用模板
    assert.strictEqual(W.runStyle({ style: null }), null);
    assert.strictEqual(W.runStyle({ style: 'hwppt' }).style.name, 'hwppt');
  } finally { svc.close(); }

  // 画版面：两份样例 × 两个模板（10 英寸与 13.3 英寸）
  const st = ps.styleOf({ name: 'hwppt', metadata: {} });
  const build = async (md, tpl, name, style = st) => {
    const { content } = wp.parseContentMd(fs.readFileSync(path.join(__dirname, md), 'utf8'));
    const f = path.join(__dirname, 'fixtures', tpl), out = path.join(tmp, name);
    return { content, out, b: await pb.buildDeck(f, wp.contentToSpec(content, await pb.analyzeTemplate(f, { maxSlides: 1 })), out, { style }) };
  };
  for (const [md, tpl] of [['content-ops.md', 'tpl-corp.pptx'], ['content-acdm.md', 'tpl-bar.pptx']]) {
    const { b, out, content } = await build(md, tpl, `v333-${tpl}`);
    assert.strictEqual(b.bodySize, 14);
    const z = await openZip(out);
    try {
      const pres = await z.text('ppt/presentation.xml'), [, W, H] = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(pres).map(Number), K = Math.min(W / 9144000, H / 5143500);
      for (let i = 1; i <= b.slides; i++) {
        const x = await z.text(`ppt/slides/slide${i}.xml`);
        assert.ok(/showMasterSp="0"/.test(x) && /<p:bg>/.test(x), '不带模板装饰');
        for (const c of x.matchAll(/srgbClr val="(\w{6})"/g)) assert.ok(['9B1C1C', '111111', 'EBEBEB', 'BBBBBB', '888888', 'FFFFFF'].includes(c[1]), `第 ${i} 页出现其他颜色 ${c[1]}`);
        assert.ok(!/schemeClr/.test(x), '不用主题色');
        for (const c of x.matchAll(/<a:rPr[^>]* sz="(\d+)"[^>]*>(?:(?!<\/a:rPr>)[\s\S])*<\/a:rPr>/g)) assert.ok(/typeface="微软雅黑"/.test(c[0]) && +c[1] >= 1150 * K, `第 ${i} 页字号 ${c[1]}`);
        for (const c of x.matchAll(/<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)) assert.ok(+c[1] >= 0 && +c[2] >= 0 && +c[1] + +c[3] <= W + 400 && +c[2] + +c[4] <= H + 400, `第 ${i} 页超出页面 ${c[0]}`);
        assert.ok(!/依据：|https?:\/\/(?!schemas)/.test(x.replace(/<[^>]+>/g, '')), '来源不在页面上');
      }
    } finally { z.close(); }
    const ol = await pb.outline(out);
    const chk = wp.checkDeck(ol, content, { visuals: b.visuals, style: st });
    assert.strictEqual(chk.errors, 0);
    assert.ok(chk.items.some((x) => /没有摘要/.test(x.text)), '缺摘要时提醒，不代写');
  }
  // 放不下时整份改为 12 磅；跟随自定义颜色
  const many = Array.from({ length: 6 }, (_, i) => ({ text: `第${i + 1}项：${'这是一段比较长的说明文字需要占用很多空间'.repeat(5)}`, level: 0 }));
  const out = path.join(tmp, 'v333-over.pptx'), blue = ps.styleOf({ name: 'x', metadata: { primary: '0B5CAD', summary: 'off' } });
  const b = await pb.buildDeck(path.join(__dirname, 'fixtures', 'tpl-bar.pptx'), { title: 't', slides: [{ layout: 'title', title: '封面' }, { layout: 'content', title: '文字很多', bullets: many }, { layout: 'content', title: '文字很少', bullets: [{ text: '一条', level: 0 }, { text: '两条', level: 0 }] }] }, out, { style: blue });
  assert.strictEqual(b.bodySize, 12);
  const z = await openZip(out);
  try { const x = await z.text('ppt/slides/slide3.xml'); assert.ok(x.includes('0B5CAD') && !x.includes('9B1C1C') && !x.includes('摘要框')); } finally { z.close(); }
});

test('工作模式参考附件（v3.36）：案例单独成页 / 另附案例与资料 → 只学写法、资料优先进 资料.md', async () => {
  const { AgentService } = require('../electron/core/service');
  const wp = require('../electron/core/make/workplan'), wi = require('../electron/core/make/workinsight'), pb = require('../electron/core/make/pptbuild');
  const F = (n) => path.join(__dirname, 'fixtures', 'insight', n);
  const tpl = F('模板-客户洞察.pptx'), caseF = F('江北机场洞察.pptx'), dataF = F('白云年报摘录.docx');
  const info = await pb.analyzeTemplate(tpl); // 没有标题占位符、提示词在组合里、主题色蓝、一段里半蓝半黑
  assert.deepStrictEqual(info.slides.map((s) => s.prompts.length), [2, 4, 0, 6, 0]);
  const s4x = info.slides[3].slots.find((x) => x.inline); assert.deepStrictEqual(s4x.leads, ['我们的切入点：'], '句中填空只保留栏目名，整句重写');
  assert.deepStrictEqual([...wi.pairCasePages(info.slides)], [[2, [3]]], '【案例】页按栏目名与前一页配对');
  assert.deepStrictEqual(wi.guessCaseSubjects(info, '白云机场'), ['滨海机场']);
  assert.deepStrictEqual([wi.nameSubject('【案例】江北机场_数字化洞察报告.pptx'), wi.nameSubject('2024年报摘录.docx')], ['江北机场', '']);
  // “标杆案例：…”是正常栏目，不当成案例页丢掉
  assert.strictEqual(wi.pairCasePages([{ no: 1, title: '总体概况', prompts: [{ text: 'x' }], slots: [] }, { no: 2, title: '标杆案例：某机场 A-CDM 的做法', prompts: [], caseText: '一'.repeat(60), slots: [] }]).size, 0);
  const svc = new AgentService(path.join(tmp, 'data-v336'));
  svc.setConfig({ thumbnails: 'off' });
  process.env.PPTA_FAKE_LLM = '1';
  const next = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  try {
    const bad = path.join(tmp, '旧版.doc'); fs.writeFileSync(bad, 'x');
    const pr = await svc.work.refProbe({ files: [caseF, dataF, bad], template: tpl });
    assert.deepStrictEqual(pr.map((x) => x.use || !!x.error), ['case', 'data', true], '自动分辨案例 / 资料');
    const txt = path.join(tmp, '访谈.txt'); fs.writeFileSync(txt, '信息部负责人访谈\n白云机场的 IT 预算由集团科技委员会审批，单项 200 万元以上必须公开招标，运行部提出需求。\n');
    // 案例附件与模板同时在资料库里：检索时都要跳过
    const lib = path.join(tmp, 'v336-lib'); fs.cpSync(path.dirname(tpl), lib, { recursive: true });
    const tid = svc.addTask(lib); svc.startTask(tid); await new Promise((res) => { const k = setInterval(() => { if (['done', 'failed'].includes(svc.store.getTask(tid).status)) { clearInterval(k); res(); } }, 50); });
    let fin = next();
    const { runId } = await svc.workStart({ prompt: '生成一份白云机场的数字化洞察报告', template: tpl, refs: [{ path: caseF }, { path: dataF }] });
    let e = await fin;
    assert.strictEqual(e.run.stage, 'plan', e.run.error);
    assert.deepStrictEqual(e.run.refs.map((x) => x.use), ['case', 'data']);
    assert.ok(e.run.feed.some((x) => /江北机场洞察\.pptx》：案例，对应模板 .*第 2 页 ← 第 3 页、第 4 页 ← 第 2 页/.test(x.text || '')), '过程记录说明附件怎么用');
    assert.ok(e.run.refs.every((x) => fs.existsSync(path.join(svc.dataDir, x.rel)) && /参考/.test(x.rel)), '附件存进会话');
    const add = await svc.work.refAdd(runId, [{ path: txt }, { path: bad }]);
    assert.ok(add.refs.length === 3 && add.bad.length === 1);
    const plan = wp.parsePlanMd(svc.work.doc(runId, 'plan').text).plan;
    assert.ok(plan.pages[2].queries.internal.some((q) => /AODB 在位厂商 合同到期/.test(q)) && !plan.pages[2].queries.internal.some((q) => /理由|切入/.test(q)), '表格按行检索，判断题不检索');
    assert.ok(plan.pages.length === 4 && plan.caseSubjects.includes('滨海机场') && plan.caseSubjects.some((x) => /江北/.test(x)), plan.caseSubjects.join());
    const r = svc.work.row(runId), s4 = info.slides[3];
    const cs = await svc.work.refCases(r, s4);
    assert.ok(/甲科技/.test(cs) && !/4465/.test(cs), '竞争格局页对应到案例附件中表头相同的那一页');
    fin = next(); svc.work.pipeWrite(runId, {}).catch(() => {}); e = await fin;
    const res = svc.work.doc(runId, 'research').text;
    assert.ok(/附件《白云年报摘录\.docx》/.test(res) && /7636\.9/.test(res) && /访谈\.txt/.test(res), '资料附件进 资料.md');
    assert.ok(!/江北/.test(res), '案例附件不当资料');
    fin = next(); svc.work.pipeBuild(runId, {}).catch(() => {}); e = await fin;
    const out = e.run.outputs[e.run.outputs.length - 1].path;
    const all = (await pb.outline(out)).map((x) => `${x.title}\n${x.text}`).join('\n');
    { const z = await require('../electron/core/base/zip').openZip(out); let x = ''; for (let i = 1; i <= 4; i++) { const t = await z.text(`ppt/slides/slide${i}.xml`); if (/<a:tbl>/.test(t || '')) x = t; } z.close && z.close(); const rows = (x.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) || []).slice(1).join(''); const szs = new Set((rows.match(/<a:rPr\b[^>]*>/g) || []).map((r) => (/\bsz="(\d+)"/.exec(r) || [])[1])); assert.deepStrictEqual([...szs].length, 1, `表格正文字号一致：${[...szs]}`); }
    assert.ok(!/滨海机场|江北|甲科技|【案例】/.test(all), '成品不留案例对象');
    assert.deepStrictEqual(svc.work.refSet(runId, txt, { remove: true }).refs.length, 2);
    assert.strictEqual(svc.work.refSet(runId, dataF, { use: 'case' }).refs[1].use, 'case');
    // 一次生成也能查附件；意外出错时正常收尾
    fin = next(); const a1 = await svc.workStart({ prompt: '白云机场洞察', template: tpl, mode: 'agent', refs: [{ path: dataF }] }); e = await fin;
    assert.strictEqual(e.ev.status, 'done', e.ev.error); assert.ok(e.run.refs.length === 1);
    const at = svc.work.researchTools(a1.runId, { tpl: async () => info, sources: { wiki: new Map(), files: new Map(), web: new Map() } }).find((x) => x.name === 'attachment_search');
    assert.ok(/7636\.9/.test((await at.execute({ query: '旅客吞吐量' })).content));
    const keep = svc.work.refList; svc.work.refList = () => { throw new Error('模拟意外'); };
    fin = next(); await svc.workStart({ prompt: 'x', template: tpl, mode: 'agent' }).catch(() => {}); e = await fin; svc.work.refList = keep;
    assert.deepStrictEqual([e.ev.status, svc.work.job], ['failed', null]);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close && svc.close(); }
});

test('v3.42 工作模式：不上传 PPT 也能开始（分步 / 一次生成 / 带附件）；历史会话用过的文件可再次选择', { timeout: 90000 }, async () => {
  const { AgentService } = require('../electron/core/service'); process.env.PPTA_FAKE_LLM = '1';
  const dir = path.join(tmp, 'data-v342'); const svc = new AgentService(dir); svc.setConfig({ thumbnails: 'off' });
  const fin = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
  const lib = path.join(tmp, 'lib-v342'); fs.cpSync(path.join(__dirname, 'fixtures/insight'), lib, { recursive: true }); const names = fs.readdirSync(lib);
  const tpl = path.join(lib, '模板-客户洞察.pptx'); const refs = names.filter((n) => /\.(docx|md|pdf|txt)$/i.test(n) || (/\.pptx$/.test(n) && n !== path.basename(tpl))).slice(0, 2).map((n) => path.join(lib, n)); assert.strictEqual(refs.length, 2);
  try {
    assert.deepStrictEqual(await svc.work.fileHistory(), []);
    const seen = []; const ask = svc.work.askAi; svc.work.askAi = function (job, task, input, ms) { seen.push([task, input]); return ask.call(this, job, task, input, ms); };
    const steps = []; const as = svc.ai.agentStep; svc.ai.agentStep = function (o) { steps.push(o); return as.call(this, o); };
    // 分步：没有 PPT、没有学到的故事线，也请大模型规划；附件的标题清单一起给
    let f = fin(); const { runId } = await svc.workStart({ prompt: '机场数字化规划汇报，10 页', refs: refs.map((p) => ({ path: p })) }); let e = await f; assert.strictEqual(e.ev.status, 'review', JSON.stringify(e.ev));
    assert.strictEqual(e.run.template, ''); assert.strictEqual(e.run.template_name, ''); assert.ok(!e.run.upload);
    assert.strictEqual(seen[0][0], 'workOutline'); assert.ok(seen[0][1].refs.includes(path.basename(refs[0])) && /\n- /.test(seen[0][1].refs), seen[0][1].refs.slice(0, 200)); assert.ok(!svc.work.doc(runId, 'original').exists);
    const plan = svc.work.doc(runId, 'plan'); assert.ok(plan.pages.length >= 8 && /没有上传 PPT/.test(plan.text) && !/空白版式|《》/.test(plan.text), plan.text.slice(0, 600)); assert.ok(!/空白版式|拆解/.test(JSON.stringify(e.run.feed)));
    f = fin(); await svc.work.pipeWrite(runId, {}); e = await f; assert.strictEqual(e.ev.status, 'review', JSON.stringify(e.ev)); assert.ok(steps.length && steps.every((x) => !x.tools.some((t) => t.name === 'read_slides') && x.tools.some((t) => t.name === 'attachment_search')));
    f = fin(); await svc.work.pipeBuild(runId, {}); e = await f; assert.strictEqual(e.ev.status, 'done', JSON.stringify(e.ev)); assert.ok(e.run.outputs[0].slides >= 8 && fs.existsSync(e.run.outputs[0].path)); assert.ok(!/空白版式/.test(path.basename(e.run.outputs[0].path))); assert.ok(!/备注母版/.test(JSON.stringify(e.run.checks)), '讲解词写进备注');
    // 一次生成 + 追问
    steps.length = 0; f = fin(); const a = await svc.workStart({ prompt: '机场汇报', mode: 'agent', style: 'template' }); e = await f; assert.strictEqual(e.ev.status, 'done', JSON.stringify(e.ev)); assert.ok(e.run.outputs.length && /没有上传 PPT/.test(steps[0].system) && !/上传的文件/.test(steps[0].messages[0].text) && !steps[0].tools.some((t) => t.name === 'read_slides'));
    f = fin(); await svc.workStart({ runId: a.runId, prompt: '再精简一些' }); e = await f; assert.strictEqual(e.ev.status, 'done', JSON.stringify(e.ev)); assert.strictEqual(e.run.template, '');
    await assert.rejects(() => svc.workStart({ prompt: 'x', template: path.join(lib, 'a.docx') })); await assert.rejects(() => svc.workStart({ prompt: 'x', template: path.join(lib, '没有.pptx') }));
    assert.ok(svc.work.runs({}).every((r) => r.template_name === ''));
    // 历史记录：模板与附件都在；两次用同一个文件合并；原文件改过 / 删掉 → 用会话副本；都没有 → 标出
    f = fin(); await svc.workStart({ prompt: '用模板', template: tpl }); await f; f = fin(); const c = await svc.workStart({ prompt: '再用模板', template: tpl, refs: [{ path: refs[0], use: 'case' }] }); await f;
    let h = await svc.work.fileHistory(); assert.strictEqual(h.length, 3); const t = h.find((x) => x.name === path.basename(tpl)); assert.deepStrictEqual([t.count, t.path, t.where, t.uses, t.run, t.project, t.gone], [2, tpl, '原文件', ['模板'], '再用模板', 'default', false]); assert.ok(h[0].at >= h[2].at);
    const r0 = h.find((x) => x.src === refs[0]); assert.ok(r0.count === 2 && r0.uses.includes('案例'));
    fs.appendFileSync(refs[0], 'x'); fs.rmSync(tpl); h = await svc.work.fileHistory(); const t2 = h.find((x) => x.name === path.basename(tpl)); assert.ok(t2.where === '会话副本' && t2.path.startsWith(dir) && fs.existsSync(t2.path)); assert.strictEqual(h.find((x) => x.name === path.basename(refs[0])).where, '会话副本');
    f = fin(); const d = await svc.workStart({ prompt: '用历史里的副本', template: t2.path }); e = await f; assert.strictEqual(e.ev.status, 'review'); assert.strictEqual(e.run.template_name, path.basename(tpl)); assert.strictEqual((await svc.work.fileHistory()).find((x) => x.name === path.basename(tpl)).count, 3);
    svc.work.deleteRuns([c.runId, d.runId]); fs.rmSync(path.join(dir, 'work'), { recursive: true }); h = await svc.work.fileHistory(); const g = h.find((x) => x.name === path.basename(tpl)); assert.ok(g.gone && g.path === '' && g.where === '已找不到');
    assert.ok(fs.existsSync(svc.work.blankTemplate()), '空白版式丢失后会重新取出');
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});
