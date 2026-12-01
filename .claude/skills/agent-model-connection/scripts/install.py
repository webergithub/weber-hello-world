#!/usr/bin/env python3
"""Copy the agent-model-connection module into a project.

usage: install.py <project-root> [--server server/model-connection] [--web web/src/model-connection] [--tests tests] [--force]
"""
import argparse, os, shutil, sys

SKILL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(SKILL, 'assets')

ap = argparse.ArgumentParser()
ap.add_argument('project')
ap.add_argument('--server', default='server/model-connection')
ap.add_argument('--web', default='web/src/model-connection')
ap.add_argument('--tests', default='tests')
ap.add_argument('--force', action='store_true', help='overwrite files that differ')
a = ap.parse_args()

root = os.path.abspath(a.project)
plan = []
for f in sorted(os.listdir(os.path.join(ASSETS, 'server', 'model-connection'))):
    plan.append((os.path.join(ASSETS, 'server', 'model-connection', f), os.path.join(root, a.server, f), None))
plan.append((os.path.join(ASSETS, 'web', 'ModelConnectionPanel.tsx'), os.path.join(root, a.web, 'ModelConnectionPanel.tsx'), None))
rel = os.path.relpath(os.path.join(root, a.server, 'index.js'), os.path.join(root, a.tests)).replace(os.sep, '/')
if not rel.startswith('.'): rel = './' + rel
plan.append((os.path.join(ASSETS, 'tests', 'model-connection.test.js'), os.path.join(root, a.tests, 'model-connection.test.js'), ("'../server/model-connection/index.js'", f"'{rel}'")))

conflicts = []
for src, dst, sub in plan:
    data = open(src, encoding='utf-8').read()
    if sub: data = data.replace(*sub)
    if os.path.exists(dst) and open(dst, encoding='utf-8').read() != data and not a.force:
        conflicts.append(dst); continue
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, 'w', encoding='utf-8') as fh: fh.write(data)
    print('✓', os.path.relpath(dst, root))
if conflicts:
    print('\n以下文件已存在且内容不同，未覆盖（确认后加 --force）：', *conflicts, sep='\n  ')
    sys.exit(1)
print('\n下一步：npm i express @anthropic-ai/sdk；按 references/integration.md 接入路由、注册任务、添加“🔌 模型连接”页面。')
