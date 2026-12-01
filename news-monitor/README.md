# 业界动态监测（News Monitor）v0.3.0

监测业界新闻与趋势：输入一个关键词（如“土航”），AI 补全跟踪词并生成监测范围，对每个来源建立基线，之后每天定时检查，发现新文章 / 新文档 / 页面更新时读取内容、截图保存，并在应用内通知。

```
关键词 → 跟踪词（AI + 手工） → 监测范围（AI + 手工） → 建立基线 → 每日检查 → 新动态通知
```

形态：本机运行的后台服务（Node.js）+ 浏览器界面，只监听 `127.0.0.1`，数据全部保存在本机。

## 下载

- **Windows 桌面版（推荐）**：`npm run dist:win` 生成 `release/electron/NewsMonitor-Setup-<版本>-x64.exe`。双击安装（按用户安装，无需管理员），带托盘图标，关闭窗口后继续在后台每日检查。构建不需要 Wine：electron-builder 打包程序，`build/afterPack.mjs` 设置 exe 图标，`makensis` 编译 `build/installer.nsi`。
- 便携版 / 通用版：
`npm run package` 生成 `release/` 下的两个包：Windows 便携版（内置 Node.js，解压后双击 `Start-NewsMonitor.cmd`）和通用版（需已安装 Node.js 22.5+）。

## 运行

需要 Node.js ≥ 22.5（使用内置 SQLite）。

- Windows：双击 `start-windows.cmd`
- macOS / Linux：`./start.sh`

首次会自动安装依赖并构建界面，然后打开 http://127.0.0.1:5320 。
定时检查需要服务保持运行；也可以不常驻，改用系统计划任务每天执行一次：

```bash
npm run check-once
```

### 网页截图（可选）

截图优先使用本机已安装的 Microsoft Edge / Google Chrome（Windows 自带 Edge，通常无需任何操作）。都没有时可安装 Playwright Chromium：

```bash
npm run setup:screenshots
```

未安装时其余功能正常，设置页会提示截图不可用。

### 大模型（可选）

侧栏“工具 → 🔌 模型连接”。连接模块来自技能 [`agent-model-connection`](../.claude/skills/agent-model-connection/SKILL.md)（PPT智能体 的 agent-model：DeepSeek Harness 连接框架，支持任意 OpenAI 兼容 / Anthropic Messages 兼容接口，不绑定任何模型）。
`server/agent-model/`、`server/agent-model-host/`、`web/src/agent-model/` 是技能代码的原样拷贝（`tests/skill-sync.test.js` 保证一致），改进请改技能再拷回。未配置时，跟踪词与监测范围可手工维护，摘要使用离线摘录。

### 代理

启动脚本设置了 `NODE_USE_ENV_PROXY=1`，公司网络需要代理时设置 `HTTPS_PROXY` 环境变量即可。

## 目录

| 路径 | 内容 |
| --- | --- |
| `server/` | 后台服务：API、AI 网关、抓取 / 基线 / 检查、任务队列、定时器 |
| `web/` | 界面（React + Vite） |
| `docs/guide.md` | 使用说明（应用内“帮助”读取） |
| `docs/requirements.md` / `.docx` | 需求文档（编号需求 + 状态 + 版本记录） |
| `tests/` | 后端端到端测试、界面自动化（本地模拟网站 + 模拟 AI） |
| `data/` | 运行时数据（数据库、日志、文档、截图；不提交） |

## 开发

```bash
npm install
npm run dev          # 后端 :5320 + 前端 :5321（热更新）
npm test             # 后端端到端测试
npm run test:ui      # 界面自动化（需要 Playwright）
npm run desktop      # 以桌面版运行（Electron）
xvfb-run -a node tests/electron-smoke.mjs   # 桌面版冒烟测试（Linux 无显示器时）
npm run typecheck
```

`NM_DATA_DIR` 指定数据目录；`NM_AI_MOCK=1` 使用模拟 AI（测试用）。

## 合规

只访问公开页面，默认遵守 robots.txt，同站请求间隔 1 秒；不登录、不绕过访问限制。LinkedIn / Facebook 等需要登录的平台会标记为“受限”，可为其填写 RSS 订阅地址。
