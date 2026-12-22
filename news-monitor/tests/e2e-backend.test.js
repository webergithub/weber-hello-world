// End-to-end backend test against a local fixture website (no internet needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-test-'));
process.env.NM_DATA_DIR = tmp;
process.env.NM_AI_MOCK = '1';
process.env.NM_LOG_FILE = path.join(tmp, 'NewsMonitor.log');
process.env.NM_SETTINGS_FILE = path.join(tmp, 'NewsMonitor.settings.json');

import { createFixture } from './fixture-site.mjs';
const { fixture, site } = createFixture();

let api; let base; let server;
const call = async (method, p, body) => {
  const r = await fetch(api + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(`${method} ${p}: ${j.error}`); return j;
};
const waitRun = async (id) => { for (let i = 0; i < 300; i++) { const r = await call('GET', `/api/runs/${id}`); if (['done', 'failed', 'cancelled', 'paused'].includes(r.status)) return r; await new Promise((ok) => setTimeout(ok, 200)); } throw new Error('run timeout'); };

before(async () => {
  await new Promise((ok) => fixture.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${fixture.address().port}`;
  const mod = await import('../server/index.js');
  const { saveSettings } = await import('../server/settings.js');
  saveSettings({ crawl: { delayMs: 0, timeoutSec: 10, screenshots: !process.env.NM_NO_SHOTS }, schedule: { enabled: false } });
  server = mod.start(0);
  await new Promise((ok) => server.on('listening', ok));
  api = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { const { closeBrowser } = await import('../server/screenshot.js'); await closeBrowser(); server?.close(); fixture.close(); setTimeout(() => process.exit(0), 100).unref(); });

let topic; let sources;
test('create topic and AI-expand tracking terms', async () => {
  topic = await call('POST', '/api/topics', { input: '土航' });
  const ex = await call('POST', `/api/topics/${topic.id}/expand`, {});
  assert.ok(ex.terms.find((t) => t.term === 'Turkish Airlines'));
  assert.ok(ex.terms.find((t) => t.term === 'THY'));
  const r = await call('POST', `/api/topics/${topic.id}/terms`, { terms: ex.terms.map((t) => ({ ...t, origin: 'ai' })) });
  assert.equal(r.added, 6);
  const again = await call('POST', `/api/topics/${topic.id}/terms`, { terms: [{ term: 'turkish airlines' }] });
  assert.equal(again.added, 0, 'duplicate terms are ignored case-insensitively');
});

test('propose sources includes news search; add fixture sources', async () => {
  const pr = await call('POST', `/api/topics/${topic.id}/propose-sources`, {});
  assert.ok(pr.sources.some((s) => s.type === 'news_search' && s.url.includes('Turkish%20Airlines')));
  assert.ok(pr.sources.some((s) => s.type === 'linkedin'));
  // news searches ask for the last 7 days; the country's mainstream media, trade media and wires are searched by site
  const q = (u) => decodeURIComponent(new URL(u).searchParams.get('q') || '');
  assert.ok(pr.sources.filter((s) => s.type === 'news_search').every((s) => q(s.url).includes('when:7d')), 'recency window');
  const tr = pr.sources.find((s) => s.media_key === 'nat:TR:0#0');
  assert.ok(tr && q(tr.url).includes('site:hurriyet.com.tr') && /Türk Hava Yolları|THY/.test(q(tr.url)) && tr.lang === 'tr', JSON.stringify(tr));
  assert.ok(pr.sources.some((s) => s.media_key?.startsWith('ind:aviation#') && q(s.url).includes('site:simpleflying.com')), 'aviation trade media');
  assert.ok(pr.sources.some((s) => s.media_key === 'intl#0' && q(s.url).includes('site:reuters.com')), 'international wires');
  await call('POST', `/api/topics/${topic.id}/sources`, { sources: [
    { name: 'Fixture 官网', url: base + '/', type: 'official', site_map: true },
    { name: 'Fixture RSS', url: base + '/feed.xml', type: 'rss' },
    { name: 'Vendor', url: base + '/vendor/', type: 'vendor', keyword_filter: true },
    { name: 'LinkedIn', url: 'https://www.linkedin.com/company/turkish-airlines/', type: 'linkedin' },
  ] });
  sources = await call('GET', `/api/topics/${topic.id}/sources`);
  assert.equal(sources.length, 4);
});

test('baseline crawls pages, history, documents; respects robots; marks social restricted', async () => {
  const runRow = await call('POST', '/api/runs', { type: 'baseline', topicId: topic.id });
  const done = await waitRun(runRow.id);
  assert.equal(done.status, 'done', JSON.stringify(done));
  const items = await call('GET', `/api/items?topicId=${topic.id}&scope=baseline`);
  const urls = items.map((i) => i.url);
  assert.ok(urls.includes(base + '/news/a1'));
  assert.ok(urls.includes(base + '/news/old-2019'), 'sitemap history is included');
  assert.ok(!urls.some((u) => u.includes('/private')), 'robots.txt is respected');
  assert.ok(!urls.some((u) => u.includes('elsewhere.example')), 'stays on the site');
  const doc = items.find((i) => i.kind === 'doc');
  assert.ok(doc && doc.file_path.startsWith('ws:'), 'pdf referenced inside the task workspace');
  const docPath = (await call('GET', `/api/files/resolve?ref=${encodeURIComponent(doc.file_path)}`)).path;
  assert.ok(fs.existsSync(docPath) && docPath.endsWith(path.join('文档', 'Fixture 官网', 'annual-report.pdf')), `pdf saved with its original name in 文档/<来源>/ (${docPath})`);
  const srcs = await call('GET', `/api/topics/${topic.id}/sources`);
  assert.equal(srcs.find((s) => s.type === 'linkedin').status, 'restricted');
  const off = srcs.find((s) => s.name === 'Fixture 官网');
  assert.equal(off.status, 'ready'); assert.ok(off.summary.length > 0);
  assert.ok(off.watch_urls.some((w) => w.kind === 'feed'));
  const upd = await call('GET', `/api/items?topicId=${topic.id}&scope=updates`);
  assert.equal(upd.length, 0, 'baseline produces no updates');
});

test('daily check finds new article, page change, filters vendor noise, notifies, screenshots', async () => {
  site.extraNews.push({ slug: 'a3', title: 'Turkish Airlines orders new aircraft', body: 'Turkish Airlines (THY) signed an order today for new wide-body aircraft worth billions.' });
  site.homeExtra = '<p>Breaking: new lounge opening in Istanbul this winter season.</p><p>Second line of brand new content on the home page.</p><p>Third line of fresh information for travellers today.</p>';
  site.vendorExtra.push({ slug: 'v2', title: 'Vendor releases update', body: 'Nothing about any airline here at all, just software.' });
  site.vendorExtra.push({ slug: 'v3', title: 'Vendor and Turkish Airlines partner', body: 'Turkish Airlines selects vendor platform for its hybrid cloud.' });
  const runRow = await call('POST', '/api/runs', { type: 'check', topicId: topic.id });
  const done = await waitRun(runRow.id);
  assert.equal(done.status, 'done', JSON.stringify(done));
  const upd = await call('GET', `/api/items?topicId=${topic.id}&scope=updates`);
  const titles = upd.map((u) => u.title);
  assert.ok(titles.includes('Turkish Airlines orders new aircraft'), titles.join('|'));
  assert.ok(titles.includes('Vendor and Turkish Airlines partner'));
  assert.ok(!titles.includes('Vendor releases update'), 'keyword filter drops unrelated vendor news');
  assert.ok(upd.some((u) => u.kind === 'change'), 'home page change detected');
  const art = upd.find((u) => u.title === 'Turkish Airlines orders new aircraft');
  assert.ok(art.matched_terms.includes('THY'));
  assert.ok(art.summary.startsWith('【模拟摘要】'));
  if (!process.env.NM_NO_SHOTS) { const sp = art.screenshot_path && (await call('GET', `/api/files/resolve?ref=${encodeURIComponent(art.screenshot_path)}`)).path; assert.ok(sp && fs.existsSync(sp) && sp.includes(`${path.sep}截图${path.sep}`), 'screenshot saved into the workspace'); }
  const notes = await call('GET', '/api/notifications');
  assert.ok(notes.some((n) => n.category === '新动态' && n.target.itemId === art.id));
  assert.equal(upd.filter((u) => u.title === 'Turkish Airlines orders new aircraft').length, 1, 'same article from two sources is reported once');
  // second check: nothing new
  const again = await waitRun((await call('POST', '/api/runs', { type: 'check', topicId: topic.id })).id);
  assert.equal(again.stats.newItems || 0, 0);
});

test('全景图 daily auto-update: built by the check, once a day per task, manual refresh still works', async () => {
  // the check above ran the daily panorama step: the task got its panorama without anyone opening the page
  const p = await call('GET', `/api/topics/${topic.id}/panorama`);
  assert.ok(p.data && p.auto === true && p.auto_day, JSON.stringify(p).slice(0, 200));
  const notes = await call('GET', '/api/notifications');
  assert.ok((notes.items || notes).some((n) => /全景图已自动(建立|更新)/.test(n.message) && n.target?.view === 'panorama'), 'a notification opens the panorama');
  // second check the same day: new material waits (once a day), the manual ↻ 更新 adds it
  site.extraNews.push({ slug: 'a9', title: 'Turkish Airlines expands cargo logistics hub', body: 'Turkish Airlines cargo opens a new logistics hub with automated sorting.' });
  const r2 = await waitRun((await call('POST', '/api/runs', { type: 'check', topicId: topic.id })).id);
  assert.equal(r2.status, 'done');
  const waiting = await call('GET', `/api/topics/${topic.id}/panorama`);
  assert.ok(waiting.pending >= 1, 'not updated twice on the same day');
  const manual = await call('POST', `/api/topics/${topic.id}/panorama/build`, { mode: 'update' });
  assert.equal(manual.pending, 0);
  // switched off in settings → the check leaves the panorama alone
  await call('PUT', '/api/settings', { panorama: { auto: false } });
  assert.equal((await call('GET', `/api/topics/${topic.id}/panorama`)).auto, false);
  await call('PUT', '/api/settings', { panorama: { auto: true } });
});

test('AI 识别新动态: judged after the check, re-judge job, strong-only default; folders', async () => {
  const upd = await call('GET', `/api/items?topicId=${topic.id}&scope=updates`);
  const by = (t) => upd.find((u) => u.title === t);
  for (const u of upd) assert.ok(u.ai_relevant !== null && u.ai_checked_at, `judged after the check: ${u.title}`);
  assert.equal(by('Turkish Airlines orders new aircraft').ai_aviation, 'strong');
  const cloud = by('Vendor and Turkish Airlines partner');
  assert.equal(cloud.ai_relevant, 1); assert.equal(cloud.ai_ict, 'strong'); assert.ok(cloud.ai_reason && cloud.ai_score > 50);
  const t = await call('GET', `/api/topics/${topic.id}`);
  assert.equal(t.ai_pending, 0); assert.equal(t.ai_relevant_count, upd.filter((u) => u.ai_relevant === 1).length);
  // re-judge everything as a background job — several items per model request
  const judgeCalls = async () => (await call('GET', '/api/model/calls')).filter((c) => c.task === 'classifyUpdate').length;
  const before = await judgeCalls();
  const st = await call('POST', '/api/classify', { topicId: topic.id, force: true });
  assert.equal(st.total, upd.length);
  for (let i = 0; i < 100 && (await call('GET', '/api/classify')).job; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.ok(upd.length > 1 && await judgeCalls() - before === Math.ceil(upd.length / 8), `batched: ${upd.length} items, ${await judgeCalls() - before} requests`);
  // a real model's batch answer is read by id; a single object still works
  const { TASKS } = await import('../server/ai.js');
  assert.deepEqual(TASKS.classifyUpdate.parse('{"results":[{"id":7,"aviation":"strong","ict":"weak","ai":"none","score":81,"category":"x","reason":"y"},{"id":"9","aviation":"强"}]}').map((r) => [r.id, r.aviation, r.score]), [[7, 'strong', 81], [9, 'strong', 0]]);
  assert.equal(TASKS.classifyUpdate.parse('{"id":3,"aviation":"none"}')[0].id, 3);
  const again = await call('GET', `/api/items?topicId=${topic.id}&scope=updates`);
  assert.ok(again.every((u) => u.ai_checked_at >= by(u.title).ai_checked_at));
  const none = await call('POST', '/api/classify', { topicId: topic.id });
  assert.equal(none.total, 0, 'nothing left to judge');
  // folders
  const fs0 = await call('GET', '/api/folders');
  const fav = fs0.find((f) => f.name === '收藏'); assert.ok(fav, 'default folder 收藏');
  const ict = await call('POST', '/api/folders', { name: 'ICT 线索' });
  await assert.rejects(call('POST', '/api/folders', { name: 'ICT 线索' }), /同名/);
  await call('POST', `/api/folders/${ict.id}/items`, { ids: [cloud.id, by('Turkish Airlines orders new aircraft').id] });
  await call('POST', `/api/folders/${fav.id}/items`, { ids: [cloud.id] });
  const inIct = await call('GET', `/api/items?folderId=${ict.id}`);
  assert.equal(inIct.length, 2);
  assert.deepEqual((await call('GET', `/api/items/${cloud.id}`)).folder_ids.sort(), [fav.id, ict.id].sort());
  await call('POST', `/api/folders/${ict.id}/items`, { ids: [by('Turkish Airlines orders new aircraft').id], remove: true });
  assert.equal((await call('GET', `/api/folders?topicId=${topic.id}`)).find((f) => f.id === ict.id).count, 1);
  await call('PATCH', `/api/folders/${ict.id}`, { name: 'ICT 重点' });
  assert.ok((await call('GET', '/api/folders')).some((f) => f.name === 'ICT 重点'));
});

test('每日要闻: made after the check, limits, export and re-import in HTML / Word / PPT / Markdown / Excel', async () => {
  const days = await call('GET', `/api/digests/days?topicId=${topic.id}`);
  const today = days.find((d) => d.digest);
  assert.ok(today && today.updates >= 3, JSON.stringify(days));
  const d = await call('GET', `/api/digests/day/${today.day}?topicId=${topic.id}`);
  assert.ok(d.summary && [...d.summary].length <= 300 && d.items.length >= 1 && d.items.length <= 20, JSON.stringify(d));
  assert.ok(d.items.every((x) => x.itemId && x.url && !x.url.includes('#changed-')), 'each item links to the collected item and its original URL');
  assert.ok((await call('GET', `/api/digests/days`)).some((x) => x.day === today.day && x.digest), 'all-topics card made too');
  await call('PUT', '/api/settings', { digest: { maxItems: 1, maxChars: 50 } });
  const g = await call('POST', '/api/digests/generate', { topicId: topic.id, day: today.day });
  assert.equal(g.generated[0].items, 1);
  const d1 = await call('GET', `/api/digests/day/${today.day}?topicId=${topic.id}`);
  assert.ok([...d1.summary].length <= 50);
  await call('PUT', '/api/settings', { digest: { maxItems: 20, maxChars: 300 } });
  await call('POST', '/api/digests/generate', { topicId: topic.id, day: today.day });
  const ref = await call('GET', `/api/digests/day/${today.day}?topicId=${topic.id}`);
  const magic = { docx: 'PK', pptx: 'PK', xlsx: 'PK', html: '<!doctype', md: '\ufeff# 每日要闻' };
  for (const fmt of ['html', 'docx', 'pptx', 'md', 'xlsx']) {
    const r = await fetch(api + `/api/digests/export?topicId=${topic.id}&days=${today.day}&format=${fmt}`);
    assert.equal(r.status, 200, fmt);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.ok(buf.toString('utf8', 0, 40).startsWith(magic[fmt]), `${fmt} file`);
    assert.match(decodeURIComponent(r.headers.get('content-disposition')), new RegExp(`每日要闻-.*\\.${fmt}$`));
    await fetch(api + `/api/digests/day/${today.day}?topicId=${topic.id}`, { method: 'DELETE' });
    const imp = await fetch(api + `/api/digests/import?topicId=${topic.id}&name=x.${fmt}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf }).then((x) => x.json());
    assert.equal(imp.imported?.length, 1, `${fmt}: ${JSON.stringify(imp)}`);
    assert.equal(imp.imported[0].topicId, topic.id, `${fmt}: scope maps back to the topic`);
    const back = await call('GET', `/api/digests/day/${today.day}?topicId=${topic.id}`);
    assert.equal(back.imported, 1);
    assert.equal(back.summary.trim(), ref.summary.trim(), `${fmt}: summary`);
    assert.deepEqual(back.items.map((x) => [x.title, x.url]), ref.items.map((x) => [x.title, x.url]), `${fmt}: items`);
    assert.ok(back.items.every((x) => x.itemId), `${fmt}: imported items re-linked to collected items by URL`);
  }
  // a Markdown file written by hand is read on a best-effort basis
  const md = '# 每日要闻 · 2026-11-30 · 手写\n\n**手写标题**\n\n手写总结一段。\n\n## 要闻\n\n1. [某航司上线新系统](https://example.com/a) — 某来源\n   一句话要点\n2. [另一条](https://example.com/b) — 来源 B\n';
  const r2 = await fetch(api + `/api/digests/import?topicId=${topic.id}&name=hand.md`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: md }).then((x) => x.json());
  assert.equal(r2.imported[0].day, '2026-11-30');
  const h = await call('GET', `/api/digests/day/2026-11-30?topicId=${topic.id}`);
  assert.equal(h.headline, '手写标题'); assert.equal(h.items.length, 2); assert.equal(h.items[0].brief, '一句话要点'); assert.equal(h.items[0].itemId, null);
  const bad = await fetch(api + `/api/digests/import?name=x.txt`, { method: 'POST', body: 'x' });
  assert.equal(bad.status, 400);
});

