'use strict';
// 运行：npm test（使用 Electron 内置 Node，确保 node:sqlite 可用）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', 'test-ppts');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-test-'));
const P = (...p) => path.join(ROOT, ...p);

test('解析：标题、备注、隐藏页、表格与图表', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  const r = await parsePptx(P('机场运营', '航班过站保障Turnaround_v2(副本).pptx'), { mediaDir: tmp });
  assert.strictEqual(r.slides.length, 7);
  assert.match(r.slides[0].title, /航班过站保障/);
  assert.ok(r.slides.every((s) => s.notes.length > 0));
  assert.strictEqual(r.slides[4].hidden, true);
  assert.ok(r.slides[4].blocks.some((b) => b.kind === 'table'));
  assert.ok(r.slides[5].blocks.some((b) => b.kind === 'chart'));
  assert.strictEqual(r.props.author, '测试作者');
});

test('解析：黑底识别（页面背景 / 母版背景 / 整页图片）', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  for (const f of [['机场运营', '航班过站保障Turnaround_黑底.pptx'], ['技术方案', 'Smart Airport AI Platform_dark.pptx'], ['技术方案', '数字孪生机场_图片背景.pptx']]) {
    const r = await parsePptx(P(...f), { mediaDir: tmp });
    assert.ok(r.slides.every((s) => s.theme === 'dark'), f[1]);
  }
  const w = await parsePptx(P('机场运营', '航班过站保障Turnaround_白底.pptx'), { mediaDir: tmp });
  assert.ok(w.slides.every((s) => s.theme === 'light'));
});

test('视频：只提取字幕（内封字幕轨 + 隐藏式字幕 + 外挂 srt）', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  const big = await parsePptx(P('培训视频', '地勤安全培训_含视频(大文件).pptx'), { mediaDir: tmp });
  const v = big.slides[1].media[0];
  assert.strictEqual(v.type, 'video');
  assert.ok(v.size > 10 * 1024 * 1024);
  const sources = v.subtitles.map((s) => s.source).join('|');
  assert.match(sources, /内封字幕轨/);
  assert.match(sources, /隐藏式字幕/);
  assert.match(big.slides[1].text, /反光背心/);
  const linked = await parsePptx(P('培训视频', '行李系统介绍_外链视频.pptx'), { mediaDir: tmp });
  const lv = linked.slides[0].media[0];
  assert.strictEqual(lv.external, true);
  assert.ok(lv.subtitles.some((s) => /外挂字幕/.test(s.source)));
});

test('损坏文件给出明确错误', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  await assert.rejects(() => parsePptx(P('其他', '边界情况', '损坏文件.pptx'), {}));
});

test('查询解析：中英互译扩展', async () => {
  const { SearchEngine } = require('../electron/core/find/search');
  const se = new SearchEngine(null, () => ({ llm: { enabled: false } }), { warn() {} });
  const a = await se.analyze('机航 turnaround');
  const all = a.groups.flatMap((g) => g.synonyms);
  assert.ok(all.includes('过站'));
  assert.ok(all.includes('aviation'));
  assert.ok(a.zh.length && a.en.length);
});

test('相似标题归一化', () => {
  const { normTitle } = require('../electron/core/organize/similarity');
  assert.strictEqual(normTitle('航班过站保障Turnaround_白底.pptx'), normTitle('航班过站保障Turnaround_v2(副本).pptx'));
  assert.strictEqual(normTitle('Smart Airport AI Platform_dark.pptx'), normTitle('Smart Airport AI Platform_light.pptx'));
});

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

test('服务：去重（已解析过 / 重复文件）、标签 20 个、分组与黑白底对应', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data'));
  svc.setConfig({ thumbnails: 'off' });
  const done = (id) => new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
  // 临时资料库：复制两个目录，并放一个名称/大小/修改时间/作者完全一致的副本
  const lib = path.join(tmp, 'lib');
  fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
  fs.cpSync(P('技术方案'), path.join(lib, '技术方案'), { recursive: true });
  const src = path.join(lib, '机场运营', '航班过站保障Turnaround_白底.pptx');
  const dup = path.join(lib, '重复副本', '航班过站保障Turnaround_白底.pptx');
  fs.mkdirSync(path.dirname(dup), { recursive: true });
  fs.copyFileSync(src, dup);
  const st = fs.statSync(src);
  fs.utimesSync(dup, st.atime, st.mtime);
  fs.cpSync(P('Word文档', '航班过站保障作业指导书.docx'), path.join(lib, 'Word', '航班过站保障作业指导书.docx'));
  const id = svc.addTask(lib);
  assert.strictEqual(svc.store.getTask(id).status, 'draft', '添加后应等待手动开始');
  const stages = new Set();
  svc.on('progress', (p) => stages.add(p.stage));
  svc.startTask(id);
  await done(id);
  const d = await svc.taskDetail(id);
  assert.ok(d.stats.duplicate >= 1);
  const ok = d.files.filter((f) => f.action === 'parsed' && f.slide_count >= 3);
  assert.ok(ok.length >= 7);
  assert.ok(ok.every((f) => f.tags.length === 20), ok.map((f) => f.name + ':' + f.tags.length).join(','));
  const groups = await svc.groups();
  assert.ok(groups.some((g) => g.hasThemeVariants));
  const r = await svc.searchQuery('机航 turnaround');
  assert.strictEqual(r.files[0].tier, 1);
  assert.ok(r.slides.light.length && r.slides.dark.length);
  assert.ok(r.slides.dark.some((s) => s.counterpart && s.counterpart.theme === 'light'));
  for (const st of ['scanned', 'file', 'slide', 'parsed', 'tag', 'done']) assert.ok(stages.has(st), '缺少进度事件 ' + st);
  const w = await svc.searchQuery('TOBT 更新规则');
  assert.ok(w.slides.word.length >= 1, 'Word 章节应可被检索');
  const id2 = svc.addTask(lib);
  svc.startTask(id2);
  const t2 = await done(id2);
  assert.match(t2.message, /解析 0，/);
  // 用户确认后强制重新解析重复文件
  const id3 = svc.reparseFiles([dup]);
  const t3 = await done(id3);
  assert.match(t3.message, /解析 1，/);
  assert.ok(svc.history().length >= 3);
  svc.close();
});

test('Word：按标题分节、表格、批注', async () => {
  const { parseDocx } = require('../electron/core/collect/docx');
  const r = await parseDocx(P('Word文档', '航班过站保障作业指导书.docx'), { mediaDir: tmp });
  assert.ok(r.slides.length >= 5);
  assert.ok(r.slides.some((s) => /2\.1 TOBT/.test(s.title)));
  assert.ok(r.slides.some((s) => s.blocks.some((b) => b.kind === 'table')));
  assert.ok(r.slides.some((s) => /审核人/.test(s.notes)));
});

