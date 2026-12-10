// Build the Windows desktop app on any OS without Wine:
// 1) electron-builder packs win-unpacked (afterPack sets exe icon/version with resedit)
// 2) green (portable) version: win-unpacked + the NewsMonitor.portable marker, zipped (default)
//    - NewsMonitor-Portable-<v>-x64.zip            one archive
//    - …-part1.zip / …-part2.zip                     the same split in two (< 100 MB each, for git hosting)
// 3) single-file green exe: NewsMonitor-Portable-<v>-x64.exe — double-click runs the app (build/single-exe.nsi;
//    unpacks once to %LOCALAPPDATA%\NewsMonitor\app-<build>, data beside the exe in NewsMonitor-data)
//    --preset <file>: also NewsMonitor-Portable-<v>-x64-private.exe with that preset (model key) embedded —
//    for a privately delivered copy only; never commit or publish it
// 4) installer (only with --installer): makensis compiles build/installer.nsi
// --skip-pack: reuse release/electron/win-unpacked (no vite / electron-builder run, no zip)
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const run = (cmd, env = {}) => { console.log('$', cmd); execSync(cmd, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }); };

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const skipPack = process.argv.includes('--skip-pack');
if (!skipPack) { run('npx vite build'); run('npx electron-builder --win --x64 --dir'); }
const src = path.join(root, 'release', 'electron', 'win-unpacked');
const rel0 = path.join(root, 'release', 'electron');
const base = `NewsMonitor-Portable-${pkg.version}-x64`;

// ---------------------------------------------------------------- green (portable) version
const rel = rel0;
if (!skipPack) {
const stage = path.join(rel, 'portable'); const top = path.join(stage, 'NewsMonitor');
fs.rmSync(stage, { recursive: true, force: true }); fs.mkdirSync(stage, { recursive: true });
fs.cpSync(src, top, { recursive: true });
const crlf = (t) => '\ufeff' + t.trim().split('\n').join('\r\n') + '\r\n';
fs.writeFileSync(path.join(top, 'NewsMonitor.portable'), crlf(`
业界动态监测 绿色版 v${pkg.version}
有这个文件时按绿色版运行：默认数据目录（data）和日志（NewsMonitor.log）在本文件夹，不创建开始菜单。
设置与 API Key 保存在系统用户文件夹 %APPDATA%\\业界动态监测（安装版和所有绿色版共用）。`));
fs.writeFileSync(path.join(top, 'README.txt'), crlf(`
业界动态监测 v${pkg.version} · 绿色版（免安装）

使用
  1. 把整个 NewsMonitor 文件夹解压到任意位置（如 D:\\Tools\\NewsMonitor 或 U 盘），不要放在“C:\\Program Files”等需要管理员权限的目录。
  2. 双击 NewsMonitor.exe 运行。可右键 → 发送到 → 桌面快捷方式。
  3. 首次运行时 Windows 可能提示“已保护你的电脑”：点“更多信息”→“仍要运行”（应用未做代码签名）。

文件位置
  本文件夹\\data\\              默认数据目录：数据库 + 每个任务一个文件夹（任务\\<任务名>：下载的文档、截图、生成文件、报告）
  本文件夹\\NewsMonitor.log     运行日志（出错时发给开发者分析）
  %APPDATA%\\业界动态监测\\       设置文件 NewsMonitor.settings.json、API Key 密钥（受 Windows 当前用户保护）
  设置保存在系统用户文件夹，安装版和所有绿色版共用：新版本解压到任何位置，打开即沿用原来的设置、模型连接和数据目录，无需重新配置。
  不创建开始菜单；“开机自动启动”只有在设置中打开时才会写入。

升级
  退出应用（托盘图标 → 退出），把新版本解压到同一位置覆盖，或解压到新的文件夹：都会沿用原来的设置和数据。
  从 v0.4.4 及更早的绿色版升级时，新版本第一次打开会自动把旧版本的设置文件（原来放在 exe 旁边）迁移到用户文件夹，并继续使用旧版本的数据目录。

换电脑 / 拷到 U 盘
  整个文件夹直接复制即可，data 里的数据随文件夹走。新电脑或新 Windows 用户第一次打开时，在“维护 → 导入历史版本”导入设置，或重新设置；大模型的 API Key 需要重新填写一次（密钥受 Windows 用户保护）。

删除
  退出应用后删除整个文件夹；如不再使用，可再删除 %APPDATA%\\业界动态监测（设置与密钥）。`));
const zipDir = (zipFile, cwd, entries) => {
  fs.rmSync(zipFile, { force: true });
  if (process.platform === 'win32') run(`powershell -NoProfile -Command "Compress-Archive -Path ${entries.map((e) => `'${path.join(cwd, e)}'`).join(',')} -DestinationPath '${zipFile}' -CompressionLevel Optimal"`);
  else execSync(`zip -q -r -9 "${zipFile}" ${entries.map((e) => `"${e}"`).join(' ')}`, { cwd, stdio: 'inherit' });
};
const full = path.join(rel, `${base}.zip`);
console.log('$ zip (green version)');
zipDir(full, stage, ['NewsMonitor']);
// split for git hosting (GitHub refuses files over 100 MB): part 2 = NewsMonitor.exe, part 1 = everything else
const p1 = path.join(rel, `${base}-part1.zip`); const p2 = path.join(rel, `${base}-part2.zip`);
const others = fs.readdirSync(top).filter((n) => n !== 'NewsMonitor.exe').map((n) => path.join('NewsMonitor', n));
zipDir(p1, stage, others); zipDir(p2, stage, [path.join('NewsMonitor', 'NewsMonitor.exe')]);
for (const f of [full, p1, p2]) console.log(`→ ${f} (${(fs.statSync(f).size / 1048576).toFixed(1)} MB)`);
}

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

// ---------------------------------------------------------------- single-file green exe
const buildId = `${pkg.version}-${Date.now().toString(36)}`;
const singleExe = (out, preset) => {
  run(`"${makensis}" -V2 -INPUTCHARSET UTF8 -DVERSION=${pkg.version} -DBUILDID=${buildId}${preset ? '-p' : ''} -DSRC="${src}" -DOUTFILE="${out}" -DICON="${path.join(root, 'build', 'icon.ico')}"${preset ? ` -DPRESET="${path.resolve(preset)}"` : ''} build/single-exe.nsi`, nsisEnv);
  console.log(`→ ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
};
if (!process.argv.includes('--no-exe')) {
  singleExe(path.join(rel0, `${base}.exe`));
  const preset = arg('--preset');
  if (preset) singleExe(path.join(rel0, `${base}-private.exe`), preset);
}
if (!process.argv.includes('--installer')) process.exit(0);

const dirSize = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? dirSize(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
const sizeKb = Math.round(dirSize(src) / 1024);
const out = path.join(root, 'release', 'electron', `NewsMonitor-Setup-${pkg.version}-x64.exe`);
run(`"${makensis}" -V2 -INPUTCHARSET UTF8 -DVERSION=${pkg.version} -DSRC="${src}" -DOUTFILE="${out}" -DICON="${path.join(root, 'build', 'icon.ico')}" -DSIZE_KB=${sizeKb} build/installer.nsi`, nsisEnv);
console.log(`\n→ ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