test('website structure map: built at baseline, changes of each check marked', async () => {
  const off = sources.find((s) => s.name === 'Fixture 官网');
  const m = await call('GET', `/api/sources/${off.id}/sitemap`);
  const urls = m.nodes.filter((n) => n.url).map((n) => new URL(n.url).pathname.replace(/(.)\/$/, '$1'));
  for (const p of ['/', '/news', '/news/a1', '/about', '/docs/annual-report.pdf', '/news/old-2019']) assert.ok(urls.includes(p), `${p} in map (${urls.join(' ')})`);
  assert.ok(!urls.some((u) => u.startsWith('/private')), 'robots-disallowed pages are not in the map');
  assert.ok(!m.nodes.some((n) => n.url && !n.url.startsWith(base)), 'other sites are not in the map');
  assert.ok(m.scans.length >= 2, 'baseline scan + check scans');
  assert.equal(m.scans.at(-1).kind, 'baseline');
  // the first check published /news/a3 and changed the home page — look at that scan
  const hit = [...m.scans].reverse().find((x) => x.kind === 'check' && x.added >= 1); // scans are newest first: take the first check
  assert.ok(hit && hit.changed >= 1, JSON.stringify(m.scans));
  const mh = await call('GET', `/api/sources/${off.id}/sitemap?scan=${hit.id}`);
  const node = (p) => mh.nodes.find((n) => n.url && new URL(n.url).pathname === p);
  assert.equal(node('/news/a3').change, 'new');
  assert.equal(node('/').change, 'changed');
  assert.equal(node('/about').change, '', 'unchanged pages carry no badge');
  const h = await call('GET', `/api/sources/${off.id}/sitemap/node?url=${encodeURIComponent(node('/news/a3').url)}`);
  assert.equal(h.changes[0].change, 'new'); assert.ok(h.item, 'linked to the collected article');
  // a check with nothing new records a scan with no changes
  const before = m.scans.length;
  const r = await call('POST', `/api/sources/${off.id}/sitemap/scan`, {});
  assert.equal(r.total, 0, JSON.stringify(r));
  const m2 = await call('GET', `/api/sources/${off.id}/sitemap`);
  assert.equal(m2.scans.length, before + 1); assert.ok(!m2.nodes.some((n) => n.change), 'latest scan: no badges');
  const all = await call('GET', `/api/sources/${off.id}/sitemap?scan=all`);
  assert.ok(all.nodes.some((n) => n.change === 'new'), '“all scans” view keeps every change');
  assert.equal(mh.scanId, hit.id);
  // a page that disappears is reported as removed
  site.gone.add('/about');
  const g = await call('POST', `/api/sources/${off.id}/sitemap/scan`, {});
  site.gone.delete('/about');
  assert.equal(g.removed, 1, JSON.stringify(g));
  const m3 = await call('GET', `/api/sources/${off.id}/sitemap`);
  const about = m3.nodes.find((n) => n.url && new URL(n.url).pathname === '/about');
  assert.equal(about.change, 'removed'); assert.equal(about.status, 'gone');
});