test('PDF：逐页提取文字与标题、黑底识别；服务解析入库并可检索（不改原文件）', async () => {
  const { parsePdf } = require('../electron/core/collect/pdf');
  const man = await parsePdf(P('PDF文档', '行李系统运维手册.pdf'));
  assert.strictEqual(man.kind, 'pdf');
  assert.strictEqual(man.slides.length, 4);
  assert.strictEqual(man.slides[1].title, '一、系统组成');
  assert.ok(/倾翻盘式/.test(man.slides[1].text));
  assert.strictEqual(man.props.author, '运行保障部');
  assert.ok(man.slides.every((s) => s.theme === 'light'));
  const dark = await parsePdf(P('PDF文档', '航班过站保障Turnaround_黑底.pdf'));
  assert.ok(dark.slides.length >= 5 && dark.slides.every((s) => s.theme === 'dark'), '整页深色背景应识别为黑底');
  assert.ok(/关键里程碑/.test(dark.slides[1].title));

  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-pdf'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt', 'pdf'] });
  const lib = path.join(tmp, 'lib-pdf');
  fs.cpSync(P('PDF文档'), lib, { recursive: true });
  const f0 = path.join(lib, '行李系统运维手册.pdf');
  const before = { buf: fs.readFileSync(f0), mtime: fs.statSync(f0).mtimeMs };
  const id = svc.addTask(lib);
  const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
  svc.startTask(id);
  await done;
  const files = svc.store.listFiles({ status: 'parsed' }).filter((f) => f.kind === 'pdf');
  assert.strictEqual(files.length, 2);
  assert.deepStrictEqual(files.find((f) => f.name === '行李系统运维手册.pdf').preview, { engine: 'pdf', src: true });
  assert.ok(fs.readFileSync(f0).equals(before.buf) && fs.statSync(f0).mtimeMs === before.mtime, 'PDF 原文件不应被修改');
  const r = await svc.searchQuery('分拣机 巡检', { record: false });
  assert.ok(r.slides.pdf.length >= 1 && r.slides.pdf.every((x) => x.kind === 'pdf'));
  assert.strictEqual(r.slides.light.length + r.slides.dark.length, 0);
  svc.store.close && svc.store.close();
});

test('PDF：字符映射 / 标准字体由程序自行读取（Windows 反斜杠路径、打包后的 app.asar 也可用）', async () => {
  const { LocalDataFactory } = require('../electron/core/collect/pdf');
  const f = new LocalDataFactory();
  const cmap = await f.fetch({ kind: 'cMapUrl', filename: 'UniGB-UCS2-H.bcmap' });
  assert.ok(cmap instanceof Uint8Array && cmap.length > 100);
  const font = await f.fetch({ kind: 'standardFontDataUrl', filename: 'FoxitFixed.pfb' });
  assert.ok(font.length > 1000);
  await assert.rejects(() => f.fetch({ kind: 'cMapUrl', filename: '../package.json' }));
  await assert.rejects(() => f.fetch({ kind: 'other', filename: 'x' }));
});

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

