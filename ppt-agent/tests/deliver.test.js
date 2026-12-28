'use strict';
// 交付：导出 PPT / Markdown、PPT 处理（底色 / 字体 / 翻译）、讲解词
const { test, assert, fs, os, path, execFileSync, tmp, P } = require('./helpers');

test('导出：跨文件选页合并为新 PPTX（保留母版、视频、备注）', async () => {
  const { exportPptx } = require('../electron/core/deliver/exporter');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const out = path.join(tmp, 'merged.pptx');
  const r = await exportPptx([
    { path: P('机场运营', '航班过站保障Turnaround_白底.pptx'), idx: 6 },
    { path: P('机场运营', '航班过站保障Turnaround_黑底.pptx'), idx: 2 },
    { path: P('培训视频', '地勤安全培训_含视频(大文件).pptx'), idx: 2 },
    { path: P('机场运营', '航班过站保障Turnaround_白底.pptx'), idx: 6 },
  ], out, {});
  assert.strictEqual(r.slides, 4);
  assert.strictEqual(r.masters, 3);
  const back = await parsePptx(out, { mediaDir: tmp });
  assert.deepStrictEqual(back.slides.map((s) => s.theme), ['light', 'dark', 'light', 'light']);
  assert.ok(back.slides.every((s) => s.notes));
  assert.ok(back.slides[2].media[0].size > 10 * 1024 * 1024);
  try { execFileSync('unzip', ['-tq', out], { stdio: 'pipe' }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
});

test('黑白底互转：黑→白、白→黑', async () => {
  const { exportPptx } = require('../electron/core/deliver/exporter');
  const { convertTheme } = require('../electron/core/deliver/converter');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const f = P('技术方案', '黑白互转测试_黑底.pptx');
  const merged = path.join(tmp, 'cv-m.pptx'), out = path.join(tmp, 'cv.pptx');
  await exportPptx([{ path: f, idx: 1, ns: 'toLight' }, { path: P('机场运营', '航班过站保障Turnaround_白底.pptx'), idx: 5, ns: 'toDark' }], merged, {});
  const r = await convertTheme(merged, out, ['toLight', 'toDark'], {});
  assert.ok(r.stats.logos >= 1 && r.stats.tables >= 2 && r.stats.shapes >= 2);
  const back = await parsePptx(out, { mediaDir: tmp });
  assert.deepStrictEqual(back.slides.map((s) => s.theme), ['light', 'dark']);
  const runs = back.slides[0].layout.items.flatMap((i) => (i.paras || []).flatMap((p) => p.runs || []));
  assert.ok(runs.some((x) => x.color === 'C00000'), '彩色文字应变为深红');
  assert.ok(runs.filter((x) => x.text.trim()).every((x) => ['000000', 'C00000'].includes(x.color)));
  // 图表：文字与网格线一起转换
  const { openZip } = require('../electron/core/base/zip');
  const outC = path.join(tmp, 'chart_light.pptx');
  const rc = await convertTheme(P('技术方案/图表黑底测试.pptx'), outC, ['toLight']);
  assert.strictEqual(rc.stats.charts, 1);
  const z = await openZip(outC);
  const cx = await z.text(z.names().find((n) => /charts\/chart\d+\.xml$/.test(n)));
  z.close();
  assert.ok(!/<a:srgbClr val="FFFFFF"\/>/.test(cx.split('<c:plotArea>')[0].replace(/<c:spPr>[\s\S]*?<\/c:spPr>/g, '')), '图表文字不应再是白色');
  assert.match(cx, /<c:majorGridlines><c:spPr><a:ln[^>]*><a:solidFill><a:srgbClr val="BFBFBF"/);
  // 自定义规则：指定原颜色的文字改为指定颜色，其余文字保持原色；规则脚本会被校验
  const { normalizeRules } = require('../electron/core/deliver/converter');
  const nr = normalizeRules({ toLight: { custom: [{ el: 'text', from: '*', to: 'keep' }, { el: 'bogus', from: '*', to: '000000' }, { el: 'shapeFill', from: '#ff0000', tol: 999, to: null }] } });
  assert.strictEqual(nr.toLight.custom.length, 2);
  assert.strictEqual(nr.toLight.custom[1].from, 'FF0000');
  assert.strictEqual(nr.toLight.custom[1].tol, 255);
  assert.strictEqual(nr.toLight.custom[1].to, null);
  const outK = path.join(tmp, 'cv-custom.pptx');
  const rk = await convertTheme(merged, outK, ['toLight', null], { rules: { toLight: { custom: [{ el: 'text', from: '*', to: '1F3864' }] } } });
  assert.ok(rk.stats.custom > 0);
  const backK = await parsePptx(outK, { mediaDir: tmp });
  const runsK = backK.slides[0].layout.items.flatMap((i) => (i.paras || []).flatMap((p) => p.runs || [])).filter((x) => x.text.trim());
  assert.ok(runsK.length && runsK.every((x) => x.color === '1F3864'), '自定义规则：所有文字改为 1F3864');
  // 默认规则：白底 → 黑底时原深红色字（C00000）显示为金色 FFC000
  assert.deepStrictEqual(normalizeRules(null).toDark.custom.map((c) => [c.from, c.to]), [['C00000', 'FFC000']]);
  assert.strictEqual(normalizeRules({ toDark: { text: 'FFFFFF' } }).toDark.custom.length, 1, '旧规则脚本沿用默认自定义规则');
  const backDark = path.join(tmp, 'cv-back-dark.pptx');
  await convertTheme(out, backDark, ['toDark', null], {});
  const runsD = (await parsePptx(backDark, { mediaDir: tmp })).slides[0].layout.items.flatMap((i) => (i.paras || []).flatMap((p) => p.runs || [])).filter((x) => x.text.trim());
  assert.ok(runsD.some((x) => x.color === 'FFC000'), '原深红色字应转为金色');
  assert.ok(!runsD.some((x) => x.color === 'C00000'));
});

test('讲解词译文：保存到知识库、写回 PPT 备注（同语言再次写入时替换）', async () => {
  const { AgentService } = require('../electron/core/service');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const lib = path.join(tmp, 'lib5');
  fs.mkdirSync(lib, { recursive: true });
  const file = path.join(lib, '过站.pptx');
  fs.copyFileSync(P('机场运营/航班过站保障Turnaround_白底.pptx'), file);
  const svc = new AgentService(path.join(tmp, 'data5'));
  svc.setConfig({ thumbnails: 'off' });
  const id = svc.addTask(lib);
  await new Promise((res) => { svc.on('task', (t) => { if (t.id === id && t.status === 'done' && t.finished_at) res(); }); svc.startTask(id); });
  const f = (await svc.library())[0];
  const s = svc.store.slidesOf(f.id).find((x) => x.notes);
  // 单机版不联网：调用大模型的功能给出明确提示
  await assert.rejects(svc.translateNotes(s.id, { lang: 'en' }), /翻译讲解词需要大模型/);
  // 中文讲解词切到中文直接返回原文
  assert.strictEqual((await svc.translateNotes(s.id, { lang: 'zh' })).same, true);
  svc.store.kbPut({ path: f.path, idx: s.idx, variant: 'final', lang: 'en', text: 'Line one.\nLine two & more.', source: 'test' });
  const r = await svc.writeBackNotes(s.id, { lang: 'en' });
  assert.strictEqual(r.writtenBack, true);
  assert.ok(fs.existsSync(r.backup));
  let back = await parsePptx(file, {});
  let notes = back.slides[s.idx - 1].notes;
  assert.match(notes, /【English】/);
  assert.match(notes, /Line two & more\./);
  assert.ok(notes.includes(s.notes.split('\n')[0]), '原讲解词保留');
  // 再次写入同一语言：替换而不是重复追加
  svc.store.kbPut({ path: f.path, idx: s.idx, variant: 'final', lang: 'en', text: 'Updated.', source: 'test' });
  await svc.writeBackNotes(s.id, { lang: 'en' });
  back = await parsePptx(file, {});
  notes = back.slides[s.idx - 1].notes;
  assert.strictEqual((notes.match(/【English】/g) || []).length, 1);
  assert.match(notes, /Updated\./);
  assert.ok(!/Line one/.test(notes));
  assert.strictEqual(!!svc.store.kbList(f.path, s.idx)[0].written_back, true);
  // 写回后同步了文件记录，重新扫描时不会当作已修改而重新解析
  const p2 = new Promise((res) => { svc.on('task', (t) => { if (t.id === id && t.status === 'done' && t.finished_at) res(t); }); });
  svc.startTask(id);
  const t2 = await p2;
  assert.strictEqual(t2.parsed, 0);
  svc.close();
});

test('讲解词批量写回：同一文件多页一次写入（整段替换 + 追加译文段落），先备份', async () => {
  const { writeNotesBatch } = require('../electron/core/deliver/noteswriter');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const src = path.join(__dirname, '..', 'test-ppts', '财务报告', '2026Q3经营分析.pptx');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-nw-'));
  const file = path.join(dir, 'a.pptx');
  fs.copyFileSync(src, file);
  const r = await writeNotesBatch(file, [
    { idx: 1, text: '第一行修正\n第二行修正', replace: true },
    { idx: 2, heading: 'English', text: 'Revenue by business line', lang: 'en-US' },
  ], { backupDir: path.join(dir, 'bk') });
  assert.ok(fs.existsSync(r.backup));
  assert.strictEqual(fs.readdirSync(path.join(dir, 'bk')).length, 1);
  const p = await parsePptx(file, { mediaDir: path.join(dir, 'm'), mediaKey: 't' });
  assert.strictEqual(p.slides[0].notes.replace(/\r/g, ''), '第一行修正\n第二行修正');
  assert.ok(p.slides[1].notes.includes('【English】') && p.slides[1].notes.includes('Revenue by business line'));
});

test('字体统一：标题 / 正文字体与字号统一，另存新文件且原文件不变', async () => {
  const { analyzeFonts, unifyFonts } = require('../electron/core/deliver/fontunify');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const f = P('机场运营', '航班过站保障Turnaround_白底.pptx');
  const before = fs.readFileSync(f);
  const a = await analyzeFonts(f);
  assert.ok(a.slides > 1 && a.body.runs > 0);
  const out = path.join(tmp, 'fu.pptx');
  const r = await unifyFonts(f, out, { title: { latin: 'Arial', ea: '黑体', size: 30 }, body: { latin: 'Arial', ea: '微软雅黑', size: 16 } });
  assert.ok(r.stats.runs > 0 && r.stats.titleShapes > 0);
  assert.ok(before.equals(fs.readFileSync(f)), '原文件不变');
  const b = await analyzeFonts(out);
  assert.deepStrictEqual(Object.keys(b.title.fonts), ['黑体']);
  assert.deepStrictEqual(Object.keys(b.title.sizes), ['30 磅']);
  assert.deepStrictEqual(Object.keys(b.body.fonts), ['微软雅黑']);
  assert.deepStrictEqual(Object.keys(b.body.sizes), ['16 磅']);
  assert.strictEqual(b.theme.minor.latin, 'Arial');
  const back = await parsePptx(out, { mediaDir: tmp });
  assert.strictEqual(back.slides.length, a.slides, '生成的文件可正常解析');
  // 只改字号：字体保持
  const out2 = path.join(tmp, 'fu2.pptx');
  await unifyFonts(f, out2, { body: { size: 20 }, masters: false });
  const c = await analyzeFonts(out2);
  assert.deepStrictEqual(Object.keys(c.body.sizes), ['20 磅']);
  assert.deepStrictEqual(c.title.sizes, a.title.sizes);
});

test('导出 Markdown（v3.26）：所选文件 / 页面合并为一份、每个文件一份、每页一份；讲解词与来源可选；不改原文件', async () => {
  const { AgentService } = require('../electron/core/service');
  const mx = require('../electron/core/deliver/mdexport');
  assert.strictEqual(require('../electron/core/base/util').safeName('a/b:c*?.md'), 'a_b_c__.md');
  assert.strictEqual(mx.stripNotes('## 第 1 页：x\n正文\n\n### 🗣 备注（讲解词）\n讲解'), '## 第 1 页：x\n正文\n');
  const svc = new AgentService(path.join(tmp, 'data-mdx'));
  svc.setConfig({ thumbnails: 'off' });
  const lib = path.join(tmp, 'lib-mdx');
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  const id = svc.addTask(lib);
  const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
  svc.startTask(id);
  await done;
  try {
    const parsed = svc.store.listFiles({ status: 'parsed' }).filter((f) => (f.kind || 'ppt') === 'ppt').slice(0, 2);
    assert.strictEqual(parsed.length, 2);
    const before = parsed.map((f) => fs.readFileSync(f.path));
    const [a, b] = svc.mdExportFiles(parsed.map((f) => f.id));
    assert.ok(a.slides.length >= 2 && a.slides.every((s) => s.id && s.idx) && !('md' in a.slides[0]), '轻量：只带序号 / 标题');
    // 页面 id → 按文件分组
    const g = svc.mdExportResolve([b.slides[0].id, a.slides[1].id, a.slides[0].id]);
    assert.deepStrictEqual(g.map((x) => x.fileId), [b.id, a.id]);
    // 用户编辑过的 Markdown 优先
    svc.store.db.prepare('UPDATE slides SET md_user = ? WHERE id = ?').run('## 第 1 页：改过的标题\n改过的正文\n\n### 🗣 备注（讲解词）\n讲解内容XYZ\n', a.slides[0].id);
    const items = [{ fileId: a.id, slideIds: [a.slides[1].id, a.slides[0].id] }, { fileId: b.id, slideIds: null }];
    const out = path.join(tmp, 'mdx-out');
    // 合并为一份
    const r1 = await svc.mdExport(items, { mode: 'one', out: path.join(out, '合并'), title: '测试导出' });
    assert.ok(/合并\.md$/.test(r1.path) && r1.pages === 2 + b.slides.length && r1.fileCount === 2);
    const t1 = fs.readFileSync(r1.path, 'utf8');
    assert.ok(t1.startsWith('# 测试导出') && /## 目录/.test(t1) && t1.includes('改过的正文') && t1.includes('讲解内容XYZ') && t1.includes(`<!-- 来源：${a.path} 第 1 页 -->`));
    assert.ok(t1.indexOf('改过的正文') < t1.indexOf(`第 2 页 -->`), '同一文件内按页序');
    // 不带讲解词、不带来源
    const r2 = await svc.mdExport(items, { mode: 'one', out: path.join(out, '无讲解.md'), notes: false, source: false });
    const t2 = fs.readFileSync(r2.path, 'utf8');
    assert.ok(!t2.includes('讲解内容XYZ') && !/备注（讲解词）/.test(t2) && !t2.includes('来源：'));
    // 每个文件一份
    const r3 = await svc.mdExport(items, { mode: 'file', out, title: '按文件' });
    assert.strictEqual(r3.files, 2);
    const ls3 = fs.readdirSync(r3.path).sort();
    assert.ok(ls3.includes('目录.md') && ls3.filter((x) => /^0[12]_/.test(x)).length === 2, ls3.join());
    assert.ok(fs.readFileSync(path.join(r3.path, '目录.md'), 'utf8').includes('](01_'));
    // 每页一份
    const r4 = await svc.mdExport(items, { mode: 'page', out, title: '按页' });
    assert.strictEqual(r4.files, r4.pages);
    const ls4 = fs.readdirSync(r4.path).filter((x) => x !== '目录.md');
    assert.strictEqual(ls4.length, r4.pages);
    assert.ok(ls4.some((x) => /^01_.*_第1页_改过的标题\.md$/.test(x) || /^01_.*_第1页/.test(x)), ls4.join());
    const r5 = await svc.mdExport(items, { mode: 'page', out, title: '按页' });
    assert.notStrictEqual(r5.path, r4.path, '同名文件夹不覆盖');
    await assert.rejects(() => svc.mdExport([], { mode: 'one', out: path.join(out, 'x.md') }), /没有可导出的页面/);
    parsed.forEach((f, i) => assert.ok(fs.readFileSync(f.path).equals(before[i]), '原文件不变'));
  } finally { svc.close(); }
});

test('讲解词生成（v3.24）：初稿与关键词（skill 工具选择讲解技能）→ 检索 LLMWiki → 按技能整合；技能管理；整份文件批量生成与中止', async () => {
  const { AgentService } = require('../electron/core/service');
  const sk = require('../electron/core/ai/skillstore');
  // SKILL.md 解析与 DSH 约定：名字 kebab-case、description 必填、开关只认 true/false 等
  assert.ok(sk.toSkill(sk.parseSkillMd('---\nname: Bad Name\ndescription: x\n---\nbody')).error);
  assert.ok(sk.toSkill(sk.parseSkillMd('---\nname: ok-name\n---\nbody')).error, '缺少 description');
  assert.ok(sk.toSkill(sk.parseSkillMd('---\nname: ok-name\ndescription: d\ndisable-model-invocation: maybe\n---\nb')).error, '开关取值无效时跳过');
  const p0 = sk.toSkill(sk.parseSkillMd('---\nname: ok-name\ndescription: "a: b"\ndisable-model-invocation: yes\nmetadata:\n  title: 标题\n  minLen: 100\n---\n## 1. 一\n## 2. 二'));
  assert.ok(!p0.error && p0.modelInvocable === false && p0.userInvocable === true && p0.description === 'a: b' && p0.metadata.title === '标题');
  assert.deepStrictEqual(sk.toSkill(sk.parseSkillMd(sk.skillMd(p0))).metadata, p0.metadata, 'skillMd 往返');
  assert.ok(sk.renderCatalog([p0]).includes('<available_skills>') && sk.renderCatalog([p0]).includes('- `ok-name`: a: b'));
  assert.ok(/<skill_content name="ok-name">[\s\S]*<skill_instructions>/.test(sk.renderSkillContent(p0)));
  const D = path.join(tmp, 'notesgen-data');
  fs.rmSync(D, { recursive: true, force: true });
  const lib = path.join(tmp, 'notesgen-lib');
  fs.rmSync(lib, { recursive: true, force: true });
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  const svc = new AgentService(D);
  try {
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id); await done;
    process.env.PPTA_FAKE_LLM = '1';
    await svc.wiki.ingest({});
    // 技能：内置不可改 / 删除，可复制；自定义按分类保存在本地、校验、改名、设为默认
    const st0 = svc.notesGen.state();
    const cs = st0.skills.find((s) => s.name === 'case-narration');
    assert.ok(cs && cs.builtin && cs.category === '售前讲解' && cs.steps.join('>') === '客户痛点>我们的方案>效果与价值', '预置“方案 / 案例讲解”：痛点 → 方案 → 效果');
    assert.strictEqual(st0.defaultSkill, 'auto');
    const csText = svc.notesGen.skillGet('case-narration').text;
    // v3.33 内置讲解技能可以修改并恢复
    const cm = svc.notesGen.skillSave({ text: csText.replace('客户痛点', '客户的难处'), category: '售前讲解', orig: 'case-narration' });
    assert.ok(cm.builtin && cm.modified && cm.steps[0] === '客户的难处' && svc.notesGen.state().skills.filter((s) => s.name === 'case-narration').length === 1);
    assert.ok(!svc.notesGen.skillRestore('case-narration').modified && svc.notesGen.skillGet('case-narration').steps[0] === '客户痛点');
    assert.throws(() => svc.notesGen.skillSave({ text: csText.replace('name: case-narration', 'name: other-name'), category: 'x', orig: 'case-narration' }), /标识/);
    assert.throws(() => svc.notesGen.skillSave({ text: csText, category: 'x' }), /内置技能的名字/);
    assert.throws(() => svc.notesGen.skillDelete('case-narration'), /内置技能不能删除/);
    const cp = svc.notesGen.skillCopy('case-narration');
    assert.ok(!cp.builtin && cp.name === 'case-narration-copy' && cp.category === '我的技能' && cp.steps.length === 3);
    assert.ok(fs.existsSync(path.join(D, 'notes-skills', '我的技能', 'case-narration-copy', 'SKILL.md')), '保存为本地 SKILL.md');
    const tpl = svc.notesGen.skillTemplate('机场');
    assert.ok(tpl.text.includes('name: my-narration'));
    const myText = sk.skillMd({ name: 'airport-case', description: '机场客户的方案讲解', whenToUse: '机场', metadata: { title: '机场方案', minLen: 100, maxLen: 300, tone: '正式' }, body: '# 机场方案\n\n## 1. 机场的痛点\n运营\n\n## 2. 我们的产品组合\n\n## 3. 上线后的效果\n' });
    assert.throws(() => svc.notesGen.skillSave({ text: myText.replace('description: 机场客户的方案讲解\n', ''), category: '机场' }), /description/);
    svc.notesGen.setConfig({ defaultSkill: 'case-narration-copy' });
    const my = svc.notesGen.skillSave({ text: myText, category: '机场', orig: 'case-narration-copy' });
    assert.deepStrictEqual(my.steps, ['机场的痛点', '我们的产品组合', '上线后的效果']);
    assert.ok(!fs.existsSync(path.join(D, 'notes-skills', '我的技能')), '改名 / 换分类后删除旧文件夹（空分类一并删除）');
    assert.strictEqual(svc.notesGen.state().defaultSkill, 'airport-case', '默认技能随改名');
    assert.deepStrictEqual(svc.notesGen.state().categories, ['机场']);
    assert.strictEqual(svc.notesGen.setConfig({ defaultSkill: 'nope' }).defaultSkill, 'auto', '不存在的技能回到自动');
    // 导入：同名自动加后缀
    const impF = path.join(tmp, 'imp-SKILL.md'); fs.writeFileSync(impF, myText);
    const imp = await svc.notesGen.skillImport(impF, '导入');
    assert.ok(imp.name === 'airport-case-2' && imp.category === '导入');
    svc.notesGen.skillDelete(imp.name);
    // 无效的本地技能被跳过并列出
    fs.mkdirSync(path.join(D, 'notes-skills', '坏的', 'bad'), { recursive: true });
    fs.writeFileSync(path.join(D, 'notes-skills', '坏的', 'bad', 'SKILL.md'), '---\nname: Bad\n---\nx');
    assert.ok(svc.notesGen.state().bad.some((b) => b.category === '坏的'));
    fs.rmSync(path.join(D, 'notes-skills', '坏的'), { recursive: true });
  // 生成一页：三步过程、关键词、Wiki 资料、按套路的段落，写入“生成讲解词”，不改修正讲解词
    const f = (await svc.library()).find((x) => x.status === 'parsed' && x.kind === 'ppt' && x.slide_count >= 3);
    const sl = svc.store.slidesOf(f.id)[1];
    const notesBefore = svc.store.getSlide(sl.id, false).notes;
    const steps = [];
    svc.on('notesGen', (e) => { if (e.progressId === 'p1') steps.push(e.step.k); });
    const g = await svc.generateNotes(sl.id, { skill: my.name, extra: '面向机场 CIO', progressId: 'p1' });
    assert.deepStrictEqual(steps, ['draft', 'draft-done', 'wiki', 'wiki-done', 'compose', 'done'], '指定技能时直接放入 <skill_content>，不经 skill 工具');
    const rec = g.record;
    assert.ok(rec.keywords.length > 0 && rec.draft.length > 0, '初稿与关键词');
    assert.ok(rec.sources.length > 0 && rec.sources.every((x) => x.slug && x.title), '用关键词检索到 LLMWiki 资料');
    assert.ok(rec.sources[0].used, '记录大模型实际引用的资料');
    assert.deepStrictEqual(rec.sections.map((x) => x.step), ['机场的痛点', '我们的产品组合', '上线后的效果'], '按技能步骤分段');
    assert.ok(rec.skill === 'airport-case' && rec.skillTitle === '机场方案' && rec.pick === 'user');
    assert.strictEqual(rec.extra, '面向机场 CIO');
    const after = svc.store.getSlide(sl.id, false);
    assert.strictEqual(after.notes_ai, g.text);
    assert.strictEqual(after.notes, notesBefore, '不改修正讲解词');
    // 自动：大模型经 skill 工具加载技能（DSH 方式）、不用 Wiki
    const st2 = [];
    svc.on('notesGen', (e) => { if (e.progressId === 'p2') st2.push(e.step.k); });
    const g2 = await svc.generateNotes(sl.id, { skill: 'auto', useWiki: false, progressId: 'p2' });
    assert.ok(['case-narration', 'general-narration'].includes(g2.record.skill) && g2.record.pick === 'tool', '自动选择技能（skill 工具）');
    assert.ok(st2.includes('skill'), '报告大模型加载了哪个技能');
    assert.strictEqual(g2.record.sources.length, 0);
    assert.deepStrictEqual(svc.notesGen.history(sl.id).map((x) => x.id), [g2.record.id, rec.id], '生成记录（最新在前）');
    // 整份文件：逐页生成，可跳过已有、可中止
    const fin = new Promise((res) => { const h = (e) => { if (e.finished) { svc.off('notesGen', h); res(e); } }; svc.on('notesGen', h); });
    assert.throws(() => svc.notesGenFile(f.id, { skill: 'nope' }), /不存在/);
    const js = svc.notesGenFile(f.id, { skill: 'general-narration', skipExisting: true });
    assert.ok(js && js.total === f.slide_count - 1, '跳过已有生成讲解词的页面');
    assert.throws(() => svc.notesGenFile(f.id, {}), /正在为/);
    const e = await fin;
    assert.strictEqual(e.finished.done, f.slide_count - 1);
    assert.ok(svc.store.slidesOf(f.id).every((x) => x.notes_ai), '整份文件都有生成讲解词');
    const fin2 = new Promise((res) => { const h = (ev) => { if (ev.finished) { svc.off('notesGen', h); res(ev); } }; svc.on('notesGen', h); });
    svc.notesGenFile(f.id, {});
    svc.notesGen.cancel();
    const e2 = await fin2;
    assert.ok(e2.finished.cancelled && e2.finished.done < f.slide_count, '中止');
    // 删除自定义技能：默认技能回到自动
    svc.notesGen.setConfig({ defaultSkill: my.name });
    assert.strictEqual(svc.notesGen.skillDelete(my.name).defaultSkill, 'auto');
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('PPT 翻译（v3.38）：文本框 / 表格 / 图表 / SmartArt / 讲解词写回原位并保留格式，排版检查精简与缩小字号，译文复用', async () => {
  const { AgentService } = require('../electron/core/service');
  const { openZip } = require('../electron/core/base/zip');
  const { ZipWriter } = require('../electron/core/base/zipwriter');
  const { encode, skip, langOf, parseTerms } = require('../electron/core/deliver/ppttrans');
  const { repairLayout } = require('../electron/core/deliver/pptlayout');
  const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  // 混合格式：标记往返，加粗 / 颜色 / 页码域各归各位
  const para = (x) => new DOMParser().parseFromString(`<a:p xmlns:a="${A}">${x}</a:p>`, 'text/xml').documentElement;
  const p = para('<a:r><a:rPr lang="zh-CN" b="1"/><a:t>统一</a:t></a:r><a:r><a:rPr b="1" lang="en-US"/><a:t>调度：</a:t></a:r><a:r><a:rPr lang="zh-CN"/><a:t>全场资源</a:t></a:r><a:fld id="{1}" type="slidenum"><a:t>3</a:t></a:fld><a:endParaRPr/>');
  const e = encode(p);
  assert.strictEqual(e.text, '<r1>统一调度：</r1><r2>全场资源</r2><f1/>');
  e.write('<r2>All resources: </r2><r1>unified</r1>', langOf('en'));
  const xml = new XMLSerializer().serializeToString(p);
  assert.match(xml, /<a:rPr lang="en-US"\/><a:t>All resources: <\/a:t>.*<a:rPr lang="en-US" b="1"\/><a:t>unified<\/a:t>.*<a:fld[^>]*>.*<a:endParaRPr\/>/);
  const pj = para('<a:r><a:t>平台</a:t></a:r>'); encode(pj).write('プラットフォーム', langOf('ja')); assert.match(new XMLSerializer().serializeToString(pj), /typeface="Yu Gothic"/);
  assert.ok(skip('2024', langOf('en'), 'zh') && skip('A-CDM', langOf('en'), 'zh') && skip('Service Level', langOf('en'), 'zh') && !skip('Service Level', langOf('ja'), 'zh') && !skip('航班', langOf('en'), 'zh'));
  assert.deepStrictEqual(parseTerms('近机位 = contact stand\n坏行\n过站→turnaround'), [['近机位', 'contact stand'], ['过站', 'turnaround']]);
  assert.strictEqual(langOf('荷兰/文').name, '荷兰文'); assert.throws(() => langOf(' '), /目标语言/);

  // 样例：给第 1 页加一张 SmartArt（数据 + 图形）与讲解词
  const dir = path.join(tmp, 'trans'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, '方案.pptx');
  const z0 = await openZip(path.join(__dirname, 'fixtures', 'tpl-insight.pptx'));
  const rels = await z0.text('ppt/slides/_rels/slide1.xml.rels'), types = await z0.text('[Content_Types].xml');
  const D = 'http://schemas.microsoft.com/office/drawing/2008/diagram', DM = 'http://schemas.openxmlformats.org/drawingml/2006/diagram';
  const body = '<a:bodyPr lIns="0" rIns="0" tIns="0" bIns="0"/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1400"/><a:t>统一汇聚机场空管航司三方运行数据并形成时间线</a:t></a:r></a:p>';
  const add = {
    'ppt/diagrams/drawing1.xml': `<dsp:drawing xmlns:dsp="${D}" xmlns:a="${A}"><dsp:spTree><dsp:sp modelId="{A}"><dsp:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="762000"/></a:xfrm></dsp:spPr><dsp:txBody>${body}</dsp:txBody></dsp:sp></dsp:spTree></dsp:drawing>`,
    'ppt/diagrams/data1.xml': `<dgm:dataModel xmlns:dgm="${DM}" xmlns:a="${A}"><dgm:ptLst><dgm:pt modelId="{A}"><dgm:t>${body}</dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`,
  };
  const zw = new ZipWriter(f);
  for (const n of z0.names().filter((x) => !x.endsWith('/'))) {
    let b = await z0.buffer(n);
    if (n === '[Content_Types].xml') b = Buffer.from(types.replace('</Types>', '<Override PartName="/ppt/diagrams/drawing1.xml" ContentType="application/vnd.ms-office.drawingml.diagramDrawing+xml"/><Override PartName="/ppt/diagrams/data1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml"/></Types>'));
    if (n === 'ppt/slides/_rels/slide1.xml.rels') b = Buffer.from(rels.replace('</Relationships>', '<Relationship Id="rId91" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing1.xml"/><Relationship Id="rId92" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/></Relationships>'));
    zw.addBuffer(n, b);
  }
  for (const [n, x] of Object.entries(add)) zw.addBuffer(n, Buffer.from(x));
  zw.finish(); z0.close();
  const before = fs.readFileSync(f);

  const svc = new AgentService(path.join(tmp, 'data-trans')); svc.setConfig({ thumbnails: 'off' });
  const fake = process.env.PPTA_FAKE_LLM;
  try {
    delete process.env.PPTA_FAKE_LLM;
    await assert.rejects(svc.proc.run({ items: [{ path: f }], translate: { to: 'en' }, out: { dir } }), /大模型|API|配置|启用/);
    assert.ok(!fs.existsSync(path.join(dir, '方案_英文.pptx')), '大模型不可用时不留半成品');
    process.env.PPTA_FAKE_LLM = '1';
    let calls = []; const req = svc.ai.require.bind(svc.ai); svc.ai.require = (t, i, o) => { calls.push([t, i]); return req(t, i, o); };
    const r = (await svc.proc.run({ items: [{ path: f }], translate: { to: 'en', terms: '机场 = AIRPORT' }, out: { dir } })).rows[0];
    assert.strictEqual(path.basename(r.path), '方案_英文.pptx');
    assert.deepStrictEqual([r.ops, r.translate.name, r.translate.left], [['translate'], '英文', 0]);
    assert.ok(calls.some(([t]) => t === 'pptShorten'), '放不下的请大模型精简');
    const read = async (file, n) => { const z = await openZip(file); try { return await z.text(n); } finally { z.close(); } };
    const han = /[\u3400-\u9fff]/;
    const txt = (x) => [...x.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('|');
    const z = await openZip(r.path);
    try {
      for (const n of z.names().filter((x) => /^ppt\/(slides\/slide|diagrams\/(drawing|data))\d+\.xml$/.test(x))) assert.ok(!han.test(txt(await z.text(n))), `${n} 全部译完`);
      const ch = await z.text(z.names().find((x) => /^ppt\/charts\/chart\d+\.xml$/.test(x))); assert.ok(!han.test(txt(ch) + [...ch.matchAll(/<c:v>([^<]*)</g)].map((m) => m[1]).join('')), '图表标题与系列名也译');
      const dr = await z.text('ppt/diagrams/drawing1.xml'), da = await z.text('ppt/diagrams/data1.xml');
      assert.strictEqual(txt(dr), txt(da), 'SmartArt 的图形与数据一致'); assert.match(txt(dr), /AIRPORT|\w+/);
    } finally { z.close(); }
    const iss = r.layout.issues;
    assert.ok(iss.some((x) => x.fix.includes('精简表达')) && iss.some((x) => x.fix.some((y) => /^字号/.test(y))) && iss.some((x) => x.kind === 'SmartArt'), JSON.stringify(iss));
    assert.strictEqual(r.layout.left, 0);
    const again = await repairLayout(r.path, f, path.join(dir, 'again.pptx')); assert.strictEqual(again.issues.length, 0, '修正后的文件复查没有问题');
    const pairs = svc.proc.pairs(r.historyId); assert.ok(pairs.some((x) => x.kind === '表格') && pairs.some((x) => x.kind === '图表') && pairs.some((x) => x.kind === 'SmartArt') && pairs.some((x) => x.state === 'short' && x.long.length > x.dst.length));
    const h1 = svc.convertHistory()[0]; assert.deepStrictEqual([h1.lang, h1.overflow, h1.ops], ['英文', 0, ['translate']]);
    // 只译第 2 页 + 转黑底：其他页不动；以前译过的句子不再请求
    calls = [];
    const r2 = (await svc.proc.run({ items: [{ path: f, pages: [2] }], translate: { to: 'en', terms: '机场 = AIRPORT' }, convert: { direction: 'toDark' }, out: { dir } })).rows[0];
    assert.strictEqual(path.basename(r2.path), '方案_英文_黑底.pptx'); assert.ok(!calls.some(([t]) => t === 'pptTranslate'), '沿用以前的译文');
    const s = (n) => read(r2.path, `ppt/slides/slide${n}.xml`); assert.ok(!han.test(txt(await s(2))) && han.test(txt(await s(3))) && r2.themes[1] === 'dark' && r2.themes[2] === 'light');
    // 讲解词：勾选时才译
    const nf = path.join(dir, '讲解.pptx'); fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), nf);
    const notesOf = async (file) => { const q = await openZip(file); try { let t = ''; for (const n of q.names().filter((x) => /notesSlides\/notesSlide\d+\.xml$/.test(x))) t += txt(await q.text(n)); return t; } finally { q.close(); } };
    assert.ok(han.test(await notesOf(nf)));
    const n1 = (await svc.proc.run({ items: [{ path: nf }], translate: { to: 'en' }, out: { dir } })).rows[0]; assert.strictEqual(await notesOf(n1.path), await notesOf(nf));
    const n2 = (await svc.proc.run({ items: [{ path: nf }], translate: { to: 'en', notes: true }, out: { dir } })).rows[0]; assert.ok(!han.test(await notesOf(n2.path))); assert.ok(svc.proc.pairs(n2.historyId).some((x) => x.kind === '讲解词'));
    // 缺译：大模型漏掉的条目保留原文并列出
    svc.ai.require = async (t, i, o) => { const x = JSON.parse(await req(t, i, o).then((q) => (typeof q === 'string' ? q : q.text))); if (t === 'pptTranslate') delete x.t['1']; return JSON.stringify(x); };
    const r3 = (await svc.proc.run({ items: [{ path: f, pages: [2] }], translate: { to: 'de', fix: false }, out: { dir } })).rows[0];
    assert.ok(r3.translate.left >= 1 && r3.layout === null && svc.proc.pairs(r3.historyId).some((x) => x.state === 'left'));
    assert.ok(fs.readFileSync(f).equals(before), '原文件不变');
    svc.convertHistoryDelete([r.historyId]); assert.strictEqual(svc.proc.pairs(r.historyId).length, 0);
  } finally { if (fake === undefined) delete process.env.PPTA_FAKE_LLM; else process.env.PPTA_FAKE_LLM = fake; svc.close && svc.close(); }
});

test('PPT 处理（v3.35）：按页黑白底互转 + 四类字体，保留未选页面 / 合并导出 / 历史，原文件不变', async () => {
  const { AgentService } = require('../electron/core/service');
  const { analyzeFonts, pageTexts, unifyFonts } = require('../electron/core/deliver/fontunify');
  const { parsePptx } = require('../electron/core/collect/pptx');
  const svc = new AgentService(path.join(tmp, 'data-proc'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    const dir = path.join(tmp, 'proc'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'a.pptx'); fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), f);
    const g = path.join(dir, '洞察.pptx'); fs.copyFileSync(path.join(__dirname, 'fixtures', 'tpl-insight.pptx'), g);
    const before = fs.readFileSync(f), beforeG = fs.readFileSync(g);
    const info = await svc.proc.file(f);
    assert.strictEqual(info.slides.length, 7);
    assert.ok(info.slides.every((s) => s.theme === 'light'));
    // 归类：图示里的短文字 / 小标题 / 内容 / 图表
    const roles = Object.fromEntries((await pageTexts(g, 3)).map((x) => [x.text.slice(0, 4), x.role]));
    assert.strictEqual(roles['战略定位'], 'sub'); assert.strictEqual(roles['小结：用'], 'diagram'); assert.strictEqual(roles['一、总体'], 'title');
    assert.ok((await pageTexts(g, 4)).some((x) => x.key === '图表' && x.role === 'diagram'));
    // 选中 2、3 页：转黑底 + 字体；其他页保持不变
    const font = { title: { latin: 'Arial', ea: '黑体', size: 30 }, sub: { ea: '楷体', size: 20 }, body: { latin: 'Arial', ea: '宋体', size: 16 }, diagram: { ea: '仿宋' } };
    const r = await svc.proc.run({ items: [{ path: f, pages: [2, 3] }], convert: { direction: 'auto' }, font, out: { mode: 'each', keep: true } });
    const out = r.rows[0];
    assert.strictEqual(path.basename(out.path), 'a_黑底_字体统一.pptx');
    assert.deepStrictEqual([out.slides, out.processed, out.converted, out.verify.ok, out.verify.total], [7, 2, 2, 2, 2]);
    const back = await parsePptx(out.path, { mediaDir: tmp });
    assert.deepStrictEqual(back.slides.map((s) => s.theme), ['light', 'dark', 'dark', 'light', 'light', 'light', 'light']);
    const a2 = await analyzeFonts(out.path, { pages: [3] });
    assert.deepStrictEqual(Object.keys(a2.title.fonts), ['黑体']);
    assert.deepStrictEqual(Object.keys(a2.body.fonts), ['宋体']);
    assert.deepStrictEqual([Object.keys(a2.diagram.fonts), Object.keys(a2.diagram.sizes)], [['仿宋'], ['18 磅']]);
    const rest = await analyzeFonts(out.path, { pages: [1, 4, 5, 6, 7] });
    assert.ok(!Object.keys({ ...rest.title.fonts, ...rest.body.fonts, ...rest.sub.fonts }).some((k) => /体$/.test(k) && !/主题/.test(k)), '没选的页面字体不变');
    assert.ok((await analyzeFonts(out.path, { pages: [2] })).sub.fonts['楷体'] > 0);
    // 手工改归类
    const k = (await pageTexts(f, 3)).find((x) => x.role === 'diagram').key;
    const o3 = path.join(dir, 'x.pptx');
    await unifyFonts(f, o3, { ...font, pages: [3], roles: { 3: { [k]: 'title' } } });
    assert.strictEqual((await analyzeFonts(o3, { pages: [3], roles: { 3: { [k]: 'title' } } })).title.fonts['黑体'] > 0, true);
    // 合并所选页面：两份文件，按给定顺序；图表文字也统一
    const mg = path.join(dir, 'merge.pptx');
    const m = await svc.proc.run({ items: [{ path: f, pages: [1] }, { path: g, pages: [4], dirs: { 4: 'keep' } }], seq: [{ path: g, no: 4 }, { path: f, no: 1 }], convert: { direction: 'toDark' }, font, out: { mode: 'merge', file: mg, library: true } });
    assert.deepStrictEqual([m.rows[0].slides, m.rows[0].converted, m.rows[0].sources[0].file, m.rows[0].library], [2, 1, '洞察.pptx', 'wait'], '加入资料库在后台进行，不等它');
    for (let i = 0; i < 500 && svc.convertHistoryResult(m.rows[0].historyId).library === 'wait'; i++) await new Promise((r) => setTimeout(r, 20));
    const got = svc.convertHistoryResult(m.rows[0].historyId);
    assert.deepStrictEqual([got.library, got.slideIds.length, !!got.fileId], ['done', 2, true]);
    assert.ok((await analyzeFonts(mg)).diagram.runs >= 0);
    const { openZip } = require('../electron/core/base/zip');
    const z = await openZip(mg); const cn = z.names().find((n) => /charts\/chart\d+\.xml$/.test(n)); const cx = await z.text(cn); z.close();
    assert.ok(/<a:ea typeface="仿宋"/.test(cx), '图表文字使用图示字体');
    // 只处理字体、全部页面：在原结构上改，母版 / 主题一起改
    const w = await svc.proc.run({ items: [{ path: f, pages: null }], font, out: { mode: 'each' } });
    assert.strictEqual((await analyzeFonts(w.rows[0].path)).theme.minor.latin, 'Arial');
    const hist = svc.convertHistory();
    assert.strictEqual(hist.length, 3);
    assert.deepStrictEqual(hist[0].ops, ['font']); assert.deepStrictEqual(hist[2].ops, ['convert', 'font']);
    assert.strictEqual(svc.convertHistoryResult(hist[2].id).sources.length, 7);
    await assert.rejects(() => svc.proc.run({ items: [{ path: f }], font: {}, out: {} }), /至少填写/);
    assert.ok(before.equals(fs.readFileSync(f)) && beforeG.equals(fs.readFileSync(g)), '原文件不变');
    assert.ok(!fs.existsSync(path.join(svc.cacheDir, 'pptproc')) || !fs.readdirSync(path.join(svc.cacheDir, 'pptproc')).length, '临时文件已清理');
  } finally { svc.close(); }
});

const until = async (f, what) => { for (let i = 0; i < 600; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('等待超时：' + what); };
const service = (name) => { const { AgentService } = require('../electron/core/service'); const D = path.join(tmp, name); fs.rmSync(D, { recursive: true, force: true }); return new AgentService(D); };

test('加入资料库（v4.4）：卡住或失败不影响处理结果和其他任务，可重试、可中止', async () => {
  const svc = service('lib-data'); const dir = path.join(tmp, 'lib-src'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'a.pptx'), g = path.join(dir, 'b.pptx'); for (const x of [f, g]) fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), x);
  const real = svc.importOutput.bind(svc);
  try {
    let asked = 0; svc.importOutput = (file, name, o) => new Promise((ok, no) => { asked++; const t = setInterval(() => { if (o.isCancelled()) { clearInterval(t); no(new Error('已中止')); } }, 10); }); // 一直不返回
    const go = (p) => svc.proc.run({ items: [{ path: p, pages: [1, 2] }], convert: { direction: 'toDark' }, out: { mode: 'each', keep: false, library: true } });
    const [a, b] = await Promise.all([go(f), go(g)]); // 两个处理同时进行，入库卡住也都能完成
    const ids = [a, b].map((r) => r.rows[0].historyId); const st = (i) => svc.convertHistoryResult(ids[i]).library;
    assert.ok(fs.existsSync(a.rows[0].path) && fs.existsSync(b.rows[0].path)); await until(() => asked === 1, '开始入库');
    assert.deepStrictEqual([st(0), st(1)], ['wait', 'wait']);
    const jobs = () => svc.jobs.list().rows.filter((x) => x.kind === 'pptImport');
    svc.importOutput = async () => { throw new Error('磁盘已满'); };
    await svc.jobs.act(jobs().find((x) => x.status === 'running').id, 'stop'); // 卡住的可以中止，排在后面的接着执行
    await until(() => st(0) !== 'wait' && st(1) !== 'wait', '中止后继续');
    assert.deepStrictEqual([st(0), st(1)].sort(), ['failed', 'stopped']);
    assert.strictEqual(svc.convertHistoryResult(ids[st(0) === 'failed' ? 0 : 1]).libraryError, '磁盘已满');
    svc.importOutput = real; svc.proc.importNow(ids[0]); svc.proc.importNow(ids[1]);
    await until(() => st(0) === 'done' && st(1) === 'done', '重试');
    assert.ok(svc.convertHistoryResult(ids[0]).fileId);
  } finally { svc.close(); }
});

const live = (s) => ['queued', 'running', 'pausing', 'paused', 'stopping'].includes(s);
const settle = (svc, id) => until(() => !live(svc.ptasks.row(id).status), `任务 ${id}`);

test('AI 校验字体和排版（v4.4 / v4.5 任务）：逐页修改、只改版式不改文字、逐页选用、一页失败不影响其他页、重做、生成', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  const svc = service('fix-data'); const dir = path.join(tmp, 'fix-src'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, '汇报.pptx'), g = path.join(dir, '过站.pptx');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'messy-layout.pptx'), f); fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), g);
  const before = fs.readFileSync(f); const text = (l) => l.items.flatMap((i) => [...(i.paras || []), ...(i.rows || []).flat().flatMap((c) => c.paras || [])].flatMap((p) => (p.runs || []).map((r) => r.text))).sort().join('|');
  const font = { ea: '微软雅黑', latin: 'Arial' }; const asked = [];
  const ok = (e) => ({ ok: true, text: '```json\n' + JSON.stringify({ summary: '对齐 e2 与 e3', issues: [{ id: 'e3', kind: '对齐', what: '与 e2 上边对齐' }], edits: e }) + '\n```' });
  let failOn = 3;
  svc.ai.engine = () => ({ ok: true });
  svc.ai.require = async (task, i) => {
    asked.push(i); assert.strictEqual(task, 'pptFix');
    if (i.total === 1) return ok([{ id: 'e2', box: [40, 110, 280, 50], size: 20, font }, { id: 'e3', box: [340, 110, 280, 50], size: 20, font }, { id: 'e4', box: [640, 110, 280, 50], size: 20, font },
      { id: 'e5', box: [40, 172, 280, 150], size: 16, font, text: '改掉文字' }, { id: 'e8', box: [40, 345, 880, 32] }, { id: 'e99', box: [0, 0, 1, 1] }]);
    if (i.no === failOn) throw new Error('接口超时'); if (i.no === 2) return { ok: true, text: '抱歉，我不能' }; if (i.no === 4) return ok([]);
    return ok([{ id: i.page.items.find((x) => x.paras).id, font }]);
  };
  try {
    const [a, b] = svc.ptasks.submit({ items: [{ path: f }, { path: g, pages: [1, 2, 3, 4] }], fix: { note: '标题 28 磅' } }); await settle(svc, a.id); await settle(svc, b.id);
    const run = (t) => svc.fix.get(svc.ptasks.row(t.id).fix); const st = (t) => svc.ptasks.row(t.id).status;
    assert.deepStrictEqual([st(a), st(b)], ['choose', 'choose'], '只做校验时等用户选用');
    assert.deepStrictEqual([...run(a).pages, ...run(b).pages].map((p) => [p.no, p.status, p.choice]), [[1, 'done', 'new'], [1, 'done', 'new'], [2, 'failed', 'old'], [3, 'failed', 'old'], [4, 'same', 'old']]);
    const at = (n) => run(b).pages[n]; assert.ok(/JSON/.test(at(1).error) && at(2).error === '接口超时'); assert.ok(asked.every((i) => /28 磅/.test(i.note) && i.deck['标题']));
    const p0 = run(a).pages[0]; assert.ok(!/\be\d/.test(p0.summary + p0.issues[0].what), '不显示内部编号');
    const o = await svc.fix.page(p0.id, 'old'), n = await svc.fix.page(p0.id, 'new');
    assert.strictEqual(text(n.layout), text(o.layout), '文字内容不变');
    const box = (l, t) => { const i = l.items.find((x) => JSON.stringify(x).includes(t)); return [i.x * l.w, i.y * l.h, i.w * l.w, i.h * l.h].map((v) => Math.round(v / 12700)); };
    assert.deepStrictEqual([box(o.layout, '过站保障'), box(n.layout, '过站保障')], [[345, 117, 262, 46], [340, 110, 280, 50]]);
    // 重做失败的页：其他页的选择保留
    const rb = run(b).id; svc.fix.choose([at(0).id], 'old'); failOn = 0; assert.strictEqual(svc.fix.redo(rb, [at(2).id], '字再大一点'), 1);
    assert.throws(() => svc.ptasks.choose(b.id), /正在校验/); await until(() => !svc.fix.busy(rb), '重做');
    assert.deepStrictEqual([at(2).status, at(2).choice, at(0).choice, asked[asked.length - 1].note], ['done', 'new', 'old', '标题 28 磅；字再大一点']);
    svc.fix.choose([at(1).id], 'new'); assert.strictEqual(at(1).choice, 'old', '没有新版的页不能选新版');
    // 选好后生成：选用新版的页与预览一致，其余原样；原文件不变
    svc.ptasks.choose(a.id); svc.ptasks.choose(b.id); await settle(svc, a.id); await settle(svc, b.id);
    const out = (t) => svc.convertHistoryResult(svc.ptasks.row(t.id).history);
    assert.deepStrictEqual([a, b].map((t) => [out(t).name, out(t).fix.pages.map((p) => p.page)]), [['汇报_AI校正.pptx', [1]], ['过站_AI校正.pptx', [3]]]);
    assert.deepStrictEqual(box((await parsePptx(out(a).path, { mediaDir: tmp })).slides[0].layout, '过站保障'), [340, 110, 280, 50]);
    assert.ok(before.equals(fs.readFileSync(f)), '原文件不变'); assert.deepStrictEqual(svc.convertHistory()[0].ops, ['fix']);
    // 原文件改过：说明原因
    fs.appendFileSync(f, 'x'); svc.ptasks.choose(a.id); await settle(svc, a.id); assert.ok(st(a) === 'failed' && /改动过/.test(svc.ptasks.row(a.id).error));
  } finally { svc.close(); }
});

