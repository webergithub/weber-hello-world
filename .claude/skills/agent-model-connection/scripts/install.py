#!/usr/bin/env python3
"""把 agent-model 复制进项目（原样复制，不要按应用改写；改进请回到技能里改）。

usage: install.py <项目根目录> --core <目录> [--host <目录>] [--ui <目录>] [--force]
  --core  核心模块（transport / connection / gateway / keys + LICENSE），例：electron/core/agent-model 或 server/agent-model
  --host  宿主扩展（AES 加密盒、按功能开关、调用记录、REST 路由），Node 服务 / 子进程架构才需要；放在 core 的同级目录
  --ui    ModelSettings.jsx + model-settings.css
"""
import argparse, os, shutil, sys

REF = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'reference')
ap = argparse.ArgumentParser()
ap.add_argument('project'); ap.add_argument('--core', required=True); ap.add_argument('--host'); ap.add_argument('--ui'); ap.add_argument('--force', action='store_true')
a = ap.parse_args()
root = os.path.abspath(a.project)

plan = [(os.path.join(REF, 'electron', 'agent-model', f), os.path.join(root, a.core, f)) for f in sorted(os.listdir(os.path.join(REF, 'electron', 'agent-model')))]
plan.append((os.path.join(REF, 'LICENSE-deepseek-harness.txt'), os.path.join(root, a.core, 'LICENSE-deepseek-harness.txt')))
if a.host:
    if os.path.dirname(os.path.normpath(a.host)) != os.path.dirname(os.path.normpath(a.core)):
        print('提示：--host 需要与 --core 同级（service.cjs 通过 ../<core 目录名> 找核心）；不同级时请在代码里用 createModelService({ am }) 传入核心模块。')
    plan += [(os.path.join(REF, 'node-host', f), os.path.join(root, a.host, f)) for f in ('aes-box.cjs', 'service.cjs')]
if a.ui:
    plan += [(os.path.join(REF, 'react', f), os.path.join(root, a.ui, f)) for f in ('ModelSettings.jsx', 'model-settings.css')]

conflicts = []
for src, dst in plan:
    if os.path.exists(dst) and open(dst, 'rb').read() != open(src, 'rb').read() and not a.force:
        conflicts.append(dst); continue
    os.makedirs(os.path.dirname(dst), exist_ok=True); shutil.copyfile(src, dst); print('✓', os.path.relpath(dst, root))

# CommonJS files inside an ESM ("type": "module") project need a local package.json
try:
    import json
    if json.load(open(os.path.join(root, 'package.json'))).get('type') == 'module':
        for d in filter(None, [a.core, a.host]):
            p = os.path.join(root, d, 'package.json')
            if not os.path.exists(p): open(p, 'w').write('{ "type": "commonjs" }\n'); print('✓', os.path.relpath(p, root), '（CommonJS）')
except FileNotFoundError:
    pass

if conflicts:
    print('\n以下文件已存在且内容不同，未覆盖（确认后加 --force）：', *conflicts, sep='\n  '); sys.exit(1)
print('\n下一步：按 SKILL.md 第 1 节（Electron 主进程）或第 4 节（Node 服务）接入；复制 reference/tests 里的测试并改路径后运行。')
