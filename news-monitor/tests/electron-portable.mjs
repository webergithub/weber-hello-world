// Portable (green) version test (needs a display: xvfb-run -a node tests/electron-portable.mjs [shots])
// With the portable marker, data, profile, settings and log all live in the application folder and nothing is
// written to the user's application-data folder; the data folder is remembered relative, so moving the whole
// application folder keeps working.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'nm-portable-shots'));
fs.mkdirSync(out, { recursive: true });
let pw; try { pw = await import('playwright'); } catch { pw = createRequire(import.meta.url)('playwright'); }
const electronBin = createRequire(import.meta.url)('electron');
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-home-'));            // stands in for %APPDATA%
const appDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-')), 'U盘', 'NewsMonitor');
fs.mkdirSync(appDir, { recursive: true });
const fails = [];
const check = (ok, msg) => { console.log(ok ? '✓' : '✗', msg); if (!ok) fails.push(msg); };
const launch = (dir) => pw._electron.launch({ executablePath: electronBin, args: [root, '--no-sandbox'], cwd: root, timeout: 60000,
  env: { ...process.env, XDG_CONFIG_HOME: cfg, NM_AI_MOCK: '1', NM_PORTABLE: '1', NM_PORTABLE_DIR: dir, NM_SETTINGS_FILE: '', NM_LOG_FILE: '' } });
const mainWindow = async (app) => { const w = app.windows().find((x) => x.url().startsWith('http://127.0.0.1')) || await app.waitForEvent('window', { predicate: (x) => x.url().startsWith('http://127.0.0.1'), timeout: 30000 }); await w.waitForSelector('.sb-title', { timeout: 30000 }); await w.locator('.modal-head .icon-btn').click({ timeout: 3000 }).catch(() => {}); return w; };
const closeApp = async (app) => { await app.evaluate(({ app: a }) => { a.emit('before-quit'); a.quit(); }).catch(() => {}); await app.close().catch(() => {}); };
const call = async (w, m, p, b) => (await fetch(`http://127.0.0.1:${new URL(w.url()).port}${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();

try {
  let app = await launch(appDir);
  let win = await mainWindow(app);
  await call(win, 'POST', '/api/topics', { input: '绿色版主题' });
  const st = await call(win, 'GET', '/api/state');
  check(path.resolve(st.dataDir) === path.join(appDir, 'data'), `data folder inside the app folder (${st.dataDir})`);
  const info = await win.evaluate(() => window.desktop.info());
  check(info.portable === true && path.resolve(info.appDir) === appDir, 'desktop reports the green version');
  check(path.resolve(info.settingsFile) === path.join(appDir, 'NewsMonitor.settings.json'), `settings file beside the app (${info.settingsFile})`);
  await win.locator('[data-tour="settings"]').click(); await win.getByText('运行方式').waitFor();
  await win.screenshot({ path: path.join(out, 'portable-settings.png') });
  await closeApp(app);
  for (const f of ['NewsMonitor.settings.json', 'NewsMonitor.log', 'data/monitor.db', 'data/任务', 'profile']) check(fs.existsSync(path.join(appDir, f)), `${f} in the app folder`);
  const leaked = fs.existsSync(path.join(cfg, '业界动态监测'));
  check(!leaked, 'nothing written to the application-data folder');
  const s = JSON.parse(fs.readFileSync(path.join(appDir, 'NewsMonitor.settings.json'), 'utf8'));
  check(s.desktop?.dataDir === 'data', `data folder remembered relative (${s.desktop?.dataDir})`);

  // move the whole folder (as when copying to another drive) — everything is found again
  const moved = path.join(path.dirname(path.dirname(appDir)), '移动后', 'NewsMonitor');
  fs.mkdirSync(path.dirname(moved), { recursive: true }); fs.renameSync(appDir, moved);
  app = await launch(moved);
  win = await mainWindow(app);
  const st2 = await call(win, 'GET', '/api/state');
  const topics = await call(win, 'GET', '/api/topics');
  check(path.resolve(st2.dataDir) === path.join(moved, 'data') && topics.some((t) => t.name.includes('绿色版主题')), 'after moving the folder the same data opens');
  await closeApp(app);
} catch (e) { fails.push(String(e.stack || e)); console.error(e); }
if (fails.length) { console.log(`❌ ${fails.length} failed`); process.exit(1); }
console.log('✅ portable test passed');
process.exit(0);