test('PPT 处理任务（v4.5）：每个 PPT 一个任务、互不影响；几步按拖好的顺序串行；AI 校验后自动继续或等选用；中止后继续', async () => {
  const { analyzeFonts } = require('../electron/core/deliver/fontunify'); const { parsePptx } = require('../electron/core/collect/pptx');
  const svc = service('task-data'); svc.setConfig({ thumbnails: 'off' }); const dir = path.join(tmp, 'task-src'); fs.mkdirSync(dir, { recursive: true });
  const src = P('机场运营', '航班过站保障Turnaround_白底.pptx'); const F = ['一', '二', '三', '四'].map((n) => { const p = path.join(dir, `${n}.pptx`); fs.copyFileSync(src, p); return p; }); fs.writeFileSync(path.join(dir, '坏.pptx'), 'x');
  const log = []; let hang = false; svc.ai.engine = () => ({ ok: true });
  svc.ai.require = (task, i, { signal }) => {
    log.push({ task, i }); if (hang && i.no > 1) return new Promise((ok, no) => signal.addEventListener('abort', () => no(new Error('aborted'))));
    const t = i.page.items.find((x) => x.paras); return Promise.resolve({ ok: true, text: JSON.stringify({ summary: '', issues: [], edits: t ? [{ id: t.id, font: { ea: '楷体', latin: 'Georgia' } }] : [] }) });
  };
  const f0 = { title: { ea: '黑体', latin: 'Arial' }, sub: { ea: '黑体' }, body: { ea: '宋体' }, diagram: { ea: '宋体' } };
  const T = (id) => svc.ptasks.row(id); const res = (id) => svc.convertHistoryResult(T(id).history); const eas = async (p) => { const a = await analyzeFonts(p); return Object.keys({ ...a.title.fonts, ...a.sub.fonts, ...a.body.fonts, ...a.diagram.fonts }).join(); };
  try {
    // 坏文件只影响自己
    const l = svc.ptasks.submit({ items: [{ path: F[0] }, { path: path.join(dir, '坏.pptx') }, { path: F[1] }], steps: ['fix', 'font'], font: f0, fix: {} }); assert.strictEqual(l.length, 3);
    for (const x of l) await settle(svc, x.id); assert.deepStrictEqual(l.map((x) => T(x.id).status), ['done', 'failed', 'done']);
    // 顺序：先校验再统一字体 → 楷体被换掉；反过来 → 校验看到统一后的字体，楷体留下
    assert.ok(path.basename(T(l[0].id).out) === '一_AI校正_字体统一.pptx' && !/楷体/.test(await eas(T(l[0].id).out))); assert.ok(!JSON.stringify(log[0].i.page).includes('黑体'));
    log.length = 0; const [r] = svc.ptasks.submit({ items: [{ path: F[0] }], steps: ['font', 'convert', 'fix'], font: f0, convert: { direction: 'toDark' }, fix: {} }); await settle(svc, r.id);
    assert.deepStrictEqual([T(r.id).status, res(r.id).ops, path.basename(T(r.id).out)], ['done', ['font', 'convert', 'fix'], '一_字体统一_黑底_AI校正.pptx']);
    assert.ok(/黑体/.test(JSON.stringify(log[0].i.page)) && /楷体/.test(await eas(T(r.id).out))); assert.ok((await parsePptx(T(r.id).out, {})).slides.every((s) => s.theme === 'dark'));
    // 相同内容不重复做；换顺序是新的任务
    const same = { items: [{ path: F[0] }], steps: ['font', 'convert', 'fix'], font: f0, convert: { direction: 'toDark' }, fix: {} };
    assert.deepStrictEqual(svc.ptasks.submit(same), [{ id: r.id, again: true }]);
    // 做完以后改选原版，从校验那一步重新生成：前面的步骤保留
    svc.fix.choose(svc.fix.get(T(r.id).fix).pages.map((p) => p.id), 'old'); const first = T(r.id).out; svc.ptasks.choose(r.id); await settle(svc, r.id);
    assert.ok(T(r.id).out !== first && fs.existsSync(first) && !/楷体/.test(await eas(T(r.id).out)) && /黑体/.test(await eas(T(r.id).out)));
    // 等我选用：停在校验，选好后做后面的步骤
    const [w] = svc.ptasks.submit({ items: [{ path: F[2] }], steps: ['fix', 'convert'], convert: { direction: 'toDark' }, fix: { wait: true } }); await settle(svc, w.id);
    assert.deepStrictEqual([T(w.id).status, T(w.id).step, T(w.id).out], ['choose', 0, null]); assert.deepStrictEqual(svc.fix.get(T(w.id).fix).task.rest, ['convert']);
    svc.ptasks.choose(w.id); await settle(svc, w.id); assert.ok(T(w.id).status === 'done' && (await parsePptx(T(w.id).out, {})).slides.every((s) => s.theme === 'dark'));
    // 一个卡在大模型上，另一个照常做完；中止后继续：做好的页不重做
    hang = true; const [h] = svc.ptasks.submit({ items: [{ path: F[3] }], steps: ['font', 'fix'], font: f0, fix: {} }); await until(() => T(h.id).fix && svc.fix.get(T(h.id).fix).pages[0].status === 'done', '第 1 页');
    const [c] = svc.ptasks.submit({ items: [{ path: F[1] }], convert: { direction: 'toDark' } }); await settle(svc, c.id); assert.deepStrictEqual([T(c.id).status, T(h.id).status], ['done', 'running']);
    await svc.jobs.act(T(h.id).job, 'stop'); await settle(svc, h.id); assert.strictEqual(T(h.id).status, 'stopped');
    hang = false; log.length = 0; svc.ptasks.resume(h.id); await settle(svc, h.id); assert.ok(T(h.id).status === 'done' && log.every((x) => x.i.no !== 1) && /_字体统一_AI校正/.test(T(h.id).out));
    // 删除进回收站（连同校验记录与留下的文件），还原后还能接着用
    const keep = svc.fix.snapFile(T(h.id).fix); assert.ok(fs.existsSync(keep)); await until(() => !svc.jobs.liveRows().length, '空闲'); svc.ptasks.remove([h.id]); assert.ok(!fs.existsSync(keep)); assert.throws(() => T(h.id), /不存在/);
    assert.deepStrictEqual((await svc.trash.restore([svc.trash.list()[0].id])).errors, []); svc.ptasks.choose(h.id); await settle(svc, h.id); assert.strictEqual(T(h.id).status, 'done');
    assert.ok(fs.readFileSync(src).equals(fs.readFileSync(F[0])), '原文件不变'); assert.ok(svc.ptasks.list().length === 7);
  } finally { svc.close(); }
});

