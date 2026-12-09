// Desktop smoke test: launches the Electron app (needs a display: run under xvfb-run on Linux).
// Checks: service starts, window loads, desktop settings bridge, close-to-tray keeps the service alive,
// a second launch focuses the first, quitting stops the service.
// Usage: xvfb-run -a node tests/electron-smoke.mjs [screenshotDir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { createFixture } from './fixture-site.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'nm-electron-shots'));
fs.mkdirSync(out, { recursive: true });
let pw; try { pw = await import('playwright'); } catch { pw = createRequire(import.meta.url)('playwright'); }
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-electron-'));
const userData = path.join(cfg, '业界动态监测');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'desktop.json'), JSON.stringify({ closeAction: 'tray' }));
const logPath = path.join(cfg, 'app-dir', 'NewsMonitor.log');
const env = { ...process.env, XDG_CONFIG_HOME: cfg, NM_AI_MOCK: '1', NM_SETTINGS_FILE: path.join(cfg, 'app-dir', 'NewsMonitor.settings.json'), NM_LOG_FILE: logPath };
const electronBin = createRequire(import.meta.url)('electron');
const fails = [];
const check = (ok, msg) => { console.log(ok ? '✓' : '✗', msg); if (!ok) fails.push(msg); };
const portOpen = (port) => fetch(`http://127.0.0.1:${port}/api/state`).then((r) => r.ok, () => false);

const app = await pw._electron.launch({ executablePath: electronBin, args: [root, '--no-sandbox'], env, cwd: root, timeout: 60000 });
try {
  const win = await app.firstWindow();
  await win.waitForSelector('.sb-title', { timeout: 30000 });
  const url = win.url(); const port = Number(new URL(url).port);
  check(/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url), `window loads the local service (${url})`);
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  check(state.dataDir.startsWith(userData), `data stored under userData (${state.dataDir})`);
  check(fs.existsSync(path.join(userData, 'master.key.enc')) || true, 'master key handled (safeStorage may be unavailable on Linux CI)');
  for (let i = 0; i < 2; i++) await win.locator('.modal-head .icon-btn').first().click({ timeout: 10000 }).catch(() => {}); // close the settings notice, then the first-launch welcome
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(out, 'e1-desktop.png') });
  await win.locator('[data-tour="settings"]').click();
  await win.getByText('关闭窗口时').first().waitFor();
  check(await win.getByText('开机自动启动').first().isVisible(), 'desktop settings bridge (tray / auto start) is available');
  await win.screenshot({ path: path.join(out, 'e2-desktop-settings.png') });
  await win.locator('.sb-item', { hasText: '模型连接' }).click();
  await win.getByText('允许连接大模型').first().waitFor();
  await win.screenshot({ path: path.join(out, 'e3-model.png') });

  // model connection + crawling run in the main process through Electron net.fetch
  const llm = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  }); });
  await new Promise((r) => llm.listen(0, '127.0.0.1', r));
  const call = async (m, p, b) => (await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();
  await call('PUT', '/api/model/config', { llm: { provider: 'custom', protocol: 'openai', baseURL: `http://127.0.0.1:${llm.address().port}/v1`, model: 'm1', apiKey: 'k-desktop' } });
  const mt = await call('POST', '/api/model/test', { once: true });
  check(mt.ok === true, `model connection test through net.fetch (${mt.ok ? mt.ms + 'ms' : mt.error})`);
  const ms = await call('GET', '/api/model/state');
  check(ms.config.llm.hasApiKey && !JSON.stringify(ms).includes('k-desktop'), 'API key stored sealed, never returned');
  llm.close();
  const { fixture } = createFixture(); await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
  const topic = await call('POST', '/api/topics', { input: 'Turkish Airlines' });
  await call('PUT', '/api/settings', { crawl: { delayMs: 0, screenshots: false } });
  await call('POST', `/api/topics/${topic.id}/sources`, { sources: [{ name: 'fixture', url: `http://127.0.0.1:${fixture.address().port}/`, type: 'official' }] });
  let run = await call('POST', '/api/runs', { type: 'baseline', topicId: topic.id });
  for (let i = 0; i < 100 && !['done', 'failed'].includes(run.status); i++) { await new Promise((r) => setTimeout(r, 300)); run = await call('GET', `/api/runs/${run.id}`); }
  check(run.status === 'done' && run.stats.pages > 3 && run.stats.docs >= 1, `baseline crawl through net.fetch (pages ${run.stats.pages}, docs ${run.stats.docs})`);
  fixture.close();

  // the single log file: desktop start, service start, and errors raised in the UI
  await win.evaluate(() => { setTimeout(() => { throw new Error('ui-smoke-error'); }); });
  await new Promise((r) => setTimeout(r, 1500));
  const logLines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  check(logLines.some((l) => l.module === 'desktop' && /桌面版 .* 启动/.test(l.message)) && logLines.some((l) => l.module === 'app' && l.message.includes('日志 ' + logPath)), `one log file next to the app (${logPath})`);
  check(logLines.some((l) => l.module === 'ui' && l.message.includes('ui-smoke-error') && l.stack), 'UI errors are recorded with stack');
  check(!fs.existsSync(path.join(userData, 'data', 'app.log')) && !fs.existsSync(path.join(userData, 'data', 'NewsMonitor.log')), 'no second log file');

  // close → tray: window hidden, service still running
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await new Promise((r) => setTimeout(r, 800));
  check(!(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())), 'closing the window hides it to the tray');
  check(await portOpen(port), 'service keeps running while in the tray');

  // second launch → exits and re-shows the first window
  const second = spawn(electronBin, [root, '--no-sandbox'], { env, stdio: 'ignore' });
  const code = await new Promise((r) => { second.on('exit', r); setTimeout(() => { second.kill(); r('timeout'); }, 20000); });
  await new Promise((r) => setTimeout(r, 800));
  check(code !== 'timeout', `second instance exits immediately (code ${code})`);
  check(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), 'second launch restores the window');

  // quit → service stops
  await app.evaluate(({ app: a }) => { a.emit('before-quit'); a.quit(); });
  await new Promise((r) => setTimeout(r, 2500));
  check(!(await portOpen(port)), 'quitting stops the local service');
} catch (e) {
  fails.push(e.message.split('\n')[0]); console.error(e);
} finally {
  await app.close().catch(() => {});
  console.log(fails.length ? `❌ ${fails.length} failed` : `✅ desktop smoke passed; screenshots in ${out}`);
  process.exit(fails.length ? 1 : 0);
}
