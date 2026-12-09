// Desktop data-directory test (needs a display: xvfb-run -a node tests/electron-datadir.mjs [shots])
// migrate → restart uses the copy (original kept) → startup chooser picks the old folder → closing the chooser quits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'nm-datadir-shots'));
fs.mkdirSync(out, { recursive: true });
let pw; try { pw = await import('playwright'); } catch { pw = createRequire(import.meta.url)('playwright'); }
const electronBin = createRequire(import.meta.url)('electron');
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-dd-'));
const userData = path.join(cfg, '业界动态监测');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'desktop.json'), JSON.stringify({ closeAction: 'tray' }));
const env = { ...process.env, XDG_CONFIG_HOME: cfg, NM_AI_MOCK: '1', NM_SETTINGS_FILE: path.join(cfg, 'app-dir', 'NewsMonitor.settings.json'), NM_LOG_FILE: path.join(cfg, 'NewsMonitor.log') };
const oldDir = path.join(userData, 'data');
const newDir = path.join(cfg, '新的数据盘', 'monitor-data');
const fails = [];
const check = (ok, msg) => { console.log(ok ? '✓' : '✗', msg); if (!ok) fails.push(msg); };
const launch = () => pw._electron.launch({ executablePath: electronBin, args: [root, '--no-sandbox'], env, cwd: root, timeout: 60000 });
const portOf = (w) => Number(new URL(w.url()).port);
const call = async (port, m, p, b) => (await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();
const closeApp = async (app) => { await app.evaluate(({ app: a }) => { a.emit('before-quit'); a.quit(); }).catch(() => {}); await app.close().catch(() => {}); };
const mainWindow = async (app) => { const w = app.windows().find((x) => x.url().startsWith('http://127.0.0.1')) || await app.waitForEvent('window', { predicate: (x) => x.url().startsWith('http://127.0.0.1'), timeout: 30000 }); await w.waitForSelector('.sb-title', { timeout: 30000 }); for (let i = 0; i < 2; i++) await w.locator('.modal-head .icon-btn').first().click({ timeout: 3000 }).catch(() => {}); return w; }; // closes the settings notice, then the welcome

try {
  // 1) first run: create data, then ask to migrate it (no restart inside the test harness)
  let app = await launch();
  let win = await mainWindow(app); let port = portOf(win);
  await call(port, 'POST', '/api/topics', { input: 'A-主题' });
  const st1 = await call(port, 'GET', '/api/state');
  check(path.resolve(st1.dataDir) === oldDir, `first run uses the default folder (${st1.dataDir})`);
  const bad1 = await win.evaluate((d) => window.desktop.planDataDir(d, 'open'), oldDir);
  check(!bad1.ok && /当前/.test(bad1.reason), `refuses the current folder (${bad1.reason})`);
  const bad2 = await win.evaluate((d) => window.desktop.planDataDir(d, 'copy'), path.join(oldDir, 'sub'));
  check(!bad2.ok && /里面/.test(bad2.reason), `refuses a folder inside the current one (${bad2.reason})`);
  const r = await win.evaluate((d) => window.desktop.switchDataDir(d, 'copy', false), newDir);
  check(r.ok && r.target === newDir, `migration planned to ${r.target}`);
  await closeApp(app);

  // 2) restart: copy happens before the service opens anything, then the new folder is used
  app = await launch();
  win = await mainWindow(app); port = portOf(win);
  const st2 = await call(port, 'GET', '/api/state');
  check(path.resolve(st2.dataDir) === newDir, `after restart the new folder is used (${st2.dataDir})`);
  const topics2 = await call(port, 'GET', '/api/topics');
  check(topics2.some((t) => t.input === 'A-主题'), 'data was copied (topic present)');
  check(fs.existsSync(path.join(oldDir, 'monitor.db')), 'original folder kept');
  await call(port, 'POST', '/api/topics', { input: 'B-只在新目录' });
  const bad3 = await win.evaluate((d) => window.desktop.planDataDir(d, 'copy'), oldDir);
  check(!bad3.ok && /已有监测数据/.test(bad3.reason), `migration into a folder with data is refused (${bad3.reason})`);
  await win.locator('[data-tour="settings"]').click();
  await win.locator('#sec-data').scrollIntoViewIfNeeded();
  await win.getByText('迁移到新目录').first().waitFor();
  await win.waitForTimeout(400);
  await win.locator('#sec-data').screenshot({ path: path.join(out, 'd1-settings-datadir.png') });
  const dirs = await win.evaluate(() => window.desktop.dataDirs());
  check(dirs.history.length === 2 && dirs.current.size > 0 && dirs.current.free > 0, `history ${dirs.history.length} folders, size ${dirs.current.size}, free ${dirs.current.free}`);
  await closeApp(app);

  // 3) restart: two folders used → chooser before anything is opened; pick the old one
  app = await launch();
  const chooser = await app.firstWindow();
  await chooser.waitForSelector('.item', { timeout: 30000 });
  check((await chooser.title()).includes('选择数据目录'), 'startup chooser shown');
  await chooser.screenshot({ path: path.join(out, 'd2-chooser.png') });
  await chooser.locator('.item', { hasText: oldDir }).click();
  await chooser.locator('#open').click();
  win = await mainWindow(app); port = portOf(win);
  const st3 = await call(port, 'GET', '/api/state');
  const topics3 = await call(port, 'GET', '/api/topics');
  check(path.resolve(st3.dataDir) === oldDir && !topics3.some((t) => t.input === 'B-只在新目录'), 'chosen folder opened immediately (its own data)');
  await closeApp(app);

  // 4) closing the chooser quits the app
  app = await launch();
  const ch = await app.firstWindow(); await ch.waitForSelector('.item', { timeout: 30000 });
  const exited = new Promise((res) => app.process().once('exit', () => res(true)));
  await ch.close();
  check(await Promise.race([exited, new Promise((res) => setTimeout(() => res(false), 15000))]), 'closing the chooser quits the app');
  await app.close().catch(() => {});

  // 5) "remember" turns the chooser off
  app = await launch();
  const ch2 = await app.firstWindow(); await ch2.waitForSelector('.item', { timeout: 30000 });
  await ch2.locator('#remember').check(); await ch2.locator('#open').click();
  await mainWindow(app); await closeApp(app);
  app = await launch();
  win = await mainWindow(app);
  check(app.windows().length === 1, 'after "remember" the app starts without asking');
  await closeApp(app);
} catch (e) {
  fails.push(e.message.split('\n')[0]); console.error(e);
} finally {
  console.log(fails.length ? `❌ ${fails.length} failed` : `✅ data directory test passed; screenshots in ${out}`);
  process.exit(fails.length ? 1 : 0);
}
