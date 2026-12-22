// UI automation: drives the real app in Chromium against the local fixture site (mock AI).
// Usage: node tests/ui-smoke.mjs [screenshotDir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import http from 'node:http';
import { createFixture } from './fixture-site.mjs';

const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'nm-ui-shots'));
fs.mkdirSync(outDir, { recursive: true });
process.env.NM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-ui-'));
process.env.NM_AI_MOCK = '1';
process.env.NM_LOG_FILE = path.join(process.env.NM_DATA_DIR, 'NewsMonitor.log');
process.env.NM_SETTINGS_FILE = path.join(process.env.NM_DATA_DIR, 'NewsMonitor.settings.json');

// an earlier version next to this one, for the import page
const { makeOldVersion } = await import('./old-version.mjs');
const oldParent = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-ui-old-'));
makeOldVersion(oldParent);
process.env.NM_IMPORT_SCAN = path.join(oldParent, 'NewsMonitor-Portable-0.4.2-x64');
process.env.NM_INSTALLED_USERDATA = path.join(oldParent, 'none');

let chromium;
try { ({ chromium } = await import('playwright')); } catch { ({ chromium } = createRequire(import.meta.url)('playwright')); }

const { fixture, site } = createFixture();
await new Promise((ok) => fixture.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${fixture.address().port}`;
const { start } = await import('../server/index.js');
const { saveSettings } = await import('../server/settings.js');
saveSettings({ crawl: { delayMs: 0, timeoutSec: 10 }, schedule: { enabled: true, time: '08:17' } });
const server = start(0); await new Promise((ok) => server.on('listening', ok));
const app = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.DSF || 1) });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
const shot = async (name) => { await page.waitForTimeout(350); await page.screenshot({ path: path.join(outDir, `${name}.png`) }); console.log('📸', name); };
const step = (s) => console.log('→', s);
const api = (p, body) => fetch(app + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());
const waitRun = async (id) => { for (let i = 0; i < 200; i++) { const r = await api(`/api/runs/${id}`); if (['done', 'failed', 'cancelled'].includes(r.status)) return r; await new Promise((ok) => setTimeout(ok, 200)); } throw new Error('run timeout'); };

try {
  step('first launch shows welcome');
  await page.goto(app);
  await page.getByText('欢迎使用 业界动态监测').waitFor();
  await shot('01-welcome');
  await page.getByRole('button', { name: '新建第一个监测主题' }).click();

  step('wizard: keyword → AI terms');
  await page.getByPlaceholder('例如：土航').fill('土航');
  await page.getByRole('button', { name: '开始解析' }).click();
  await page.locator('.suggest-row input[value="Turkish Airlines"]').waitFor();
  await page.getByPlaceholder('手工补充跟踪词，多个用逗号分隔，回车添加').fill('Turkish Cargo, AJet');
  await page.keyboard.press('Enter');
  await page.locator('.ai-run').first().waitFor();
  await shot('02-wizard-terms');
  await page.locator('.ai-run summary').first().click();
  await page.locator('.ai-details[open]').first().waitFor();
  await shot('02b-ai-details');
  await page.locator('.ai-run summary').first().click();
  await page.getByRole('button', { name: '保存并生成监测范围 →' }).click();

  step('wizard: sources (replace AI urls with fixture)');
  await page.locator('.suggest-row input[value*="news.google.com"]').first().waitFor();
  await shot('03-wizard-sources');
  await page.locator('.suggest-list input[type=checkbox]:checked').evaluateAll((els) => els.forEach((e) => e.click()));
  const addSource = async (name, url, type) => {
    await page.getByPlaceholder('名称（可空）').fill(name);
    await page.getByPlaceholder('网址，如 https://www.redhat.com/en/about/newsroom').fill(url);
    await page.locator('.card select.input').first().selectOption(type);
    await page.getByRole('button', { name: '＋ 添加' }).click();
  };
  await addSource('土航官网（模拟）', base + '/', 'official');
  await addSource('ICT 供应商新闻室（模拟）', base + '/vendor/', 'vendor');
  await page.getByRole('button', { name: '保存监测范围 →' }).click();
  await page.getByText('准备就绪').waitFor();
  await page.getByRole('button', { name: '▶ 开始建立基线' }).click();

  step('live run view');
  await page.getByText('建立基线 #').waitFor();
  await page.locator('.st', { hasText: '完成' }).first().waitFor({ timeout: 30000 });
  await shot('04-run-baseline-done');

  step('site publishes news → check');
  site.extraNews.push({ slug: 'a3', title: 'Turkish Airlines orders 50 new wide-body aircraft', body: 'Turkish Airlines (THY) signed an order today for 50 new wide-body aircraft as part of its 2033 growth plan. Deliveries start in 2027.' });
  site.homeExtra = '<p>Breaking: new lounge opening in Istanbul this winter season.</p><p>Second line of brand new content on the home page.</p><p>Third line of fresh information for travellers today.</p>';
  site.vendorExtra.push({ slug: 'v3', title: 'Turkish Airlines selects hybrid cloud platform', body: 'Turkish Airlines selects the vendor hybrid cloud platform to modernise its reservation systems.' });
  site.vendorExtra.push({ slug: 'v2', title: 'Vendor quarterly update', body: 'Nothing about airlines.' });
  await page.locator('.sb-item', { hasText: '立即检查全部' }).click();
  await page.getByText('检查更新 #').waitFor();
  await page.locator('.page-head .st', { hasText: '完成' }).waitFor({ timeout: 60000 });
  await shot('05-run-check-done');

  step('topic overview');
  await page.locator('.topic-card').first().click();
  await page.locator('.page-head h1').waitFor();
  await shot('06-topic-overview');

  step('updates list (raw summary, grouped by day) → detail (AI judgement, collect) → back');
  await page.locator('.scoped .sb-item', { hasText: '原始新动态信息汇总' }).click();
  await page.locator('tr.clickable').first().waitFor();
  await page.locator('.day-row').nth(1).waitFor();
  await shot('07-updates');
  await page.locator('tr.clickable', { hasText: 'orders 50 new' }).click();
  await page.getByText('网页截图').waitFor();
  await page.locator('.ai-judge').waitFor();
  await page.locator('.page .row .btn', { hasText: '收藏' }).first().click();
  await page.locator('.menu-item', { hasText: '收藏' }).first().click();
  await page.getByRole('button', { name: /已收藏/ }).waitFor();
  await page.keyboard.press('Escape');
  await shot('08-item-detail');
  await page.getByRole('button', { name: '← 返回' }).click();
  await page.locator('tr.last').waitFor();

  step('AI 识别新动态: strong-only by default, filters; folder');
  await page.locator('.scoped .sb-item', { hasText: 'AI 识别新动态' }).click();
  await page.locator('.ai-filter').waitFor();
  await page.locator('tr.clickable').first().waitFor();
  const strongRows = await page.locator('tr.clickable').count();
  await shot('07b-ai-updates');
  await page.locator('.ai-filter .seg button', { hasText: '全部' }).click();
  await page.waitForFunction((n) => document.querySelectorAll('tr.clickable').length >= n, strongRows);
  await page.locator('.ai-filter .chip-toggle', { hasText: 'ICT 强相关' }).click();
  await page.waitForTimeout(200);
  await shot('07c-ai-updates-ict');
  await page.locator('.ai-filter .chip-toggle', { hasText: 'ICT 强相关' }).click();
  await page.locator('.ai-filter .seg button', { hasText: '强相关' }).first().click();
  await page.locator('.scoped .sb-item.sub', { hasText: '收藏' }).click();
  await page.locator('tr.clickable', { hasText: 'orders 50 new' }).waitFor();
  await shot('07d-folder');
  await page.locator('.scoped .sb-item', { hasText: '原始新动态信息汇总' }).click();
  await page.locator('tr.clickable').first().waitFor();

  step('每日要闻: card → detail → original; export; import');
  await page.locator('.scoped .sb-item', { hasText: '每日要闻' }).click();
  await page.locator('.digest-card .dg-title').first().waitFor();
  await shot('07e-digest');
  await page.locator('.digest-card .dg-title').first().click();
  await page.getByRole('link', { name: /打开原文/ }).waitFor();
  await page.getByRole('button', { name: '← 返回' }).click();
  await page.locator('.digest-card').waitFor();
  await page.getByRole('button', { name: /导出/ }).click();
  const dl = page.waitForEvent('download');
  await page.locator('.fmt-grid').first().locator('button', { hasText: 'Word' }).click();
  const docx = await (await dl).path();
  await page.locator('input[type=file][accept*=".pptx"]').setInputFiles({ name: 'hand.md', mimeType: 'text/markdown', buffer: Buffer.from('# 每日要闻 · 2026-11-29 · 手写\n\n手写的要闻总结。\n\n1. [外部新闻](https://example.com/n) — 外部来源\n   外部要点\n') });
  await page.locator('.day-row', { hasText: '11-29' }).waitFor();
  await page.locator('.digest-card .dg-title', { hasText: '外部新闻' }).click();
  await page.getByText('要闻详情').waitFor();
  await shot('07f-digest-imported');
  await page.locator('.modal-foot .btn', { hasText: '关闭' }).click();
  if (!docx || fs.statSync(docx).size < 1000) throw new Error('Word export empty');
  await page.locator('.scoped .sb-item', { hasText: '原始新动态信息汇总' }).click();
  await page.locator('tr.clickable').first().waitFor();

  step('column filter popover');
  await page.locator('th[data-col="source_name"] .fbtn').click();
  await page.getByText('条件筛选').waitFor();
  await shot('09-filter-popover');
  await page.keyboard.press('Escape');

  step('sources, library, terms');
  await page.locator('.scoped .sb-item', { hasText: '监测范围' }).click();
  await page.locator('tr.clickable').first().waitFor();
  await shot('10-sources');
  // 📰 媒体覆盖: national mainstream / trade / international media groups for the task's country
  await page.getByRole('button', { name: /媒体覆盖/ }).click();
  await page.locator('.media-group', { hasText: '土耳其主流媒体' }).waitFor();
  if ((await page.locator('.media-group').count()) < 5) throw new Error('media groups missing');
  await shot('10a-media-coverage');
  await page.getByRole('button', { name: '关闭' }).click();
  await page.locator('.scoped .sb-item', { hasText: '基线资料库' }).click();
  await page.locator('.src-row').nth(1).click();
  await page.locator('tr.clickable').first().waitFor();
  await shot('11-library');
  await page.locator('.scoped .sb-item', { hasText: '跟踪词' }).click();
  await page.locator('tr.clickable').first().waitFor();
  await shot('12-terms');
  await page.locator('thead input[type=checkbox]').first().check();
  await page.locator('.bulk-toggle').first().waitFor();
  await shot('12b-terms-bulk');
  await page.locator('.bulk-toggle button', { hasText: '关' }).first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('tbody .switch')].every((e) => !e.classList.contains('on')));
  await page.locator('.bulk-toggle button', { hasText: '开' }).first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('tbody .switch')].every((e) => e.classList.contains('on')));
  await page.locator('thead input[type=checkbox]').first().uncheck();

  step('workspace page + task wizard from the item menu');
  await page.locator('.scoped .sb-item', { hasText: '任务空间' }).click();
  await page.locator('tr.clickable').first().waitFor();
  await page.locator('.space-info').waitFor();
  await shot('12c-workspace');
  await page.getByRole('button', { name: '🩺 检查与修复' }).click();
  await page.locator('.modal').getByText(/任务空间完好|需要处理/).waitFor();
  await shot('12c2-space-check');
  await page.locator('.modal-foot .btn', { hasText: '修复所选' }).click();
  await page.locator('.modal-foot .btn', { hasText: '关闭' }).click();
  await page.getByRole('button', { name: '🕘 历史快照' }).click();
  await page.locator('.modal').getByText('历史快照').first().waitFor();
  await shot('12c3-space-snapshots');
  await page.locator('.modal-foot .btn', { hasText: '关闭' }).click();
  step('website structure map with red badges');
  await page.locator('.scoped .sb-item', { hasText: '网站结构' }).click();
  await page.locator('.sm-node').first().waitFor();
  await page.locator('.sm-badge').first().waitFor();
  await shot('12e-sitemap');
  await page.locator('.sm-node.ch-new').first().click();
  await page.locator('.sitemap-detail .sm-chg').waitFor();
  await shot('12f-sitemap-node');
  await page.locator('.scoped .sb-item', { hasText: '任务向导' }).click();
  await page.locator('.wizard-steps').waitFor();
  await shot('12d-wizard-existing');

  step('dashboard, notifications, logs, settings, help');
  await page.locator('.sb-item', { hasText: '仪表盘' }).click(); await page.locator('.chart-col').first().waitFor(); await shot('13-dashboard');
  await page.locator('.sb-item', { hasText: '通知管理' }).click(); await page.locator('tr.clickable').first().waitFor(); await shot('14-notifications');
  await page.locator('.sb-item', { hasText: '运行日志' }).click(); await page.locator('.feed-row').first().waitFor(); await shot('15-logs');
  await page.locator('[data-tour="settings"]').click(); await page.getByText('采集参数').first().waitFor(); await shot('16-settings');
  await page.locator('.side-nav a', { hasText: '数据目录' }).click(); await page.locator('#sec-data code').nth(1).waitFor(); await shot('16a-settings-data');
  await page.locator('[data-tour="settings"]').click();

  step('model connection: preset, test against a local OpenAI-compatible endpoint, save');
  const llm = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }); });
  await new Promise((ok) => llm.listen(0, '127.0.0.1', ok));
  await page.locator('.sb-item', { hasText: '模型连接' }).click();
  await page.getByText('允许连接大模型').first().waitFor();
  await page.locator('.mc-panel select.input').first().selectOption('ollama');
  await page.locator('.mc-panel input[placeholder="https://…/v1"]').fill(`http://127.0.0.1:${llm.address().port}/v1`);
  page.once('dialog', (d) => d.accept()); // “只为这次测试连接一次”
  await page.getByRole('button', { name: '🔌 测试' }).click();
  await page.getByText('连接成功').waitFor();
  // a successful test of unsaved values offers to save them (features always use the saved connection)
  await page.locator('.modal').getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('模型连接已保存').first().waitFor();
  await shot('16b-model-connection');
  llm.close();
  await page.locator('[data-tour="help"]').click(); await page.getByText('快速开始').first().waitFor(); await shot('17-help');
  await page.locator('.tabs button', { hasText: '需求文档' }).click(); await shot('18-help-req');
  await page.locator('[data-tour="help"]').click();

  step('page help + tour');
  await page.locator('.page-help').click(); await shot('19-page-help'); await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new Event('nm-tour')));
  await page.locator('.tour-card').waitFor(); await shot('20-tour');
  await page.getByRole('button', { name: '跳过' }).click();

  step('import earlier settings, then earlier tasks');
  await page.locator('.sb-item', { hasText: '导入历史设置' }).click();
  await page.locator('.imp-cand').first().waitFor();
  await page.locator('.imp-cand').first().click();
  await page.locator('.imp-row').first().waitFor();
  await shot('24a-import-settings');
  await page.getByRole('button', { name: /导入所选设置/ }).click();
  await page.getByText('导入结果').waitFor();
  await page.locator('.sb-item', { hasText: '导入历史任务' }).click();
  await page.locator('.imp-cand').first().waitFor();
  await page.locator('.imp-cand').first().click();
  await page.locator('.imp-row').first().waitFor();
  await shot('24b-import-tasks');
  await page.getByRole('button', { name: /导入所选任务/ }).click();
  await page.getByText('导入结果').waitFor();
  await page.locator('.imp-missing').first().waitFor();
  await shot('24c-import-result');

  step('业务与技术全景图: build, select module, maximize / minimize panels');
  await page.locator('.topic-card').first().click();
  await page.locator('.scoped .sb-item', { hasText: '全景图' }).click();
  // the check already built it (daily auto-update); otherwise build it here
  await page.locator('.pa-mod, button:has-text("🏛 建立全景图")').first().waitFor();
  if (await page.getByRole('button', { name: '🏛 建立全景图' }).count()) await page.getByRole('button', { name: '🏛 建立全景图' }).click();
  await page.locator('.pa-mod:not(.st-unknown)').first().waitFor({ timeout: 30000 });
  if (!(await page.locator('label:has-text("每日自动更新") .switch.on').count())) throw new Error('daily auto-update switch not shown as on');
  if (!(await page.locator('.pa-mod.st-unknown').count())) throw new Error('panorama: no blank (unknown) module');
  await page.locator('.pa-mod:not(.st-unknown)').first().click(); await page.locator('.pano-facts').waitFor(); await shot('25-panorama');
  await page.locator('.pg-head', { hasText: '架构图' }).dblclick(); await page.waitForTimeout(150); await shot('26-panorama-max');
  await page.keyboard.press('Escape'); if ((await page.locator('.pg-panel').count()) !== 4) throw new Error('Esc did not restore the panels');
  await page.locator('.pg-head', { hasText: '评论' }).locator('.pg-btn[title="最小化到下方"]').click();
  await page.locator('.pg-chip').first().waitFor(); await shot('27-panorama-min');
  await page.getByRole('button', { name: '重置布局' }).click();
  // content language: English is translated on first choice (AI progress), then cached; back to the original
  await page.locator('.pano-lang select').selectOption('en');
  await page.locator('.pa-mod', { hasText: '[en]' }).first().waitFor({ timeout: 30000 });
  await page.locator('.pa-mod:not(.st-unknown)').first().click(); await shot('27b-panorama-content-en');
  if (!(await page.locator('.pano-lang option[value="en"]').textContent()).includes('✓')) throw new Error('English not marked as cached');
  await page.locator('.pano-lang select').selectOption('zh');
  await page.waitForFunction(() => !document.querySelector('.pa-mod')?.textContent?.includes('[en]'));

  step('要闻汇编: generate the last 7 days');
  await page.locator('.sb-item', { hasText: '要闻汇编' }).first().click();
  await page.getByRole('button', { name: '⚡ 立即生成近一周要闻' }).click();
  await page.locator('.compile-main .digest-card').waitFor({ timeout: 30000 }); await shot('28-compile');

  step('大模型快速配置 dialog');
  await page.locator('.sb-item', { hasText: '模型连接' }).first().click();
  await page.locator('.quick-card').click(); await page.locator('.quick-form').waitFor(); await shot('29-quick-model');
  await page.getByRole('button', { name: '稍后' }).click();

  step('interface language: English, German, back to Chinese');
  const setLang = (lang) => fetch(app + '/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang }) });
  await page.locator('[data-tour="settings"]').click(); await page.getByText('采集参数').first().waitFor();
  await page.locator('#sec-theme').scrollIntoViewIfNeeded();
  await page.locator('#sec-theme').getByRole('button', { name: 'English' }).click();
  await page.locator('.sb-item', { hasText: 'Dashboard' }).waitFor(); await shot('30-lang-en-settings');
  await page.locator('.topic-card').first().click();
  await page.locator('.scoped .sb-item', { hasText: 'Panorama' }).click(); await page.locator('.pa-mod').first().waitFor(); await shot('31-lang-en-panorama');
  await setLang('de'); await page.reload(); await page.locator('.sb-item', { hasText: 'Einstellungen' }).waitFor(); await shot('32-lang-de');
  await setLang('zh'); await page.reload(); await page.locator('.sb-item', { hasText: '仪表盘' }).waitFor();

  step('dark theme');
  await api('/api/settings', null);
  await fetch(app + '/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: 'dark' }) });
  await page.reload();
  await page.locator('.sb-item', { hasText: '仪表盘' }).waitFor();
  await page.locator('.topic-card').first().click();
  await page.locator('.scoped .sb-item', { hasText: 'AI 识别新动态' }).click(); await page.locator('tr.clickable').first().waitFor(); await shot('21-dark-updates');
  await page.locator('tr.clickable', { hasText: 'orders 50 new' }).click(); await page.getByText('网页截图').waitFor(); await shot('22-dark-detail');
  await page.locator('.sb-item', { hasText: '仪表盘' }).click(); await page.locator('.chart-col').first().waitFor(); await shot('23-dark-dashboard');
  await page.locator('.topic-card').first().click(); await page.locator('.scoped .sb-item', { hasText: '网站结构' }).click(); await page.locator('.scan-chip').first().waitFor(); await page.locator('.scan-chip:has(.dot-badge)').first().click(); await page.locator('.sm-badge').first().waitFor(); await shot('23b-dark-sitemap');

  step('sidebar collapses and expands again');
  await page.locator('.sidebar button[title="收起侧栏"]').click();
  await page.locator('.sidebar.collapsed').waitFor(); await shot('23c-sidebar-collapsed');
  await page.locator('.sidebar button[title="展开侧栏"]').click();
  await page.locator('.sidebar:not(.collapsed) .sb-title').waitFor();

  step('narrow window');
  await page.setViewportSize({ width: 1024, height: 700 });
  await page.locator('.sb-item', { hasText: '全部新动态' }).first().click(); await page.locator('tr.clickable').first().waitFor(); await shot('24-narrow');
} catch (e) {
  errors.push(`step failed: ${e.message.split('\n')[0]} @ ${(e.stack || '').split('\n').find((l) => l.includes('ui-smoke.mjs')) || ''}`);
  await page.screenshot({ path: path.join(outDir, 'zz-failure.png') }).catch(() => {});
} finally {
  await browser.close();
  const { closeBrowser } = await import('../server/screenshot.js'); await closeBrowser();
  server.close(); fixture.close();
  if (errors.length) { console.error('❌ UI errors:\n' + errors.join('\n')); process.exitCode = 1; } else console.log(`✅ UI smoke passed; screenshots in ${outDir}`);
  setTimeout(() => process.exit(), 100);
}