test('翻译稿（v4.7）：先翻译并另存翻译稿，其他步骤在翻译稿上做，再输出最终稿；重新做时覆盖自己写的那份，改过的不动', async () => {
  const { analyzeFonts } = require('../electron/core/deliver/fontunify'); const { parsePptx } = require('../electron/core/collect/pptx');
  const svc = service('draft-data'); svc.setConfig({ thumbnails: 'off' }); const dir = path.join(tmp, 'draft-src'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, '方案.pptx'); fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), f);
  const fake = process.env.PPTA_FAKE_LLM; process.env.PPTA_FAKE_LLM = '1';
  const T = (id) => svc.ptasks.row(id), V = (id) => svc.ptasks.view(T(id)), han = /[\u3400-\u9fff]/; const text = async (p) => (await parsePptx(p, {})).slides.map((s) => s.text).join('\n'); const fonts = async (p) => JSON.stringify(await analyzeFonts(p));
  const o = { items: [{ path: f }], steps: ['font', 'convert', 'translate'], translate: { to: 'en' }, convert: { direction: 'toDark' }, font: { title: { latin: 'Georgia' }, sub: { latin: 'Georgia' }, body: { latin: 'Georgia' }, diagram: { latin: 'Georgia' } } };
  try {
    const [a] = svc.ptasks.submit(o); await settle(svc, a.id); const r = T(a.id);
    assert.deepStrictEqual([r.status, r.steps, path.basename(r.draft.path), path.basename(r.out)], ['done', ['translate', 'font', 'convert'], '方案_英文_翻译稿.pptx', '方案_英文_字体统一_黑底.pptx']);
    const d = r.draft.path; assert.ok(!han.test(await text(d)) && !/Georgia/.test(await fonts(d)) && (await parsePptx(d, {})).slides.every((s) => s.theme === 'light'), '翻译稿只做了翻译');
    assert.ok(!han.test(await text(r.out)) && /Georgia/.test(await fonts(r.out)) && (await parsePptx(r.out, {})).slides.every((s) => s.theme === 'dark'));
    assert.strictEqual(svc.convertHistoryResult(r.history).draft.path, d); assert.strictEqual(svc.ptasks.view(r).draft, d);
    // 每一步的记录：状态、用时、设置、结果、输出文件
    const g = V(a.id).log; assert.deepStrictEqual(g.map((x) => [x.k, x.status]), ['prep', 'translate', 'font', 'convert', 'save'].map((k) => [k, 'done']));
    assert.ok(g.every((x) => x.start && x.end >= x.start && x.facts.length) && /英文/.test(g[1].set) && /Georgia/.test(g[2].set) && g[3].set === '统一黑底'); assert.deepStrictEqual([g[1].out.path, g[4].out.path], [d, r.out]);
    assert.ok(g[1].facts.some((s) => /检查排版/.test(s)), JSON.stringify(g[1]));
    // 翻译稿不在了：再次开始时重新做；没变时用上次的
    assert.strictEqual(svc.ptasks.submit(o)[0].again, true); fs.rmSync(d); assert.strictEqual(svc.ptasks.view(T(a.id)).draft, '');
    const [b] = svc.ptasks.submit(o); assert.strictEqual(b.again, false); await settle(svc, b.id); assert.strictEqual(T(b.id).draft.path, d);
    // 后面的步骤失败：翻译稿留着；继续时覆盖自己写的；用户改过的不动
    const sd = svc.proc.saveDraft.bind(svc.proc); let broken = true; svc.proc.saveDraft = (...x) => { const r = sd(...x); if (broken) throw new Error('后面坏了'); return r; };
    const [c] = svc.ptasks.submit(o, { force: true }); await settle(svc, c.id); const d1 = T(c.id).draft.path; assert.ok(T(c.id).status === 'failed' && T(c.id).error === '后面坏了' && d1 !== d && fs.existsSync(d1)); assert.strictEqual(V(c.id).log[4].status, 'wait');
    svc.ptasks.resume(c.id); await settle(svc, c.id); assert.strictEqual(T(c.id).draft.path, d1);
    fs.appendFileSync(d1, 'x'); const mine = fs.readFileSync(d1); broken = false; svc.ptasks.resume(c.id); await settle(svc, c.id);
    assert.ok(T(c.id).status === 'done' && T(c.id).draft.path !== d1 && fs.readFileSync(d1).equals(mine));
    // 只翻译：结果就是翻译稿，不另存；合并为一个 PPT 也有翻译稿
    const [e] = svc.ptasks.submit({ items: o.items, translate: o.translate }); await settle(svc, e.id); assert.ok(T(e.id).status === 'done' && !T(e.id).draft);
    const [m] = svc.ptasks.submit({ ...o, out: { mode: 'merge', file: path.join(dir, '合并.pptx') } }); await settle(svc, m.id); assert.deepStrictEqual([T(m.id).status, path.basename(T(m.id).draft.path)], ['done', '合并_翻译稿.pptx']);
  } finally { if (fake === undefined) delete process.env.PPTA_FAKE_LLM; else process.env.PPTA_FAKE_LLM = fake; svc.close(); }
});