test('pause and resume a run', async () => {
  const { saveSettings } = await import('../server/settings.js');
  saveSettings({ crawl: { delayMs: 400 } });
  const ids = (await call('GET', `/api/topics/${topic.id}/sources`)).filter((s) => s.status === 'ready').map((s) => s.id);
  const r = await call('POST', '/api/runs', { type: 'baseline', sourceIds: ids });
  await new Promise((ok) => setTimeout(ok, 300));
  await call('POST', `/api/runs/${r.id}/pause`);
  const paused = await waitRun(r.id);
  assert.equal(paused.status, 'paused');
  saveSettings({ crawl: { delayMs: 0 } });
  await call('POST', `/api/runs/${r.id}/resume`);
  const done = await waitRun(r.id);
  assert.equal(done.status, 'done');
  assert.equal(done.progress.done, ids.length);
});

test('recycle bin: delete and restore a source', async () => {
  const s = (await call('GET', `/api/topics/${topic.id}/sources`))[0];
  await call('POST', '/api/sources/delete', { ids: [s.id] });
  assert.equal((await call('GET', `/api/topics/${topic.id}/sources`)).length, 3);
  const bin = await call('GET', '/api/recycle');
  assert.ok(bin.find((x) => x.kind === 'source' && x.id === s.id));
  await call('POST', '/api/recycle/restore', { items: [{ kind: 'source', id: s.id }] });
  assert.equal((await call('GET', `/api/topics/${topic.id}/sources`)).length, 4);
});

