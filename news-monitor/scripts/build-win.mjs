// Build the Windows installer on any OS without Wine:
// 1) electron-builder packs win-unpacked (afterPack sets exe icon/version with resedit)
// 2) makensis (native build shipped with electron-builder's NSIS bundle) compiles build/installer.nsi
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const run = (cmd, env = {}) => { console.log('$', cmd); execSync(cmd, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }); };

run('npx vite build');
run('npx electron-builder --win --x64 --dir');
const src = path.join(root, 'release', 'electron', 'win-unpacked');

const cache = process.env.ELECTRON_BUILDER_CACHE || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'electron-builder');
const find = (dir, name, depth = 4) => { if (depth < 0 || !fs.existsSync(dir)) return null; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isFile() && e.name === name && p.includes(process.platform === 'darwin' ? '/mac/' : '/linux/')) return p; if (e.isDirectory()) { const r = find(p, name, depth - 1); if (r) return r; } } return null; };
const winNsis = ['C:\\Program Files (x86)\\NSIS\\makensis.exe', 'C:\\Program Files\\NSIS\\makensis.exe'].find((p) => fs.existsSync(p));
let makensis = process.platform === 'win32' ? (winNsis || 'makensis') : find(path.join(cache), 'makensis');
if (!makensis) {
  // electron-builder downloads NSIS on its first NSIS build; trigger it once (fails later without Wine, that's fine)
  try { run('npx electron-builder --win nsis --x64 --prepackaged release/electron/win-unpacked'); } catch { /* expected without Wine */ }
  makensis = find(path.join(cache), 'makensis');
}
if (!makensis) throw new Error('makensis not found');
const nativeWin = process.platform === 'win32';
if (!nativeWin) fs.chmodSync(makensis, 0o755);
const nsisEnv = nativeWin ? {} : { NSISDIR: path.dirname(path.dirname(makensis)), LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' }; // non-ASCII file names need a UTF-8 locale

const dirSize = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? dirSize(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
const sizeKb = Math.round(dirSize(src) / 1024);
const out = path.join(root, 'release', 'electron', `NewsMonitor-Setup-${pkg.version}-x64.exe`);
run(`"${makensis}" -V2 -INPUTCHARSET UTF8 -DVERSION=${pkg.version} -DSRC="${src}" -DOUTFILE="${out}" -DICON="${path.join(root, 'build', 'icon.ico')}" -DSIZE_KB=${sizeKb} build/installer.nsi`, nsisEnv);
console.log(`\n→ ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
