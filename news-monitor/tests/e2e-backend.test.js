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
  await call('POST', `/api/topics/${topic.id}/sources`, { sources: [
    { name: 'Fixture 官网', url: base + '/', type: 'official' },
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
  assert.ok(doc && doc.file_path && fs.existsSync(path.join(tmp, doc.file_path)), 'pdf downloaded');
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
  if (!process.env.NM_NO_SHOTS) assert.ok(art.screenshot_path && fs.existsSync(path.join(tmp, art.screenshot_path)), 'screenshot saved');
  const notes = await call('GET', '/api/notifications');
  assert.ok(notes.some((n) => n.category === '新动态' && n.target.itemId === art.id));
  assert.equal(upd.filter((u) => u.title === 'Turkish Airlines orders new aircraft').length, 1, 'same article from two sources is reported once');
  // second check: nothing new
  const again = await waitRun((await call('POST', '/api/runs', { type: 'check', topicId: topic.id })).id);
  assert.equal(again.stats.newItems || 0, 0);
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
