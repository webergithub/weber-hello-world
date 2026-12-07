// Data directory management for the desktop app:
//  · startup chooser (last used / previously used / choose another, "remember") shown before any data is opened
//  · switch (open an existing data folder or start an empty one) and migrate (copy the current data, keep the original)
//  · history of used folders, free space and size
// Changing the folder while running restarts the app once, so the service opens the new folder cleanly.
const { BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const MARKER = 'monitor.db';

function freeBytes(p) {
  // nearest existing ancestor (a folder that does not exist yet reports the drive it will live on)
  let d = path.resolve(p);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  try { const s = fs.statfsSync(d); return s.bavail * s.bsize; } catch { return null; }
}
function writable(p) {
  let d = path.resolve(p);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  try { fs.accessSync(d, fs.constants.W_OK); return true; } catch { return false; }
}
function listFiles(dir) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) out.push(p); } };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}
function dirSize(dir) { let n = 0; for (const f of listFiles(dir)) { try { n += fs.statSync(f).size; } catch { /* vanished */ } } return n; }
const isInside = (child, parent) => { const r = path.relative(parent, child); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

function info(p, { size = false } = {}) {
  const abs = path.resolve(p);
  const exists = fs.existsSync(abs);
  const empty = exists ? fs.readdirSync(abs).length === 0 : true;
  return { path: abs, exists, hasData: exists && fs.existsSync(path.join(abs, MARKER)), empty, writable: writable(abs), free: freeBytes(abs), ...(size ? { size: exists ? dirSize(abs) : 0 } : {}) };
}

function createDataDirs({ prefs, setPref, defaultDir, log }) {
  const current = () => path.resolve(prefs().dataDir || defaultDir());
  const history = () => (prefs().dataDirHistory || []).filter((h) => h && h.path);
  const askOnStart = () => prefs().askDataDirOnStart !== false;

  /** remember the folder in use (called after a successful start) */
  function markUsed(dir) {
    const abs = path.resolve(dir);
    const h = [{ path: abs, lastUsed: new Date().toISOString() }, ...history().filter((x) => path.resolve(x.path) !== abs)].slice(0, 10);
    setPref('dataDirHistory', h); setPref('dataDir', abs);
  }

  /** validate a target and describe what switching to it would do */
  function plan(target, mode) {
    const cur = current(); const t = info(target);
    if (t.path === cur) return { ok: false, reason: '这就是当前正在使用的数据目录' };
    if (isInside(t.path, cur) || isInside(cur, t.path)) return { ok: false, reason: '新目录不能在当前数据目录里面，也不能包含当前数据目录' };
    if (!t.writable) return { ok: false, reason: '没有写入权限，请换一个目录' };
    if (mode === 'copy') {
      if (t.hasData) return { ok: false, reason: '该目录已有监测数据：请用“切换”直接打开它，或选一个空目录来迁移' };
      // a non-empty folder gets a dedicated sub-folder so files never mix
      const dest = t.empty ? t.path : path.join(t.path, '业界动态监测数据');
      if (fs.existsSync(dest) && fs.readdirSync(dest).length) return { ok: false, reason: `${dest} 已存在且不是空目录` };
      const need = dirSize(cur);
      if (t.free !== null && t.free < need * 1.1 + 50 * 1048576) return { ok: false, reason: `可用空间不足：需要约 ${mb(need * 1.1)}，目标磁盘只剩 ${mb(t.free)}` };
      return { ok: true, mode, target: dest, size: need, free: t.free, hasData: false };
    }
    return { ok: true, mode: 'open', target: t.path, hasData: t.hasData, exists: t.exists, free: t.free };
  }

  /** copy a pending migration before the service opens any file; shows a small progress window */
  async function runPendingMove() {
    const mv = prefs().pendingMove; if (!mv) return;
    setPref('pendingMove', undefined);
    const files = listFiles(mv.from);
    const w = new BrowserWindow({ width: 440, height: 150, resizable: false, minimizable: false, maximizable: false, title: '迁移数据', autoHideMenuBar: true, show: true, webPreferences: { sandbox: true } });
    const show = (t) => w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<body style="font:14px 'Microsoft YaHei',sans-serif;padding:24px;color:#1c2330"><b>正在迁移数据…</b><div style="margin-top:10px;color:#4a5466">${t}</div></body>`)).catch(() => {});
    try {
      fs.mkdirSync(mv.to, { recursive: true });
      let done = 0; let last = 0;
      for (const f of files) {
        const dst = path.join(mv.to, path.relative(mv.from, f));
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        await fs.promises.copyFile(f, dst);
        done++;
        if (Date.now() - last > 250) { last = Date.now(); show(`${done} / ${files.length} 个文件 → ${mv.to}`); }
      }
      const a = dirSize(mv.from); const b = dirSize(mv.to);
      if (b < a) throw new Error(`复制后大小不一致（${a} → ${b} 字节）`);
      setPref('dataDir', mv.to);
      log('info', `数据已迁移：${mv.from} → ${mv.to}（${files.length} 个文件，${mb(a)}；原目录保留）`);
    } catch (e) {
      log('error', `迁移数据失败，继续使用原目录 ${mv.from}`, e);
      dialog.showErrorBox('迁移数据失败', `${e.message}\n\n将继续使用原目录：${mv.from}`);
      setPref('dataDir', mv.from);
    } finally { w.destroy(); }
  }

  /** startup chooser; resolves with the folder to use, or null when the user closes it (→ quit) */
  function choose(preloadFile, htmlFile) {
    return new Promise((resolve) => {
      let result = null;
      const w = new BrowserWindow({ width: 640, height: 480, minWidth: 520, minHeight: 380, title: '选择数据目录 · 业界动态监测', autoHideMenuBar: true, show: false,
        webPreferences: { preload: preloadFile, contextIsolation: true, sandbox: true } });
      const cleanup = () => { for (const c of ['chooser:list', 'chooser:browse', 'chooser:done']) ipcMain.removeHandler(c); };
      ipcMain.handle('chooser:list', () => ({ current: current(), items: [current(), ...history().map((h) => h.path)].filter((p, i, a) => a.indexOf(p) === i).map((p) => ({ ...info(p), lastUsed: (history().find((h) => path.resolve(h.path) === p) || {}).lastUsed || null })) }));
      ipcMain.handle('chooser:browse', async () => { const r = await dialog.showOpenDialog(w, { title: '选择数据目录', properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : info(r.filePaths[0]); });
      ipcMain.handle('chooser:done', (_e, { dir, remember }) => {
        const t = info(dir); if (!t.writable) return { ok: false, reason: '没有写入权限，请换一个目录' };
        if (remember) setPref('askDataDirOnStart', false);
        result = t.path; w.close(); return { ok: true };
      });
      w.on('closed', () => { cleanup(); resolve(result); });
      w.once('ready-to-show', () => w.show());
      w.loadFile(htmlFile);
    });
  }

  function registerIpc({ relaunch }) {
    ipcMain.handle('desktop:data-dirs', () => {
      const cur = current();
      return {
        current: { ...info(cur, { size: true }) }, askOnStart: askOnStart(),
        history: history().map((h) => ({ ...info(h.path), lastUsed: h.lastUsed, current: path.resolve(h.path) === cur })),
      };
    });
    ipcMain.handle('desktop:pick-dir', async (e, title) => {
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: title || '选择数据目录', properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : info(r.filePaths[0]);
    });
    ipcMain.handle('desktop:pick-file', async (e, { title, filters } = {}) => {
      const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: title || '选择文件', properties: ['openFile'], filters: filters || [] });
      return r.canceled ? null : { path: r.filePaths[0] };
    });
    ipcMain.handle('desktop:plan-data-dir', (_e, { dir, mode }) => plan(dir, mode));
    ipcMain.handle('desktop:switch-data-dir', (_e, { dir, mode, restart = true }) => {
      const p = plan(dir, mode); if (!p.ok) return p;
      if (p.mode === 'copy') { setPref('pendingMove', { from: current(), to: p.target }); log('info', `准备迁移数据到 ${p.target}（重启后复制）`); }
      else { setPref('dataDir', p.target); log('info', `切换数据目录：${current()} → ${p.target}（${p.hasData ? '打开已有数据' : '新建空白数据'}）`); }
      if (restart) setTimeout(relaunch, 300);
      return { ok: true, restarting: restart, target: p.target };
    });
    ipcMain.handle('desktop:forget-data-dir', (_e, dir) => { const abs = path.resolve(dir); setPref('dataDirHistory', history().filter((h) => path.resolve(h.path) !== abs || abs === current())); return true; });
    ipcMain.handle('desktop:set-ask-data-dir', (_e, v) => { setPref('askDataDirOnStart', !!v); return true; });
  }

  return { current, history, askOnStart, markUsed, plan, runPendingMove, choose, registerIpc, info };
}

const mb = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.max(0.1, n / 1048576).toFixed(1)} MB`);

module.exports = { createDataDirs, info };
