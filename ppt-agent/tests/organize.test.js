'use strict';
// 整理：去重、标签、相似分组、页面关联、统计快照
const { test, assert, fs, path, tmp, P } = require('./helpers');

test('相似标题归一化', () => {
  const { normTitle } = require('../electron/core/organize/similarity');
  assert.strictEqual(normTitle('航班过站保障Turnaround_白底.pptx'), normTitle('航班过站保障Turnaround_v2(副本).pptx'));
  assert.strictEqual(normTitle('Smart Airport AI Platform_dark.pptx'), normTitle('Smart Airport AI Platform_light.pptx'));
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
    await svc.utags.tagFiles([a.id, b.id], { add: ['重点项目'] });
    await svc.utags.tagFiles([a.id], { remove: [auto] });
    let fa = svc.store.getFile(a.id);
    assert.strictEqual(fa.tags[0], '重点项目', '手动标签排在前面');
    assert.deepStrictEqual(fa.manual_tags, ['重点项目']);
    assert.ok(!fa.tags.includes(auto), '去掉的自动标签不再显示');
    // 全库重算后仍保留
    await svc.afterLibraryChange(svc.log, '[测试]');
    fa = svc.store.getFile(a.id);
    assert.ok(fa.tags.includes('重点项目') && !fa.tags.includes(auto), '重新计算后手动修改仍然有效');
    let cat = await svc.utags.catalog();
    assert.strictEqual(cat.find((t) => t.name === '重点项目').manual, 2);
    assert.deepStrictEqual(svc.tagFileRows('重点项目').map((r) => r.id).sort(), [a.id, b.id].sort());
    // 重命名
    await svc.utags.rename('重点项目', '重点');
    assert.ok(svc.store.getFile(b.id).tags.includes('重点') && !svc.store.getFile(b.id).tags.includes('重点项目'));
    // 合并：把 b 的一个自动标签合并到“重点”
    const autoB = svc.store.getFile(b.id).auto_tags.find((t) => t !== auto);
    await svc.utags.rename([autoB], '重点');
    await svc.afterLibraryChange(svc.log, '[测试]');
    assert.ok(!svc.store.getFile(b.id).tags.includes(autoB), '合并后的自动标签以新名称显示');
    // 删除（屏蔽）后撤销
    const r = await svc.tagBlock(['重点']);
    assert.ok(!svc.store.getFile(a.id).tags.includes('重点'));
    await svc.utags.undo(r.opId);
    assert.ok(svc.store.getFile(a.id).tags.includes('重点'), '撤销删除');
    const ops = svc.utags.ops();
    assert.ok(ops.length >= 5 && ops[0].undone === 1);
    await assert.rejects(() => svc.utags.undo(ops[3].id), /依次撤销/);
    // 颜色与说明
    await svc.utags.saveDef('重点', { color: 'c3', note: '领导关注' });
    assert.strictEqual(svc.utags.colors()['重点'], 'c3');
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
    await svc.utags.tagFiles([f.id], { add: ['快照测试标签'] });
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
