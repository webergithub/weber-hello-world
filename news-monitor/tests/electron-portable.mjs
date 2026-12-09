// Green (portable) version test (needs a display: xvfb-run -a node tests/electron-portable.mjs [shots])
//  1) a green copy keeps program, default data and log in its folder; settings + key store go to the user folder
//     (shared with the installed version and every other copy); the data folder is remembered absolute
//  2) moving the folder: the data beside the exe is found again
//  3) upgrade from v0.4.2–v0.4.4 (settings next to the exe, relative data folder, profile\ key store), new version
//     unzipped side by side: the old settings are migrated into the user folder on first start and the old data opens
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
const home1 = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-home-'));            // stands in for %APPDATA%
const userDir1 = path.join(home1, '业界动态监测');
const appDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-')), 'U盘', 'NewsMonitor');
fs.mkdirSync(appDir, { recursive: true });
const fails = [];
const check = (ok, msg) => { console.log(ok ? '✓' : '✗', msg); if (!ok) fails.push(msg); };
const launch = (dir, home, extra = []) => pw._electron.launch({ executablePath: electronBin, args: [root, '--no-sandbox', ...extra], cwd: root, timeout: 60000,
  env: { ...process.env, XDG_CONFIG_HOME: home, NM_AI_MOCK: '1', NM_PORTABLE: '1', NM_PORTABLE_DIR: dir, NM_SETTINGS_FILE: '', NM_LOG_FILE: '' } });