test('log records operations', async () => {
  const lines = await call('GET', '/api/log?q=基线完成');
  assert.ok(lines.length >= 1);
});

test('one log file: server errors are recorded with their stack', async () => {
  const r = await fetch(api + '/api/topics/999999/expand', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 500);
  await fetch(api + '/api/log/client', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: 'ui boom', stack: 'Error: ui boom\n at x' }) });
  const lines = fs.readFileSync(process.env.NM_LOG_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const apiErr = lines.find((l) => l.level === 'error' && l.module === 'api' && l.message.includes('/api/topics/999999/expand'));
  assert.ok(apiErr && apiErr.stack && apiErr.stack.includes('at '), 'api error with stack');
  assert.ok(lines.some((l) => l.module === 'ui' && l.message === 'ui boom' && l.stack));
  assert.ok(!fs.existsSync(path.join(tmp, 'app.log')), 'no second log file in the data folder');
  const st = await (await fetch(api + '/api/state')).json();
  assert.equal(st.logFile.file, process.env.NM_LOG_FILE);
});

test('languages, country and related vendors; per-language news search; manual terms reach the sources prompt', async () => {
  const t = await call('POST', '/api/topics', { input: 'Turkish Airlines 多语言' });
  const ex = await call('POST', `/api/topics/${t.id}/expand`, { traceId: 'tr-1' });
  assert.equal(ex.countryCode, 'TR'); assert.deepEqual(ex.suggestedLanguages, ['zh', 'en', 'tr']);
  assert.ok(ex.vendors.some((v) => v.name === 'Cisco'));
  const topic = await call('GET', `/api/topics/${t.id}`);
  assert.deepEqual(JSON.parse(topic.languages), ['zh', 'en', 'tr']); assert.match(topic.country, /土耳其（TR）/);
  // add French / Spanish / German on top: only those languages come back
  const more = await call('POST', `/api/topics/${t.id}/expand`, { languages: ['fr', 'es', 'de'], only: true });
  assert.deepEqual([...new Set(more.terms.map((x) => x.lang))].sort(), ['de', 'es', 'fr']);
  await call('POST', `/api/topics/${t.id}/terms`, { terms: [...ex.terms, ...more.terms].map((x) => ({ ...x, origin: 'ai' })) });
  await call('POST', `/api/topics/${t.id}/terms`, { terms: [{ term: 'AJet', lang: 'en', origin: 'manual' }] });
  await call('POST', `/api/topics/${t.id}/terms`, { terms: ex.vendors.map((v) => ({ term: v.name, role: 'vendor', kind: v.category, note: v.relation, website: v.website, origin: 'ai' })) });
  await fetch(api + `/api/topics/${t.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ languages: ['zh', 'en', 'tr', 'fr', 'es', 'de'] }) });
  const pr = await call('POST', `/api/topics/${t.id}/propose-sources`, {});
  const news = pr.sources.filter((x) => x.type === 'news_search' && !x.media_key);   // general searches (media searches checked elsewhere)
  assert.deepEqual(news.map((x) => x.lang), ['zh', 'en', 'tr', 'fr', 'es', 'de']);
  assert.ok(news.find((x) => x.lang === 'tr').url.includes('hl=tr') && decodeURIComponent(news.find((x) => x.lang === 'tr').url).includes('Türk Hava Yolları'));
  assert.ok(decodeURIComponent(news.find((x) => x.lang === 'en').url).includes('AJet'), 'manual term used in news search');
  assert.ok(pr.sources.some((x) => x.url.includes('newsroom.cisco.com') && x.keyword_filter), 'vendor newsroom proposed, filtered by tracking terms');
  // vendors are never used for content matching
  const terms = await call('GET', `/api/topics/${t.id}/terms`);
  assert.ok(terms.some((x) => x.role === 'vendor' && x.term === 'Cisco'));
});

test('drag order and batch on/off', async () => {
  const t = (await call('GET', '/api/topics')).find((x) => x.input === 'Turkish Airlines 多语言');
  const terms = (await call('GET', `/api/topics/${t.id}/terms`)).filter((x) => x.role !== 'vendor');
  const reversed = terms.map((x) => x.id).reverse();
  const after = await call('POST', `/api/topics/${t.id}/terms/order`, { ids: reversed });
  assert.deepEqual(after.filter((x) => x.role !== 'vendor').map((x) => x.id), reversed);
  await call('POST', '/api/terms/batch', { ids: reversed.slice(0, 3), patch: { enabled: false } });
  assert.equal((await call('GET', `/api/topics/${t.id}/terms`)).filter((x) => !x.enabled).length, 3);
  const srcs = await call('GET', `/api/topics/${topic.id}/sources`);
  await call('POST', '/api/sources/batch', { ids: srcs.map((x) => x.id), patch: { keyword_filter: true } });
  assert.ok((await call('GET', `/api/topics/${topic.id}/sources`)).every((x) => x.keyword_filter === 1));
  await call('POST', '/api/sources/batch', { ids: srcs.map((x) => x.id), patch: { keyword_filter: false } });
});

test('task workspace: manifest, generated files, documents, report; reopen in a fresh data folder', async () => {
  await call('POST', `/api/topics/${topic.id}/workspace/refresh`, {});
  const ws = await call('GET', `/api/topics/${topic.id}/workspace`);
  const rels = ws.files.map((f) => f.rel);
  for (const f of ['topic.json', '生成/跟踪词.csv', '生成/监测范围.csv', '生成/监测范围.md', '生成/基线小结.md', '数据/items.jsonl', '文档/Fixture 官网/annual-report.pdf']) assert.ok(rels.includes(f), `${f} in workspace (${rels.join(', ')})`);
  assert.ok(rels.some((r) => r.startsWith('报告/新动态-')), 'check report written');
  assert.ok(ws.files.find((f) => f.rel === '文档/Fixture 官网/annual-report.pdf').itemId, 'document linked to its item');
  const r = await fetch(api + `/ws/${topic.id}/${encodeURI('文档/Fixture 官网/annual-report.pdf')}`);
  assert.equal(r.status, 200);
  // reopen in another data folder (as after a reinstall)
  const { execFileSync } = await import('node:child_process');
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-reopen-'));
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    const ws = await import(${JSON.stringify(path.resolve('server/workspace.js'))});
    const db = await import(${JSON.stringify(path.resolve('server/db.js'))});
    const r = ws.importWorkspace(${JSON.stringify(ws.path)});
    const t = db.get('SELECT * FROM topics WHERE id = ?', r.topicId);
    console.log(JSON.stringify({ r, name: t.name, terms: db.all('SELECT * FROM terms WHERE topic_id = ?', r.topicId).length, sources: db.all('SELECT * FROM sources WHERE topic_id = ?', r.topicId).length,
      items: db.all('SELECT * FROM items WHERE topic_id = ?', r.topicId).length, folderItems: db.all('SELECT d.name FROM item_folders f JOIN folders d ON d.id = f.folder_id JOIN items i ON i.id = f.item_id WHERE i.topic_id = ?', r.topicId).map((x) => x.name).sort(),
      judged: db.all('SELECT 1 FROM items WHERE topic_id = ? AND ai_relevant = 1', r.topicId).length,
      sitePages: db.all('SELECT 1 FROM site_pages p JOIN sources s ON s.id = p.source_id WHERE s.topic_id = ?', r.topicId).length,
      digests: db.all('SELECT 1 FROM digests WHERE topic_id = ?', r.topicId).length, runs: db.all('SELECT 1 FROM runs WHERE topic_id = ?', r.topicId).length,
      uid: t.uid, doc: db.get("SELECT file_path FROM items WHERE topic_id = ? AND kind = 'doc'", r.topicId).file_path, again: ws.importWorkspace(${JSON.stringify(ws.path)}) }));`],
    { env: { ...process.env, NM_DATA_DIR: fresh, NM_SETTINGS_FILE: path.join(fresh, 's.json'), NM_LOG_FILE: path.join(fresh, 'l.log') } }).toString().trim().split('\n').pop();
  const re = JSON.parse(out);
  assert.equal(re.name, (await call('GET', `/api/topics/${topic.id}`)).name); assert.ok(re.terms >= 6 && re.sources === 4 && re.items > 5, out);
  assert.match(re.doc, new RegExp(`^ws:${re.r.topicId}/文档/`)); assert.equal(re.again.existed, true);
  assert.deepEqual(re.folderItems, ['ICT 重点', '收藏'], 'folder membership travels with the task folder');
  assert.ok(re.judged > 0, 'AI judgements travel with the task folder');
  assert.ok(re.sitePages > 0 && re.digests > 0 && re.runs > 0, `structure map, digests and run history travel with the task folder: ${out}`);
  assert.equal(re.uid, (await call('GET', `/api/topics/${topic.id}`)).uid, 'same task identity (uid) after re-opening');
  assert.ok(re.r.copied && re.r.path.startsWith(path.join(fresh, '任务')), 'a task folder from elsewhere is copied into the data directory');
  assert.ok(ws.path.startsWith(path.join(process.env.NM_DATA_DIR, '任务')), 'task folders live inside the data directory');
});