test('归档与上传过的文件（v4.8）：任务和它的历史一起归档，可取消；重新做时回到清单；用过的文件列出并可移除、还原', async () => {
  const svc = service('arc-data'); svc.setConfig({ thumbnails: 'off' }); const dir = path.join(tmp, 'arc-src'); fs.mkdirSync(dir, { recursive: true });
  const [f, g] = ['甲', '乙'].map((n) => { const p = path.join(dir, `${n}.pptx`); fs.copyFileSync(P('机场运营', '航班过站保障Turnaround_白底.pptx'), p); return p; });
  const o = (p) => ({ items: [{ path: p }], convert: { direction: 'toDark' } }); const ids = (l) => l.map((x) => x.id);
  try {
    const [a] = svc.ptasks.submit(o(f)); const [b] = svc.ptasks.submit(o(g)); await settle(svc, a.id); await settle(svc, b.id); const h = (x) => svc.ptasks.row(x.id).history;
    assert.strictEqual(svc.ptasks.archive({ tasks: [a.id] }), 1); assert.deepStrictEqual([ids(svc.ptasks.list()), ids(svc.ptasks.list(true)), ids(svc.convertHistory()), ids(svc.convertHistory(true))], [[b.id], [a.id], [h(b)], [h(a)]]);
    svc.ptasks.archive({ history: [h(b)] }); assert.deepStrictEqual([ids(svc.ptasks.list()), svc.convertHistory().length, svc.convertHistory(true).length], [[], 0, 2]); assert.ok(svc.convertHistoryResult(h(b)).path);
    svc.ptasks.archive({ history: [h(b)] }, false); assert.deepStrictEqual([ids(svc.ptasks.list()), ids(svc.convertHistory())], [[b.id], [h(b)]]);
    // 同样的设置再开始：用上次的任务，并回到清单
    assert.deepStrictEqual(svc.ptasks.submit(o(f)), [{ id: a.id, again: true }]); assert.ok(ids(svc.ptasks.list()).includes(a.id) && !svc.convertHistory(true).length);
    // 正在进行的不归档
    const [c] = svc.ptasks.submit(o(f), { force: true }); assert.strictEqual(svc.ptasks.archive({ tasks: [c.id] }), 0); await settle(svc, c.id);
    // 上传过的文件
    svc.procFiles.use({ path: f, size: 1, slides: 5 }); await new Promise((r) => setTimeout(r, 5)); svc.procFiles.use({ path: g, slides: 5 }); svc.procFiles.use({ path: g, slides: 6 }); fs.rmSync(g);
    const l = await svc.procFiles.list(); assert.deepStrictEqual(l.map((x) => [x.name, x.exists, x.times, x.slides]), [['乙.pptx', false, 1, 6], ['甲.pptx', true, 2, 5]]); assert.strictEqual(l[1].size, fs.statSync(f).size);
    svc.procFiles.remove([f]); assert.strictEqual((await svc.procFiles.list()).length, 1); assert.ok(fs.existsSync(f)); await svc.trash.restore([svc.trash.list()[0].id]); assert.strictEqual((await svc.procFiles.list()).length, 2);
    // 升级：从以前的任务与历史中补出来
    svc.store.db.exec('DROP TABLE proc_files'); const { ProcFiles } = require('../electron/core/deliver/procfiles'); assert.deepStrictEqual((await new ProcFiles(svc).list()).map((x) => x.name).sort(), ['乙.pptx', '甲.pptx'].sort());
  } finally { svc.close(); }
});