const mainWindow = async (app) => { const w = app.windows().find((x) => x.url().startsWith('http://127.0.0.1')) || await app.waitForEvent('window', { predicate: (x) => x.url().startsWith('http://127.0.0.1'), timeout: 30000 }); await w.waitForSelector('.sb-title', { timeout: 30000 }); for (let i = 0; i < 2; i++) await w.locator('.modal-head .icon-btn').first().click({ timeout: 3000 }).catch(() => {}); return w; }; // closes the settings notice, then the welcome
const closeApp = async (app) => { await app.evaluate(({ app: a }) => { a.emit('before-quit'); a.quit(); }).catch(() => {}); await app.close().catch(() => {}); };
const call = async (w, m, p, b) => (await fetch(`http://127.0.0.1:${new URL(w.url()).port}${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json();
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

try {
  // 1) first run of a green copy
  let app = await launch(appDir, home1);
  let win = await mainWindow(app);
  check(win && true, 'started');
  await call(win, 'POST', '/api/topics', { input: '绿色版主题' });
  await call(win, 'PUT', '/api/settings', { schedule: { time: '07:07' } });
  const st = await call(win, 'GET', '/api/state');
  check(['new', 'same'].includes(st.settingsStatus?.kind), `first start: new settings notice (${st.settingsStatus?.kind})`);
  check(path.resolve(st.dataDir) === path.join(appDir, 'data'), `default data folder inside the app folder (${st.dataDir})`);
  const info = await win.evaluate(() => window.desktop.info());
  check(info.portable === true, 'desktop reports the green version');
  check(path.resolve(info.settingsFile) === path.join(userDir1, 'NewsMonitor.settings.json'), `settings file in the user folder (${info.settingsFile})`);
  await win.locator('[data-tour="settings"]').click(); await win.getByText('运行方式').waitFor();
  await win.screenshot({ path: path.join(out, 'portable-settings.png') });
  await closeApp(app);
  for (const f of ['NewsMonitor.log', 'data/monitor.db', 'data/任务']) check(fs.existsSync(path.join(appDir, f)), `${f} in the app folder`);
  check(!fs.existsSync(path.join(appDir, 'NewsMonitor.settings.json')) && !fs.existsSync(path.join(appDir, 'profile')), 'no settings file / profile in the app folder');
  const s = readJson(path.join(userDir1, 'NewsMonitor.settings.json'));
  check(s.desktop?.dataDir === path.join(appDir, 'data') && s.app?.schedule?.time === '07:07', `user-folder settings hold the absolute data folder (${s.desktop?.dataDir})`);

  // a second green copy (new version unzipped elsewhere) reads the same settings and opens the same data
  const appDir2 = path.join(path.dirname(path.dirname(appDir)), 'NewsMonitor-Portable-0.4.5-x64', 'NewsMonitor');
  fs.mkdirSync(appDir2, { recursive: true });
  app = await launch(appDir2, home1); win = await mainWindow(app);
  const st2 = await call(win, 'GET', '/api/state'); const t2 = await call(win, 'GET', '/api/topics');
  check(st2.settingsStatus?.kind === 'same' && readJson(path.join(userDir1, 'NewsMonitor.settings.json')).meta?.lastAppDir === appDir2, 'another copy: the existing settings are adopted and acknowledged');
  check(path.resolve(st2.dataDir) === path.join(appDir, 'data') && t2.some((t) => t.name.includes('绿色版主题')) && st2.settings.schedule.time === '07:07', 'another copy reads the shared settings — no setup, same data');
  await closeApp(app);

  // 2) move the first copy: its data is found beside the exe again
  const moved = path.join(path.dirname(path.dirname(appDir)), '移动后', 'NewsMonitor');
  fs.mkdirSync(path.dirname(moved), { recursive: true }); fs.renameSync(appDir, moved);
  app = await launch(moved, home1); win = await mainWindow(app);
  const st3 = await call(win, 'GET', '/api/state'); const t3 = await call(win, 'GET', '/api/topics');
  check(path.resolve(st3.dataDir) === path.join(moved, 'data') && t3.some((t) => t.name.includes('绿色版主题')), 'after moving the folder the data beside the exe opens');
  await closeApp(app);

  // 3) upgrade from an older green copy that kept its settings beside the exe
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-home2-'));
  const userDir2 = path.join(home2, '业界动态监测');
  const par = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-up-'));
  const oldApp = path.join(par, 'NewsMonitor-Portable-0.4.2-x64', 'NewsMonitor');
  fs.cpSync(path.join(moved, 'data'), path.join(oldApp, 'data'), { recursive: true });
  fs.mkdirSync(path.join(oldApp, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(oldApp, 'profile', 'master.key.enc'), 'sealed-by-the-old-copy'); // stands in for the old key store
  fs.writeFileSync(path.join(oldApp, 'NewsMonitor.portable'), '');
  fs.writeFileSync(path.join(oldApp, 'NewsMonitor.settings.json'), JSON.stringify({ version: 1, app: { theme: 'dark', schedule: { enabled: true, time: '06:06' } }, desktop: { dataDir: 'data', closeAction: 'tray' } }));
  const newApp = path.join(par, 'NewsMonitor-Portable-0.4.5-x64', 'NewsMonitor');
  fs.mkdirSync(newApp, { recursive: true });
  app = await launch(newApp, home2);
  { // the start-up notice says the old settings were imported by default, before it is closed
    const w = app.windows().find((x) => x.url().startsWith('http://127.0.0.1')) || await app.waitForEvent('window', { predicate: (x) => x.url().startsWith('http://127.0.0.1'), timeout: 30000 });
    await w.getByText('已导入旧版本的设置').first().waitFor({ timeout: 20000 }).then(() => check(true, 'start-up notice: old settings imported by default'), () => check(false, 'start-up notice shown'));
    await w.screenshot({ path: path.join(out, 'portable-migrated.png') });
  }
  win = await mainWindow(app);
  const st4 = await call(win, 'GET', '/api/state'); const t4 = await call(win, 'GET', '/api/topics');
  check(st4.settingsMigratedFrom === path.join(oldApp, 'NewsMonitor.settings.json'), `old settings found and migrated (${st4.settingsMigratedFrom})`);
  check(st4.settings.schedule.time === '06:06' && st4.settings.theme === 'dark', 'old settings in effect');
  check(path.resolve(st4.dataDir) === path.join(oldApp, 'data') && t4.some((t) => t.name.includes('绿色版主题')), `old data opens (${st4.dataDir})`);
  await closeApp(app);
  const s2 = readJson(path.join(userDir2, 'NewsMonitor.settings.json'));
  check(s2.desktop?.dataDir === path.join(oldApp, 'data') && s2.desktop?.closeAction === 'tray', 'user-folder settings written with the absolute data folder');
  check(fs.existsSync(path.join(userDir2, 'master.key.enc')) && fs.readFileSync(path.join(userDir2, 'master.key.enc'), 'utf8') === 'sealed-by-the-old-copy', 'the old key store came along (API key keeps working)');

  // 4) double-clicking a .nmtask (exe started with the file) on a fresh install opens that task in place
  const taskDir = path.join(moved, 'data', '任务');
  const nm = fs.readdirSync(taskDir).map((d) => path.join(taskDir, d)).flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith('.nmtask')).map((f) => path.join(d, f)))[0];
  check(!!nm, `task folder has a .nmtask file (${nm})`);
  const home3 = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-home3-'));
  const fresh = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nm-pt-fresh-')), 'NewsMonitor'); fs.mkdirSync(fresh, { recursive: true });
  app = await launch(fresh, home3, [nm]); win = await mainWindow(app);
  let opened = null;
  for (let i = 0; i < 40 && !opened; i++) { await new Promise((ok) => setTimeout(ok, 250)); const ts = await call(win, 'GET', '/api/topics'); opened = ts.find((t) => t.name.includes('绿色版主题')); }
  check(opened && opened.ws_linked === 1 && opened.workspace === path.dirname(nm), `the task opens from its .nmtask, linked in place (${opened?.workspace})`);
  await win.locator('.page-head h1').filter({ hasText: '绿色版主题' }).first().waitFor({ timeout: 10000 }).then(() => check(true, 'the window shows the opened task'), () => check(false, 'window shows the opened task'));
  await closeApp(app);
} catch (e) { fails.push(String(e.stack || e)); console.error(e); }
if (fails.length) { console.log(`❌ ${fails.length} failed`); process.exit(1); }
console.log('✅ portable test passed');
process.exit(0);