test('v0.4.0 task folders outside the data directory are moved in at start-up', async () => {
  const { execFileSync } = await import('node:child_process');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-mig-'));
  const old = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nm-docs-')), '业界动态监测', '土航');
  fs.mkdirSync(path.join(old, '文档', 'S'), { recursive: true }); fs.writeFileSync(path.join(old, '文档', 'S', 'a.pdf'), 'pdf');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `
    const db = await import(${JSON.stringify(path.resolve('server/db.js'))});
    const tid = Number(db.run('INSERT INTO topics(name, input, workspace, created_at, updated_at) VALUES(?,?,?,?,?)', '土航', '土航', ${JSON.stringify(old)}, db.now(), db.now()).lastInsertRowid);
    const ws = await import(${JSON.stringify(path.resolve('server/workspace.js'))});
    ws.migrateWorkspaces();
    console.log(JSON.stringify({ rel: db.get('SELECT workspace FROM topics WHERE id = ?', tid).workspace, file: ws.resolveRef('ws:' + tid + '/文档/S/a.pdf') }));`],
    { env: { ...process.env, NM_DATA_DIR: data, NM_SETTINGS_FILE: path.join(data, 's.json'), NM_LOG_FILE: path.join(data, 'l.log') } }).toString().trim().split('\n').pop();
  const r = JSON.parse(out);
  assert.equal(r.rel, '土航');
  assert.equal(r.file, path.join(data, '任务', '土航', '文档', 'S', 'a.pdf')); assert.ok(fs.existsSync(r.file));
  assert.ok(!fs.existsSync(old), 'old folder moved away');
});

test('import from an earlier version: old-schema database, settings, files; candidates; follow-up features', async () => {
  const { makeOldVersion } = await import('./old-version.mjs');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-old-'));
  const { oldData } = makeOldVersion(parent);

  // found automatically next to this (newer) application folder
  process.env.NM_APP_DIR = path.join(parent, 'NewsMonitor-Portable-0.4.3-x64', 'NewsMonitor');
  process.env.NM_INSTALLED_USERDATA = path.join(parent, 'no-installed-version');
  const cands = await call('GET', '/api/import/candidates');
  const c = cands.find((x) => x.path === path.join(parent, 'NewsMonitor-Portable-0.4.2-x64'));
  assert.ok(c && c.tasks === 1 && c.settings >= 3, JSON.stringify(cands));

  const ins = await call('POST', '/api/import/inspect', { path: c.path });
  assert.equal(ins.dataDir, oldData);
  assert.deepEqual(ins.tasks.map((t) => t.name), ['旧版主题·汉莎'], 'deleted topics are not offered');
  assert.deepEqual(ins.tasks[0].counts, { terms: 3, sources: 1, items: 1 });
  const groups = Object.fromEntries(ins.settings.map((g) => [g.key, g]));
  assert.match(groups.schedule.summary, /09:05/); assert.ok(groups.crawl && groups.look);
  assert.ok(groups.ai.warn, 'a key sealed elsewhere is reported');

  const before = await call('GET', '/api/model/state');
  const r = await call('POST', '/api/import/run', { path: c.path, settings: ['schedule', 'crawl', 'look', 'ai'], tasks: ins.tasks.map((t) => t.key) });
  assert.deepEqual(r.settings.done, ['定时任务', '采集参数', '外观与快捷键', '大模型连接']);
  assert.ok(r.settings.warnings.some((w) => /API Key/.test(w)));
  const st = await call('GET', '/api/settings');
  assert.equal(st.schedule.time, '09:05'); assert.equal(st.crawl.maxPages, 41); assert.equal(st.theme, 'dark'); assert.ok(!('unknownFutureKey' in st), 'unknown old keys are not copied');
  const ms = await call('GET', '/api/model/state');
  assert.equal(ms.config.llm.model, 'deepseek-chat'); assert.equal(ms.config.llm.hasApiKey, before.config.llm.hasApiKey, 'an undecryptable key does not replace the current one');

  const t = r.tasks[0];
  assert.ok(t.topicId && t.terms === 3 && t.sources === 1 && t.items === 1 && t.files === 1, JSON.stringify(t));
  assert.deepEqual(t.missing.map((m) => m.key), ['languages', 'vendors', 'sitemap'], 'new features to generate after import');
  const items = await call('GET', `/api/items?topicId=${t.topicId}`);
  const doc = items.find((i) => i.kind === 'doc');
  assert.match(doc.file_path, new RegExp(`^ws:${t.topicId}/文档/汉莎官网/report\\.pdf$`), doc.file_path);
  const f = await fetch(api + `/ws/${t.topicId}/${encodeURI('文档/汉莎官网/report.pdf')}`);
  assert.equal(await f.text(), '%PDF-old');
  const again = await call('POST', '/api/import/run', { path: c.path, tasks: ins.tasks.map((x) => x.key) });
  assert.equal(again.tasks[0].skipped, '已存在', 'importing twice is detected');
  const ins2 = await call('POST', '/api/import/inspect', { path: oldData });
  assert.equal(ins2.tasks[0].exists, true);
  await assert.rejects(call('POST', '/api/import/inspect', { path: process.env.NM_DATA_DIR }), /当前正在使用/);
  await call('PUT', '/api/settings', { theme: 'system' });
});