test('逐页处理（v4.9）：一页走完全部步骤再做下一页；某页失败保留原内容并可只重做；中止后不重复请求；大模型连着失败时停下来', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  const svc = service('page-data'); svc.setConfig({ thumbnails: 'off' }); const dir = path.join(tmp, 'page-src'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, '洞察.pptx'); fs.copyFileSync(path.join(__dirname, 'fixtures', 'tpl-insight.pptx'), f); const before = fs.readFileSync(f);
  const fake = process.env.PPTA_FAKE_LLM; process.env.PPTA_FAKE_LLM = '1'; const han = /[\u3400-\u9fff]/;
  const T = (id) => svc.ptasks.row(id), cells = (id) => svc.ptasks.pages(id).map((p) => Object.values(p.cells).map((c) => c.s).join()); const texts = async (p) => (await parsePptx(p, {})).slides.map((s) => s.text);
  const req = svc.ai.require.bind(svc.ai); let calls = [], fail = () => false; svc.ai.require = async (t, i, o) => { const no = t === 'pptTranslate' ? i.items[0].page : t === 'pptFix' ? i.no : 0; if (t !== 'pptShorten') calls.push([t, no]); if (fail(t, no)) throw new Error('请求超时'); return req(t, i, o); };
  const o = { items: [{ path: f }], steps: ['translate', 'fix', 'convert'], translate: { to: 'en', fresh: true }, fix: {}, convert: { direction: 'toDark' } };
  try {
    // 第 3 页翻译失败、第 5 页校验失败：其他页照常，这两页可以只重做
    fail = (t, no) => (t === 'pptTranslate' && no === 3) || (t === 'pptFix' && no === 5); const [a] = svc.ptasks.submit(o); await settle(svc, a.id); let r = T(a.id);
    assert.strictEqual(r.status, 'done', r.error); assert.deepStrictEqual(cells(a.id), ['done,done,done', 'done,done,done', 'failed,done,done', 'done,done,done', 'done,failed,done', 'done,done,done', 'done,done,done', 'done,done,done']);
    const seq = calls.filter(([, n]) => n).map(([t, n]) => `${n}${t === 'pptFix' ? 'x' : 't'}`); assert.deepStrictEqual([...seq].sort((x, y) => parseInt(x, 10) - parseInt(y, 10)), seq, `一页一页来：${seq}`); assert.ok(seq.indexOf('2t') > seq.indexOf('1x'), '第 1 页全部做完才翻译第 2 页');
    let l = await texts(r.out); assert.ok(l.every((s, i) => han.test(s) === (i === 2)), '只有第 3 页保留原文'); assert.ok(/第 3 页的翻译/.test(r.note) && /第 5 页的AI 校验/.test(r.note), r.note);
    assert.ok((await parsePptx(r.out, {})).slides.every((s) => s.theme === 'dark')); assert.ok(han.test((await texts(r.draft.path))[2]) && !han.test((await texts(r.draft.path))[0]), '翻译稿照常输出');
    const bad = svc.ptasks.view(r).log; assert.deepStrictEqual([bad[1].bad, bad[2].bad, bad[1].status], [1, 1, 'done']); assert.ok(bad[1].lines.some(([, s]) => /第 3 页：请求超时/.test(s)));
    fail = () => false; calls = []; svc.ptasks.resume(a.id); await settle(svc, a.id); r = T(a.id); assert.deepStrictEqual([r.status, r.note], ['done', '']);
    assert.deepStrictEqual([...new Set(calls.filter(([, n]) => n).map((x) => x.join()))].sort(), ['pptFix,3', 'pptFix,5', 'pptTranslate,3'], '只重做没完成的'); assert.ok((await texts(r.out)).every((s) => !han.test(s))); assert.throws(() => svc.ptasks.resume(a.id), /不需要继续/);
    // 第 4 页等待时中止：前 3 页留着，继续时从第 4 页接着做；没做完时也能看已经校验过的页
    let hang = true; const old = svc.ai.require; svc.ai.require = (t, i, x) => (hang && t === 'pptTranslate' && i.items[0].page === 4 ? new Promise(() => {}) : old(t, i, x));
    const [b] = svc.ptasks.submit(o, { force: true }); await until(() => { const p = svc.ptasks.pages(b.id)[3]; return p && p.cells.translate.s === 'running'; }, '第 4 页');
    const v = svc.ptasks.view(T(b.id)); assert.ok(v.log[1].status === 'running' && Math.round(v.log[1].pct * 8) === 3, JSON.stringify(v.log[1])); const fx = svc.fix.get(T(b.id).fix); assert.ok(fx.task && !fx.task.ready && (await svc.fix.page(fx.pages[1].id, 'old')).layout, '进行中也能看原版');
    svc.jobs.act(T(b.id).job, 'stop'); await settle(svc, b.id); assert.deepStrictEqual([T(b.id).status, ...cells(b.id).slice(2, 5)], ['stopped', 'done,done,done', 'stopped,wait,wait', 'wait,wait,wait']); assert.ok((await svc.fix.page(fx.pages[1].id, 'old')).layout, '停下后仍能对照');
    hang = false; calls = []; svc.ptasks.resume(b.id); await settle(svc, b.id); assert.strictEqual(T(b.id).status, 'done'); assert.ok(calls.every(([, n]) => n === 0 || n >= 4), `前 3 页不再请求：${calls}`);
    // 大模型连着 3 页不成功：停下来，不再一页一页等
    fail = (t) => t === 'pptTranslate'; calls = []; const [c] = svc.ptasks.submit(o, { force: true }); await settle(svc, c.id); assert.ok(T(c.id).status === 'failed' && /连着 3 次.*请求超时/.test(T(c.id).error), T(c.id).error); assert.strictEqual(calls.filter(([t]) => t === 'pptTranslate').length <= 4, true); assert.strictEqual(svc.ptasks.view(T(c.id)).log[1].status, 'failed');
    assert.ok(fs.readFileSync(f).equals(before), '原文件不变');
  } finally { if (fake === undefined) delete process.env.PPTA_FAKE_LLM; else process.env.PPTA_FAKE_LLM = fake; svc.close(); }
});
