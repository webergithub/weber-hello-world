'use strict';
// 收资料：解析 PPT / Word / PDF、视频字幕、图片按需读取、乱码修复
const { test, assert, fs, path, execFileSync, tmp, P } = require('./helpers');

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

test('Markdown 只保留文字，不含图片', async () => {
  const { parsePptx } = require('../electron/core/collect/pptx');
  const { slideToMd } = require('../electron/core/collect/markdown');
  const r = await parsePptx(P('技术方案', '数字孪生机场_图片背景.pptx'), { mediaDir: tmp });
  for (const s of r.slides) assert.ok(!/!\[/.test(slideToMd(s)));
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
