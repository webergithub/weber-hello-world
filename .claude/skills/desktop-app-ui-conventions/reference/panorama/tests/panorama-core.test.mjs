// node --test tests/panorama-core.test.mjs   （在项目中运行：PANORAMA_CORE=项目里 panorama-core.js 的路径）
// 检查数据契约（留白、refs 过滤、解析容错）、模拟引擎、任务定义和四种导出格式（缺少的库会跳过对应格式）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(pathToFileURL(path.resolve(process.env.PANORAMA_CORE || path.join(here, '../server/panorama-core.js'))).href);
const { defineDomain, panoramaTask, parsePanorama, normalize, collectRefs, mockPanorama, toMarkdown, exportPanorama } = core;

const items = [{ id: 1, title: 'Cloud migration to a hybrid data centre', summary: '' }, { id: 2, title: 'New customer sales portal', summary: '' }];

test('parse: tolerant input, unknown modules are left blank, invalid status → unknown', () => {
  const d = parsePanorama('noise {"overview":"o","business":[{"id":"b1","name":"A","status":"known","desc":"x","facts":[{"text":"f","refs":["1",2]}]},{"name":"B","status":"weird","desc":"guess","facts":["g"]}],"ict":[{"id":"t1","layer":"L","name":"C","status":"partial"}],"comments":[{"level":9,"text":"c","refs":[1]}]} tail');
  assert.equal(d.business[0].facts[0].refs.join(), '1,2');
  assert.equal(d.business[1].status, 'unknown'); assert.equal(d.business[1].desc, ''); assert.equal(d.business[1].facts.length, 0);
  assert.equal(d.ict[0].status, 'unknown', 'partial without desc or facts is downgraded');
  assert.equal(d.comments[0].level, 2); assert.deepEqual(d.gaps, []);
});

test('normalize: refs limited to valid ids, duplicate module ids dropped', () => {
  const d = normalize({ business: [{ id: 'b', name: 'x', status: 'known', desc: 'd', facts: [{ text: 't', refs: [1, 99] }] }, { id: 'b', name: 'dup' }], ict: [], comments: [{ level: 1, scope: '', text: 'c', refs: [99, 2] }] }, new Set([1, 2]));
  assert.equal(d.business.length, 1); assert.deepEqual(d.business[0].facts[0].refs, [1]); assert.deepEqual(d.comments[0].refs, [2]);
  assert.deepEqual([...collectRefs(d)].sort(), [1, 2]);
});

test('domain + task + mock: skeleton, confirmed only when the material mentions it', () => {
  const domain = defineDomain({ role: '测试分析师', subject: '测试对象', layers: ['层一', '层二'] });
  const task = panoramaTask(domain);
  assert.match(task.system, /测试分析师/); assert.match(task.system, /层一 \/ 层二/);
  assert.match(task.user({ topic: 'X', items, lang: 'en' }), /\[1\][\s\S]*English/);
  const m = mockPanorama({ topic: 'X', items }, domain);
  assert.ok(m.ict.some((x) => x.status !== 'unknown') && m.ict.some((x) => x.status === 'unknown'));
  for (const x of [...m.business, ...m.ict].filter((y) => y.status === 'unknown')) { assert.equal(x.desc, ''); assert.equal(x.facts.length, 0); }
  assert.deepEqual(task.parse(JSON.stringify(m)).business.map((x) => x.id), m.business.map((x) => x.id));
});

test('export: md / html / docx / pptx', async () => {
  const data = mockPanorama({ topic: 'X', items, lang: 'en' });
  const view = { title: 'X', data, items: { 1: { title: 'Cloud', url: 'https://example.com/1', source: 'Site' } }, lang: 'en', engine: 'mock', updatedAt: '2026-12-10T08:00:00Z' };
  assert.match(toMarkdown(view), /# X · Business & ICT Panorama[\s\S]*\[Site\]\(https:\/\/example.com\/1\)/);
  for (const [fmt, magic] of [['md', null], ['html', '<!doctype'], ['docx', 'PK'], ['pptx', 'PK']]) {
    let buf; try { buf = await exportPanorama(view, fmt); } catch (e) { if (/Cannot find (module|package)/.test(e.message)) { console.log(`# skip ${fmt}: ${e.message.split('\n')[0]}`); continue; } throw e; }
    assert.ok(buf.length > 100, fmt); if (magic) assert.equal(buf.subarray(0, magic.length).toString(), magic, fmt);
  }
  await assert.rejects(exportPanorama({ ...view, data: null }, 'md'));
});
