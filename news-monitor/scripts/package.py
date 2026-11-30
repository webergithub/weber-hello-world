#!/usr/bin/env python3
"""Build downloadable packages into release/:
  news-monitor-vX-win-x64.zip  Windows portable, Node.js runtime bundled (unzip + double-click)
  news-monitor-vX.zip          any OS with Node.js >= 22.5 installed
Usage: python3 scripts/package.py   (run from news-monitor/)"""
import json, os, shutil, subprocess, sys, urllib.request, zipfile, io

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT)
VERSION = json.load(open('package.json'))['version']
NODE = os.environ.get('NM_NODE_VERSION', 'v22.23.5')
OUT = os.path.join(ROOT, 'release'); STAGE = os.path.join(OUT, 'stage', 'news-monitor')
CACHE = os.path.join(OUT, 'cache')

def run(cmd, cwd=ROOT): print('$', cmd); subprocess.run(cmd, shell=True, check=True, cwd=cwd)

shutil.rmtree(os.path.join(OUT, 'stage'), ignore_errors=True)
os.makedirs(STAGE); os.makedirs(CACHE, exist_ok=True)
run('npx vite build')
for d in ['server', 'docs']: shutil.copytree(d, os.path.join(STAGE, d))
shutil.copytree('web/dist', os.path.join(STAGE, 'web', 'dist'))
for f in ['package.json', 'package-lock.json', 'README.md', 'start.sh', 'start-windows.cmd']: shutil.copy2(f, STAGE)
run('npm ci --omit=dev --no-audit --no-fund --ignore-scripts', cwd=STAGE)
native = [os.path.join(r, f) for r, _, fs in os.walk(os.path.join(STAGE, 'node_modules')) for f in fs if f.endswith('.node')]
if native: sys.exit(f'native modules found, package would not be portable: {native}')

GUIDE = f"""业界动态监测 v{VERSION}
==========================

启动
  Windows 便携版：双击「Start-NewsMonitor.cmd」，浏览器会自动打开 http://127.0.0.1:5320
  其他系统：安装 Node.js 22.5 以上，运行 ./start.sh（Windows 也可双击 start-windows.cmd）

注意
  · 黑色命令行窗口就是后台服务，关闭它应用就停止；每日定时检查需要它保持运行。
  · 不想常驻：用“任务计划程序”每天运行一次「Check-Once.cmd」（只做一次检查然后退出）。
  · 数据（数据库、日志、下载的文档、截图）保存在本文件夹下的 data 目录；升级时把 data 目录拷到新版本文件夹即可。
  · 网页截图自动使用本机已安装的 Microsoft Edge 或 Google Chrome。
  · AI：打开“设置 → AI 接口”，选择服务商、填写 API Key，点“测试”。
  · 公司网络需要代理时，先设置环境变量 HTTPS_PROXY。

详细说明见应用内“❓ 帮助”。
"""

def zipdir(src, dest, extra=None):
    with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for r, _, fs in os.walk(src):
            for f in fs:
                p = os.path.join(r, f); arc = os.path.join('news-monitor', os.path.relpath(p, src))
                zi = zipfile.ZipInfo.from_file(p, arc); zi.compress_type = zipfile.ZIP_DEFLATED
                if f.endswith('.sh'): zi.external_attr = 0o100755 << 16
                with open(p, 'rb') as fh: z.writestr(zi, fh.read())
        for arc, data in (extra or {}).items(): z.writestr(os.path.join('news-monitor', arc), data)
    print('→', dest, f'{os.path.getsize(dest) / 1048576:.1f} MB')

os.makedirs(OUT, exist_ok=True)
zipdir(STAGE, os.path.join(OUT, f'news-monitor-v{VERSION}.zip'), {'使用说明.txt': GUIDE.replace('\n', '\r\n').encode('utf-8-sig')})

# ---- Windows portable with bundled node.exe
nz = os.path.join(CACHE, f'node-{NODE}-win-x64.zip')
if not os.path.exists(nz):
    url = f'https://nodejs.org/dist/{NODE}/node-{NODE}-win-x64.zip'; print('download', url)
    urllib.request.urlretrieve(url, nz)
    sums = urllib.request.urlopen(f'https://nodejs.org/dist/{NODE}/SHASUMS256.txt').read().decode()
    import hashlib; h = hashlib.sha256(open(nz, 'rb').read()).hexdigest()
    if f'{h}  node-{NODE}-win-x64.zip' not in sums: os.remove(nz); sys.exit('node.exe checksum mismatch')
with zipfile.ZipFile(nz) as z:
    node_exe = z.read(f'node-{NODE}-win-x64/node.exe'); node_lic = z.read(f'node-{NODE}-win-x64/LICENSE')
start_cmd = '\r\n'.join(['@echo off', 'cd /d "%~dp0"', 'title News Monitor (close this window to stop)', 'set NM_OPEN=1', 'set NODE_USE_ENV_PROXY=1',
                         '"%~dp0runtime\\node.exe" server\\index.js', 'pause', ''])
check_cmd = '\r\n'.join(['@echo off', 'cd /d "%~dp0"', 'set NODE_USE_ENV_PROXY=1', '"%~dp0runtime\\node.exe" server\\index.js --check-once', ''])
zipdir(STAGE, os.path.join(OUT, f'news-monitor-v{VERSION}-win-x64.zip'), {
    'runtime/node.exe': node_exe, 'runtime/LICENSE-node.txt': node_lic,
    'Start-NewsMonitor.cmd': start_cmd, 'Check-Once.cmd': check_cmd,
    '使用说明.txt': GUIDE.replace('\n', '\r\n').encode('utf-8-sig'),
})
shutil.rmtree(os.path.join(OUT, 'stage'))
