'use strict';
// 各部分共用的常量与小函数
const fs = require('fs');

// 支持的文档类型（设置中多选启用）
const DOC_TYPES = {
  ppt: { label: 'PPT 演示文稿', exts: ['.pptx', '.pptm', '.ppsx', '.ppsm', '.potx', '.potm', '.ppt', '.pps', '.pot'], legacy: ['.ppt', '.pps', '.pot'] },
  word: { label: 'Word 文档', exts: ['.docx', '.docm', '.dotx', '.dotm', '.doc', '.dot'], legacy: ['.doc', '.dot'] },
  pdf: { label: 'PDF 文档', exts: ['.pdf'], legacy: [] },
};
const KIND_OF = new Map(Object.entries(DOC_TYPES).flatMap(([k, t]) => t.exts.map((e) => [e, k])));
const DEFAULT_CONFIG = {
  thumbnails: 'auto', // auto | powerpoint | libreoffice | off
  thumbWidth: 1280,
  similarityThreshold: 0.82,
  docTypes: ['ppt', 'word', 'pdf'],
  docTypesRev: 2,
  uiTheme: 'system', // dark | light | system
  closeAction: 'ask', // ask | quit | minimize：关闭窗口时的行为
  minorLangs: ['ja', 'ko', 'fr', 'de', 'es', 'ru'], // 讲解词“小语种”下拉中显示的语言
  analyticsRefresh: 'manual', // 总览分析统计刷新（v3.24 默认仅手动：打开时先显示上次的统计）：open 每次打开 | daily 每天 | weekly 每周 | manual 仅手动
  welcome: 'first', // 启动简介：first 首次打开显示 | always 每次显示 | never 不再显示
  keymap: {}, // 浏览窗口快捷键：只保存与默认不同的动作 { 动作: [按键组合] }
  // 定时监测更新：每天 time 对开启监测的任务做增量扫描；catchUp：错过的（程序未运行）在下次启动时补扫
  watch: { enabled: false, time: '12:30', catchUp: true, since: 0, lastRun: 0 },
  // 鼠标滚轮：page 未放大时滚轮翻页；ctrlZoom Ctrl + 滚轮无级缩放
  wheel: { page: true, ctrlZoom: true },
  // 反馈邮件的发件邮箱（用户自行配置，应用不内置账号）；secure：true 为 SSL（465），false 为 STARTTLS（587 / 25）
  mail: { host: '', port: 465, secure: true, user: '', pass: '', from: '' },
  // 大任务拆分（v3.5）：扫描到的文件超过 size 个时，按盘符 / 文件夹拆为多个子任务，每个子任务不超过 size 个文件
  // parallel：同时执行的子任务数（解析页面并行；PowerPoint / LibreOffice 截图与旧格式转换仍逐个进行）
  split: { enabled: false, size: 1000, parallel: 3 }, // v3.12 起默认不拆分：目录树中按文件夹选择分析
  // 插件（v3.7）：智能总结脚本。enabled 为“生效”开关（检查通过后才能设为生效）；auto：解析完成的文档自动加入总结队列
  plugins: { summary: { enabled: false, script: '', args: '"{input}" "{output}"', timeout: 300, auto: true } },
  // 资源与优先级（v3.11）：yieldOnActivity 用户操作界面时解析任务让路（只保留 1 个子任务继续、每个文件之间稍作等待）；
  // idleOnly 只在空闲期解析（用户停止操作 idleSec 秒后才继续）；memLimitMB 内存上限（全部进程合计，默认 16GB，v3.12），超过时释放缓存并暂缓开始下一个文件；
  // bigFileMB 超过这个大小的文件同一时间只解析一个
  perf: { yieldOnActivity: true, idleOnly: false, idleSec: 60, memLimitMB: 16384, bigFileMB: 64 },
  // PPT_Agent（v3.11）：engine 调用方式 llm（大模型接口）/ script（AI 调用脚本），不设置时有生效的脚本用脚本；
  // allowNetwork 允许连接内网大模型（默认关，单机版其他功能仍不联网）；auto 解析完成的文档自动总结（大模型接口时，默认关）；
  // scopes 轮询范围（任务 / 子任务 id），pollSec 轮询间隔；llm.apiKeyEnc 为加密保存的 API Key（不发给界面）；prompt 自定义总结提示词
  // 启动（v3.21）：autoProcess = 启动后自动继续后台处理（补扫错过的定时扫描、PPT_Agent 轮询、旧数据补算 / 乱码修复），默认关闭——启动时不解析文档，一律手动开始
  startup: { autoProcess: false },
  // v3.22 LLMWiki 工作模式：allowWeb = 允许 Agent 联网搜集公开信息（默认关闭，打开需确认）；searchUrl = 搜索接口（{q} 为关键词，可返回 JSON 或 HTML）
  wikiWork: { allowWeb: false, searchUrl: '', maxSteps: 24, design: true, style: 'hwppt' },
  // 讲解词生成（v3.24）：自定义讲解套路、默认套路（auto = 由大模型按页面内容选择）、是否检索 LLMWiki 与条数
  notesGen: { defaultSkill: 'auto', useWiki: true, wikiTop: 6 },
  // 词条（v3.21）：内置中英领域词表的修改 / 停用与自定义词条（id ≥ 10000），见 glossary.configure
  glossary: { disabled: [], edits: {}, custom: [] },
  pptAgent: { allowNetwork: false, auto: false, pollSec: 30, scopes: [], prompt: '', llm: { provider: '', protocol: '', baseURL: '', model: '', reasoningEffort: 'off', maxTokens: 4096, timeoutSec: 300 } }, // v3.15：不默认任何服务商
};
const fmtBytes = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.round((n || 0) / 1024)} KB`);

/** 全盘扫描的起点：各盘符（Windows）或根目录 */
function localRoots() {
  if (process.platform === 'win32') {
    const roots = [];
    for (let c = 67; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; try { if (fs.existsSync(d)) roots.push(d); } catch { /* 无法访问的盘符 */ } }
    return roots;
  }
  if (process.platform === 'darwin') return ['/Users', '/Volumes'].filter((d) => fs.existsSync(d));
  return ['/'];
}

module.exports = { localRoots, DOC_TYPES, KIND_OF, DEFAULT_CONFIG, fmtBytes };
