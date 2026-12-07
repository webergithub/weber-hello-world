// Build the Windows desktop app on any OS without Wine:
// 1) electron-builder packs win-unpacked (afterPack sets exe icon/version with resedit)
// 2) green (portable) version: win-unpacked + the NewsMonitor.portable marker, zipped (default)
//    - NewsMonitor-Portable-<v>-x64.zip            one archive
//    - …-part1.zip / …-part2.zip                     the same split in two (< 100 MB each, for git hosting)
// 3) installer (only with --installer): makensis compiles build/installer.nsi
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

// ---------------------------------------------------------------- green (portable) version
const rel = path.join(root, 'release', 'electron');
const stage = path.join(rel, 'portable'); const top = path.join(stage, 'NewsMonitor');
fs.rmSync(stage, { recursive: true, force: true }); fs.mkdirSync(stage, { recursive: true });
fs.cpSync(src, top, { recursive: true });
const crlf = (t) => '\ufeff' + t.trim().split('\n').join('\r\n') + '\r\n';
fs.writeFileSync(path.join(top, 'NewsMonitor.portable'), crlf(`
业界动态监测 绿色版 v${pkg.version}
有这个文件时，应用的全部文件都保存在本文件夹中（data、profile、NewsMonitor.settings.json、NewsMonitor.log）。
删除它则按安装版方式运行（数据保存在 %APPDATA%\\业界动态监测）。`));
fs.writeFileSync(path.join(top, 'README.txt'), crlf(`
业界动态监测 v${pkg.version} · 绿色版（免安装）

使用
  1. 把整个 NewsMonitor 文件夹解压到任意位置（如 D:\\Tools\\NewsMonitor 或 U 盘），不要放在“C:\\Program Files”等需要管理员权限的目录。
  2. 双击 NewsMonitor.exe 运行。可右键 → 发送到 → 桌面快捷方式。
  3. 首次运行时 Windows 可能提示“已保护你的电脑”：点“更多信息”→“仍要运行”（应用未做代码签名）。

文件都在本文件夹
  data\\                       数据目录：数据库 + 每个任务一个文件夹（任务\\<任务名>：下载的文档、截图、生成文件、报告）
  profile\\                    浏览器缓存与 API Key 主密钥（受 Windows 当前用户保护）
  NewsMonitor.settings.json   应用设置、大模型连接
  NewsMonitor.log             运行日志（出错时发给开发者分析）
  不写入系统目录，不创建开始菜单；“开机自动启动”只有在设置中打开时才会写入。

升级
  退出应用（托盘图标 → 退出），把新版本解压到同一位置覆盖即可；data、profile 和设置文件会保留。

换电脑 / 拷到 U 盘
  整个文件夹直接复制即可。换了电脑或 Windows 用户后，大模型的 API Key 需要在“模型连接”中重新填写一次（密钥受 Windows 用户保护）。

删除
  退出应用后删除整个文件夹。`));
const zipDir = (zipFile, cwd, entries) => {
  fs.rmSync(zipFile, { force: true });
  if (process.platform === 'win32') run(`powershell -NoProfile -Command "Compress-Archive -Path ${entries.map((e) => `'${path.join(cwd, e)}'`).join(',')} -DestinationPath '${zipFile}' -CompressionLevel Optimal"`);
  else execSync(`zip -q -r -9 "${zipFile}" ${entries.map((e) => `"${e}"`).join(' ')}`, { cwd, stdio: 'inherit' });
};
const base = `NewsMonitor-Portable-${pkg.version}-x64`;
const full = path.join(rel, `${base}.zip`);
console.log('$ zip (green version)');
zipDir(full, stage, ['NewsMonitor']);
// split for git hosting (GitHub refuses files over 100 MB): part 2 = NewsMonitor.exe, part 1 = everything else
const p1 = path.join(rel, `${base}-part1.zip`); const p2 = path.join(rel, `${base}-part2.zip`);
const others = fs.readdirSync(top).filter((n) => n !== 'NewsMonitor.exe').map((n) => path.join('NewsMonitor', n));
zipDir(p1, stage, others); zipDir(p2, stage, [path.join('NewsMonitor', 'NewsMonitor.exe')]);
for (const f of [full, p1, p2]) console.log(`→ ${f} (${(fs.statSync(f).size / 1048576).toFixed(1)} MB)`);
if (!process.argv.includes('--installer')) process.exit(0);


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