test('导入历史任务: a task folder is associated with its old database; copy or link in place; 导入历史设置 separately', async () => {
  const { execFileSync } = await import('node:child_process');
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-oldtask-'));
  const oldData = path.join(old, 'NewsMonitor', 'data');
  // an older version (current schema) with a task: folder, a document, structure map, folder membership, AI judgement
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    const db = await import(${JSON.stringify(path.resolve('server/db.js'))});
    const ws = await import(${JSON.stringify(path.resolve('server/workspace.js'))});
    const fs = await import('node:fs'); const path = await import('node:path');
    const ts = '2026-10-01T00:00:00.000Z';
    const tid = Number(db.run('INSERT INTO topics(name, input, created_at, updated_at) VALUES(?,?,?,?)', '旧任务·国航', '国航', ts, ts).lastInsertRowid);
    const sid = Number(db.run("INSERT INTO sources(topic_id, name, url, type, status, site_map, created_at) VALUES(?, '国航官网', 'https://www.airchina.com.cn/', 'official', 'ready', 1, ?)", tid, ts).lastInsertRowid);
    const dir = ws.ensureWorkspace(tid);
    fs.mkdirSync(path.join(dir, '文档', '国航官网'), { recursive: true }); fs.writeFileSync(path.join(dir, '文档', '国航官网', 'annual.pdf'), 'PDF-CA');
    const iid = Number(db.run("INSERT INTO items(source_id, topic_id, url, kind, title, file_path, is_baseline, first_seen, last_seen, ai_relevant, ai_aviation) VALUES(?,?,?,?,?,?,0,?,?,1,'strong')", sid, tid, 'https://www.airchina.com.cn/annual.pdf', 'doc', '年报', 'ws:' + tid + '/文档/国航官网/annual.pdf', ts, ts).lastInsertRowid);
    db.run("INSERT INTO site_pages(source_id, url, title, first_seen, last_seen) VALUES(?, 'https://www.airchina.com.cn/', '首页', ?, ?)", sid, ts, ts);
    const fid = Number(db.run("INSERT INTO folders(name, icon, created_at) VALUES('国航线索', '📁', ?)", ts).lastInsertRowid);
    db.run('INSERT INTO item_folders(folder_id, item_id, added_at) VALUES(?,?,?)', fid, iid, ts);
    ws.writeManifest(tid);`], { env: { ...process.env, NM_DATA_DIR: oldData, NM_SETTINGS_FILE: path.join(old, 's.json'), NM_LOG_FILE: path.join(old, 'l.log') } });
  const folder = path.join(oldData, '任务', '国航');
  assert.ok(fs.existsSync(path.join(folder, 'topic.json')));

  await assert.rejects(call('POST', '/api/import/inspect', { path: folder, kind: 'settings' }), /没有找到可导入的设置/);
  const ins = await call('POST', '/api/import/inspect', { path: folder, kind: 'tasks' });
  assert.equal(ins.dataDir, oldData, 'the old database that owns the folder is found');
  assert.equal(ins.tasks.length, 1); const t = ins.tasks[0];
  assert.equal(t.key.startsWith('db:'), true);
  assert.deepEqual({ updates: t.assoc.updates, judged: t.assoc.judged, sitePages: t.assoc.sitePages, folderItems: t.assoc.folderItems, linkable: t.linkable }, { updates: 1, judged: 1, sitePages: 1, folderItems: 1, linkable: true });
  assert.ok(t.assoc.files >= 2 && t.assoc.folder === folder);

  const r = await call('POST', '/api/import/run', { path: folder, tasks: [t.key], mode: 'link' });
  const got = r.tasks[0];
  assert.equal(got.linked, folder, JSON.stringify(got)); assert.equal(got.sitePages, 1); assert.equal(got.folderItems, 1);
  const topic2 = await call('GET', `/api/topics/${got.topicId}`);
  assert.equal(topic2.ws_linked, 1); assert.equal(topic2.workspace, folder, 'linked in place: the task uses the old folder');
  const items = await call('GET', `/api/items?topicId=${got.topicId}`);
  assert.equal(items[0].ai_relevant, 1); assert.equal(items[0].folder_ids.length, 1);
  const f = await fetch(api + `/ws/${got.topicId}/${encodeURI('文档/国航官网/annual.pdf')}`);
  assert.equal(await f.text(), 'PDF-CA');
  // a start-up migration leaves linked folders where they are
  const { migrateWorkspaces } = await import('../server/workspace.js');
  migrateWorkspaces();
  assert.equal((await call('GET', `/api/topics/${got.topicId}`)).workspace, folder);
  assert.ok(fs.existsSync(path.join(folder, '文档', '国航官网', 'annual.pdf')), 'original folder untouched');
  const again = await call('POST', '/api/import/inspect', { path: folder, kind: 'tasks' });
  assert.equal(again.tasks[0].exists, true, 'importing it twice is detected');
});

test('任务空间 v2: .nmtask file, lock, snapshots + restore, check / repair / sync, pack, open', async () => {
  const sp = await call('GET', `/api/topics/${topic.id}/space`);
  const t = await call('GET', `/api/topics/${topic.id}`);
  assert.ok(sp.taskFile && sp.taskFile.endsWith('.nmtask') && sp.format === 2 && sp.uid === t.uid, JSON.stringify(sp));
  assert.ok(sp.lock?.mine, 'this app holds the lock');
  const nm = JSON.parse(fs.readFileSync(sp.taskFile, 'utf8'));
  assert.equal(nm.kind, 'task-space'); assert.equal(nm.uid, t.uid);
  for (const f of ['README.md', 'topic.json', '数据/items.jsonl', '数据/site-map.json', '数据/digests.jsonl', '数据/runs.jsonl']) assert.ok(fs.existsSync(path.join(sp.dir, f)), f);

  // snapshots: a change keeps the previous definition; restoring brings it back (and is itself undoable)
  const termsBefore = (await call('GET', `/api/topics/${topic.id}/terms`)).length;
  await call('POST', `/api/topics/${topic.id}/workspace/refresh`, {});
  await call('POST', `/api/topics/${topic.id}/terms`, { terms: [{ term: '快照测试词' }] });
  await call('POST', `/api/topics/${topic.id}/workspace/refresh`, {});
  const snaps = await call('GET', `/api/topics/${topic.id}/space/snapshots`);
  assert.ok(snaps.length >= 1 && snaps[0].file.startsWith('topic-'), JSON.stringify(snaps));
  const r = await call('POST', `/api/topics/${topic.id}/space/restore`, { file: snaps[0].file });
  assert.ok(r.removed >= 1, JSON.stringify(r));
  assert.equal((await call('GET', `/api/topics/${topic.id}/terms`)).length, termsBefore, 'term added after the snapshot is gone');
  await assert.rejects(call('POST', `/api/topics/${topic.id}/space/restore`, { file: '../x.json' }), /无效/);

  // check & repair: a document dropped into 文档/<来源>/ is synced; a deleted file is reported and dropped
  const drop = path.join(sp.dir, '文档', 'Fixture 官网', '我放进来的资料.pdf');
  fs.writeFileSync(drop, '%PDF-1.1 dropped');
  const shot = (await call('GET', `/api/items?topicId=${topic.id}`)).find((i) => i.screenshot_path);
  const shotFile = shot && path.join(sp.dir, shot.screenshot_path.replace(/^ws:\d+\//, ''));
  if (shotFile) fs.renameSync(shotFile, shotFile + '.moved');
  const c = await call('GET', `/api/topics/${topic.id}/space/check`);
  assert.ok(c.orphans.some((o) => o.rel.endsWith('我放进来的资料.pdf') && o.syncable), JSON.stringify(c.orphans));
  if (shotFile) assert.ok(c.missing.some((m) => m.itemId === shot.id), 'missing screenshot reported');
  const rp = await call('POST', `/api/topics/${topic.id}/space/repair`, { sync: true, dropMissing: true });
  assert.equal(rp.synced, 1); if (shotFile) assert.ok(rp.dropped >= 1);
  assert.ok((await call('GET', `/api/items?topicId=${topic.id}`)).some((i) => i.title === '我放进来的资料.pdf' && i.kind === 'doc'));
  assert.equal(rp.check.missing.length, 0);
  if (shotFile) fs.renameSync(shotFile + '.moved', shotFile);

  // another live instance holding the lock is reported
  const lockFile = path.join(sp.dir, '.nmtask.lock'); const mine = fs.readFileSync(lockFile, 'utf8');
  fs.writeFileSync(lockFile, JSON.stringify({ instance: 'other', pid: 1, host: 'PC-2', user: 'someone', heartbeat: new Date().toISOString() }));
  assert.ok((await call('GET', `/api/topics/${topic.id}/space/check`)).problems.some((p) => /另一个程序/.test(p)));
  fs.writeFileSync(lockFile, mine);

  // pack: one .nmpack file; opening it (or the .nmtask) finds the same task by uid
  const pk = await fetch(api + `/api/topics/${topic.id}/space/pack`);
  assert.equal(pk.status, 200); const buf = Buffer.from(await pk.arrayBuffer());
  assert.equal(buf.toString('utf8', 0, 2), 'PK'); assert.match(decodeURIComponent(pk.headers.get('content-disposition')), /\.nmpack$/);
  const JSZip = (await import('jszip')).default; const z = await JSZip.loadAsync(buf);
  const names = Object.keys(z.files);
  assert.ok(names.some((n) => n.endsWith('.nmtask')) && names.some((n) => n.endsWith('数据/site-map.json')) && !names.some((n) => n.endsWith('.nmtask.lock')), names.join(' '));
  const up = await fetch(api + '/api/workspaces/unpack', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf }).then((x) => x.json());
  assert.equal(up.existed, true); assert.equal(up.topicId, topic.id);
  const op = await call('POST', '/api/workspaces/open', { path: sp.taskFile });
  assert.deepEqual([op.topicId, op.how], [topic.id, 'same']);
});

test('全景图: confirmed modules only, unknown left blank, sources linked, update, export', async () => {
  const r = await call('POST', `/api/topics/${topic.id}/panorama/build`, { mode: 'rebuild' });
  const d = r.data;
  assert.ok(d.business.length >= 4 && d.ict.length >= 4, JSON.stringify(d).slice(0, 300));
  const known = [...d.business, ...d.ict].filter((m) => m.status !== 'unknown');
  const unknown = [...d.business, ...d.ict].filter((m) => m.status === 'unknown');
  assert.ok(known.length >= 1 && unknown.length >= 1, 'some modules confirmed, others left blank');
  assert.ok(unknown.every((m) => !m.desc && !m.facts.length), 'unknown modules carry no invented content');
  assert.ok(known.every((m) => m.facts.every((f) => f.refs.every((x) => r.items[x]))), 'every fact points at a collected item');
  assert.ok(d.ict.some((m) => m.layer), 'ICT modules grouped by layer');
  assert.ok(d.comments.some((c) => c.level === 1), 'layered comments');
  assert.equal(r.pending, 0);
  const again = await call('POST', `/api/topics/${topic.id}/panorama/build`, { mode: 'update' });
  assert.equal(again.unchanged, true, 'nothing new → unchanged');
  for (const [fmt, magic] of [['pptx', 'PK'], ['docx', 'PK'], ['md', '\ufeff# '], ['html', '<!doctype']]) {
    const x = await fetch(api + `/api/topics/${topic.id}/panorama/export?format=${fmt}`); assert.equal(x.status, 200, fmt);
    assert.ok(Buffer.from(await x.arrayBuffer()).toString('utf8', 0, 12).startsWith(magic), fmt);
  }
  await call('POST', `/api/topics/${topic.id}/workspace/refresh`, {});
  const sp = await call('GET', `/api/topics/${topic.id}/space`);
  assert.ok(fs.existsSync(path.join(sp.dir, '数据', 'panorama.json')) && fs.existsSync(path.join(sp.dir, '生成', '全景图.md')), 'panorama kept in the task space');

  // content language: zh source, English / Turkish translations cached; structure, sources and statuses unchanged
  const src = await call('GET', `/api/topics/${topic.id}/panorama?lang=en`);
  assert.equal(src.lang, 'zh'); assert.equal(src.missing, 'en'); assert.deepEqual(src.available, ['zh']);
  const en = await call('POST', `/api/topics/${topic.id}/panorama/translate`, { lang: 'en' });
  assert.equal(en.lang, 'en'); assert.equal(en.missing, null); assert.deepEqual(en.available, ['zh', 'en']);
  assert.match(en.data.business[0].name, /^\[en\] /);
  const shape = (x) => [...x.business, ...x.ict].map((m) => [m.id, m.status, m.facts.map((f) => f.refs.join())].join('|'));
  assert.deepEqual(shape(en.data), shape(d), 'translation keeps ids, statuses and refs');
  await call('POST', `/api/topics/${topic.id}/panorama/translate`, { lang: 'tr' });
  assert.equal((await call('GET', `/api/topics/${topic.id}/panorama?lang=tr`)).lang, 'tr');
  assert.equal((await call('GET', `/api/topics/${topic.id}/panorama?lang=de`)).missing, 'de');
  const zh = await call('GET', `/api/topics/${topic.id}/panorama?lang=zh`); assert.deepEqual(zh.data, d, 'the source is untouched');
  const mdTr = Buffer.from(await (await fetch(api + `/api/topics/${topic.id}/panorama/export?format=md&lang=tr`)).arrayBuffer()).toString('utf8');
  assert.ok(mdTr.includes('İş ve BİT Panoraması') && mdTr.includes('[tr] '), 'export in the language shown');
  await call('POST', `/api/topics/${topic.id}/workspace/refresh`, {});
  const pj = JSON.parse(fs.readFileSync(path.join(sp.dir, '数据', 'panorama.json'), 'utf8'));
  assert.deepEqual(Object.keys(pj.translations).sort(), ['en', 'tr'], 'translations saved in the task space');
  // a new version drops the old translations
  await call('POST', `/api/topics/${topic.id}/panorama/build`, { mode: 'rebuild' });
  assert.deepEqual((await call('GET', `/api/topics/${topic.id}/panorama?lang=en`)).available, ['zh']);
});

test('要闻汇编: pick topics and days, or the last 7 days; export', async () => {
  const today = new Date(); const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const opts = await call('GET', `/api/compile/options?topicIds=${topic.id}&from=${day}&to=${day}`);
  assert.equal(opts[0].topicId, topic.id); assert.ok(opts[0].days.some((d) => d.day === day));
  const c = await call('POST', '/api/compilations', { picks: [{ topicId: topic.id, day }], title: '测试汇编' });
  assert.equal(c.title, '测试汇编'); assert.ok(c.summary && c.items.length >= 1 && c.items.length <= 20, JSON.stringify(c).slice(0, 300));
  assert.ok(c.items.every((x) => x.itemId), 'items link to collected items');
  const w = await call('POST', '/api/compilations', { lastDays: 7, topicIds: [topic.id] });
  assert.equal(w.kind, 'recent'); assert.ok(w.items.length >= 1);
  assert.ok((await call('GET', '/api/compilations')).length >= 2);
  const x = await fetch(api + `/api/compilations/${c.id}/export?format=docx`); assert.equal(x.status, 200);
  await fetch(api + `/api/compilations/${c.id}`, { method: 'DELETE' });
  assert.ok(!(await call('GET', '/api/compilations')).some((y) => y.id === c.id));
});

test('大模型快速配置: defaults, preset key stays on the server, save', async () => {
  const http = await import('node:http');
  const llm = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); }); });
  await new Promise((ok) => llm.listen(0, '127.0.0.1', ok));
  const q0 = await call('GET', '/api/model/quick');
  assert.equal(q0.baseURL, 'http://models.ascend.huawei.com/v1'); assert.equal(q0.model, 'glm-5.3-flash'); assert.equal(q0.hasPresetKey, false);
  await assert.rejects(call('POST', '/api/model/quick', {}), /API Key/);
  const pf = path.join(tmp, 'NewsMonitor.preset.json'); process.env.NM_PRESET_FILE = pf;
  fs.writeFileSync(pf, JSON.stringify({ llm: { baseURL: 'http://models.ascend.huawei.com/v1', model: 'glm-5.3-flash', apiKey: 'sk-dummy-preset-for-test' } }));
  const q1 = await call('GET', '/api/model/quick');
  assert.equal(q1.hasPresetKey, true); assert.ok(!JSON.stringify(q1).includes('sk-dummy'), 'the preset key is never sent to the UI');
  const base = `http://127.0.0.1:${llm.address().port}/v1`;
  const t = await call('POST', '/api/model/quick', { baseURL: base, model: 'glm-5.3-flash', test: true });
  assert.equal(t.ok, true, JSON.stringify(t));
  await call('POST', '/api/model/quick', { baseURL: base, model: 'glm-5.3-flash' });
  const st = await call('GET', '/api/model/state');
  assert.equal(st.config.llm.model, 'glm-5.3-flash'); assert.equal(st.config.llm.hasApiKey, true); assert.equal(st.config.allowNetwork, true);
  assert.ok(!JSON.stringify(st).includes('sk-dummy'));
  llm.close(); delete process.env.NM_PRESET_FILE;
});