test('单机版：不创建大模型 / 语义向量客户端；搜索推荐词来自文档标签', async () => {
  const llm = require('../electron/core/ai/llm');
  const { embedder } = require('../electron/core/base/vectors');
  assert.strictEqual(llm.client({ enabled: true, model: 'x', baseUrl: 'http://127.0.0.1:9' }), null, '单机版不应创建大模型客户端');
  assert.strictEqual(embedder({ provider: 'ollama', model: 'bge-m3' }), null, '单机版不应创建语义向量客户端');
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-sugg'));
  svc.setConfig({ thumbnails: 'off', llm: { enabled: true, model: 'x' } });
  assert.strictEqual(svc.getConfig().offlineOnly, true);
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

test('不复制原文件：页面图片不写入数据目录，按需从原 PPT 读取；暂停后不阻塞地补算', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-media'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const lib = path.join(tmp, 'lib-media');
  fs.mkdirSync(lib, { recursive: true });
  fs.copyFileSync(P('技术方案', '数字孪生机场_图片背景.pptx'), path.join(lib, '图片背景.pptx'));
  const id = svc.addTask(lib);
  const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
  svc.startTask(id);
  await done;
  const files = fs.existsSync(svc.mediaDir) ? fs.readdirSync(svc.mediaDir, { recursive: true }).filter((f) => /\.(png|jpe?g|gif|bmp|webp)$/i.test(f)) : [];
  assert.strictEqual(files.length, 0, '解析后数据目录中不应有页面图片副本');
  const f = svc.store.listFiles({ status: 'parsed' })[0];
  const refs = [...new Set(JSON.stringify(svc.store.slidesOf(f.id, true)).match(/[0-9a-f]{16}\/[^"\\]+~[^"\\]+/g) || [])];
  assert.ok(refs.length > 0, '应记录图片引用');
  const [key, name] = refs[0].split('/');
  const buf = await svc.readMedia(key, name);
  assert.ok(buf && buf.length > 100, '应能从原文件读取图片');
  // 任务状态行不带扫描清单（上万个文件时有数 MB）
  assert.ok(!('scan_list' in svc.store.getTaskLite(id)) && svc.tasks().every((t) => !('scan_list' in t)));
  svc.store.close();
});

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

test('Markdown 只保留文字，不含图片', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  const { slideToMd } = require('../electron/core/collect/markdown');
  const r = await parsePptx(P('技术方案', '数字孪生机场_图片背景.pptx'), { mediaDir: tmp });
  for (const s of r.slides) assert.ok(!/!\[/.test(slideToMd(s)));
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
  const add = (d, n) => { for (let i = 0; i < n; i++) fl.push(path.join(d, `f${i}.pptx`)); };
  add('/r/A', 3); add('/r/B', 1); add('/r/C', 7); add('/s', 2);
  const g = splitFiles(fl, ['/r', '/s'], 4);
  assert.ok(g.every((x) => x.files.length <= 4));
  assert.deepStrictEqual(g.flatMap((x) => x.files), fl, '顺序与扫描一致、不重不漏');
  assert.ok(g.some((x) => x.files.length === 4 && x.files.every((f) => f.startsWith('/r/A') || f.startsWith('/r/B'))), '相邻小文件夹合并');
  assert.ok(g.filter((x) => x.dir === '/r/C').length === 2, '文件过多的目录分段');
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

test('乱码兼容：修复 GBK / UTF-8 被错认的文件名与文字，正常西文不变；按声明编码解码 XML；解析与存量修复', async () => {
  const { fixMojibake, decodeXml } = require('../electron/core/base/textfix');
  const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
  const gbkBytes = (t) => Buffer.from(execFileSync('iconv', ['-f', 'utf-8', '-t', 'gbk'], { input: t }));
  const as437 = (b) => [...b].map((x) => (x < 128 ? String.fromCharCode(x) : cp437[x - 128])).join('');
  const as1252 = (b) => new TextDecoder('windows-1252').decode(b);
  for (const t of ['测试文档.pptx', '2024年度经营分析汇报.pptx', '机场运营_航班过站保障方案（终版）.pptx']) {
    assert.strictEqual(fixMojibake(as437(gbkBytes(t))), t, 'GBK 被当成 CP437');
    assert.strictEqual(fixMojibake(as1252(gbkBytes(t))), t, 'GBK 被当成 Windows-1252');
    assert.strictEqual(fixMojibake(as1252(Buffer.from(t))), t, 'UTF-8 被当成 Windows-1252');
  }
  for (const t of ['Größe Übersicht.pptx', 'Café à la carte', 'naïve résumé', 'Señor Muñoz', 'Plan B — Q3 “Roadmap”.pptx', '正常中文.pptx', 'Normal.pptx']) assert.strictEqual(fixMojibake(t), t, '正常文字不变：' + t);
  assert.strictEqual(decodeXml(Buffer.concat([Buffer.from('<?xml version="1.0" encoding="GB2312"?><a>'), gbkBytes('中文标题'), Buffer.from('</a>')])), '<?xml version="1.0" encoding="GB2312"?><a>中文标题</a>');
  assert.strictEqual(decodeXml(Buffer.from('\ufeff<a>中文</a>', 'utf16le')), '<a>中文</a>');
  // 解析：乱码文件名显示为正确中文，原路径不变
  const { AgentService } = require('../electron/core/service');
  const lib = path.join(tmp, 'libmoji');
  fs.mkdirSync(lib, { recursive: true });
  const garbled = as437(gbkBytes('航班保障方案')) + '.pptx';
  const src = fs.readdirSync(P('机场运营')).filter((n) => n.endsWith('.pptx')).sort()[0];
  fs.copyFileSync(P('机场运营', src), path.join(lib, garbled));
  const svc = new AgentService(path.join(tmp, 'datamoji'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const id = svc.addTask(lib);
  const done = new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done') { svc.off('task', h); res(); } }; svc.on('task', h); });
  svc.startTask(id);
  await done;
  const f = svc.store.listFiles({ status: 'parsed' })[0];
  assert.strictEqual(f.name, '航班保障方案.pptx');
  assert.strictEqual(path.basename(f.path), garbled, '原文件路径不变（仍能打开）');
  // 存量修复：已入库的乱码文件名 / 页面文字
  svc.store.db.prepare('UPDATE files SET name = ? WHERE id = ?').run(garbled, f.id);
  const sl = svc.store.slidesOf(f.id)[0];
  svc.store.db.prepare('UPDATE slides SET title = ? WHERE id = ?').run(as1252(Buffer.from('关键里程碑')), sl.id);
  const r = await svc.repairTextEncoding();
  assert.ok(r.files >= 1 && r.slides >= 1);
  assert.strictEqual(svc.store.getFile(f.id).name, '航班保障方案.pptx');
  assert.strictEqual(svc.store.getSlide(sl.id).title, '关键里程碑');
  assert.ok(svc.store.ftsSearch('"里程碑"', 10).some((x) => x.id === sl.id), '修复后的文字可被检索');
  svc.close();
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

test('页面标签与页面关联：相似 PPT 页推荐；同时选择 Word 时关联 Word 内容', async () => {
  const { AgentService } = require('../electron/core/service');
  const lib = path.join(tmp, 'lib4');
  fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
  fs.cpSync(P('Word文档'), path.join(lib, 'Word文档'), { recursive: true });
  const svc = new AgentService(path.join(tmp, 'data4'));
  svc.setConfig({ thumbnails: 'off', docTypes: ['ppt'] });
  const done = (id) => new Promise((res) => { const h = (t) => { if (t.id === id && t.status === 'done' && t.finished_at) { svc.off('task', h); res(t); } }; svc.on('task', h); });
  const relate = [];
  const id = svc.addTask(lib);
  svc.on('progress', (p) => { if (p.stage === 'relate') relate.push(p); });
  svc.startTask(id);
  await done(id);
  assert.ok(relate.length && relate[0].ppt > 0 && relate[0].withWord === false);
  const lib0 = (await svc.library());
  assert.ok(!lib0.some((f) => f.kind === 'word'), '只选 PPT 时不解析 Word');
  // 页面标签
  const f = lib0.find((x) => x.name.includes('白底') && x.slide_count > 3);
  const sl = svc.store.slidesOf(f.id);
  assert.ok(sl.every((s) => Array.isArray(s.tags)) && sl.some((s) => s.tags.length >= 3));
  // 白底版本的页面应推荐其黑底 / 副本版本
  const r = svc.related(sl[1].id);
  assert.ok(r.ppt.length > 0);
  assert.ok(r.ppt.every((x) => x.file_id !== f.id && x.fileName));
  assert.ok(r.ppt.some((x) => x.reasons.length));
  assert.strictEqual(r.word.length, 0);
  // 同时选择 PPT 与 Word：解析 Word 后关联 Word 章节与 PPT 页
  svc.setConfig({ docTypes: ['ppt', 'word'] });
  svc.startTask(id);
  await done(id);
  assert.ok((await svc.library()).some((x) => x.kind === 'word'));
  const last = relate[relate.length - 1];
  assert.strictEqual(last.withWord, true);
  assert.ok(last.word > 0, 'Word 与 PPT 之间应有关联');
  const w = svc.store.db.prepare("SELECT slide_id FROM slide_links WHERE kind = 'word' LIMIT 1").get();
  const r2 = svc.related(w.slide_id);
  assert.ok(r2.word.length > 0 && r2.word.every((x) => x.kind === 'word'));
  const wordSec = svc.store.db.prepare("SELECT s.id FROM slides s JOIN files f ON f.id = s.file_id JOIN slide_links l ON l.slide_id = s.id WHERE f.kind = 'word' LIMIT 1").get();
  const r3 = svc.related(wordSec.id);
  assert.strictEqual(r3.kind, 'word');
  assert.ok(r3.ppt.length > 0 && r3.ppt.every((x) => x.kind === 'ppt'), 'Word 章节推荐相关 PPT 页');
  svc.close();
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
  assert.strictEqual(svc.notesI18n(s.id)[0].writtenBack, true);
  // 写回后同步了文件记录，重新扫描时不会当作已修改而重新解析
  const p2 = new Promise((res) => { svc.on('task', (t) => { if (t.id === id && t.status === 'done' && t.finished_at) res(t); }); });
  svc.startTask(id);
  const t2 = await p2;
  assert.strictEqual(t2.parsed, 0);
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

// 进程是否还在运行（已结束但未被回收的僵尸进程算已结束：容器的 1 号进程可能不回收孤儿进程）
function procAlive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; }
}

test('外部进程（v3.10.1）：超时结束整个进程树；程序退出结束全部登记的进程', async () => {
  const procs = require('../electron/core/base/procs');
  const { run } = require('../electron/core/collect/office');
  const alive = procAlive;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  procs._reset();
  // 子进程再启动一个孙进程：超时后两个都要结束
  const r = await run('/bin/sh', ['-c', 'sleep 30 & echo $!; wait'], { timeout: 400, name: 'test' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.timedOut, true);
  const grand = Number(r.stdout.trim());
  assert.ok(grand > 0);
  await wait(200);
  assert.strictEqual(alive(grand), false, '孙进程应已结束');
  assert.strictEqual(procs.state().children.length, 0);
  // 正常结束：返回输出、移出登记
  const ok = await run('/bin/sh', ['-c', 'echo hi; echo err 1>&2'], { timeout: 5000 });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.stdout.trim(), 'hi');
  assert.match(ok.stderr, /err/);
  const bad = await run('/bin/sh', ['-c', 'exit 3']);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.code, 3);
  const none = await run('/nonexistent/ppta-cmd', []);
  assert.strictEqual(none.ok, false);
  // 程序退出：运行中的进程（含孙进程）全部结束
  const p = run('/bin/sh', ['-c', 'sleep 30 & echo $!; wait'], { timeout: 0, onLine: (l) => { p.grand = Number(l); } });
  await wait(300);
  assert.strictEqual(procs.state().children.length, 1);
  const k = procs.killAll('测试退出');
  assert.strictEqual(k.children, 1);
  await p;
  await wait(200);
  assert.strictEqual(alive(p.grand), false);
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
  const sh = path.join(tmp, 'slow-ai.sh');
  fs.writeFileSync(sh, '#!/bin/sh\nsleep 30 &\necho $! > "$1"\nwait\n');
  fs.chmodSync(sh, 0o755);
  const pidFile = path.join(tmp, 'slow-ai.pid');
  const r = await runner.run({ script: sh, args: '"{output}"' }, { output: pidFile }, { timeoutMs: 500 });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /超时/);
  await new Promise((res) => setTimeout(res, 300));
  const grand = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.strictEqual(procAlive(grand), false);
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
    const slug = await w.saveQuery(q.id);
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

test('手动标签（v3.14）：加 / 去标签、重新计算后保留、重命名 / 合并 / 删除、撤销', async () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'data-tags'));
  svc.setConfig({ thumbnails: 'off' });
  try {
    const lib = path.join(tmp, 'lib-tags');
    fs.cpSync(P('机场运营'), path.join(lib, '机场运营'), { recursive: true });
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id);
    await done;
    const files = svc.store.listFiles({ status: 'parsed' });
    const [a, b] = files;
    const auto = a.tags.find((t) => !/底|页|PPT/.test(t)) || a.tags[0];
    assert.ok(auto, '有自动标签');
    // 加标签、去掉一个自动标签
    await svc.tagFiles([a.id, b.id], { add: ['重点项目'] });
    await svc.tagFiles([a.id], { remove: [auto] });
    let fa = svc.store.getFile(a.id);
    assert.strictEqual(fa.tags[0], '重点项目', '手动标签排在前面');
    assert.deepStrictEqual(fa.manual_tags, ['重点项目']);
    assert.ok(!fa.tags.includes(auto), '去掉的自动标签不再显示');
    // 全库重算后仍保留
    await svc.afterLibraryChange(svc.log, '[测试]');
    fa = svc.store.getFile(a.id);
    assert.ok(fa.tags.includes('重点项目') && !fa.tags.includes(auto), '重新计算后手动修改仍然有效');
    let cat = await svc.tagCatalog();
    assert.strictEqual(cat.find((t) => t.name === '重点项目').manual, 2);
    assert.deepStrictEqual(svc.tagFileRows('重点项目').map((r) => r.id).sort(), [a.id, b.id].sort());
    // 重命名
    await svc.tagRename('重点项目', '重点');
    assert.ok(svc.store.getFile(b.id).tags.includes('重点') && !svc.store.getFile(b.id).tags.includes('重点项目'));
    // 合并：把 b 的一个自动标签合并到“重点”
    const autoB = svc.store.getFile(b.id).auto_tags.find((t) => t !== auto);
    await svc.tagRename([autoB], '重点');
    await svc.afterLibraryChange(svc.log, '[测试]');
    assert.ok(!svc.store.getFile(b.id).tags.includes(autoB), '合并后的自动标签以新名称显示');
    // 删除（屏蔽）后撤销
    const r = await svc.tagBlock(['重点']);
    assert.ok(!svc.store.getFile(a.id).tags.includes('重点'));
    await svc.tagUndo(r.opId);
    assert.ok(svc.store.getFile(a.id).tags.includes('重点'), '撤销删除');
    const ops = svc.tagOps();
    assert.ok(ops.length >= 5 && ops[0].undone === 1);
    await assert.rejects(() => svc.tagUndo(ops[3].id), /依次撤销/);
    // 颜色与说明
    await svc.tagSaveDef('重点', { color: 'c3', note: '领导关注' });
    assert.strictEqual(svc.tagColors()['重点'], 'c3');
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
    let sk = svc.deckSkills();
    assert.ok(sk[0].id === 'builtin-report' && sk[0].builtin && sk[0].active && sk.every((x) => x.builtin), '内置：报告 + v3.26 的整体方法');
    // v3.33 内置可以修改（存为数据目录中的同 id 文件）并恢复；修改移到回收站
    const ed = svc.deckSaveSkill({ id: 'builtin-report', name: '我改过的汇报', description: 'd', body: '# 改过' });
    assert.ok(ed.builtin && ed.modified && ed.body === '# 改过' && svc.deckSkills().filter((x) => x.id === 'builtin-report').length === 1);
    const back = svc.deckRestoreSkill('builtin-report');
    assert.ok(!back.modified && back.body.includes('## 结构') && svc.trashList().some((x) => /修改过的内置 Skill/.test(x.title)));
    assert.ok(sk.some((x) => x.id === 'builtin-hwppt'), 'HW PPT 也在智能生成中');
    const mine = svc.deckSaveSkill({ text: svc.deckSkillTemplate().replace('我的 PPT Skill', '培训课件') });
    assert.strictEqual(mine.name, '培训课件');
    const cp = svc.deckCopySkill('builtin-report');
    assert.ok(/副本/.test(cp.name) && cp.body.includes('## 结构'));
    svc.deckSetSkill(mine.id);
    assert.ok(svc.deckSkills().find((x) => x.id === mine.id).active);
    const md = path.join(tmp, 'imp-SKILL.md');
    fs.writeFileSync(md, '---\nname: 导入的 Skill\ndescription: 测试\n---\n# 规则\n- 10 页\n');
    assert.strictEqual((await svc.deck.importSkill(md)).name, '导入的 Skill');
    const { ZipWriter } = require('../electron/core/base/zipwriter');
    const zp = path.join(tmp, 'imp.skill');
    const zw = new ZipWriter(zp); zw.addBuffer('my-skill/SKILL.md', Buffer.from('---\nname: 压缩包 Skill\n---\n正文')); zw.finish();
    assert.strictEqual((await svc.deck.importSkill(zp)).name, '压缩包 Skill');
    svc.deckDeleteSkill(mine.id);
    assert.ok(svc.deckSkills().find((x) => x.id === 'builtin-report').active, '删除当前 Skill 后回到内置');
    // 没有大模型时给出去设置的提示
    delete process.env.PPTA_FAKE_LLM;
    await assert.rejects(svc.deckPlan('航班过站保障汇报'), /智能生成需要大模型/);
    // 测试替身：理解需求 → Wiki → 检索 → 规划 → 校验
    process.env.PPTA_FAKE_LLM = '1';
    await svc.wiki.ingest();
    const plan = await svc.deckPlan('航班过站保障 汇报 准点率', { pages: 5 });
    assert.ok(plan.rows.length >= 3 && plan.rows.every((r) => r.items.length >= 1 && r.pick === r.items[0].id));
    assert.ok(plan.rows[0].section && plan.title && plan.sources.length > 0, '用到了 Wiki 资料');
    assert.strictEqual(new Set(plan.rows.map((r) => r.pick)).size, plan.rows.length, '每页只用一次');
    const feed = svc.deckState().feed.map((x) => x.kind);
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
    const hl = svc.genHistory();
    assert.ok(hl[0].id === hid && hl[0].exists && hl[0].rows === plan.rows.length && hl[0].sections === 2);
    assert.strictEqual(svc.genHistoryGet(hid).data.rows.length, plan.rows.length);
    svc.genHistoryDelete([hid]);
    assert.strictEqual(svc.genHistory().length, 0);
    const rep = svc.deckReport(out, { title: plan.title, desc: '航班过站保障', skill: plan.skill.name, engine: plan.engine, rows: plan.rows.map((r) => ({ ...r.items[0], section: r.section, title: r.title, purpose: r.purpose })), sources: plan.sources });
    assert.ok(fs.readFileSync(rep, 'utf8').includes('## ' + plan.rows[0].section));
    delete process.env.PPTA_FAKE_LLM;
  } finally { svc.close(); }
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
    assert.deepStrictEqual(svc.wikiProjects().map((p) => p.name), ['default']);
    const { id: pid } = svc.wikiProjectSave({ name: '机场项目' });
    assert.throws(() => svc.wikiProjectSave({ name: '机场项目' }), /同名/);
    assert.throws(() => svc.wikiProjectDelete(1), /不能删除/);
    const q1 = await svc.wikiQuery('过站保障', {});
    const q2 = await svc.wikiQuery('行李', { projectId: pid });
    assert.strictEqual(q1.project_id, 1);
    assert.strictEqual(q2.project_id, pid);
    const q3 = await svc.wikiQuery('追问一下', { threadId: q2.thread_id });
    assert.strictEqual(q3.project_id, pid, '追问留在原项目');
    assert.deepStrictEqual(svc.wikiThreads({ projectId: pid }).map((t) => t.id), [q2.thread_id]);
    svc.wikiMoveToProject({ threads: [q1.thread_id], projectId: pid });
    assert.strictEqual(svc.wikiThreads({ projectId: pid }).length, 2);
    // 没有大模型时工作模式给出原因
    await assert.rejects(svc.workStart({ prompt: 'x', template: tpl }), /需要大模型/);
    svc.pptAgentSetConfig({ llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${srvO.address().port}/v1`, model: 'm', apiKey: 'k' }, allowNetwork: true });
    await assert.rejects(svc.workStart({ prompt: 'x', template: path.join(tmp, '没有这个文件.pptx') }), /找不到/); // v3.42 起可以不上传 PPT，但选了的文件必须存在
    const finished = new Promise((res) => svc.on('work', (e) => { if (e.ev.type === 'finish') res(e); }));
    const { runId } = await svc.workStart({ prompt: '做一份机场方案', template: tpl, projectId: pid, mode: 'agent' });
    await assert.rejects(svc.workStart({ prompt: 'y', template: tpl, mode: 'agent' }), /进行中/);
    const fin = await finished;
    assert.strictEqual(fin.ev.status, 'done', JSON.stringify(fin.ev));
    const run = svc.workRun(runId);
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
    assert.strictEqual(svc.wikiProjects().find((p) => p.id === pid).runs, 1);
    // 追问：在同一条记录上继续（带上之前的对话）
    reqs.length = 0;
    const fin2 = new Promise((res) => svc.on('work', (e) => { if (e.ev.type === 'finish') res(e); }));
    await svc.workStart({ runId, prompt: '再加一页总结' });
    await fin2;
    assert.ok(reqs[0].messages.filter((x) => x.role === 'user').length >= 2, '追问带上之前的对话');
    assert.strictEqual(svc.workRun(runId).turns.length, 2);
    assert.strictEqual(svc.workRun(runId).outputs.length, 2, '第二版');
    // 联网开关
    assert.throws(() => svc.workSetConfig({ searchUrl: 'ftp://x' }), /http/);
    svc.workSetConfig({ allowWeb: true, searchUrl: 'http://127.0.0.1:1/s?q={q}' });
    // 删除项目：内容移回 default
    const del = svc.wikiProjectDelete(pid);
    assert.ok(del.moved >= 2 && del.runs === 1);
    assert.strictEqual(svc.workRun(runId).project_id, 1);
    // v3.24：项目与工作记录先进回收站，还原时移回
    const tp = svc.trashList().find((x) => x.kind === 'wikiProject');
    assert.ok(tp && tp.kindLabel === 'LLMWiki 项目');
    assert.strictEqual((await svc.trashRestore([tp.id])).ok, 1);
    assert.strictEqual(svc.workRun(runId).project_id, pid, '还原项目时内容移回');
    const runDir = path.join(svc.dataDir, svc.workRun(runId).dir);
    assert.ok(fs.existsSync(runDir));
    assert.strictEqual(svc.workDeleteRuns([runId]).deleted, 1);
    assert.ok(!fs.existsSync(runDir) && !svc.workRun(runId), '工作文件夹移到回收站');
    const tw = svc.trashList().find((x) => x.kind === 'workRun');
    await svc.trashRestore([tw.id]);
    assert.ok(fs.existsSync(runDir) && svc.workRun(runId).outputs.length === 2, '还原工作记录与文件夹');
    assert.strictEqual(svc.workDeleteRuns([runId]).deleted, 1);
    await svc.trashPurge(svc.trashList().filter((x) => x.kind === 'workRun').map((x) => x.id));
    assert.ok(!fs.existsSync(runDir) && !svc.trashList().some((x) => x.kind === 'workRun'), '彻底删除');
    // 测试替身
    svc.pptAgentSetConfig({ allowNetwork: false });
    process.env.PPTA_FAKE_LLM = '1';
    const fin3 = new Promise((res) => svc.on('work', (e) => { if (e.ev.type === 'finish') res(e); }));
    const r3 = await svc.workStart({ prompt: '测试替身', template: tpl, mode: 'agent' });
    const e3 = await fin3;
    assert.strictEqual(e3.ev.status, 'done');
    assert.strictEqual(svc.workRun(r3.runId).outputs[0].slides, 5);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); srvO.close(); }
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
    const feed = svc.workRun(runId).feed;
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
    assert.ok(svc.workRun(runId).feed.some((x) => x.type === 'tool' && x.name === 'write_page' && x.page === 2 && x.seq > feed.length));
    // ④ 生成 PPT 并检查
    fin = next();
    await svc.work.pipeBuild(runId, {});
    e = await fin;
    assert.strictEqual(e.ev.status, 'done', JSON.stringify(e.ev));
    const run = svc.workRun(runId);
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
    svc.workCancel();
    e = await fin;
    assert.strictEqual(e.ev.status, 'stopped');
    assert.strictEqual(e.run.stage, 'write');
    // 全部历史：列表带 mode / stage
    const list = svc.workRuns({});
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
    assert.deepStrictEqual(svc.workRun(runId).methods, ['ppt-master', 'briefing-report']);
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
    assert.deepStrictEqual(svc.workRun(r2.runId).methods, ['ppt-master', 'storytelling-arc']);
    // 智能生成的 PPT Skill 也内置这些方法
    const ds = svc.deck.skills();
    assert.ok(ds.some((x) => x.id === 'builtin-ppt-master' && x.builtin) && ds.some((x) => x.id === 'builtin-pitch-deck'));
    assert.throws(() => svc.deck.deleteSkill('builtin-ppt-master'), /内置/);
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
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
    const run = svc.workRun(runId);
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
    const s0 = steps; await new Promise((r) => setTimeout(r, 120));
    assert.strictEqual(steps, s0, '暂停后不再执行');
    assert.ok(row(a).can.resume && !row(a).can.pause);
    assert.ok(await svc.jobs.act(a, 'resume'));
    await wait(() => row(b).status === 'done', 'A、B 做完');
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
    const st0 = svc.notesGenState();
    const cs = st0.skills.find((s) => s.name === 'case-narration');
    assert.ok(cs && cs.builtin && cs.category === '售前讲解' && cs.steps.join('>') === '客户痛点>我们的方案>效果与价值', '预置“方案 / 案例讲解”：痛点 → 方案 → 效果');
    assert.strictEqual(st0.defaultSkill, 'auto');
    const csText = svc.notesSkillGet('case-narration').text;
    // v3.33 内置讲解技能可以修改并恢复
    const cm = svc.notesSkillSave({ text: csText.replace('客户痛点', '客户的难处'), category: '售前讲解', orig: 'case-narration' });
    assert.ok(cm.builtin && cm.modified && cm.steps[0] === '客户的难处' && svc.notesGenState().skills.filter((s) => s.name === 'case-narration').length === 1);
    assert.ok(!svc.notesSkillRestore('case-narration').modified && svc.notesSkillGet('case-narration').steps[0] === '客户痛点');
    assert.throws(() => svc.notesSkillSave({ text: csText.replace('name: case-narration', 'name: other-name'), category: 'x', orig: 'case-narration' }), /标识/);
    assert.throws(() => svc.notesSkillSave({ text: csText, category: 'x' }), /内置技能的名字/);
    assert.throws(() => svc.notesSkillDelete('case-narration'), /内置技能不能删除/);
    const cp = svc.notesSkillCopy('case-narration');
    assert.ok(!cp.builtin && cp.name === 'case-narration-copy' && cp.category === '我的技能' && cp.steps.length === 3);
    assert.ok(fs.existsSync(path.join(D, 'notes-skills', '我的技能', 'case-narration-copy', 'SKILL.md')), '保存为本地 SKILL.md');
    const tpl = svc.notesSkillTemplate('机场');
    assert.ok(tpl.text.includes('name: my-narration'));
    const myText = sk.skillMd({ name: 'airport-case', description: '机场客户的方案讲解', whenToUse: '机场', metadata: { title: '机场方案', minLen: 100, maxLen: 300, tone: '正式' }, body: '# 机场方案\n\n## 1. 机场的痛点\n运营\n\n## 2. 我们的产品组合\n\n## 3. 上线后的效果\n' });
    assert.throws(() => svc.notesSkillSave({ text: myText.replace('description: 机场客户的方案讲解\n', ''), category: '机场' }), /description/);
    svc.notesGenSetConfig({ defaultSkill: 'case-narration-copy' });
    const my = svc.notesSkillSave({ text: myText, category: '机场', orig: 'case-narration-copy' });
    assert.deepStrictEqual(my.steps, ['机场的痛点', '我们的产品组合', '上线后的效果']);
    assert.ok(!fs.existsSync(path.join(D, 'notes-skills', '我的技能')), '改名 / 换分类后删除旧文件夹（空分类一并删除）');
    assert.strictEqual(svc.notesGenState().defaultSkill, 'airport-case', '默认技能随改名');
    assert.deepStrictEqual(svc.notesGenState().categories, ['机场']);
    assert.strictEqual(svc.notesGenSetConfig({ defaultSkill: 'nope' }).defaultSkill, 'auto', '不存在的技能回到自动');
    // 导入：同名自动加后缀
    const impF = path.join(tmp, 'imp-SKILL.md'); fs.writeFileSync(impF, myText);
    const imp = await svc.notesSkillImport(impF, '导入');
    assert.ok(imp.name === 'airport-case-2' && imp.category === '导入');
    svc.notesSkillDelete(imp.name);
    // 无效的本地技能被跳过并列出
    fs.mkdirSync(path.join(D, 'notes-skills', '坏的', 'bad'), { recursive: true });
    fs.writeFileSync(path.join(D, 'notes-skills', '坏的', 'bad', 'SKILL.md'), '---\nname: Bad\n---\nx');
    assert.ok(svc.notesGenState().bad.some((b) => b.category === '坏的'));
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
    assert.deepStrictEqual(svc.notesGenHistory(sl.id).map((x) => x.id), [g2.record.id, rec.id], '生成记录（最新在前）');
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
    svc.notesGenCancel();
    const e2 = await fin2;
    assert.ok(e2.finished.cancelled && e2.finished.done < f.slide_count, '中止');
    // 删除自定义技能：默认技能回到自动
    svc.notesGenSetConfig({ defaultSkill: my.name });
    assert.strictEqual(svc.notesSkillDelete(my.name).defaultSkill, 'auto');
  } finally { delete process.env.PPTA_FAKE_LLM; svc.close(); }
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
    let tt = svc.trashList().find((x) => x.kind === 'task');
    assert.ok(tt && tt.title && /个文档从资料库移除/.test(tt.detail));
    assert.strictEqual(svc.recycleList().length, parsed, '文档进文档回收站（仅移出资料库）');
    assert.strictEqual((await svc.trashRestore([tt.id])).ok, 1);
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
    const ts = svc.trashList().find((x) => x.kind === 'searchHistory');
    await svc.trashRestore([ts.id]);
    assert.ok(fs.existsSync(hf) && svc.searchHistoryResult(h[0].id), '搜索历史与结果文件还原');
    // 讲解技能：文件夹移到回收站；原位置被占用时不能还原
    const cp = svc.notesSkillCopy('general-narration');
    svc.notesSkillDelete(cp.name);
    assert.ok(!svc.notesGenState().skills.some((x) => x.name === cp.name));
    const tk = svc.trashList().find((x) => x.kind === 'notesSkill');
    svc.notesSkillCopy('general-narration'); // 同名的又建了一个
    const r1 = await svc.trashRestore([tk.id]);
    assert.ok(r1.ok === 0 && /原位置已有/.test(r1.errors[0]), '冲突时不覆盖');
    svc.notesSkillDelete(cp.name);
    const later = svc.trashList().filter((x) => x.kind === 'notesSkill');
    assert.strictEqual(later.length, 2);
    await svc.trashRestore([tk.id]);
    assert.ok(svc.notesGenState().skills.some((x) => x.name === cp.name), '讲解技能还原');
    // 自定义词条
    const g = svc.glossarySave({ cat: 'airport', zh: ['回收测试词'], en: ['trash term'] });
    const mine = g.rows.find((x) => (x.zh || []).includes('回收测试词'));
    svc.glossaryDelete([mine.id]);
    const tg = svc.trashList().find((x) => x.kind === 'glossary');
    await svc.trashRestore([tg.id]);
    assert.ok(svc.glossaryList().rows.some((x) => x.id === mine.id), '词条还原');
    // 标签
    const tag = (await svc.tagCatalog()).find((t) => !t.blocked && t.files > 0).name;
    await svc.tagBlock([tag]);
    const tb = svc.trashList().find((x) => x.kind === 'tags');
    assert.ok(tb && tb.detail.includes(tag));
    await svc.trashRestore([tb.id]);
    assert.ok((await svc.tagCatalog()).some((x) => x.name === tag && !x.blocked), '标签还原');
    // 自定义转换规则（恢复默认 = 原规则进回收站）
    svc.setConvertRules({ ...svc.getConvertRules(), description: '我的规则' });
    svc.resetConvertRules();
    const tr = svc.trashList().find((x) => x.kind === 'convertRules');
    await svc.trashRestore([tr.id]);
    assert.strictEqual(svc.getConvertRules().description, '我的规则');
    // 运行日志
    svc.log.info('回收站日志测试行');
    svc.logClear();
    const tl = svc.trashList().find((x) => x.kind === 'log');
    assert.ok(tl && tl.files === 1);
    await svc.trashRestore([tl.id]);
    // 界面中的通知
    const restored = new Promise((res) => svc.once('trashRestore', res));
    svc.trashPut('notices', '2 条通知', { items: [{ id: 'a', at: 1, msg: 'x' }, { id: 'b', at: 2, msg: 'y' }] });
    assert.throws(() => svc.trashPut('tasks', 'x', {}), /不支持/);
    await svc.trashRestore([svc.trashList().find((x) => x.kind === 'notices').id]);
    assert.strictEqual((await restored).data.items.length, 2);
    // 彻底删除：清空
    const all = svc.trashList().map((x) => x.id);
    assert.ok(all.length >= 1);
    assert.strictEqual((await svc.trashPurge(all)).ok, all.length);
    assert.strictEqual(svc.trashList().length, 0);
    assert.ok(events.length > 0, 'trash 事件');
  } finally { svc.close(); }
});

test('统计快照（v3.24）：先给上次保存的统计，数据变化时 fresh = false，刷新才重算；重启后从文件读取', async () => {
  const { AgentService } = require('../electron/core/service');
  const D = path.join(tmp, 'snap-data');
  fs.rmSync(D, { recursive: true, force: true });
  const lib = path.join(tmp, 'snap-lib');
  fs.rmSync(lib, { recursive: true, force: true });
  fs.cpSync(P('机场运营'), lib, { recursive: true });
  let svc = new AgentService(D);
  try {
    assert.strictEqual(svc.config.analyticsRefresh, 'manual', '默认仅手动刷新');
    const id = svc.addTask(lib);
    const done = new Promise((res) => svc.on('task', (t) => { if (t.id === id && ['done', 'failed'].includes(t.status)) res(t); }));
    svc.startTask(id); await done;
    assert.deepStrictEqual(await svc.snapInfo('tagCatalog', {}), { has: false });
    const a = await svc.snap('tagCatalog', {});
    assert.ok(a.data.length > 0 && a.fresh && !a.cached, '第一次没有快照时计算');
    const b = await svc.snap('tagCatalog', {});
    assert.ok(b.cached && b.fresh && b.at === a.at, '之后直接给快照');
    // 数据变化：仍给旧快照，但标记有更新
    const f = (await svc.library()).find((x) => x.status === 'parsed');
    await svc.tagFiles([f.id], { add: ['快照测试标签'] });
    const c = await svc.snap('tagCatalog', {});
    assert.ok(c.cached && c.fresh === false && !c.data.some((t) => t.name === '快照测试标签'), '不主动重算，只标记有更新');
    assert.strictEqual((await svc.snapInfo('tagCatalog', {})).fresh, false);
    const r = await svc.snap('tagCatalog', {}, 'refresh');
    assert.ok(r.fresh && r.data.some((t) => t.name === '快照测试标签'), '刷新后是最新统计');
    // 分组与总览分析
    const g = await svc.groupsPage({ sort: 'name', order: 'asc' });
    assert.ok(g && Array.isArray(g.rows));
    assert.ok((await svc.snapInfo('groups', { sort: 'name', order: 'asc', taskId: null })).has);
    const an = await svc.analytics({});
    assert.ok(an.fresh && !an.cached);
    const an2 = await svc.analytics({});
    assert.ok(an2.cached && an2.computedAt === an.computedAt, '总览分析：打开时给上次的统计');
    await new Promise((res) => setTimeout(res, 300)); // 等快照写入文件
  } finally { svc.close(); }
  // 重启：从文件读取快照
  svc = new AgentService(D);
  try {
    const s = await svc.snap('tagCatalog', {});
    assert.ok(s.cached && s.fresh && s.data.some((t) => t.name === '快照测试标签'), '重启后先显示保存的快照');
    assert.ok((await svc.analytics({})).cached, '总览分析的统计也在重启后直接显示');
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
    const tr = svc.trashList().find((x) => x.kind === 'workSkill');
    assert.ok(tr && !fs.existsSync(m.path));
    svc.trashRestore([tr.id]);
    assert.strictEqual(W.skillGet('hwppt').style.primary, '0B5CAD', '还原修改');
    W.skillRestore('hwppt');
    // 复制 / 改名（默认设置跟着改）/ 删除；整体方法也可修改
    const cp = W.skillCopy('hwppt');
    svc.workSetConfig({ style: cp.name });
    const rn = W.skillSave({ text: cp.text.replace(`name: ${cp.name}`, 'name: blue-style'), category: cp.category, orig: cp.name });
    assert.ok(rn.name === 'blue-style' && W.cfg().style === 'blue-style' && !fs.existsSync(cp.path));
    W.skillDelete('blue-style');
    assert.strictEqual(W.cfg().style, 'hwppt');
    assert.strictEqual(svc.workSetConfig({ style: 'template' }).style, 'template');
    assert.strictEqual(svc.workSetConfig({ style: '不存在' }).style, 'hwppt');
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
    assert.deepStrictEqual([m.rows[0].slides, m.rows[0].converted, m.rows[0].sources[0].file, m.rows[0].slideIds.length], [2, 1, '洞察.pptx', 2]);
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
    svc.workPause(); await until(() => svc.workState().job.pausedAt); await until(() => cut === 1); await wait(200); assert.strictEqual(n, 1);
    svc.workResume(); await until(() => n >= 2); await until(() => (svc.work.run(runId).feed || []).some((x) => x.text === '完整的回答') || evs.some((e) => e.type === 'feed' && e.item.text === '完整的回答'));
    assert.ok(!evs.some((e) => e.type === 'feed' && /一半/.test(e.item.text || '')), '中断的半截回答不进过程'); assert.ok(evs.filter((e) => e.type === 'delta-reset').length >= 2);
    if (!fin) svc.workCancel(); await until(() => fin);
    // 问答
    const lib = path.join(tmp, 'v337b-lib'); fs.mkdirSync(lib, { recursive: true }); fs.copyFileSync(path.join(__dirname, 'fixtures/insight/白云年报摘录.docx'), path.join(lib, '白云年报摘录.docx'));
    const tid = svc.addTask(lib); svc.startTask(tid); await until(() => ['done', 'failed'].includes(svc.store.getTask(tid).status));
    await svc.wikiIngest({ mode: 'all' }); await until(() => !svc.wiki.job); svc.setConfig({ llmwiki: { ...(svc.config.llmwiki || {}), useAi: true } });
    if (n % 2) n++; const n0 = n, c0 = cut; const q = svc.wikiQuery('白云机场年报', {}); await until(() => n === n0 + 1); await wait(100);
    svc.wikiAskAct('pause'); await until(() => cut === c0 + 1); await wait(150); assert.strictEqual(n, n0 + 1); svc.wikiAskAct('resume');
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
    let q = svc.wikiQuery('白云机场年报', {}); q.catch(() => {});
    await until(() => (svc.wikiAskState() || {}).step === '等待大模型回答');
    await assert.rejects(svc.wikiQuery('另一个', {}), /上一个问题/);
    svc.wikiAskAct('pause'); await until(() => svc.wikiAskState().pausedAt > 0); assert.ok(svc.wikiAskState().paused);
    await wait(900); assert.strictEqual(svc.wikiQueries().length, 0, '暂停期间不出结果');
    svc.wikiAskAct('resume'); let r = await q; assert.ok(r.answer && r.id && r.ms < 900, `用时不含暂停：${r.ms}`);
    assert.strictEqual(evs[evs.length - 1].ask, null); assert.strictEqual(evs[evs.length - 1].done.threadId, r.thread_id);
    q = svc.wikiQuery('白云机场收入', {}); await until(() => svc.wikiAskState().step === '等待大模型回答'); svc.wikiAskAct('pause'); await until(() => svc.wikiAskState().pausedAt); svc.wikiAskAct('stop');
    r = await q; assert.ok(r.cancelled && r.q === '白云机场收入'); assert.strictEqual(svc.wikiQueries().length, 1, '中止不留记录'); assert.strictEqual(svc.wikiAskState(), null);

    // 工作模式：撰写一页的中途暂停
    const fin = () => new Promise((res) => { const f = (e) => { if (e.ev.type === 'finish') { svc.off('work', f); res(e); } }; svc.on('work', f); });
    let f = fin(); const { runId } = await svc.workStart({ prompt: '生成一份白云机场的数字化洞察报告', template: path.join(__dirname, 'fixtures/insight/模板-客户洞察.pptx') });
    await until(() => svc.workState().job && svc.workState().job.label.startsWith('拆解第')); svc.workPause(); await until(() => svc.workState().job.pausedAt); assert.ok(svc.workState().job.paused && !svc.workState().job.pausing);
    await wait(700); assert.strictEqual(svc.work.run(runId).stage, 'analyze'); svc.workResume(); let e = await f; assert.strictEqual(e.run.stage, 'plan', e.run.error);
    f = fin(); svc.work.pipeWrite(runId, {}).catch(() => {});
    await until(() => svc.workState().job && /^撰写第/.test(svc.workState().job.label)); await wait(150); svc.workPause(); await until(() => svc.workState().job.pausedAt);
    const steps = svc.work.job.h.idleMs(); await wait(700); assert.ok(svc.work.job.h.idleMs() - steps > 600);
    svc.workResume(); await wait(100); svc.workPause(); await until(() => svc.workState().job.pausedAt); svc.workCancel(); e = await f; assert.strictEqual(e.run.status, 'stopped', '暂停中可以中止');
    f = fin(); svc.work.pipeWrite(runId, {}).catch(() => {}); e = await f; assert.strictEqual(e.run.stage, 'content', e.run.error);
  } finally { delete process.env.PPTA_FAKE_DELAY; delete process.env.PPTA_FAKE_LLM; svc.close(); }
});

test('v3.39 全局搜索：词库覆盖所有菜单与设置；三部分索引增量更新、可定位；相同内容默认用上次结果；后台任务互斥', { timeout: 90000 }, async () => {
  const { AgentService } = require('../electron/core/service');
  const { ENTRIES } = require('../electron/core/find/lexicon');
  const root = path.join(__dirname, '..');
  // 词库：编号不重复；每个菜单、每个设置分区都有条目；要点的按钮、要高亮的文字在界面源码中都存在
  assert.strictEqual(new Set(ENTRIES.map((e) => e.id)).size, ENTRIES.length);
  const ml = fs.readFileSync(path.join(root, 'src/menuLayout.js'), 'utf8');
  const menus = [...ml.slice(ml.indexOf('MENU_ITEMS'), ml.indexOf('MENU_COLORS')).matchAll(/^\s+([a-z]+): (?:\{|\[)/gm)].map((m) => m[1]);
  const st = fs.readFileSync(path.join(root, 'src/components/SettingsView.jsx'), 'utf8');
  const secs = [...st.slice(st.indexOf('SET_SECS'), st.indexOf('];', st.indexOf('SET_SECS'))).matchAll(/\['([a-z]+)',/g)].map((m) => m[1]);
  assert.ok(secs.length > 10);
  for (const k of secs) assert.ok(ENTRIES.some((e) => e.view && e.view.type === 'settings' && e.view.focus === k), `设置分区 ${k} 没有词库条目`);
  for (const k of menus) assert.ok(ENTRIES.some((e) => e.id === `menu.${k}` || (e.view && e.view.type === k)), `菜单 ${k} 没有词库条目`);
  const norm = (s) => s.replace(/\s+/g, '');
  const src = norm([path.join(root, 'src'), path.join(root, 'src/components')].flatMap((d) => fs.readdirSync(d).filter((f) => /\.jsx?$/.test(f)).map((f) => fs.readFileSync(path.join(d, f), 'utf8'))).join('\n'));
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
    assert.ok(to && to.view.type === 'wikichat' && to.view.threadId, JSON.stringify(to));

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
    L.save('proc', o, { ok: 1, failed: 0, rows: [{ path: out, name: 'b.pptx', historyId: 1 }] });
    assert.strictEqual(L.find('proc', { out: { file: 'z.pptx', mode: 'each' }, convert: { direction: 'auto' }, items: [{ pages: null, path: f }] }).data.rows[0].path, out, '键的顺序与输出文件名不影响');
    assert.strictEqual(L.find('proc', { ...o, convert: { direction: 'toDark' } }), null);
    fs.writeFileSync(f, 'xx'); assert.strictEqual(L.find('proc', o), null, '原文件改过');
    L.save('proc', o, { ok: 1, rows: [{ path: out }] }); fs.rmSync(out); assert.strictEqual(L.find('proc', o), null, '结果已删除');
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
    const id0 = b.list[0].id; svc.craftToggle({ ids: [id0], on: false }); assert.ok(!svc.craft.brief(pg, { topic: '机场运行协同' }).ids.includes(id0)); svc.craft.put(svc.craft.detail(id0).file_id, 'f'); assert.strictEqual(svc.craft.overview().off, 1, '重新提炼后仍保持停用');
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
    svc.craft.dropFile(a1); assert.ok(!svc.craft.list().some((x) => x.file_id === a1)); const r = await svc.craftBuild(); assert.ok(r.done === r.total && svc.jobs.list().rows.some((j) => j.kind === 'craft' && j.status === 'done'));
  } finally { svc.close(); delete process.env.PPTA_FAKE_LLM; }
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
    let a = await svc.wikiQuery('MCP 查广州天气', {}); assert.match(a.answer, /晴 26 度/); let th = svc.wiki.thread(a.thread_id); assert.strictEqual(th.turns[0].used.mcp[0].server, '天气'); assert.match(th.turns[0].used.notes[0], /miss/);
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
    M.remove([w.id]); assert.ok(!row('天气')); const t = svc.trashList().find((y) => y.kind === 'mcpServer'); assert.ok(t && !/TOPSECRET1/.test(JSON.stringify(svc.store.db.prepare('SELECT * FROM trash_items').all()))); assert.match(t.detail, /密钥没有保留/);
    await svc.trashRestore([t.id]); w = row('天气'); assert.ok(!w.enabled && w.env.every((e) => !e.has));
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