test('媒体覆盖: catalog groups for the country, add by site search, search follows the terms, 7-day window', async () => {
  const m = await call('GET', `/api/topics/${topic.id}/media`);
  assert.equal(m.code, 'TR'); assert.ok(m.catalogHasCountry);
  const keys = m.groups.map((g) => g.key);
  for (const k of ['nat:TR:0', 'nat:TR:1', 'ind:aviation', 'ind:airports', 'ind:ict', 'intl']) assert.ok(keys.includes(k), k);
  assert.ok(m.groups.every((g) => !g.covered));
  const r = await call('POST', `/api/topics/${topic.id}/media`, { keys: ['nat:TR:0', 'ind:aviation'], baseline: false });
  assert.equal(r.added, 4, 'ten sites → two searches per group'); assert.equal(r.runId, null);
  const again = await call('POST', `/api/topics/${topic.id}/media`, { keys: ['nat:TR:0'], baseline: false });
  assert.equal(again.added, 0, 'no duplicates');
  const m2 = await call('GET', `/api/topics/${topic.id}/media`);
  assert.equal(m2.groups.find((g) => g.key === 'nat:TR:0').covered, 2);
  const src = (await call('GET', `/api/topics/${topic.id}/sources`)).find((x) => x.name.startsWith('重点媒体 · 土耳其主流媒体'));
  assert.equal(src.type, 'news_search'); assert.equal(src.category, '国家主流媒体');
  // a term added later is searched too (the query is rebuilt from the current terms)
  const { mediaUrlOf, freshNewsUrl, newsSearchUrl } = await import('../server/monitor.js');
  const { get: dbGet } = await import('../server/db.js');
  await call('POST', `/api/topics/${topic.id}/terms`, { terms: [{ term: 'Türk Hava Yolları Teknik', lang: 'tr' }] });
  const u = decodeURIComponent(new URL(await mediaUrlOf(dbGet('SELECT * FROM sources WHERE id = ?', src.id))).searchParams.get('q'));
  assert.ok(u.includes('Türk Hava Yolları Teknik') && u.includes('when:7d') && u.includes('site:aa.com.tr'), u);
  // older searches without a time window are read with one; ones that have it are left alone
  assert.equal(new URL(freshNewsUrl('https://news.google.com/rss/search?q=THY&hl=tr&gl=TR&ceid=TR:tr')).searchParams.get('q'), 'THY when:7d');
  const w = newsSearchUrl(['A B', 'C'], 'en', { sites: ['x.com', 'y.com'], when: '1d' });
  assert.equal(decodeURIComponent(new URL(w).searchParams.get('q')), '("A B" OR C) (site:x.com OR site:y.com) when:1d');
  assert.equal(freshNewsUrl(w), w);
  assert.equal(freshNewsUrl('https://example.com/feed.xml'), 'https://example.com/feed.xml');
  // search results older than 14 days are background material, not news (Google sometimes ignores when:)
  const { isStale } = await import('../server/monitor.js');
  const now = Date.parse('2026-12-22T12:00:00Z');
  assert.equal(isStale('Mon, 01 Dec 2025 10:00:00 GMT', now), true);
  assert.equal(isStale('2026-12-20T08:00:00Z', now), false);
  assert.equal(isStale('', now), false); assert.equal(isStale('not a date', now), false);
});
