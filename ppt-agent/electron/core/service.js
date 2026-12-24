'use strict';
// 业务编排：解析任务（扫描目录、去重、解析、截图、入库）、标签、相似分组、检索与导出。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { sendMail } = require('./base/mailer');
const { EventEmitter } = require('events');
const logger = require('./base/logger');
const { Store } = require('./base/db');
const { parsePptx, quickProps } = require('./collect/pptx');
const { parseDocx } = require('./collect/docx');
const { parsePdf, quickPdfProps } = require('./collect/pdf');
const { slideToMd, docToMd } = require('./collect/markdown');
const { tokenize, detectLang } = require('./base/textproc');
const { hashVector, mean, embedder } = require('./base/vectors');
const { fileTerms, fileConcepts, computeTags } = require('./organize/tagger');
const glossary = require('./base/glossary');
const { computeGroups, computePairs, normSlideTitle } = require('./organize/similarity');
const ZH_COLL = new Intl.Collator('zh');
const { slideKeywords, pageTags, computeLinks } = require('./organize/relations');
const { writeNotes, writeNotesBatch } = require('./deliver/noteswriter');
const { SearchEngine } = require('./find/search');
const { exportPptx, exportMarkdown } = require('./deliver/exporter');
const { convertTheme, RULES: DEFAULT_RULES, normalizeRules } = require('./deliver/converter');
const gen = require('./make/generate');
const { Office } = require('./collect/office');
const { imageLuminance } = require('./collect/image');
const llm = require('./ai/llm');
const { OFFLINE_ONLY, OFFLINE_MSG } = require('./base/offline');
const { ticker } = require('./base/yieldy');
const { splitFiles } = require('./collect/splitter');
const { fixMojibake, fixParsed } = require('./base/textfix');
const { PptAgentHarness } = require('./refine/ppt_agent/harness');
const { AiGateway } = require('./ai/ai');

// 支持的文档类型（设置中多选启用）
const DOC_TYPES = {
  ppt: { label: 'PPT 演示文稿', exts: ['.pptx', '.pptm', '.ppsx', '.ppsm', '.potx', '.potm', '.ppt', '.pps', '.pot'], legacy: ['.ppt', '.pps', '.pot'] },
  word: { label: 'Word 文档', exts: ['.docx', '.docm', '.dotx', '.dotm', '.doc', '.dot'], legacy: ['.doc', '.dot'] },
  pdf: { label: 'PDF 文档', exts: ['.pdf'], legacy: [] },
};
const FORMAT_NAME = { ppt: 'PPTX', word: 'DOCX', pdf: 'PDF' };
const KIND_OF = new Map(Object.entries(DOC_TYPES).flatMap(([k, t]) => t.exts.map((e) => [e, k])));
const LEGACY = new Set(Object.values(DOC_TYPES).flatMap((t) => t.legacy));
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '$recycle.bin', 'recycler', 'system volume information', 'windows', 'windows.old', '$windows.~bt', '$windows.~ws', '$winreagent',
  'program files', 'program files (x86)', 'programdata', 'appdata', 'msocache', 'recovery', 'perflogs', 'config.msi', 'intel', 'amd', 'nvidia',
  '.cache', '.trash', '.npm', '.gradle', '.m2', '.cargo', '.rustup', '.conda', 'anaconda3', 'miniconda3', 'site-packages', '__pycache__']);
// 全盘扫描时跳过的系统路径（Linux / macOS）
const SKIP_ROOT_PATHS = ['/proc', '/sys', '/dev', '/run', '/snap', '/boot', '/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/var/lib', '/var/cache', '/var/log', '/opt/pw-browsers',
  '/System', '/Library', '/private', '/Applications', '/cores', '/Volumes/Recovery'];

function localRoots() {
  if (process.platform === 'win32') {
    const roots = [];
    for (let c = 67; c <= 90; c++) { const d = String.fromCharCode(c) + ':\\'; try { if (fs.existsSync(d)) roots.push(d); } catch { /* 无法访问的盘符 */ } }
    return roots;
  }
  if (process.platform === 'darwin') return ['/Users', '/Volumes'].filter((d) => fs.existsSync(d));
  return ['/'];
}

const LANG_NAMES = { zh: '中文', en: 'English', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', ru: 'Русский', pt: 'Português', it: 'Italiano', ar: 'العربية', th: 'ไทย', vi: 'Tiếng Việt', id: 'Bahasa Indonesia', ms: 'Bahasa Melayu', tr: 'Türkçe', nl: 'Nederlands', pl: 'Polski', hi: 'हिन्दी' };
const LANG_TAGS = { zh: 'zh-CN', en: 'en-US', ja: 'ja-JP', ko: 'ko-KR', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', ru: 'ru-RU', pt: 'pt-BR', it: 'it-IT', ar: 'ar-SA', th: 'th-TH', vi: 'vi-VN', id: 'id-ID', ms: 'ms-MY', tr: 'tr-TR', nl: 'nl-NL', pl: 'pl-PL', hi: 'hi-IN' };

const DEFAULT_CONFIG = {
  thumbnails: 'auto', // auto | powerpoint | libreoffice | off
  thumbWidth: 1280,
  llm: { enabled: false, baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', useForQuery: true, useForTags: false },
  embedding: { provider: 'none', baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'bge-m3' },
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
/** PPT_Agent 设置合并（llm 子项单独合并） */
function mergeAgent(cur, patch) {
  const d = DEFAULT_CONFIG.pptAgent, c = cur || {}, p = patch || {};
  return { ...d, ...c, ...p, llm: { ...d.llm, ...(c.llm || {}), ...(p.llm || {}) }, scopes: (p.scopes || c.scopes || d.scopes).map(Number).filter(Boolean) };
}

const MIN_FREE_BYTES = 512 * 1024 * 1024; // 数据目录所在磁盘至少保留 512MB，低于时暂停解析任务
const fmtBytes = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.round((n || 0) / 1024)} KB`);

// 主动回收内存（内存超过上限时用）：运行时打开 gc 接口，10 秒内最多一次
let gcFn = null, gcAt = 0;
try { require('v8').setFlagsFromString('--expose_gc'); gcFn = require('vm').runInNewContext('gc'); } catch { gcFn = null; }
function forceGc() { if (gcFn && Date.now() - gcAt > 10000) { gcAt = Date.now(); try { gcFn(); } catch { /* ignore */ } } }

// 反馈接收地址只在主进程中使用，不传给界面
const FEEDBACK_TO = 'weber.liuweibo@huawei.com';

const SNAP_NAME = { groups: '相似分组', tagCatalog: '标签目录', wikiExplore: 'LLMWiki 探索', searchSuggestions: '搜索推荐词' };

class AgentService extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    if (!logger.file) logger.init(dataDir); // 程序运行时由 main 先把日志放到 exe 同级目录（v3.25）；单元测试时放数据目录
    this.log = logger.child('service');
    this.cacheDir = path.join(dataDir, 'cache');
    this.mediaDir = path.join(this.cacheDir, 'media');
    this.thumbDir = path.join(this.cacheDir, 'thumbs');
    this.mdDir = path.join(dataDir, 'markdown');
    this.configFile = path.join(dataDir, 'config.json');
    this.config = this.loadConfig();
    this.store = new Store(path.join(dataDir, 'ppt-agent.db'));
    this.office = new Office(logger.child('office'));
    this.ai = new AiGateway(this); // AI 调用模块：智能总结、搜索查询扩展、智能生成共用
    this.wiki = new (require('./refine/llmwiki').LlmWiki)(this); // LLMWiki 炼丹（v3.13）
    this.utags = new (require('./organize/usertags').UserTags)(this); // 手动标签与标签管理（v3.14）
    this.deck = new (require('./make/deckagent').DeckAgent)(this); // AI 智能生成 PPT（v3.18）
    this.notesGen = new (require('./deliver/notesgen').NotesGen)(this); // 讲解词生成：初稿 + 关键词（skill 工具选择讲解技能）→ LLMWiki → 按技能整合（v3.24）
    this.work = new (require('./make/workagent').WorkAgent)(this); // LLMWiki 工作模式（v3.22，DeepSeek Harness Agent 框架）
    this.mcp = new (require('./ai/mcp').McpManager)(this); // MCP 服务：给问答与工作模式的外部工具（v3.41）
    this.pano = new (require('./refine/panorama').Panorama)(this); // 全景图（v3.29）
    this.proc = new (require('./deliver/pptproc').PptProc)(this); // PPT 处理：黑白底互转 + 字体统一（v3.35）
    this.utags.init();
    this.trash = new (require('./base/trash').Trash)({ db: this.store.db, root: path.join(dataDir, 'recycle-bin'), log: this.log }); // 应用回收站（v3.24）
    this.trash.onChange = () => this.emit('trash', { count: this.trash.count() });
    this.registerTrashKinds();
    this.gs = new (require('./find/appindex').AppIndex)(this); // 全局搜索（v3.39）
    this.jobs = new (require('./base/jobs').Jobs)(this); // 异步任务中心（v3.34）
    this.craft = new (require('./refine/craft').Craft)(this); // 写作经验库：炼丹越多，生成的 PPT 越好（v3.40）
    this.last = new (require('./base/lastrun').LastRun)(this); // 相同内容默认显示上次结果（v3.39）
    this.registerJobs();
    try { glossary.configure(this.config.glossary); } catch (e) { this.log.warn('词条设置读取失败，使用内置词表', e); }
    this.search = new SearchEngine(this.store, () => this.config, logger.child('search'), () => this.ai);
    this.queue = [];
    this.runningSet = new Set(); // 正在执行的任务（子任务可并行，见 config.split.parallel）
    this.inflightFp = new Map(); // 正在完整解析的文件指纹 → Promise（并行时避免同一文件重复解析）
    this.cancelled = new Set();
    this.groupsCache = null;
    // 上次异常退出时未完成的任务标记为中断
    const stale = this.store.activeTasks();
    for (const t of stale) {
      this.store.updateTask(t.id, { status: 'interrupted', message: t.status !== 'pending' ? '程序关闭（或异常退出）时任务未完成，可点击“继续”从断点继续' : '程序关闭时仍在排队，可点击“继续”' });
    }
    this.resumeFlags = new Map();
    this.incrementalRuns = new Map();
    this.pausing = new Set();
    this.leadSub = new Map(); // 总任务 → 解析动态跟随的子任务
    this.inLoop = new Set();
    this.runOpts = new Map(); // 任务 → 本次运行选项（按文件夹 / 强制重新分析 / 只扫描） // 正在逐个处理文件的任务（用户操作时只保留最早的一个继续）
    require('./base/yieldy').setBusyProbe(() => this.perfCfg().yieldOnActivity !== false && this.userBusy());
    this.parentWatch = new Map(); // 总任务的增量扫描：子任务全部完成后汇总新增 / 更新 / 移除
    // v3.12：旧默认内存上限 3GB（只算主进程）改为 16GB（全部进程合计）
    if (this.config.split && this.config.split.enabled && !this.config.split.rev12) this.setConfig({ split: { enabled: false, rev12: 1 } });
    if (this.config.perf && this.config.perf.memLimitMB === 3072 && !this.config.perf.memRev) this.setConfig({ perf: { memLimitMB: 16384, memRev: 1 } });
    this.summary = new PptAgentHarness(this); // 插件：智能总结（工作线程调用大模型）
    // v3.21：启动时不自动处理文档——PPT_Agent 有轮询范围时先暂停，用户点“继续 / 开始总结”后才轮询
    if (!this.autoProcess() && (this.config.pptAgent && (this.config.pptAgent.scopes || []).length)) {
      this.summary.paused = true; this.summary.heldAtStart = true;
      this.log.info('[PPT_Agent] 启动时不自动总结：轮询已暂停，可在 PPT_Agent 页面点“继续”');
    }
    this.search.prewarm(5000); // 启动后在后台读取检索缓存，第一次检索不用等待（v3.11）
    for (const id of new Set(stale.map((t) => (this.store.getTaskLite(t.id) || {}).parent_id || t.id))) this.refreshParent(id, { quiet: true }); // 只重算上次没做完的总任务
    this.log.info(`服务启动，数据目录 ${dataDir}`);
  }

  /** 异步任务中心：各类后台任务怎么重新启动；解析任务与 PPT_Agent 有自己的队列，用 adapter 列出 */
  registerJobs() {
    const J = this.jobs;
    this.pano.registerJobs(J);
    J.register('wikiIngest', { restart: (a, row) => this.wikiIngest(this.wiki.resumeOpts(a, row)) });
    J.register('craft', { restart: () => this.craftBuild() });
    J.register('wikiLint', { restart: () => this.wikiLint() });
    J.register('notesGen', { restart: (a, row) => {
      // 没做完的从断点继续：跳过这次已经生成过的页
      const doneAt = row.status === 'done' ? null : new Set(this.store.db.prepare('SELECT DISTINCT slide_id FROM notes_gen WHERE file_id = ? AND at >= ?').all(a.fileId, row.started_at || row.created_at).map((x) => x.slide_id));
      const ids = (a.opts.ids || []).filter((x) => !doneAt || !doneAt.has(x));
      return this.notesGenFile(a.fileId, { ...a.opts, ids: ids.length ? ids : a.opts.ids });
    } });
    J.register('work', { restart: (a, row) => { const id = Number((/^#(\d+)/.exec(row.title) || [])[1]); const w = this.work; return a.call === 'analyze' ? w.pipeAnalyze(id) : a.call === 'write' ? w.pipeWrite(id, a.opts || {}) : a.call === 'build' ? w.pipeBuild(id, {}) : w.start(a.opts); } });
    J.register('wikiAsk', { restart: (a) => { this.wiki.query(a.q, a.opts || {}).catch((e) => this.log.warn(`[LLMWiki] 重新提问失败：${e.message}`)); } });
    J.register('mcp', { restart: (a) => { this.mcp.test(a.id).catch(() => {}); } });
    J.register('library', { restart: () => this.rebuildAll() });
    J.register('mdExport', { restart: (a) => this.mdExport(a.items, a.opts) });
    J.register('convert', { restart: (a) => (a.call === 'slides' ? this.convertSlides(...a.a) : this.convertFile(...a.a)) });
    J.register('pptProc', { restart: (a) => this.proc.run(a) });
    J.register('pptShots', { run: (a, h) => this.proc.runShots(a, h) });
    J.register('fontUnify', { restart: (a) => this.fontUnify(a.src, a.opts) });
    J.register('textFix', { restart: () => this.repairTextEncoding() });
    J.register('snap', { restart: (a) => this.snap(a.name, a.args, 'refresh') });
    // 解析任务（总任务；子任务随总任务）
    const ST = { running: 'running', pausing: 'pausing', pending: 'queued', paused: 'paused', done: 'done', failed: 'failed', cancelled: 'stopped', interrupted: 'interrupted' };
    J.adapter({
      own: (id) => /^task-\d+$/.test(String(id)),
      rows: () => this.store.listTasksLite().filter((t) => !t.parent_id && ST[t.status]).slice(0, 100).map((t) => {
        const status = ST[t.status]; const eta = (this.etaLast && this.etaLast.get(t.id)) || null;
        const live = ['running', 'pausing', 'queued'].includes(status);
        return { id: `task-${t.id}`, kind: 'parse', kindLabel: '解析文档', icon: '📂', view: { type: 'tmonitor', taskId: t.id }, title: t.name, status, done: (t.parsed || 0) + (t.skipped || 0) + (t.duplicate || 0) + (t.failed || 0), total: t.total || 0, label: t.message || '',
          created: t.created_at || null, started: t.started_at || null, finished: live ? null : t.finished_at || null, ms: t.started_at ? (live ? Date.now() : t.finished_at || t.started_at) - t.started_at : 0, eta: eta && status === 'running' ? eta.remainingMs : null,
          error: status === 'failed' ? t.message || '' : '', note: '', can: { pause: status === 'running' || status === 'queued', resume: status === 'paused' || status === 'interrupted', stop: live || status === 'paused', restart: !live, remove: false } };
      }),
      act: (id, action) => {
        const tid = Number(String(id).slice(5)); const t = this.store.getTask(tid);
        if (!t) return false;
        if (action === 'pause') this.pauseTask(tid);
        else if (action === 'resume') this.resumeTask(tid);
        else if (action === 'stop') { if (this.isTaskActive(tid) || this.store.children(tid).some((c) => this.isTaskActive(c.id))) this.cancelTask(tid); else { this.store.updateTask(tid, { status: 'cancelled', message: '已关闭' }); this.emitTask(tid); } } else if (action === 'restart') this.startTask(tid, { resume: ['paused', 'interrupted'].includes(t.status) });
        else return false;
        return true;
      },
    });
    // PPT_Agent 总结：一个队列显示为一行
    J.adapter({
      own: (id) => id === 'summary',
      rows: () => {
        const s = this.summary; if (!s) return [];
        const c = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 }; for (const j of s.jobs) c[j.status]++;
        const left = c.queued + c.running;
        if (!s.jobs.length && !s.scopes().length) return [];
        const cur = s.jobs.find((j) => j.status === 'running');
        const status = s.paused && (left || s.scopes().length) ? 'paused' : left ? 'running' : s.scopes().length ? 'waiting' : 'done';
        const eta = s.eta(c);
        return [{ id: 'summary', kind: 'summary', kindLabel: 'PPT_Agent 总结', icon: '🤖', view: { type: 'plugins' }, title: `文档总结队列（${s.jobs.length} 个）`, status, done: c.done + c.failed + c.cancelled, total: s.jobs.length, label: cur ? cur.name : s.scopes().length && !s.paused ? '等待新文档' : '',
          created: s.batchStart || null, started: s.batchStart || null, finished: null, ms: s.batchStart && left ? Date.now() - s.batchStart : 0, eta: eta && status === 'running' ? eta.remainingMs : null, error: '', note: c.failed ? `失败 ${c.failed} 个` : '',
          can: { pause: !s.paused && status !== 'done', resume: s.paused && status === 'paused', stop: left > 0, restart: c.failed > 0, remove: false } }];
      },
      act: (_id, action) => {
        const s = this.summary;
        if (action === 'pause') s.pause(); else if (action === 'resume') s.resume();
        else if (action === 'stop') { s.cancel(); if (s.busy) { const j = s.jobs.find((x) => x.id === s.busy); s.pause(); if (j) setTimeout(() => { if (j.status === 'queued') { j.status = 'cancelled'; s.changed(); } if (!s.scopes().length) s.resume(); }, 300); } } else if (action === 'restart') { const ids = s.jobs.filter((j) => j.status === 'failed').map((j) => j.fileId); s.jobs = s.jobs.filter((j) => j.status !== 'failed'); s.start(ids, { force: true }); } else return false;
        return true;
      },
    });
    this.on('task', () => this.jobs.touch(false));
  }

  loadConfig() {
    try {
      const c = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      // 3.1 新增 PDF：旧配置升级时默认一并启用 PDF（之后用户可在设置中取消）
      if (Array.isArray(c.docTypes) && (c.docTypesRev || 1) < 2) { if (!c.docTypes.includes('pdf')) c.docTypes = [...c.docTypes, 'pdf']; c.docTypesRev = 2; }
      // 3.24：统计先显示上次的快照、点“刷新”才重算——“每次打开”升级为“仅手动”一次
      if (!c.snapRev) { if (!c.analyticsRefresh || c.analyticsRefresh === 'open') c.analyticsRefresh = 'manual'; c.snapRev = 1; }
      // 3.15：大模型不再默认 DeepSeek——旧版本写入的默认地址 / 模型，在没有保存过 API Key 时清空；已配置的沿用（按地址推断为 Messages 协议）
      const l = c.pptAgent && c.pptAgent.llm;
      if (l && !l.protocol) {
        if (!l.apiKeyEnc && l.baseURL === 'https://api.deepseek.com/anthropic' && ['deepseek-flash', 'deepseek-v4-pro'].includes(l.model)) { l.baseURL = ''; l.model = ''; }
        else if (l.baseURL) { l.protocol = /anthropic/i.test(l.baseURL) ? 'messages' : 'openai'; if (/api\.deepseek\.com/.test(l.baseURL)) l.provider = 'deepseek'; }
      }
      return { ...DEFAULT_CONFIG, ...c, llm: { ...DEFAULT_CONFIG.llm, ...(c.llm || {}) }, embedding: { ...DEFAULT_CONFIG.embedding, ...(c.embedding || {}) }, watch: { ...DEFAULT_CONFIG.watch, ...(c.watch || {}) }, wheel: { ...DEFAULT_CONFIG.wheel, ...(c.wheel || {}) }, mail: { ...DEFAULT_CONFIG.mail, ...(c.mail || {}) }, split: { ...DEFAULT_CONFIG.split, ...(c.split || {}) }, plugins: { ...(c.plugins || {}), summary: { ...DEFAULT_CONFIG.plugins.summary, ...((c.plugins || {}).summary || {}) } } };
    } catch { return JSON.parse(JSON.stringify(DEFAULT_CONFIG)); }
  }
  getConfig() {
    const pa = mergeAgent(this.config.pptAgent);
    const llm = { ...pa.llm, hasApiKey: !!pa.llm.apiKeyEnc };
    delete llm.apiKeyEnc; // API Key 不发给界面
    return { ...this.config, pptAgent: { ...pa, llm }, offlineOnly: OFFLINE_ONLY, ai: this.ai ? this.ai.state() : null };
  }
  setConfig(patch) {
    if (patch && 'offlineOnly' in patch) { patch = { ...patch }; delete patch.offlineOnly; }
    if (patch && patch.pptAgent && patch.pptAgent.llm && !patch.__internal) { patch = { ...patch, pptAgent: { ...patch.pptAgent, llm: { ...patch.pptAgent.llm } } }; delete patch.pptAgent.llm.apiKeyEnc; delete patch.pptAgent.llm.apiKey; delete patch.pptAgent.llm.hasApiKey; }
    if (patch && patch.__internal) { patch = { ...patch }; delete patch.__internal; }
    const w0 = this.config.watch || DEFAULT_CONFIG.watch;
    const watch = { ...w0, ...(patch.watch || {}) };
    // 开启监测或修改时间点时，从“现在”开始计算下一次，避免立即补扫当天早已过去的时间点
    if (patch.watch && (watch.enabled !== w0.enabled || watch.time !== w0.time) && patch.watch.since === undefined) watch.since = Date.now();
    this.config = { ...this.config, ...patch, llm: { ...this.config.llm, ...(patch.llm || {}) }, embedding: { ...this.config.embedding, ...(patch.embedding || {}) }, watch, wheel: { ...(this.config.wheel || DEFAULT_CONFIG.wheel), ...(patch.wheel || {}) }, mail: { ...(this.config.mail || DEFAULT_CONFIG.mail), ...(patch.mail || {}) }, split: { ...(this.config.split || DEFAULT_CONFIG.split), ...(patch.split || {}) }, perf: { ...DEFAULT_CONFIG.perf, ...(this.config.perf || {}), ...(patch.perf || {}) }, pptAgent: mergeAgent(this.config.pptAgent, patch.pptAgent), plugins: { ...(this.config.plugins || {}), ...(patch.plugins || {}), summary: { ...DEFAULT_CONFIG.plugins.summary, ...((this.config.plugins || {}).summary || {}), ...((patch.plugins || {}).summary || {}) } } };
    if (patch.mail) setImmediate(() => this.flushFeedback().catch(() => {}));
    fs.writeFileSync(this.configFile, JSON.stringify(this.config, null, 2));
    // 文档类型变化会影响是否关联 Word 内容：后台重算页面关联
    if (patch.docTypes && this.store) setImmediate(() => this.computeRelations().catch((e) => this.log.warn('重算页面关联失败', e)));
    this.log.info('配置已更新', { thumbnails: this.config.thumbnails, llm: this.config.llm.enabled ? this.config.llm.model : '未启用', embedding: this.config.embedding.provider });
    return this.getConfig();
  }

  enabledExts() {
    const types = (this.config.docTypes && this.config.docTypes.length ? this.config.docTypes : ['ppt']).filter((k) => DOC_TYPES[k]);
    return new Set(types.flatMap((k) => DOC_TYPES[k].exts));
  }

  docTypes() { return Object.entries(DOC_TYPES).map(([key, t]) => ({ key, label: t.label, exts: t.exts })); }

  // ================= 解析任务 =================
  /** 扫描本机所有磁盘中的 PPT / Word 文件（按盘符、目录名顺序） */
  /** watch：开启每日定时增量扫描（监测修改与新增的文档），time：每天扫描的时间点 HH:MM */
  addAllLocalTask({ watch = false, time } = {}) {
    const roots = localRoots();
    const id = this.store.createTask(roots.join(' ; '), '本机全部文档');
    this.store.updateTask(id, { roots: JSON.stringify(roots), status: 'draft', watch: watch ? 1 : 0 });
    this.log.info(`[任务#${id}] 已添加全盘扫描任务（待手动开始）：${roots.join(' ')}（类型：${[...this.enabledExts()].join(' ')}）${watch ? `；开启每日 ${time || this.config.watch.time} 定时增量扫描` : ''}`);
    if (watch) this.setConfig({ watch: { enabled: true, ...(time ? { time } : {}) } });
    this.emitTask(id);
    return id;
  }

  // ================= 定时监测更新（增量扫描） =================
  setTaskWatch(id, on) {
    if (!this.store.getTaskLite(id)) throw new Error('任务不存在');
    this.store.updateTask(id, { watch: on ? 1 : 0 });
    if (on && !this.config.watch.enabled) this.setConfig({ watch: { enabled: true } });
    this.log.info(`[任务#${id}] ${on ? '开启' : '关闭'}定时监测更新`);
    this.emitTask(id, { quiet: true });
    return this.store.getTaskLite(id);
  }

  /** 最近一次应执行的定时时间点（不晚于 now） */
  static lastSlot(time, now = Date.now()) {
    const [h, m] = String(time || '12:30').split(':').map((x) => Number(x) || 0);
    const d = new Date(now); d.setHours(h, m, 0, 0);
    if (d.getTime() > now) d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  static nextSlot(time, now = Date.now()) { const s = AgentService.lastSlot(time, now); const d = new Date(s); d.setDate(d.getDate() + 1); return d.getTime(); }

  watchInfo() {
    const w = this.config.watch;
    const tasks = this.store.listTasksLite().filter((t) => t.watch);
    return { ...w, next: w.enabled ? AgentService.nextSlot(w.time) : null, tasks: tasks.map((t) => ({ id: t.id, name: t.name, dir: t.dir, status: t.status, last_watch_at: t.last_watch_at, watch_summary: t.watch_summary, finished_at: t.finished_at, neverRun: !t.run_started })) };
  }

  /** 启动后是否自动继续后台处理（v3.21，默认否） */
  autoProcess() { return !!((this.config.startup || {}).autoProcess); }

  /** 每 30 秒检查一次是否到了定时扫描时间（由主进程启动；测试中可直接调用 checkSchedule） */
  startScheduler() {
    // v3.40.1：旧版本存在任务行里的扫描清单搬到单独的表（只做一次，一条一条来），以后启动不再读它们
    setTimeout(() => { this.store.moveTaskLists(() => this.closed).then((n) => { if (n) this.log.info(`任务清单已整理：${n} 个任务，以后启动更快`); }).catch((e) => { if (!this.closed) this.log.warn('整理任务清单失败', e); }); }, 12000);
    if (this.autoProcess()) setTimeout(() => { const n = this.jobs.requeueInterrupted(); if (n) this.log.info(`[异步任务] 自动继续上次没做完的任务 ${n} 个`); }, 8000);
    this.schedStart = Date.now();
    const auto = this.autoProcess();
    // 清理旧版本复制到数据目录的页面图片（改为直接读原文件）
    setTimeout(() => { if (!this.running) this.cleanupCopiedMedia().catch((e) => this.log.warn('清理页面图片副本失败', e)); }, 15000);
    // 旧版本升级：已有解析结果但还没有页面标签 / 关联时，后台补算一次
    setTimeout(() => {
      try {
        const has = this.store.db.prepare('SELECT COUNT(*) n FROM slide_links').get().n;
        const pages = this.store.db.prepare(`SELECT COUNT(*) n FROM slides s JOIN files f ON f.id = s.file_id WHERE f.status = 'parsed'`).get().n;
        if (!has && pages > 1 && !auto) { this.log.info('启动时不自动处理：页面关联尚未计算，可在“设置 → 常规 → 启动与后台处理”中手动补算'); return; }
        if (!has && pages > 1 && !this.running) this.computeRelations().catch((e) => this.log.warn('补算页面关联失败', e));
      } catch (e) { this.log.warn('检查页面关联失败', e); }
    }, 4000);
    // 乱码兼容（v3.9）：升级后对已有记录做一次乱码修复（后台分页执行）
    setTimeout(() => {
      if ((this.config.textFixRev || 0) >= 1 || this.running) return;
      if (!auto) { this.log.info('启动时不自动处理：已有记录的乱码修复未执行，可在“设置 → 常规”中点“🔤 修复乱码文字”'); return; }
      this.repairTextEncoding().then(() => this.setConfig({ textFixRev: 1 })).catch((e) => this.log.warn('乱码修复失败', e));
    }, 20000);
    clearInterval(this.schedTimer);
    this.schedTimer = setInterval(() => this.checkSchedule().catch((e) => this.log.warn('定时扫描检查失败', e)), 30000);
    setTimeout(() => this.checkSchedule().catch(() => {}), 15000);
    // 总览分析按每天 / 每周定期刷新统计
    clearInterval(this.statTimer);
    this.statTimer = setInterval(() => {
      const mode = this.config.analyticsRefresh;
      const period = { daily: 86400000, weekly: 7 * 86400000 }[mode];
      if (!period || this.running) return;
      const c = this.analyticsCache;
      if (!c || Date.now() - c.computedAt >= period) { try { this.analytics({ force: true }); this.log.info(`总览分析已按“${mode === 'daily' ? '每天' : '每周'}”定期刷新统计`); } catch (e) { this.log.warn('定期刷新统计失败', e); } }
    }, 10 * 60000);
  }

  async checkSchedule(now = Date.now()) {
    const w = this.config.watch;
    if (!w || !w.enabled) return false;
    const slot = AgentService.lastSlot(w.time, now);
    if (slot <= Math.max(w.lastRun || 0, w.since || 0)) return false;
    if (!w.catchUp && slot < (this.schedStart || 0)) return false;
    // v3.21：启动时不自动解析——错过的定时扫描只在打开“启动后自动继续后台处理”时补扫
    if (slot < (this.schedStart || 0) && !this.autoProcess()) {
      if (!this.missedLogged) { this.missedLogged = 1; this.log.info('启动时不自动解析：错过的定时扫描未补扫，可在“设置 → 常规 → 定时监测更新”中手动执行'); }
      return false;
    }
    this.setConfig({ watch: { lastRun: now } });
    const missed = this.schedStart && slot < this.schedStart;
    this.runWatch(missed ? '补扫（错过的定时扫描）' : '定时增量扫描');
    return true;
  }

  /** 对所有开启监测的任务做增量扫描（排队执行）；从未手动开始过的任务不自动开始 */
  runWatch(reason = '手动增量扫描', ids = null) {
    const list = this.store.listTasksLite().filter((t) => t.watch && !t.parent_id && (!ids || ids.includes(t.id)));
    const started = [];
    for (const t of list) {
      if (!t.run_started) { this.log.info(`[任务#${t.id}] ${reason}：该任务还没有手动开始过首次解析，跳过`); continue; }
      if (this.store.familyIds(t.id).some((x) => this.isTaskActive(x))) continue;
      this.startTask(t.id, { incremental: true, reason });
      started.push(t.id);
    }
    this.log.info(`${reason}：${started.length ? `已加入队列 ${started.map((x) => '#' + x).join(' ')}` : '没有需要扫描的任务'}`);
    return started;
  }

  addTask(dir, { autoStart = false } = {}) {
    dir = path.resolve(dir);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('目录不存在：' + dir);
    const id = this.store.createTask(dir, path.basename(dir) || dir);
    this.store.updateTask(id, { status: autoStart ? 'pending' : 'draft' });
    this.log.info(`[任务#${id}] 已添加解析任务${autoStart ? '' : '（待手动开始）'}：${dir}`);
    if (autoStart) { this.queue.push(id); setImmediate(() => this.pump()); }
    this.emitTask(id);
    return id;
  }

  /** 对已解析过 / 重复的文件强制重新解析（用户确认后），作为一个新任务排队执行 */
  reparseFiles(paths, name) {
    const list = [...new Set(paths)].filter((p) => fs.existsSync(p));
    if (!list.length) throw new Error('没有可重新解析的文件（文件可能已被移动或删除）');
    const id = this.store.createTask(path.dirname(list[0]), name || `重新解析 ${list.length} 个文件`);
    this.store.updateTask(id, { roots: JSON.stringify({ files: list, force: true }) });
    this.log.info(`[任务#${id}] 用户选择重新解析 ${list.length} 个文件`);
    this.startTask(id);
    return id;
  }

  /** 全部解析历史（每个文件每次被处理的记录） */
  history({ limit = 5000, action, q, taskId } = {}) {
    return this.store.history({ limit, action, q, taskId });
  }

  /** 手动开始（或重新扫描）：加入队列，按顺序依次解析 */
  /** resume = true：从断点继续（复用上次扫描清单，跳过本轮已处理的文件）；否则重新扫描 */
  startTask(id, { resume = false, incremental = false, reason = '', dirs = null, force = false, scanOnly = false } = {}) {
    const t = this.store.getTask(id);
    if (!t) throw new Error('任务不存在');
    if (this.runningSet.has(id) || this.queue.includes(id)) return id;
    const kids = t.parent_id ? [] : this.store.children(id);
    if (kids.length) {
      // 已拆分的总任务：“继续”= 依次继续所有未完成的子任务；“重新扫描 / 增量扫描”= 重新扫描后重新拆分
      if (resume) return this.resumeChildren(id);
      if (kids.some((c) => this.isTaskActive(c.id))) throw new Error('有子任务正在执行或排队，请先暂停总任务');
    }
    this.cancelled.delete(id);
    this.pausing.delete(id);
    this.resumeFlags.set(id, !!(resume && t.run_started && t.scan_list));
    if (dirs || force || scanOnly) this.runOpts.set(id, { dirs: dirs && dirs.length ? dirs.map((d) => path.resolve(d)) : null, force: !!force, scanOnly: !!scanOnly }); else this.runOpts.delete(id);
    if (incremental) this.incrementalRuns.set(id, reason || '增量扫描'); else this.incrementalRuns.delete(id);
    this.store.updateTask(id, { status: 'pending', message: '' });
    this.queue.push(id);
    this.log.info(`[任务#${id}] 加入解析队列（第 ${this.queue.length} 位）`);
    this.emitTask(id);
    setImmediate(() => this.pump());
    return id;
  }

  rerunTask(id) { return this.startTask(id); }

  isTaskActive(id) { return this.runningSet.has(id) || this.queue.includes(id); }
  /** 第一个正在执行的任务（托盘、退出提示等只需要知道“有没有任务在跑”） */
  get running() { for (const id of this.runningSet) return id; return null; }

  /** 总任务“继续”：按顺序把未完成的子任务加入队列（已暂停 / 中断的从断点继续） */
  resumeChildren(pid) {
    const kids = this.store.children(pid).filter((c) => c.status !== 'done' && !this.isTaskActive(c.id));
    for (const c of kids) this.startTask(c.id, { resume: !!(c.run_started && c.has_scan) });
    this.log.info(`[任务#${pid}] 继续总任务：${kids.length} 个未完成的子任务加入队列`);
    this.refreshParent(pid);
    return pid;
  }

  /** 汇总子任务的数量与状态到总任务（每个子任务状态 / 进度变化时调用） */
  refreshParent(pid, { quiet = false } = {}) {
    const kids = this.store.children(pid);
    if (!kids.length) return;
    const sum = { total: 0, parsed: 0, skipped: 0, duplicate: 0, failed: 0, bytes_total: 0, bytes_done: 0 };
    for (const c of kids) for (const k of Object.keys(sum)) sum[k] += c[k] || 0;
    const st = (s) => kids.some((c) => c.status === s);
    const running = (c) => this.runningSet.has(c.id);
    const done = kids.filter((c) => c.status === 'done').length;
    let status;
    if (this.runningSet.has(pid)) status = 'running';
    else if (st('pausing')) status = 'pausing';
    else if (kids.some(running) || st('running')) status = 'running';
    else if (kids.some((c) => this.queue.includes(c.id)) || st('pending')) status = 'pending';
    else if (done === kids.length) status = 'done';
    else if (st('interrupted')) status = 'interrupted';
    else if (st('paused') || st('draft')) status = 'paused';
    else if (st('cancelled')) status = 'cancelled';
    else status = 'failed';
    const prev = this.store.getTaskLite(pid);
    const msg = `子任务 ${done}/${kids.length} 已完成；解析 ${sum.parsed}，已解析过跳过 ${sum.skipped}，重复文件 ${sum.duplicate}，失败 ${sum.failed}`;
    const patch = { ...sum, status, message: msg };
    // 总任务从“执行中”变为结束 / 暂停时记录结束时间（界面据此提示一次并刷新统计）
    const activeS = ['running', 'pending', 'pausing'];
    if (!activeS.includes(status) && (activeS.includes(prev.status) || (status === 'done' && prev.status !== 'done'))) patch.finished_at = Date.now();
    if (!this.runningSet.has(pid)) this.store.updateTask(pid, patch);
    // 增量扫描的总任务：子任务全部结束后汇总一次
    const w = this.parentWatch.get(pid);
    if (w && !['running', 'pending', 'pausing'].includes(status)) {
      this.parentWatch.delete(pid);
      const inc = { added: 0, updated: 0, removed: w.removed || 0 };
      for (const c of kids) { try { const x = JSON.parse(c.watch_summary || 'null'); if (x && x.at >= w.at) { inc.added += x.added || 0; inc.updated += x.updated || 0; } } catch { /* ignore */ } }
      if (status === 'done') {
        this.store.updateTask(pid, { last_watch_at: Date.now(), watch_summary: JSON.stringify({ ...inc, total: sum.total, at: Date.now(), reason: w.reason }) });
        this.emit('watch', { taskId: pid, name: prev.name, ...inc, reason: w.reason });
      }
    }
    if (!quiet) this.emitTask(pid);
  }
  resumeTask(id) { return this.startTask(id, { resume: true }); }

  /** 中断正在运行或排队的任务（可继续） */
  pauseTask(id) {
    const kids = this.store.children(id);
    if (kids.length && !this.runningSet.has(id)) {
      // 总任务：暂停所有正在执行 / 排队的子任务
      for (const c of kids) if (this.isTaskActive(c.id) || c.status === 'pending') this.pauseTask(c.id);
      this.log.info(`[任务#${id}] 请求暂停总任务（全部子任务）`);
      this.refreshParent(id);
      return;
    }
    this.pausing.add(id);
    this.cancelled.add(id);
    const i = this.queue.indexOf(id);
    if (i >= 0) { this.queue.splice(i, 1); this.store.updateTask(id, { status: 'paused', message: '已暂停，可点击“继续”' }); this.emitTask(id); }
    else if (this.runningSet.has(id)) {
      // 状态统一写入数据库，界面各处显示同一个“暂停中…”，直到当前文件停下
      this.store.updateTask(id, { status: 'pausing', message: '正在暂停…（当前文件会在下次继续时重新解析）' });
      this.emitTask(id);
    }
    this.log.info(`[任务#${id}] 请求暂停`);
  }

  startAll() {
    const ids = this.store.listTasksLite().filter((t) => !t.parent_id && ['draft', 'interrupted', 'paused', 'cancelled', 'failed'].includes(t.status)).map((t) => t.id).reverse();
    for (const id of ids) { const t = this.store.getTaskLite(id); this.startTask(id, { resume: ['interrupted', 'paused'].includes(t.status) }); }
    return ids.length;
  }

  /** 调整排队顺序 */
  moveTask(id, delta) {
    const i = this.queue.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= this.queue.length) return this.queue;
    [this.queue[i], this.queue[j]] = [this.queue[j], this.queue[i]];
    this.emitTask(id);
    return this.queue;
  }

  queueState() { return { running: this.running, runningAll: [...this.runningSet], queue: [...this.queue] }; }

  emitProgress(taskId, data) {
    this.emit('progress', { taskId, at: Date.now(), ...data });
    // 子任务的解析动态同时推给总任务（总任务的“解析动态”显示正在执行的子任务）
    const pid = this.parentOf(taskId);
    // 多个子任务并行时，总任务的解析动态只跟随其中一个（最早开始的那个），其余子任务的开始 / 结束只记一行
    let lead = pid && this.leadSub.get(pid);
    if (pid && (!lead || !this.runningSet.has(lead))) { lead = taskId; this.leadSub.set(pid, lead); }
    if (pid && (lead === taskId || data.stage === 'done')) {
      const stage = data.stage === 'scanned' ? 'subscanned' : data.stage === 'done' ? 'subdone' : data.stage;
      this.emit('progress', { taskId: pid, at: Date.now(), ...data, stage, sub: taskId, subLabel: this.partLabel(taskId) });
    }
  }
  parentOf(id) {
    if (!this.parentCache) this.parentCache = new Map();
    if (!this.parentCache.has(id)) { const t = this.store.getTaskLite(id); this.parentCache.set(id, t ? t.parent_id || null : null); this.partCache = this.partCache || new Map(); if (t) this.partCache.set(id, `子任务 ${t.part_no || ''} · ${t.part_label || ''}`); }
    return this.parentCache.get(id);
  }
  partLabel(id) { return (this.partCache && this.partCache.get(id)) || ''; }

  cancelTask(id) {
    const kids = this.store.children(id);
    if (kids.length && !this.runningSet.has(id)) {
      for (const c of kids) if (this.isTaskActive(c.id) || c.status === 'pending') this.cancelTask(c.id);
      this.refreshParent(id);
      return;
    }
    this.cancelled.add(id);
    const i = this.queue.indexOf(id);
    if (i >= 0) { this.queue.splice(i, 1); this.store.updateTask(id, { status: 'cancelled' }); this.emitTask(id); }
    this.log.info(`[任务#${id}] 请求取消`);
  }

  deleteTask(id, removeFiles = false) {
    const fam = this.store.familyIds(id);
    if (fam.some((x) => this.runningSet.has(x))) throw new Error('任务正在运行，请先取消');
    return this.deleteTasks([id], removeFiles);
  }

  /**
   * 智能搜索首页的推荐词：从已导入（已解析）文档的标签生成，按覆盖的文档数排序；
   * 去掉底色、页数、语言、含视频等属性类标签。taskIds 非空时只统计这些任务的文档。
   */
  async searchSuggestions({ taskIds = [], limit = 12 } = {}) {
    const ATTR = /^(白底|黑底|黑白混合|含视频|含字幕|含表格|含图表|含批注|含讲解词|全页讲解词|大文件|中文|英文|中英双语|Word文档|PDF文档|目录:.*|\d.*(页|节).*)$/;
    // v3.23：分页读取 id 与 tags 两列、按资料库版本缓存（每次打开智能搜索都会调用）
    const key = [this.libraryRev, this.utags ? this.utags.ver : 0, (taskIds || []).join(','), limit].join('|');
    if (this.sugCache && this.sugCache.key === key && Date.now() - this.sugCache.at < 600000) return this.sugCache.out;
    const own = taskIds && taskIds.length ? new Set(taskIds.flatMap((t) => this.store.taskFileIdList(t))) : null;
    const count = new Map();
    await this.store.paged("SELECT id, tags FROM files WHERE status = 'parsed'", [], (r) => {
      if (own && !own.has(r.id)) return 0;
      let tags = []; try { tags = JSON.parse(r.tags || '[]'); } catch { /* ignore */ }
      for (const t of new Set(tags)) if (t && !ATTR.test(t)) count.set(t, (count.get(t) || 0) + 1);
      return 0;
    });
    const out = [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, limit).map(([tag, files]) => ({ tag, files }));
    this.sugCache = { key, at: Date.now(), out };
    return out;
  }

  /**
   * 批量删除任务（全部任务与历史中多选）：解析中 / 排队中的任务跳过；解析历史保留。
   * v3.24：任务移到应用回收站（可还原）；removeFiles 时其解析的文档“仅从资料库移除”进文档回收站（原文件不受影响），随任务一起还原 / 彻底删除。
   */
  async deleteTasks(ids, removeFiles = true) {
    const done = [], skipped = [];
    let changed = false;
    for (const id of [...new Set(ids || [])]) {
      const t = this.store.getTask(id);
      if (!t) continue;
      const fam = this.store.familyIds(id);
      if (fam.some((x) => this.isTaskActive(x))) { skipped.push(id); continue; }
      let fileIds = [];
      if (removeFiles) {
        fileIds = this.store.taskFiles(id).filter((f) => f.id && fam.includes(f.task_id) && f.status !== 'recycled').map((f) => f.id);
        if (fileIds.length) { await this.recycleFiles(fileIds, { moveFile: false, reason: `删除任务「${t.name}」`, refresh: false }); changed = true; }
      }
      this.trash.put({ kind: 'task', title: t.name, detail: `${fam.length > 1 ? `含 ${fam.length - 1} 个子任务；` : ''}${fileIds.length ? `${fileIds.length} 个文档从资料库移除（原文件不受影响）` : ''}`, data: { fam, fileIds } });
      for (const x of fam) this.store.deleteTask(x); // 子任务随总任务一起删除
      this.log.info(`[任务#${id}] 已移到回收站${fileIds.length ? `（其解析的 ${fileIds.length} 个文档从资料库移除）` : ''}`);
      done.push(id);
    }
    if (changed) await this.afterLibraryChange();
    return { deleted: done, skipped };
  }

  /** 回收站中各类内容的还原 / 彻底删除处理（v3.24） */
  registerTrashKinds() {
    const T = this.trash;
    const recRows = (fileIds) => (fileIds && fileIds.length ? this.store.db.prepare(`SELECT id FROM recycle WHERE file_id IN (${fileIds.map(() => '?').join(',')})`).all(...fileIds).map((r) => r.id) : []);
    T.register('task', {
      label: '解析任务',
      restore: async (d) => {
        for (const x of d.fam) this.store.db.prepare('UPDATE tasks SET deleted = 0 WHERE id = ?').run(x);
        const rr = recRows(d.fileIds);
        if (rr.length) await this.restoreRecycled(rr);
        this.emitTask(d.fam[0]);
        this.emit('library', {});
      },
      purge: async (d) => { const rr = recRows(d.fileIds); if (rr.length) await this.purgeRecycled(rr); },
    });
    T.register('searchHistory', { label: '搜索历史' });
    T.register('deckSkill', { label: 'PPT Skill' });
    T.register('genHistory', { label: '智能生成记录' });
    T.register('notesSkill', { label: '讲解技能' });
    T.register('workSkill', { label: '写作技能 / 视觉风格' });
    T.register('mcpServer', { label: 'MCP 服务', check: () => this.mcp.init(), restore: () => this.mcp.emit() });
    T.register('wikiThread', { label: '问答会话', restore: () => this.wiki.compileIndexOnly() });
    T.register('wikiQuery', { label: '问答记录', restore: () => this.wiki.compileIndexOnly() });
    T.register('wikiProject', {
      label: 'LLMWiki 项目',
      restore: (d) => {
        for (const t of d.threads || []) this.store.db.prepare('UPDATE wiki_queries SET project_id = ? WHERE thread_id = ? AND project_id = 1').run(d.id, t);
        for (const r of d.runs || []) { try { this.store.db.prepare('UPDATE work_runs SET project_id = ? WHERE id = ? AND project_id = 1').run(d.id, r); } catch { /* ignore */ } }
      },
    });
    T.register('workRun', { label: '工作记录' });
    T.register('panorama', { label: '全景图', check: () => this.pano.init() });
    T.register('convertHistory', { label: 'PPT 处理记录' });
    T.register('glossary', {
      label: '自定义词条',
      check: (d) => { const g = this.glossaryCfg(); const have = new Set(g.custom.map((c) => Number(c.id))); if (d.custom.some((c) => have.has(Number(c.id)))) throw new Error('词条编号已被占用'); },
      restore: (d) => { const g = this.glossaryCfg(); g.custom = [...g.custom, ...d.custom]; this.glossaryCommit(g, `从回收站还原 ${d.custom.length} 个自定义词条`); },
    });
    T.register('tags', { label: '标签', restore: (d) => this.utags.restore(d.names) });
    T.register('convertRules', { label: '自定义转换规则', check: () => { if (fs.existsSync(this.rulesFile())) throw new Error('当前已有自定义转换规则，请先恢复默认（会移到回收站）再还原'); } });
    T.register('log', {
      label: '运行日志',
      restore: (d, e) => {
        const f = e.files[0];
        const old = f && fs.existsSync(f.orig) ? fs.readFileSync(f.orig, 'utf8') : '';
        if (f && fs.existsSync(f.orig)) fs.rmSync(f.orig);
        if (logger.file) { const cur = fs.existsSync(logger.file) ? fs.readFileSync(logger.file, 'utf8') : ''; fs.writeFileSync(logger.file, old + cur); }
      },
    });
    T.register('notices', { label: '通知', restore: (d) => this.emit('trashRestore', { kind: 'notices', data: d }) });
  }
  trashList() { return this.trash.list(); }
  trashRestore(ids) { return this.trash.restore(ids); }
  trashPurge(ids) { return this.trash.purge(ids); }
  /** 界面中的内容（如保存在界面的通知）删除时也先进回收站 */
  trashPut(kind, title, data) { if (!['notices'].includes(kind)) throw new Error('不支持的内容'); return this.trash.put({ kind, title, data }); }
  /** 清空运行日志：当前日志移到回收站（还原时并回日志开头） */
  logClear() {
    if (logger.file && fs.existsSync(logger.file) && fs.statSync(logger.file).size) {
      const tmp = path.join(this.dataDir, `ppt-agent-清空前-${Date.now()}.log`);
      fs.copyFileSync(logger.file, tmp);
      this.trash.put({ kind: 'log', title: `运行日志（${new Date().toLocaleString()} 清空前）`, detail: `${Math.round(fs.statSync(tmp).size / 1024)} KB`, files: [tmp] });
    }
    logger.clear();
    return true;
  }

  /**
   * 调度：按队列顺序启动任务。普通任务 / 总任务独占执行；子任务可并行，最多 config.split.parallel 个，
   * 其中一个结束后自动启动队列中的下一个子任务。
   */
  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length) {
        const head = this.queue[0];
        if (this.runningSet.size) {
          const limit = Math.max(1, Math.min(16, Number((this.config.split || {}).parallel) || 1));
          const allSub = [...this.runningSet].every((x) => this.parentOf(x));
          if (!this.parentOf(head) || !allSub || this.runningSet.size >= limit) break;
        } else if (this.refreshing) {
          // 后台重算还在进行时先等它完成，避免两次全库计算交叉
          await this.refreshing.catch(() => {});
          continue;
        }
        this.queue.shift();
        this.runOne(head);
      }
    } finally { this.pumping = false; }
  }

  runOne(id) {
    this.runningSet.add(id);
    this.runTask(id).catch((e) => {
      this.log.error(`[任务#${id}] 任务异常终止`, e);
      this.store.updateTask(id, { status: 'failed', finished_at: Date.now(), message: e.message });
    }).finally(() => {
      this.runningSet.delete(id);
      this.emitTask(id);
      setImmediate(() => this.pump());
      if (this.libraryDirty) this.kickLibraryRefresh();
    });
  }

  /** 暂停后在空闲时补算标签 / 分组 / 关联（分片执行，不阻塞界面）；有任务在跑就等它结束 */
  kickLibraryRefresh(delay = 3000) {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      if (!this.libraryDirty || this.runningSet.size || this.queue.length || this.refreshing) return;
      this.libraryDirty = false;
      this.log.info('[资料库] 空闲时补算标签、相似分组与页面关联');
      this.refreshing = this.afterLibraryChange(this.log, '[资料库]').then(() => this.emit('library', { at: Date.now() }))
        .catch((e) => { this.libraryDirty = true; this.log.warn('后台补算失败', e); })
        .finally(() => { this.refreshing = null; });
    }, delay);
  }

  // ================= 页面图片：按需从原文件读取（不复制到数据目录） =================
  /** 图片 key → 原文件（旧版 .ppt 为转换后的 .pptx）；正在解析的文件先登记在内存中 */
  mediaSource(key) {
    if (!this.mediaSrc) this.mediaSrc = new Map();
    if (this.mediaSrc.has(key)) return this.mediaSrc.get(key);
    // v3.27 工作模式上传的 PPT（会话副本 / 新建时选的文件）：key 由 work.mediaKeyOf 生成
    if (/^wk[0-9a-f]+$/.test(key) && this.work && this.work.mediaKeys && this.work.mediaKeys.has(key)) return this.work.mediaKeys.get(key);
    let src = null;
    try {
      const row = this.store.db.prepare('SELECT path, meta FROM files WHERE meta LIKE ? LIMIT 1').get(`%"mediaKey":"${String(key).replace(/[^0-9a-z]/gi, '')}"%`);
      if (row) {
        let meta = {};
        try { meta = JSON.parse(row.meta || '{}'); } catch { /* ignore */ }
        src = meta.legacy && meta.convertedFrom ? meta.convertedFrom : row.path;
      }
    } catch { /* ignore */ }
    if (this.mediaSrc.size >= 5000) this.mediaSrc.delete(this.mediaSrc.keys().next().value);
    this.mediaSrc.set(key, src); // 找不到也记下，避免每次请求都查库
    return src;
  }
  /** 打开的原文件句柄短暂缓存（逐页浏览时连续读取同一个文件的多张图片），空闲 20 秒后关闭 */
  async mediaZip(src) {
    if (!this.mediaZips) this.mediaZips = new Map();
    let z = this.mediaZips.get(src);
    if (!z) {
      if (this.mediaZips.size >= 6) { const [k, old] = this.mediaZips.entries().next().value; this.mediaZips.delete(k); clearTimeout(old.timer); old.p.then((zz) => zz.close()).catch(() => {}); }
      const { openZip } = require('./base/zip');
      z = { p: openZip(src) };
      this.mediaZips.set(src, z);
    }
    clearTimeout(z.timer);
    z.timer = setTimeout(() => { this.mediaZips.delete(src); z.p.then((zz) => zz.close()).catch(() => {}); }, 20000);
    try { return await z.p; } catch (e) { this.mediaZips.delete(src); throw e; }
  }
  /** 读取一张页面图片：name 为“部件路径（/ 写作 ~）”；旧版本只记文件名的，按 ppt/media、word/media 查找 */
  async readMedia(key, name) {
    const src = this.mediaSource(key);
    if (!src || !fs.existsSync(src)) return null;
    const zip = await this.mediaZip(src);
    const parts = name.includes('~') ? [name.replace(/~/g, '/')] : [`ppt/media/${name}`, `word/media/${name}`];
    for (const part of parts) if (zip.has(part)) return zip.buffer(part);
    return null;
  }

  /**
   * 旧版本把页面图片复制到 cache/media；现在改为直接读原文件。启动后在后台清理这些副本：
   * 只删除原文件仍然存在的那部分（删除后界面照样从原文件读取），原文件已不在的保留。
   */
  async cleanupCopiedMedia() {
    if (!fs.existsSync(this.mediaDir)) return;
    const tk = ticker();
    let freed = 0, dirs = 0;
    for (const key of fs.readdirSync(this.mediaDir)) {
      { const p = tk(); if (p) await p; }
      const dir = path.join(this.mediaDir, key);
      const src = this.mediaSource(key);
      if (!src || !fs.existsSync(src)) continue;
      try {
        for (const f of fs.readdirSync(dir)) { try { freed += fs.statSync(path.join(dir, f)).size; } catch { /* ignore */ } }
        fs.rmSync(dir, { recursive: true, force: true });
        dirs++;
      } catch { /* ignore */ }
    }
    if (dirs) this.log.info(`[资料库] 已清理旧版本复制的页面图片 ${dirs} 个文件夹，释放 ${(freed / 1048576).toFixed(1)} MB（页面图片改为直接读取原文件）`);
  }

  // 任务状态事件只带轻量字段（不含 scan_list），并附上队列信息，界面各处用同一份数据
  emitTask(id, extra = {}) {
    const t = this.store.getTaskLite(id) || { id };
    this.emit('task', { ...t, running: this.runningSet.has(id), queued: this.queue.includes(id), queuePos: this.queue.indexOf(id) + 1, eta: this.etaFor(t), ...extra });
    // 子任务变化时同步刷新总任务（数量合计与统一状态）
    if (t.parent_id && !extra.noParent) this.refreshParent(t.parent_id);
  }

  /** 异步扫描（不阻塞界面），按目录名顺序深度优先；跳过系统目录、符号链接、本工具数据目录 */
  async scan(roots, log, { onProgress, isCancelled, fullDisk = false, tag = '' } = {}) {
    const pre = tag ? `${tag} ` : ''; // 带上任务标记，便于在任务详情的运行日志中只看本任务
    const exts = this.enabledExts();
    const out = [];
    const self = path.resolve(this.dataDir).toLowerCase();
    let dirs = 0, last = Date.now();
    const stack = [...roots].reverse().map((r) => ({ d: r, depth: 0 }));
    while (stack.length) {
      if (isCancelled && isCancelled()) break;
      const { d, depth } = stack.pop();
      if (depth > 40 || path.resolve(d).toLowerCase() === self) continue;
      if (fullDisk && SKIP_ROOT_PATHS.some((p) => d === p || d.startsWith(p + '/'))) continue;
      let list;
      try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch (e) { if (!fullDisk) log.warn(`${pre}无法读取目录 ${d}：${e.code || e.message}`); continue; }
      dirs++;
      list.sort((a, b) => ZH_COLL.compare(a.name, b.name));
      const sub = [];
      for (const ent of list) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) {
          if (ent.name.startsWith('.') || ent.name.startsWith('$') && fullDisk || SKIP_DIRS.has(ent.name.toLowerCase())) continue;
          sub.push({ d: p, depth: depth + 1 });
        } else if (ent.isFile()) {
          const ext = path.extname(ent.name).toLowerCase();
          if (!exts.has(ext)) continue;
          if (ent.name.startsWith('~$') || ent.name.startsWith('._')) { log.info(`${pre}忽略 Office 临时锁文件：${p}`); continue; }
          out.push(p);
        }
      }
      for (let i = sub.length - 1; i >= 0; i--) stack.push(sub[i]);
      if (Date.now() - last > 500) { last = Date.now(); if (onProgress) onProgress({ dirs, found: out.length, current: d }); await new Promise((r) => setImmediate(r)); }
    }
    return out;
  }

  async runTask(id) {
    const task = this.store.getTask(id);
    // 子任务的日志同时带上总任务编号，总任务的“运行日志”可以看到全部子任务
    const tag = task.parent_id ? `[任务#${id}][总任务#${task.parent_id}]` : `[任务#${id}]`;
    const log = logger.child('task');
    const t0 = Date.now();
    const resume = this.resumeFlags.get(id) && task.run_started && task.scan_list;
    this.resumeFlags.delete(id);
    // 增量扫描：只解析新增与修改过的文档，原文件已删除的移入回收站（仅从资料库移除）
    const incremental = !resume ? this.incrementalRuns.get(id) : null;
    this.incrementalRuns.delete(id);
    // v3.12：按所选文件夹分析（dirs）/ 强制重新分析（force）/ 只扫描目录不解析（scanOnly）
    const ro = (!resume && this.runOpts.get(id)) || {};
    this.runOpts.delete(id);
    const dirs = Array.isArray(ro.dirs) && ro.dirs.length ? ro.dirs : null;
    const under = (p) => dirs.some((d) => p === d || p.startsWith(d.endsWith(path.sep) ? d : d + path.sep));
    const oldList = task.scan_list ? (() => { try { return JSON.parse(task.scan_list); } catch { return null; } })() : null;
    const prevList = (incremental || dirs) && oldList ? (dirs ? oldList.filter(under) : oldList) : null;
    const prevStatus = task.status;
    if (ro.scanOnly) this.store.updateTask(id, { status: 'running', message: '' });
    else if (resume) this.store.updateTask(id, { status: 'running', started_at: t0 });
    else this.store.updateTask(id, { status: 'running', started_at: t0, run_started: t0, scan_list: dirs ? task.scan_list : null, parsed: 0, skipped: 0, duplicate: 0, failed: 0, bytes_done: 0 });
    let roots = null;
    try { roots = task.roots ? JSON.parse(task.roots) : null; } catch { roots = null; }
    const explicit = roots && !Array.isArray(roots) ? roots : null;
    if (explicit) roots = null;
    const fullDisk = !!roots;
    // v3.12.1：总任务自己执行（不再拆分）时，旧版本拆分出的子任务退役（软删除，解析历史保留），
    // 否则任务统计会把旧子任务上一轮的记录也算进来（同一个文件算两次），总任务的数量也会被子任务汇总覆盖
    if (!task.parent_id && !explicit && !resume && !ro.scanOnly) {
      const kids = this.store.children(id);
      if (kids.length) { for (const c of kids) this.store.deleteTask(c.id); log.info(`${tag} 旧版本拆分的 ${kids.length} 个子任务已合并回总任务（解析历史保留）`); }
    }
    const engines = await this.office.detect();
    let files;
    if (resume) {
      files = JSON.parse(task.scan_list);
      log.info(`${tag} 从断点继续：沿用上次扫描清单 ${files.length} 个文档`);
    } else {
      if (task.parent_id) log.info(`${tag} 子任务 ${task.part_no}：${task.part_label}（${explicit.files.length} 个文档）`);
      else if (dirs) log.info(`${tag} 按所选的 ${dirs.length} 个文件夹${ro.force ? '重新分析' : '分析'}：${dirs.slice(0, 5).join('；')}${dirs.length > 5 ? ' …' : ''}`);
      else log.info(`${tag} ${ro.scanOnly ? '扫描目录（只扫描，不解析）：' : incremental ? `${incremental}：` : ''}开始扫描${fullDisk ? '本机全部磁盘 ' + roots.join(' ') : '目录 ' + task.dir}（类型：${[...this.enabledExts()].join(' ')}）`);
      files = explicit ? explicit.files.filter((f) => fs.existsSync(f)) : await this.scan(dirs || roots || [task.dir], log, { tag,
        fullDisk: fullDisk && !dirs, isCancelled: () => this.cancelled.has(id),
        onProgress: (p) => { this.emitTask(id, { current: `扫描中：已检查 ${p.dirs} 个目录，发现 ${p.found} 个文档 · ${p.current}`, done: 0 }); this.emitProgress(id, { stage: 'scanning', ...p }); },
      });
      // 按文件夹分析：只替换这些文件夹在扫描清单中的部分
      if (!this.cancelled.has(id)) this.store.updateTask(id, { scan_list: JSON.stringify(dirs && oldList ? oldList.filter((p) => !under(p)).concat(files) : files) });
    }
    this.store.updateTask(id, { total: files.length });
    // 文件大小（v3.11）：统计本轮要处理的文件总大小；第一次执行的任务估算需要的存储空间并提示
    let sizes = explicit && explicit.sizes ? new Map(Object.entries(explicit.sizes)) : null;
    const mtimes = new Map();
    if (!sizes && !this.cancelled.has(id)) sizes = await this.statSizes(files, () => this.cancelled.has(id), (n) => this.emitTask(id, { current: `统计文件大小：${n}/${files.length}` }), mtimes);
    const bytesTotal = sizes ? [...sizes.values()].reduce((a, b) => a + b, 0) : 0;
    this.store.updateTask(id, { bytes_total: bytesTotal });
    // 文件夹特征值（v3.12）：记下本次扫描到的每个文件夹的文档数 / 大小 / 最近修改时间 / MD5 特征值（目录树与增量判断用）
    const sigs = !explicit && !resume && !this.cancelled.has(id) ? this.dirSignatures(files, sizes, mtimes) : null;
    if (sigs) this.store.saveDirScan(id, [...sigs.values()], dirs ? dirs.map((d) => ({ dir: d, prefix: d.endsWith(path.sep) ? d : d + path.sep })) : null);
    if (ro.scanOnly) {
      const cancelledScan = this.cancelled.delete(id);
      this.pausing.delete(id);
      const msg = cancelledScan ? '扫描目录已取消' : `已扫描目录：${sigs ? sigs.size : 0} 个文件夹，${files.length} 个文档（${fmtBytes(bytesTotal)}）；在“任务概览 → 📂 目录”中选择文件夹开始解析`;
      this.store.updateTask(id, { status: ['running', 'pending', 'pausing'].includes(prevStatus) ? 'draft' : prevStatus || 'draft', message: msg, total: task.total || 0, bytes_total: task.bytes_total || bytesTotal });
      log.info(`${tag} ${msg}（${((Date.now() - t0) / 1000).toFixed(1)}s）`);
      this.emitProgress(id, { stage: 'done', message: msg, counts: {}, total: files.length });
      this.emitTask(id);
      return;
    }
    if (!task.parent_id && !resume && !this.cancelled.has(id)) this.checkSpace(id, task, bytesTotal, files.length, log, tag);
    const byKind = {};
    for (const f of files) { const k = KIND_OF.get(path.extname(f).toLowerCase()); byKind[k] = (byKind[k] || 0) + 1; }
    log.info(`${tag} 发现 ${files.length} 个文档（${Object.entries(byKind).map(([k, n]) => `${DOC_TYPES[k].label} ${n}`).join('，')}）`);
    this.emitProgress(id, { stage: 'scanned', total: files.length, byKind });
    this.emitTask(id);
    const prev = this.store.getTaskLite(id);
    const counts = resume ? { parsed: prev.parsed || 0, skipped: prev.skipped || 0, duplicate: prev.duplicate || 0, failed: prev.failed || 0 } : { parsed: 0, skipped: 0, duplicate: 0, failed: 0 };
    const handled = resume ? this.store.handledSince(id, task.run_started) : new Set();
    let bytesDone = resume ? prev.bytes_done || 0 : 0;
    if (resume) log.info(`${tag} 本轮已处理 ${handled.size} 个，剩余 ${files.filter((f) => !handled.has(f)).length} 个`);
    let changed = false;
    let stoppedAt = -1;
    const inc = { added: 0, updated: 0, removed: 0 };
    // 文件夹没有变化（特征值与上次处理完成时相同）：整个文件夹的文档一次记为“已解析过·跳过”，不再逐个检查（v3.12）
    if (sigs && !ro.force && !this.cancelled.has(id)) {
      const stored = new Map(this.store.dirStats(id).map((r) => [r.dir, r.sig_done]));
      const same = [...sigs.values()].filter((d) => stored.get(d.dir) === d.sig);
      if (same.length) {
        const list = same.flatMap((d) => d.list);
        const rows = [...this.store.filesByPaths(list).values()].filter((r) => r.status === 'parsed' || r.status === 'duplicate');
        if (rows.length) {
          this.store.linkSkippedBulk(id, rows, '文件夹未变化（特征值相同），跳过');
          for (const r of rows) { handled.add(r.path); bytesDone += (sizes && sizes.get(r.path)) || 0; }
          counts.skipped += rows.length;
          this.store.updateTask(id, { ...counts, bytes_done: bytesDone });
          log.info(`${tag} ${same.length} 个文件夹没有变化（特征值相同），${rows.length} 个文档直接跳过；需要检查 / 解析的文件夹 ${sigs.size - same.length} 个`);
          this.emitTask(id);
        }
      }
    }
    if ((incremental || dirs) && !this.cancelled.has(id)) {
      // 上次扫描到、这次没有且原文件已不存在的文档：移入回收站（仅从资料库移除，可还原）
      const now = new Set(files);
      const gone = [];
      for (const p of prevList || (dirs ? [] : this.store.taskFiles(id).map((f) => f.link_path))) {
        if (now.has(p) || fs.existsSync(p)) continue;
        const f = this.store.fileByPath(p);
        if (f && ['parsed', 'duplicate'].includes(f.status) && !gone.includes(f.id)) gone.push(f.id);
      }
      if (gone.length) {
        const r = await this.recycleFiles(gone, { moveFile: false, reason: `${incremental || '按文件夹分析'}：原文件已删除或移走` });
        inc.removed = r.ok;
        for (const fid of gone) { const f = this.store.getFile(fid); if (f) this.store.linkTaskFile(id, fid, f.path, 'removed', '原文件已删除或移走，已移入回收站（仅从资料库移除）'); }
        log.info(`${tag} ${incremental || '按文件夹分析'}：${r.ok} 个文档的原文件已不存在，已移入回收站（仅从资料库移除，可还原）`);
      }
    }
    // 文件太多：按盘符 / 文件夹拆分为子任务，依次执行（每个子任务可单独暂停、继续）
    const split = this.config.split || DEFAULT_CONFIG.split;
    if (!task.parent_id && !explicit && !dirs && split.enabled && files.length > split.size && !this.cancelled.has(id)) {
      this.splitIntoChildren(id, task, files, roots || [task.dir], { size: split.size, incremental, removed: inc.removed, log, tag, sizes });
      return;
    }
    this.inLoop.add(id);
    try {
    for (let i = 0; i < files.length; i++) {
      if (this.cancelled.has(id)) { stoppedAt = i; log.warn(`${tag} 已${this.pausing.has(id) ? '中断' : '取消'}，处理到第 ${i}/${files.length} 个文件`); break; }
      const file = files[i];
      if (handled.has(file)) continue;
      if (!fs.existsSync(file)) { counts.failed++; this.store.linkTaskFile(id, null, file, 'failed', '文件已不存在'); continue; }
      // 让路给用户操作 / 内存上限 / 大文件逐个解析（v3.11）；等待期间可暂停
      const release = await this.resourceGate(id, file, log, tag);
      if (this.cancelled.has(id)) { if (release) release(); stoppedAt = i; log.warn(`${tag} 已${this.pausing.has(id) ? '中断' : '取消'}，处理到第 ${i}/${files.length} 个文件`); break; }
      this.emitTask(id, { current: file, done: i });
      this.emitProgress(id, { stage: 'file', index: i + 1, total: files.length, file, counts: { ...counts } });
      try {
        const before = incremental ? this.store.fileByPath(file) : null;
        let r;
        try { r = await this.processFile(id, file, engines, log, tag, { force: !!(explicit && explicit.force) || !!ro.force, isCancelled: () => this.cancelled.has(id) }); } catch (e) {
          // 解析过程中暂停：放弃当前文件（不记入本轮已处理），继续时重新解析
          if (e && e.paused) { stoppedAt = i; log.warn(`${tag} 已暂停：当前文件 ${path.basename(file)} 未完成，继续时会重新解析`); break; }
          throw e;
        }
        counts[r]++;
        // 插件：解析完成的文档自动加入智能总结队列（异步，失败不影响本任务）
        if (r === 'parsed') { const pf = this.store.fileByPath(file); if (pf) this.summary.onParsed(pf.id); }
        if (incremental && r === 'parsed') { if (before && before.status !== 'recycled') inc.updated++; else inc.added++; }
        if (r !== 'parsed') this.emitProgress(id, { stage: 'result', file, action: r, index: i + 1, total: files.length });
        if (r === 'parsed' || r === 'duplicate') changed = true;
      } catch (e) {
        if (e && (e.code === 'ENOSPC' || /SQLITE_FULL|disk is full|no space left/i.test(String(e.message)))) {
          // 磁盘空间不足：暂停任务（当前文件不计入已处理），清理空间后可从断点继续
          this.pauseForSpace(id, task, log, tag, '写入数据时磁盘空间不足');
          stoppedAt = i;
          break;
        }
        counts.failed++;
        log.error(`${tag} 处理失败 ${file}`, e);
      }
      finally { if (release) release(); }
      bytesDone += sizes ? sizes.get(file) || 0 : 0;
      this.store.updateTask(id, { ...counts, bytes_done: bytesDone });
      await new Promise((r) => setImmediate(r));
    }
    } finally { this.inLoop.delete(id); }
    // 处理完成：记下各文件夹处理时的特征值（有失败文件的文件夹不记，下次再检查）
    if (sigs && !this.cancelled.has(id)) {
      const failedDirs = new Set(this.store.db.prepare("SELECT path FROM task_files WHERE task_id = ? AND at >= ? AND action = 'failed'").all(id, t0).map((r) => path.dirname(r.path)));
      this.store.markDirsDone(id, [...sigs.values()].filter((d) => !failedDirs.has(d.dir)).map((d) => [d.dir, d.sig]));
    }
    // 暂停 / 取消：立即结束，不在此时做全库重算（上万个文件时要很久，界面会一直停在“解析中”）；
    // 资料库变化记下来，空闲时在后台分片重算
    const stopping = this.cancelled.has(id);
    // 子任务：只有总任务的最后一个子任务结束时才全库重算，其余记下待算（避免每个子任务都重算一遍全库）
    const morePartsQueued = task.parent_id && this.store.children(task.parent_id).some((c) => c.id !== id && this.isTaskActive(c.id));
    if (changed && !stopping && morePartsQueued) this.libraryDirty = true;
    else if ((changed || (task.parent_id && this.libraryDirty)) && !stopping) {
      this.libraryDirty = false;
      this.store.updateTask(id, { message: '正在计算标签、相似分组与黑白底对应关系…' });
      this.emitTask(id, { current: '正在计算标签、相似分组与黑白底对应关系…', done: files.length });
      await this.afterLibraryChange(log, tag, id);
    } else if (changed) this.libraryDirty = true;
    const cancelled = this.cancelled.delete(id);
    const paused = this.pausing.delete(id);
    const ms = Date.now() - t0;
    let msg = `解析 ${counts.parsed}，已解析过跳过 ${counts.skipped}，重复文件 ${counts.duplicate}，失败 ${counts.failed}，耗时 ${(ms / 1000).toFixed(1)}s`;
    if (incremental) msg = `${incremental}：新增 ${inc.added}，更新 ${inc.updated}，移除 ${inc.removed}；` + msg;
    if (cancelled && stoppedAt >= 0) msg = `${paused ? '已暂停' : '已中断'}（处理到 ${stoppedAt}/${files.length}），可点击“继续”从断点继续；` + msg;
    this.store.updateTask(id, { status: cancelled ? (paused || stoppedAt >= 0 ? 'paused' : 'cancelled') : 'done', finished_at: Date.now(), message: msg,
      ...(incremental && !cancelled ? { last_watch_at: Date.now(), watch_summary: JSON.stringify({ ...inc, total: files.length, at: Date.now(), reason: incremental }) } : {}) });
    log.info(`${tag} 任务结束：${msg}`);
    this.emitProgress(id, { stage: 'done', message: msg, counts: { ...counts }, total: files.length, inc: incremental ? inc : null });
    if (incremental && !cancelled && !task.parent_id) this.emit('watch', { taskId: id, name: task.name, ...inc, reason: incremental });
    if (changed && !OFFLINE_ONLY && this.config.embedding.provider !== 'none') this.buildEmbeddings().catch((e) => log.warn('语义向量生成失败', e));
  }

  /** 总任务扫描后拆分为子任务：旧的子任务移除（解析历史保留），新子任务插到队列最前面依次执行 */
  splitIntoChildren(id, task, files, roots, { size, incremental, removed = 0, log, tag, sizes = null }) {
    for (const c of this.store.children(id)) this.store.deleteTask(c.id);
    const groups = splitFiles(files, roots, size);
    const ids = groups.map((g, i) => {
      const cid = this.store.createTask(g.dir, `${task.name} · ${g.label}`);
      const sz = sizes ? Object.fromEntries(g.files.map((f) => [f, sizes.get(f) || 0])) : null;
      this.store.updateTask(cid, { parent_id: id, part_no: i + 1, part_label: g.label, roots: JSON.stringify({ files: g.files, sub: true, ...(sz ? { sizes: sz } : {}) }), status: 'pending', total: g.files.length, bytes_total: sz ? Object.values(sz).reduce((a, b) => a + b, 0) : 0 });
      if (incremental) this.incrementalRuns.set(cid, incremental);
      return cid;
    });
    this.queue.unshift(...ids);
    if (incremental) this.parentWatch.set(id, { reason: incremental, removed, at: Date.now() });
    log.info(`${tag} 共 ${files.length} 个文档，超过每个子任务 ${size} 个的上限，按盘符 / 文件夹拆分为 ${groups.length} 个子任务（#${ids[0]}–#${ids[ids.length - 1]}），依次执行`);
    this.emitProgress(id, { stage: 'split', parts: groups.length, size, total: files.length });
    this.store.updateTask(id, { status: 'pending' });
    for (const cid of ids) this.emitTask(cid, { noParent: true });
    this.runningSet.delete(id); // 让总任务的汇总状态按子任务计算
    this.refreshParent(id);
    this.runningSet.add(id);
  }

  fingerprint(name, size, mtime, author) {
    return crypto.createHash('sha1').update(`${name}|${size}|${Math.floor(mtime / 1000)}|${author || ''}`).digest('hex');
  }

  async processFile(taskId, file, engines, log, tag, { force = false, isCancelled = () => false } = {}) {
    const checkPause = () => { if (isCancelled()) { const e = new Error('已暂停'); e.paused = true; throw e; } };
    const st = fs.statSync(file);
    // 乱码兼容（v3.9）：显示用的文件名修复常见乱码；指纹与路径仍用原始文件名
    const rawName = path.basename(file), ext = path.extname(file).toLowerCase();
    const name = fixMojibake(rawName);
    const kind = KIND_OF.get(ext) || 'ppt';
    const unit = kind === 'word' ? '节' : '页';
    let author = '', title = '';
    // 快速跳过：路径、大小、修改时间都没变的已解析文件不再打开读取（增量扫描大量文件时更快）
    const known = !force ? this.store.fileByPath(file) : null;
    // 用户移入回收站（移出资料库）的文档：重新扫描时不再自动加回，可在回收站还原
    if (known && known.status === 'recycled') {
      this.store.linkTaskFile(taskId, known.id, file, 'skipped', '该文档在回收站中（已移出资料库），不自动重新解析；可在回收站还原');
      return 'skipped';
    }
    if (known && (known.status === 'parsed' || known.status === 'duplicate') && known.size === st.size && known.mtime === Math.round(st.mtimeMs) && known.fingerprint) {
      this.store.linkTaskFile(taskId, known.id, file, 'skipped', `已解析过（${new Date(known.parsed_at).toLocaleString('zh-CN')}），文件未变化`);
      return 'skipped';
    }
    if (!LEGACY.has(ext)) {
      try { const p = kind === 'pdf' ? await quickPdfProps(file) : await quickProps(file); author = p.author; title = p.title; } catch (e) {
        const id = this.store.upsertFile({ path: file, dir: path.dirname(file), name, ext, size: st.size, mtime: Math.round(st.mtimeMs), status: 'failed', kind, error: `文件损坏或不是有效的 ${FORMAT_NAME[kind]}：` + e.message, task_id: taskId, parsed_at: Date.now() });
        this.store.linkTaskFile(taskId, id, file, 'failed', '文件损坏或格式无效');
        log.warn(`${tag} 文件损坏或格式无效：${file}（${e.message}）`);
        return 'failed';
      }
    }
    const fp = this.fingerprint(rawName, st.size, st.mtimeMs, author); // 指纹用原始文件名与作者，与以前的记录一致
    author = fixMojibake(author); title = fixMojibake(title);
    const existing = this.store.fileByPath(file);
    if (force) log.info(`${tag} 用户确认重新解析：${file}`);
    if (!force && existing && existing.fingerprint === fp && (existing.status === 'parsed' || existing.status === 'duplicate')) {
      const when = new Date(existing.parsed_at).toLocaleString('zh-CN');
      this.store.linkTaskFile(taskId, existing.id, file, 'skipped', `已解析过（${when}），文件名/修改时间/大小/作者均未变化`);
      log.info(`${tag} 已解析过，跳过：${file}`);
      return 'skipped';
    }
    // 并行子任务：同一指纹的文件正在被另一个子任务解析时，等它完成后再判断是否为重复文件
    while (!force && this.inflightFp.has(fp)) await this.inflightFp.get(fp);
    const same = this.store.fileByFingerprint(fp);
    if (!force && same && same.path !== file && fs.existsSync(same.path)) {
      const id = this.store.upsertFile({ path: file, dir: path.dirname(file), name, ext, size: st.size, mtime: Math.round(st.mtimeMs), author, title, fingerprint: fp,
        status: 'duplicate', kind, dup_of: same.id, error: null, slide_count: same.slide_count, theme: same.theme, tags: same.auto_tags || same.tags, auto_tags: same.auto_tags || same.tags, category: same.category, task_id: taskId, parsed_at: Date.now() });
      if (existing) this.store.deleteSlidesOf(existing.id);
      this.store.linkTaskFile(taskId, id, file, 'duplicate', `与已解析文件信息完全一致：${same.path}`);
      log.info(`${tag} 与已解析文件一致，不重复解析：${file} == ${same.path}`);
      return 'duplicate';
    }
    let releaseFp;
    this.inflightFp.set(fp, new Promise((r) => { releaseFp = r; }));
    try {
      // 完整解析
      const t0 = Date.now();
      let src = file;
      if (LEGACY.has(ext)) {
        log.info(`${tag} 旧版格式，转换为 ${kind === 'word' ? 'DOCX' : 'PPTX'}：${file}`);
        const out = path.join(this.cacheDir, 'converted', crypto.createHash('sha1').update(file).digest('hex').slice(0, 12));
        try {
          src = kind === 'word' ? await this.office.convertDoc(file, out) : await this.office.convertPpt(file, out);
        } catch (e) {
          const id = this.store.upsertFile({ path: file, dir: path.dirname(file), name, ext, kind, size: st.size, mtime: Math.round(st.mtimeMs), status: 'failed', error: e.message, task_id: taskId, parsed_at: Date.now() });
          this.store.linkTaskFile(taskId, id, file, 'failed', e.message);
          log.warn(`${tag} 旧版格式转换失败：${file}（${e.message}）`);
          return 'failed';
        }
      }
      // 截图 / 图片缓存按“路径 + 大小 + 修改时间”区分版本：文件修改或重新生成后不会显示旧截图
      const mediaKey = crypto.createHash('sha1').update(`${file}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 16);
      if (!this.mediaSrc) this.mediaSrc = new Map();
      if (this.mediaSrc.size >= 5000) this.mediaSrc.delete(this.mediaSrc.keys().next().value); // 上限（v3.12）：只是查询缓存，可从数据库重新查到
      this.mediaSrc.set(mediaKey, src); // 解析动态中即可显示页面图片（从原文件读取）
      // 页面截图（PowerPoint / LibreOffice，可选）：先于逐页解析生成，解析动态即可展示真实页面
      // PDF 不生成截图：界面直接用 pdf.js 只读渲染原文件的页面（ppta://src/<文件 id>）
      let preview = kind === 'pdf' ? { engine: 'pdf', src: true } : null;
      if (kind === 'ppt' && this.config.thumbnails !== 'off') {
        try {
          checkPause();
          this.emitProgress(taskId, { stage: 'thumb', file });
          preview = await this.office.thumbnails(src, path.join(this.thumbDir, mediaKey), mediaKey, this.config.thumbnails, this.config.thumbWidth);
          if (preview) log.info(`${tag} 页面截图(${preview.engine})：${preview.images ? preview.images.length + ' 页' : 'PDF'} ${name}`);
        } catch (e) { if (e && e.paused) throw e; log.warn(`${tag} 生成截图失败 ${name}`, e); }
      }
      const thumbOf = (i) => (preview && preview.images && preview.images[i - 1]) || null;
      // 逐页进度：附带真实截图、页面版式、文字、讲解词与生成的 Markdown，用于“解析动态”实时展示
      const onSlide = (i, n, t, sl) => checkPause() || this.emitProgress(taskId, {
        stage: 'slide', file, slide: i, slideTotal: n, slideTitle: t, unit, kind,
        detail: sl ? { theme: sl.theme, bg: sl.bg, layout: sl.layout || null, thumb: thumbOf(i), text: String(sl.text || '').slice(0, 2000), notes: String(sl.notes || '').slice(0, 800), md: slideToMd(sl, kind).slice(0, 6000), media: (sl.media || []).map((m) => ({ type: m.type, name: m.name, subtitles: (m.subtitles || []).length })) } : null,
      });
      this.emitProgress(taskId, { stage: 'parse', file, kind });
      let parsed;
      try {
        parsed = kind === 'word' ? await parseDocx(src, { mediaDir: this.mediaDir, mediaKey, log, onSlide })
          : kind === 'pdf' ? await parsePdf(src, { mediaKey, log, onSlide })
          : await parsePptx(src, { mediaDir: this.mediaDir, mediaKey, log, onSlide, ffmpeg: engines.ffmpeg ? this.office.ffmpegExtractor(this.cacheDir) : null });
      } catch (e) {
        if (e && e.paused) throw e;
        const id = this.store.upsertFile({ path: file, dir: path.dirname(file), name, ext, size: st.size, mtime: Math.round(st.mtimeMs), author, kind, fingerprint: null, status: 'failed', error: e.message, task_id: taskId, parsed_at: Date.now() });
        this.store.linkTaskFile(taskId, id, file, 'failed', e.message);
        log.warn(`${tag} 解析失败：${file}（${e.message}）`);
        return 'failed';
      }
      // 乱码兼容：文档属性、页标题、正文、讲解词中的常见乱码在入库前修复
      const nFixed = fixParsed(parsed);
      if (nFixed) log.info(`${tag} 修复了 ${nFixed} 处乱码文字：${file}`);
      if (LEGACY.has(ext)) { author = parsed.props.author; title = parsed.props.title; }
      const slides = parsed.slides;

      for (const s of slides) {
        s.md = slideToMd(s, kind);
        s.kw = slideKeywords(s);
        s.vec = hashVector(`${s.title}\n${s.title}\n${s.text}\n${s.notes}`);
        if (preview && preview.images && preview.images[s.index - 1]) {
          s.thumb = preview.images[s.index - 1];
          // 用真实渲染图的边缘亮度校正黑白底判断
          try {
            const lum = await borderLuminance(path.join(this.thumbDir, s.thumb));
            if (lum !== null) { s.bg = { ...s.bg, renderLum: Math.round(lum * 1000) / 1000 }; s.theme = lum < 0.3 ? 'dark' : 'light'; }
          } catch { /* ignore */ }
        }
      }
      const dark = slides.filter((s) => s.theme === 'dark').length;
      const allText = slides.map((s) => `${s.title}\n${s.text}\n${s.notes}`).join('\n');
      const fileRow = {
        path: file, dir: path.dirname(file), name, ext, size: st.size, mtime: Math.round(st.mtimeMs), atime_pre: Math.round(st.atimeMs), ctime: Math.round(st.birthtimeMs || st.ctimeMs), author, title: title || (slides[0] && slides[0].title) || '',
        fingerprint: fp, status: 'parsed', kind, error: null, dup_of: null, slide_count: slides.length,
        theme: !slides.length ? 'light' : dark === 0 ? 'light' : dark === slides.length ? 'dark' : (dark / slides.length >= 0.6 ? 'dark' : dark / slides.length <= 0.4 ? 'light' : 'mixed'),
        dark_slides: dark, light_slides: slides.length - dark,
        video_count: slides.reduce((a, s) => a + s.media.filter((m) => m.type === 'video').length, 0),
        notes_count: slides.filter((s) => s.notes).length,
        lang: detectLang(allText), preview,
        meta: { mediaKey, props: parsed.props, slideSize: parsed.size, legacy: LEGACY.has(ext), convertedFrom: LEGACY.has(ext) ? src : undefined, errors: slides.flatMap((s) => (s.errors || []).map((e) => `第${s.index}${unit} ${e}`)).slice(0, 50) },
        task_id: taskId, parsed_at: Date.now(),
      };
      const info = fileTerms(fileRow, slides);
      fileRow.terms = info;
      fileRow.vec = mean([...slides.map((s) => s.vec), hashVector(name.replace(/\.[^.]+$/, ''))]) || hashVector(name);
      const metaTokens = tokenize(`${name} ${path.basename(path.dirname(file))}`).join(' ');
      let fileId;
      checkPause();
      this.emitProgress(taskId, { stage: 'store', file, slides: slides.length });
      // 旧版本的截图与图片缓存不再使用，清理掉
      if (existing) {
        const oldKey = (existing.meta && existing.meta.mediaKey) || crypto.createHash('sha1').update(file).digest('hex').slice(0, 16);
        if (oldKey !== mediaKey) for (const d of [this.thumbDir, this.mediaDir]) { try { fs.rmSync(path.join(d, oldKey), { recursive: true, force: true }); } catch { /* ignore */ } }
      }
      this.store.tx(() => {
        if (existing) this.store.deleteSlidesOf(existing.id);
        fileId = this.store.upsertFile(fileRow);
        for (const s of slides) {
          this.store.insertSlide(fileId, s, { title: tokenize(s.title).join(' '), body: tokenize(s.text).join(' '), notes: tokenize(s.notes).join(' '), meta: metaTokens });
        }
      });
      // Markdown 文件（按源目录结构镜像保存）
      try {
        const rel = file.replace(/^[a-zA-Z]:/, (m) => m[0]).replace(/^[\\/]+/, '');
        const mdPath = path.join(this.mdDir, rel + '.md');
        fs.mkdirSync(path.dirname(mdPath), { recursive: true });
        fs.writeFileSync(mdPath, docToMd({ ...fileRow, tags: [] }, slides));
        this.store.updateFile(fileId, { md_path: mdPath });
      } catch (e) { log.warn(`${tag} 写入 Markdown 失败`, e); }
      this.emitProgress(taskId, { stage: 'parsed', file, kind, slides: slides.length, unit, dark, notes: fileRow.notes_count, videos: fileRow.video_count, ms: Date.now() - t0, titles: slides.slice(0, 40).map((x) => x.title) });
      if (kind === 'word') {
        this.store.linkTaskFile(taskId, fileId, file, 'parsed', `Word：${slides.length} 节，${fileRow.notes_count} 节含批注，耗时 ${Date.now() - t0}ms`);
        log.info(`${tag} 解析完成：${file}（Word，${slides.length} 节，${Date.now() - t0}ms）`);
      } else if (kind === 'pdf') {
        this.store.linkTaskFile(taskId, fileId, file, 'parsed', `PDF：${slides.length} 页，黑底 ${dark} 页，耗时 ${Date.now() - t0}ms`);
        log.info(`${tag} 解析完成：${file}（PDF，${slides.length} 页，黑底 ${dark}/白底 ${slides.length - dark}，${Date.now() - t0}ms）`);
      } else {
        this.store.linkTaskFile(taskId, fileId, file, 'parsed', `${slides.length} 页，${fileRow.notes_count} 页含备注，${fileRow.video_count} 个视频，耗时 ${Date.now() - t0}ms`);
        log.info(`${tag} 解析完成：${file}（${slides.length} 页，黑底 ${dark}/白底 ${slides.length - dark}，视频 ${fileRow.video_count}，${Date.now() - t0}ms）`);
      }
      return 'parsed';
    } finally {
      this.inflightFp.delete(fp);
      releaseFp();
    }
  }

  /** 资料库变化后：重算标签/分类、相似分组、黑白底对应（异步任务，可暂停 / 强制关闭；关闭后标为未完成，可重新启动） */
  async afterLibraryChange(log = this.log, tag = '', taskId = null) {
    try {
      return await this.jobs.run('library', { title: taskId ? `任务 #${taskId} 解析后更新资料库` : '更新标签、相似分组与页面关联', args: {}, quiet: true }, (h) => { this.libJob = h; return this.libraryChangeRun(log, tag, taskId); });
    } catch (e) {
      if (!e.stopped) throw e;
      this.libraryRev = (this.libraryRev || 0) + 1; this.groupsCache = null; this.search.invalidate();
      log.warn(`${tag} 标签、分组与关联的计算被关闭，结果可能不完整；可在“运行日志 → 异步任务”中重新启动`);
      return null;
    } finally { this.libJob = null; if (taskId && this.postInfo) this.postInfo.delete(taskId); }
  }
  async libraryChangeRun(log, tag, taskId) {
    const t0 = Date.now();
    this.libraryRev = (this.libraryRev || 0) + 1; // v3.23：标签目录等缓存据此失效
    const files = await this.store.listFilesAsync('parsed');
    const termRows = await this.store.fileTermsAsync();
    const df = new Map();
    for (const r of termRows) for (const t of Object.keys((r.terms && r.terms.terms) || {})) df.set(t, (df.get(t) || 0) + 1);
    const client = null; // v3.16：移除“其他大模型功能”的大模型打标签（标签由词表 / TF-IDF 计算，可手动修改）
    const termMap = new Map(termRows.map((r) => [r.id, r.terms || { terms: {}, concepts: {} }]));
    // 分片计算：每 25ms 让出一次事件循环，上万个文件时界面仍可操作
    const tk = ticker();
    let tagEmitAt = 0;
    let fi = 0;
    const applyUser = this.utags.applier(); // 手动标签 / 重命名 / 屏蔽（v3.14）：叠加在自动标签之上
    for (const f of files) {
      { const p = tk(); if (p) await p; }
      if ((++fi & 127) === 0) this.postPhase(taskId, '生成标签与分类', fi, files.length);
      const slides = this.store.slidesOf(f.id);
      let llmTags = (f.meta && f.meta.llmTags) || [];
      if (client && !llmTags.length) {
        try {
          llmTags = await client.tags(f.title || f.name, slides.map((s) => `${s.title}\n${s.text}`).join('\n'));
          this.store.updateFile(f.id, { meta: { ...f.meta, llmTags } });
        } catch (e) { log.warn(`大模型打标签失败 ${f.name}`, e); }
      }
      let info = termMap.get(f.id) || { terms: {}, concepts: {} };
      // 词条设置改变（v3.21）：只重算该文档的概念命中，不必重新解析
      if ((info.grev || '') !== glossary.rev()) { info = { ...info, concepts: fileConcepts(f, slides), grev: glossary.rev() }; this.store.updateFile(f.id, { terms: info }); }
      const { tags: autoTags, category } = computeTags(f, slides, info, df, files.length, llmTags);
      const { tags, manual } = applyUser(f.id, autoTags);
      this.store.updateFile(f.id, { auto_tags: autoTags, tags, manual_tags: manual, category });
      // 解析动态只需要最近的标签：限制推送频率，避免上万个事件涌向界面
      if (taskId && f.task_id === taskId && Date.now() - tagEmitAt > 80) { tagEmitAt = Date.now(); this.emitProgress(taskId, { stage: 'tag', file: f.path, tags, category }); }
    }
    for (const d of this.store.listFiles({ status: 'duplicate' })) {
      { const p = tk(); if (p) await p; }
      const o = d.dup_of && this.store.getFile(d.dup_of);
      if (o) { const auto = o.auto_tags || o.tags || []; const { tags, manual } = applyUser(d.id, auto); this.store.updateFile(d.id, { auto_tags: auto, tags, manual_tags: manual, category: o.category, theme: o.theme, slide_count: o.slide_count }); }
    }
    log.info(`${tag} 已为 ${files.length} 个文件生成标签与分类（${Date.now() - t0}ms）`);
    const t1 = Date.now();
    this.postPhase(taskId, '相似分组', 0, 0, true);
    const groups = await this.computeGroupsNow();
    this.postPhase(taskId, '黑白底对应页', 0, 0, true);
    const slideVecs = await this.store.slideVectorsAsync();
    const pairs = await computePairs(slideVecs, groups);
    this.store.replacePairs(pairs);
    log.info(`${tag} 相似分组 ${groups.length} 组，黑白底对应页 ${pairs.length} 对（${Date.now() - t1}ms）`);
    await this.computeRelations(log, tag, taskId);
    if (this.postInfo) this.postInfo.delete(taskId);
    this.libraryRev++;
    this.search.invalidate();
  }

  /** 页面级标签（每页 8 个）+ 页面相互关联（相似 PPT 页；同时选择 Word 时关联 Word 章节与 PPT 页） */
  async computeRelations(log = this.log, tag = '', taskId = null) {
    const t0 = Date.now();
    this.postPhase(taskId, '页面关键词与标签', 0, 0, true);
    const rows = await this.store.relationRowsAsync();
    let fresh = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i].kw) { rows[i].kw = slideKeywords(rows[i]); rows[i].newKw = true; fresh++; if (fresh % 200 === 0) await new Promise((r) => setImmediate(r)); }
    }
    const df = new Map();
    for (const r of rows) for (const t of Object.keys(r.kw.t || {})) df.set(t, (df.get(t) || 0) + 1);
    const changed = [];
    const tk = ticker();
    for (const r of rows) {
      { const p = tk(); if (p) await p; }
      const tags = pageTags(r.kw, df, rows.length);
      if (r.newKw || JSON.stringify(tags) !== JSON.stringify(r.tags)) changed.push({ id: r.id, kw: r.newKw ? r.kw : null, tags });
      r.tags = tags;
    }
    if (changed.length) await this.store.setSlideKwTagsAsync(changed);
    const types = this.config.docTypes || ['ppt'];
    const withWord = types.includes('ppt') && (types.includes('word') || types.includes('pdf'));
    const links = await computeLinks(rows, { withWord, onProgress: (i, n) => this.postPhase(taskId, '页面关联', i, n) });
    await this.store.replaceLinksAsync(links);
    const nPpt = links.filter((l) => l.kind === 'ppt').length, nWord = links.length - nPpt;
    const pages = new Set(links.map((l) => l.a)).size;
    log.info(`${tag} 页面标签 ${rows.length} 页（更新 ${changed.length}）；页面关联：${pages} 页有推荐，相似 PPT 页 ${nPpt} 条${withWord ? `，文档（Word / PDF）↔ PPT ${nWord} 条` : '（未同时选择 Word / PDF，不关联文档内容）'}（${Date.now() - t0}ms）`);
    if (taskId) this.emitProgress(taskId, { stage: 'relate', pages: rows.length, linked: pages, ppt: nPpt, word: nWord, withWord });
    return { pages: rows.length, linked: pages, ppt: nPpt, word: nWord, withWord };
  }

  /** 某页的相关推荐：相似 PPT 页 + 相关 Word 内容（或 Word 章节的相关 PPT 页） */
  related(slideId) {
    const s = this.store.getSlide(slideId, false);
    if (!s) return null;
    const links = this.store.linksOf(slideId);
    const others = new Map(this.store.getSlides(links.map((l) => l.other_id)).map((x) => [x.id, x]));
    const files = new Map();
    const fileOf = (id) => { if (!files.has(id)) files.set(id, this.store.getFile(id)); return files.get(id); };
    const items = [];
    for (const l of links) {
      const o = others.get(l.other_id);
      const f = o && fileOf(o.file_id);
      if (!f || f.status !== 'parsed') continue;
      items.push({ ...o, kind: f.kind || 'ppt', fileName: f.name, filePath: f.path, fileTheme: f.theme, score: l.score, reasons: l.reasons, linkKind: l.kind });
    }
    const types = this.config.docTypes || ['ppt'];
    const own = fileOf(s.file_id);
    return { tags: s.tags || [], kind: (own && own.kind) || 'ppt', withWord: types.includes('ppt') && (types.includes('word') || types.includes('pdf')), ppt: items.filter((x) => x.linkKind === 'ppt'), word: items.filter((x) => x.linkKind === 'word') };
  }

  /**
   * 相似分组“重新扫描”（v3.11）：先检查每个文档的原文件是否还在（已删除 / 移走的不再参与分组），再重新计算，
   * 返回与上次结果的对比：仍相似的组、成员有变化的组、新出现的组、已不再相似的组，以及原文件已不存在的文档。
   */
  async rescanGroups() {
    const key = (g) => g.members.map((m) => (m.file ? m.file.id : m.id)).sort((a, b) => a - b).join(',');
    const before = this.groupsCache || await this.computeGroupsNow();
    const prevKeys = new Set(before.map(key));
    const prevFiles = new Map(); // 文件 → 上次所在组
    before.forEach((g, i) => g.members.forEach((m) => prevFiles.set(m.file ? m.file.id : m.id, i)));
    const missing = [];
    const tk = ticker(15);
    for (const f of [...await this.store.listFilesAsync('parsed'), ...await this.store.listFilesAsync('duplicate')]) {
      if (!prevFiles.has(f.id)) continue;
      try { await fs.promises.access(f.path); } catch { missing.push({ id: f.id, name: f.name, path: f.path }); }
      const y = tk(); if (y) await y;
    }
    const after = await this.computeGroupsNow({ exclude: new Set(missing.map((m) => m.id)) });
    const nowKeys = new Set(after.map(key));
    const unchanged = after.filter((g) => prevKeys.has(key(g))).length;
    const added = after.filter((g) => !prevKeys.has(key(g)) && !g.members.some((m) => prevFiles.has(m.file ? m.file.id : m.id))).length;
    const changed = after.length - unchanged - added;
    const gone = before.filter((g) => !nowKeys.has(key(g))).length - changed;
    const r = { before: before.length, after: after.length, unchanged, changed, added, gone: Math.max(0, gone), missing };
    this.log.info(`[相似分组] 重新扫描：之前 ${r.before} 组，现在 ${r.after} 组（仍相似 ${unchanged}，成员变化 ${changed}，新出现 ${added}，不再相似 ${r.gone}）；原文件已不存在 ${missing.length} 个`);
    return r;
  }

  async computeGroupsNow({ exclude = null } = {}) {
    // v3.23：只读分组用到的字段（以前读完整文件行，含 terms / vec 等大字段，上万份文档时主进程卡顿）
    let files = await this.store.paged("SELECT id, name, dir, path, size, slide_count, theme, mtime, author, status, dup_of FROM files WHERE status IN ('parsed', 'duplicate')", [], (r) => r);
    if (exclude && exclude.size) files = files.filter((f) => !exclude.has(f.id));
    const vecs = new Map((await this.store.fileVectorsAsync()).map((v) => [v.id, v.vec]));
    const titles = new Map();
    for (const v of await this.store.slideVectorsAsync()) {
      if (!titles.has(v.file_id)) titles.set(v.file_id, new Set());
      const t = normSlideTitle(v.title);
      if (t) titles.get(v.file_id).add(t);
    }
    this.groupsCache = await computeGroups(files, vecs, titles, { threshold: this.config.similarityThreshold });
    return this.groupsCache;
  }

  async buildEmbeddings(force = false) {
    const emb = embedder(this.config.embedding);
    if (!emb) throw new Error('未配置语义向量模型');
    const rows = this.store.db.prepare(`SELECT s.id, s.title, s.text, s.notes FROM slides s ${force ? '' : 'WHERE s.emb IS NULL'}`).all();
    this.log.info(`开始生成语义向量（${emb.id}），共 ${rows.length} 页`);
    for (let i = 0; i < rows.length; i += 32) {
      const batch = rows.slice(i, i + 32);
      const vecs = await emb.embed(batch.map((r) => `${r.title}\n${r.text}\n${r.notes}`.slice(0, 4000)));
      this.store.tx(() => batch.forEach((r, k) => this.store.setSlideEmb(r.id, vecs[k])));
      this.emit('embedding', { done: Math.min(rows.length, i + 32), total: rows.length });
    }
    this.search.invalidate();
    this.log.info(`语义向量生成完成，共 ${rows.length} 页`);
    return rows.length;
  }

  // ================= 查询接口 =================
  tasks() { return this.store.listTasksLite().map((t) => ({ ...t, running: this.runningSet.has(t.id), queued: this.queue.includes(t.id), queuePos: this.queue.indexOf(t.id) + 1, eta: (this.etaLast && this.etaLast.get(t.id)) || null })); }

  /**
   * 预计剩余时间（v3.10）：按最近约 90 秒的处理速度（个文件 / 秒）估算剩余文件所需时间；
   * 返回 { elapsed 本轮已用, remainingMs 预计剩余, totalMs 预计本轮总耗时, rate 个/秒, done, total }，数据不足时 remainingMs 为 null（界面显示“正在估算…”）。
   * 总任务用汇总后的数量（多个子任务并行时就是合计速度）。不在执行中的任务不返回。
   */
  etaFor(t) {
    if (!this.etaSamples) { this.etaSamples = new Map(); this.etaLast = new Map(); }
    if (!t || !['running', 'pausing'].includes(t.status) || !t.total) { if (t) { this.etaSamples.delete(t.id); this.etaLast.delete(t.id); } return null; }
    const now = Date.now();
    const done = (t.parsed || 0) + (t.skipped || 0) + (t.duplicate || 0) + (t.failed || 0);
    let s = this.etaSamples.get(t.id);
    if (!s || s.total !== t.total || done < s.pts[s.pts.length - 1][1]) { s = { total: t.total, pts: [] }; this.etaSamples.set(t.id, s); }
    const lastPt = s.pts[s.pts.length - 1];
    if (!lastPt || now - lastPt[0] >= 500 || done !== lastPt[1]) s.pts.push([now, done]);
    while (s.pts.length > 2 && now - s.pts[1][0] > 90000) s.pts.shift();
    if (s.pts.length > 400) s.pts.splice(1, s.pts.length - 400);
    const [t0, d0] = s.pts[0];
    const dt = now - t0, dd = done - d0;
    const rate = dt >= 5000 && dd > 0 ? dd / dt : 0; // 个 / 毫秒
    const elapsed = t.started_at ? now - t.started_at : dt;
    const left = Math.max(0, t.total - done);
    const remainingMs = rate ? Math.round(left / rate) : left === 0 ? 0 : null;
    const post = this.postInfo && this.postInfo.get(t.id);
    const eta = { elapsed, remainingMs, totalMs: remainingMs === null ? null : elapsed + remainingMs, rate: rate ? Math.round(rate * 100000) / 100 : 0, done, total: t.total, ...(post ? { post: { label: post.label, done: post.done, total: post.total, step: post.step, steps: post.steps } } : {}) };
    this.etaLast.set(t.id, eta);
    return eta;
  }

  /** 子任务的文件清单：拆分时分到的全部文件 + 每个文件最近一次的处理结果（未处理的为“待处理”） */
  subtaskFiles(id) {
    const t = this.store.getTask(id);
    if (!t) return [];
    let list = [];
    try { list = JSON.parse(t.scan_list || 'null') || (JSON.parse(t.roots || '{}').files || []); } catch { list = []; }
    const latest = new Map();
    for (const f of this.store.taskFiles(id)) if (f.link_task === id && f.at >= (t.run_started || 0)) latest.set(f.link_path, f);
    return list.map((p) => latest.get(p) || { link_path: p, path: p, name: path.basename(p), dir: path.dirname(p), ext: path.extname(p).toLowerCase(), kind: KIND_OF.get(path.extname(p).toLowerCase()), action: 'pending', message: '待处理' });
  }

  async taskDetail(id) {
    const task = this.store.getTaskLite(id);
    if (!task) return null;
    // 精简行、分页读取，避免上万条记录拖慢界面；同一个文件只按最后一次处理结果统计（v3.12.1）
    const files = [...new Map((await this.store.taskFilesLiteAsync(id)).map((f) => [f.link_path, f])).values()];
    const parsedIds = [...new Set(files.filter((f) => f.id && (f.status === 'parsed')).map((f) => f.id))];
    const st = { files: files.length, parsed: 0, skipped: 0, duplicate: 0, failed: 0, slides: 0, notes: 0, videos: 0, dark: 0, light: 0, size: 0, hidden: 0, subtitles: 0, byExt: {}, byCategory: {} };
    for (const f of files) {
      st[f.action] = (st[f.action] || 0) + 1;
      st.size += f.size || 0;
      st.byExt[f.ext || path.extname(f.link_path)] = (st.byExt[f.ext || path.extname(f.link_path)] || 0) + 1;
      if (f.status === 'parsed') st.byCategory[f.category || '其他'] = (st.byCategory[f.category || '其他'] || 0) + 1;
    }
    // 处理记录已带文件字段，不再逐个查询文件（上万个文件时逐个查询会让主进程卡住数秒）
    const seenF = new Set();
    for (const f of files) {
      if (!f.id || f.status !== 'parsed' || seenF.has(f.id)) continue;
      seenF.add(f.id);
      st.slides += f.slide_count || 0; st.notes += f.notes_count || 0; st.videos += f.video_count || 0; st.dark += f.dark_slides || 0; st.light += f.light_slides || 0;
    }
    // 每个文件的隐藏页 / 含字幕页数（供统计数字下钻），合计即任务的隐藏页 / 含字幕页
    st.hidden = 0; st.subtitles = 0;
    if (parsedIds.length) {
      await new Promise((r) => setImmediate(r));
      const per = new Map(this.store.db.prepare(`SELECT file_id, SUM(hidden) h, SUM(CASE WHEN media LIKE '%"cues"%' THEN 1 ELSE 0 END) s FROM slides WHERE file_id IN (SELECT DISTINCT file_id FROM task_files WHERE task_id IN (SELECT id FROM tasks WHERE id = ? OR parent_id = ?)) GROUP BY file_id`).all(id, id).map((r) => [r.file_id, r]));
      for (const r of per.values()) { st.hidden += r.h || 0; st.subtitles += r.s || 0; }
      for (const f of files) { const r = f.id && f.status === 'parsed' ? per.get(f.id) : null; f.hidden_count = r ? r.h || 0 : 0; f.subtitle_count = r ? r.s || 0 : 0; }
    }
    return { task: { ...task, running: this.runningSet.has(id) }, files, stats: st };
  }

  /** 任务范围内的文件 id（含重复文件所指向的原文件，用于检索与关联） */
  taskFileIds(taskId) {
    const ids = new Set();
    for (const f of this.store.taskFiles(taskId)) {
      if (!f.id || f.status === 'recycled') continue;
      ids.add(f.id);
      if (f.status === 'duplicate' && f.dup_of) ids.add(f.dup_of);
    }
    return ids;
  }
  /** 资料库文件；taskId：只返回该任务解析到的文件 */
  /** v3.23：大列表分页传输（界面 api.js 的 PAGED 自动逐页读取并合并）：第一页时整理好全部行并暂存 60 秒，后续页按 token 切片；
   *  build() 返回行数组，或 { rows, head }（head 为其余字段，只随第一页返回，_rows 为行字段名） */
  async pagedOut({ token, offset = 0, limit = 3000 } = {}, build) {
    if (!this.outPages) this.outPages = new Map();
    const now = Date.now();
    for (const [k, v] of this.outPages) if (now - v.at > 60000) this.outPages.delete(k);
    let ent = token && this.outPages.get(token);
    const restart = !!token && !ent; // 暂存已过期：从第一页重新开始
    if (!ent) {
      const r = await build();
      token = `${now}-${Math.random().toString(36).slice(2, 8)}`; offset = 0;
      ent = Array.isArray(r) || !r ? { rows: r || [], head: null, at: now } : { rows: r.rows || [], head: r.head || null, weight: r.weight || null, at: now };
      this.outPages.set(token, ent);
    }
    // weight(row)：一行的分量（如相似分组的成员数），每页合计不超过 limit（至少一行）
    let end = Math.min(ent.rows.length, offset + limit);
    if (ent.weight) { let w = 0; end = offset; while (end < ent.rows.length && (end === offset || w + ent.weight(ent.rows[end]) <= limit)) w += ent.weight(ent.rows[end++]); }
    const rows = ent.rows.slice(offset, end);
    const next = end < ent.rows.length ? end : null;
    if (next == null) this.outPages.delete(token);
    return { token, rows, next, total: ent.rows.length, head: offset === 0 ? ent.head : undefined, restart };
  }
  libraryPage(arg = {}) { return this.pagedOut(arg, () => this.library({ taskId: arg.taskId })); }
  wikiSourcesPage(arg = {}) { return this.pagedOut(arg, () => this.wiki.sourcesList()); }
  summaryListPage(arg = {}) { return this.pagedOut(arg, () => this.summary.list()); }
  analyticsPage(arg = {}) { return this.pagedOut(arg, async () => { const { files, ...head } = await this.analytics({ force: arg.force || arg.snap === 'refresh' }); return { rows: files || [], head: { ...head, _rows: 'files' } }; }); }
  groupsPage(arg = {}) { return this.pagedOut(arg, async () => ({ rows: (await this.snap('groups', { sort: arg.sort, order: arg.order, taskId: arg.taskId || null }, arg.snap)).data, weight: (g) => g.members.length + 1 })); }
  taskDetailPage(arg = {}) { return this.pagedOut(arg, async () => { const d = await this.taskDetail(arg.id); if (!d) return { rows: [], head: { _null: true } }; const { files, ...head } = d; return { rows: files, head: { ...head, _rows: 'files' } }; }); }

  async library({ taskId } = {}) {
    const all = await this.store.listLibraryAsync(); // 精简行：上万个文件时完整行有十几 MB，界面会卡住
    if (!taskId) return all;
    const own = new Set(this.store.taskFileIdList(taskId));
    return all.filter((f) => own.has(f.id));
  }

  fileDetail(id, { record = true } = {}) {
    const f = this.store.getFile(id);
    if (!f) return null;
    if (record) this.recordView(f.status === 'duplicate' && f.dup_of ? f.dup_of : f.id, 'view');
    const target = f.status === 'duplicate' && f.dup_of ? this.store.getFile(f.dup_of) : f;
    const slides = this.store.slidesOf(target.id);
    const cp = this.store.counterparts(slides.map((s) => s.id));
    const summary = this.store.db.prepare('SELECT md_path, model, at FROM doc_summaries WHERE file_id = ?').get(target.id) || null; // 智能总结（与原文件关联）
    return { file: f, source: target, summary, wiki: this.wiki ? this.wiki.slugOf(target.id) : null, slides: slides.map((s) => ({ ...s, counterpart: cp.get(s.id) || null })) };
  }

  slideDetail(id) {
    const s = this.store.getSlide(id, true);
    if (!s) return null;
    const f = this.store.getFile(s.file_id);
    const cp = this.store.counterparts([id]).get(id);
    let counterpart = null;
    if (cp) { const o = this.store.getSlide(cp.id, false); const of = o && this.store.getFile(o.file_id); counterpart = o ? { id: o.id, idx: o.idx, theme: o.theme, title: o.title, fileName: of ? of.name : '', fileId: o.file_id, score: cp.score } : null; }
    return { ...s, file: f, counterpart };
  }

  /** 分类与标签统计（只返回数量，界面按分类筛选时用已加载的文件列表） */
  categories({ taskId } = {}) {
    let files = this.store.db.prepare("SELECT id, category, tags FROM files WHERE status = 'parsed'").all().map((r) => { let tags = []; try { tags = JSON.parse(r.tags || '[]'); } catch { /* ignore */ } return { id: r.id, category: r.category, tags }; });
    if (taskId) { const own = this.taskFileIds(taskId); files = files.filter((f) => own.has(f.id)); }
    const cats = {};
    const tagCount = {};
    for (const f of files) {
      cats[f.category || '其他'] = (cats[f.category || '其他'] || 0) + 1;
      for (const t of f.tags || []) tagCount[t] = (tagCount[t] || 0) + 1;
    }
    const isAttr = (t) => /^(白底|黑底|黑白混合|含视频|含字幕|含表格|含图表|含讲解词|全页讲解词|含批注|Word文档|中文|英文|中英双语|大文件|\d+[页节]以内|\d+-\d+[页节]|\d+[页节]以上)$|^目录:/.test(t);
    const tags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 400).map(([tag, n]) => ({ tag, n, attr: isAttr(tag) }));
    return { categories: Object.entries(cats).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count), tags };
  }

  async groups({ sort = 'name', order = 'asc', taskId } = {}) {
    let groups = this.groupsCache || await this.computeGroupsNow();
    if (taskId) {
      const own = new Set(this.store.taskFileIdList(taskId));
      groups = groups.map((g) => ({ ...g, members: g.members.filter((m) => own.has(m.file.id)) })).filter((g) => g.members.length > 1)
        .map((g) => ({ ...g, totalSize: g.members.reduce((a, m) => a + (m.file.size || 0), 0) }));
    }
    const dir = order === 'desc' ? -1 : 1;
    const key = (m) => (sort === 'size' ? m.file.size : m.file.name);
    const coll = new Intl.Collator('zh');
    const cmp = (a, b) => (sort === 'size' ? (a - b) : coll.compare(String(a), String(b))) * dir;
    // v3.23：成员只带界面用到的文件字段（以前带完整文件行，上万份文档时几十 MB）
    const slim = (f) => ({ id: f.id, name: f.name, dir: f.dir, path: f.path, size: f.size, slide_count: f.slide_count, theme: f.theme, mtime: f.mtime, author: f.author, status: f.status });
    const out = groups.map((g) => ({ ...g, members: [...g.members].sort((a, b) => cmp(key(a), key(b))).map((m) => ({ ...m, file: slim(m.file) })) }));
    out.sort((a, b) => (sort === 'size' ? cmp(a.totalSize, b.totalSize) : cmp(a.title, b.title)));
    return out;
  }

  async searchQuery(q, opts = {}) {
    // 查询扩展走 AI 调用模块（AI 脚本勾选“用于智能搜索”，或联网版的大模型接口）
    const useLlm = opts.useLlm !== false && this.ai.can('expandQuery');
    // 检索范围：taskIds 为多选的任务（取这些任务解析文件的并集），为空表示所有资料库；taskId 兼容旧的单个任务
    const taskIds = (opts.taskIds && opts.taskIds.length ? opts.taskIds : opts.taskId ? [opts.taskId] : []).map(Number);
    const fileIds = taskIds.length ? [...new Set(taskIds.flatMap((id) => [...this.taskFileIds(id)]))] : null;
    opts = { ...opts, taskIds, taskId: taskIds.length === 1 ? taskIds[0] : null };
    const t0 = Date.now();
    let r;
    // 检索进度（v3.8）：界面传入 progressId 时按阶段推送 searchProgress 事件
    const pid = opts.progressId;
    const onProgress = pid ? (p) => this.emit('searchProgress', { id: pid, q, ...p }) : null;
    try { r = await this.search.search(q, { ...opts, useLlm, fileIds, onProgress }); } catch (e) {
      if (pid) this.emit('searchProgress', { id: pid, q, error: String(e.message || e), finished: true });
      if (opts.record !== false) this.store.db.prepare('INSERT INTO search_history(q, task_id, task_ids, use_llm, at, ms, status, error) VALUES (?,?,?,?,?,?,?,?)').run(q, opts.taskId || null, JSON.stringify(taskIds), useLlm ? 1 : 0, Date.now(), Date.now() - t0, 'failed', String(e.message || e));
      throw e;
    }
    logger.child('search').info(`检索「${q}」：中文词 ${r.analysis.zh.slice(0, 8).join('/')}；英文词 ${r.analysis.en.slice(0, 8).join('/')}；文件 ${r.files.length}，页面 白底 ${r.slides.light.length} / 黑底 ${r.slides.dark.length} / Word ${r.slides.word.length}，召回 ${r.retrievers.join(' ')}，${r.timing.total}ms`);
    // 智能总结插件生成的文档总结也参与检索（“文档总结”页签）
    try { r.summaries = this.summary.search([...(r.analysis.zh || []), ...(r.analysis.en || [])], fileIds); } catch (e) { r.summaries = []; this.log.warn('检索文档总结失败', e); }
    // 总结与原文件关联：命中的文件带上总结；只有总结命中的文件也列入结果（“总结命中”）
    try {
      const sumOf = new Map(this.store.db.prepare('SELECT file_id, md_path FROM doc_summaries').all().map((x) => [x.file_id, x.md_path]));
      for (const f of r.files) if (sumOf.has(f.file.id)) f.summary = sumOf.get(f.file.id);
      const have = new Set(r.files.map((f) => f.file.id));
      for (const h of r.summaries) {
        if (have.has(h.file_id)) { const f = r.files.find((x) => x.file.id === h.file_id); if (f) f.summaryHit = true; continue; }
        const file = this.store.getFile(h.file_id);
        if (file) { r.files.push({ file: { ...file, terms: undefined }, tier: 4, tierLabel: '总结命中', nameScore: 0, tagScore: 0, contentScore: 0, hits: 0, matched: h.matched, summary: h.md_path, summaryHit: true }); have.add(h.file_id); }
      }
    } catch (e) { this.log.warn('关联文档总结失败', e); }
    if (opts.record !== false) { r.historyId = this.recordSearch(q, opts, useLlm, r); if (r.historyId) this.last.save('search', { q, taskIds: opts.taskIds, useLlm: opts.useLlm }, r.historyId); }
    return r;
  }

  // ---------- 反馈：后台发送到反馈邮箱；发件邮箱未配置或发送失败时先保存在本机，配置好后自动补发 ----------
  feedbackDir() { const d = path.join(this.dataDir, 'feedback'); fs.mkdirSync(d, { recursive: true }); return d; }
  mailReady() { const m = this.config.mail || {}; return !!(m.host && m.from); }
  feedbackStatus() { return { configured: this.mailReady(), queued: fs.readdirSync(this.feedbackDir()).filter((f) => f.endsWith('.json')).length }; }
  async sendFeedback({ type = '建议', text = '', contact = '', withEnv = true, withLog = false } = {}, appInfo = {}) {
    if (!String(text).trim()) throw new Error('请填写反馈内容');
    const at = Date.now();
    const lines = [`类型：${type}`, `时间：${new Date(at).toLocaleString('zh-CN', { hour12: false })}`, contact ? `联系方式：${contact}` : null, '', String(text).trim(), ''];
    if (withEnv) lines.push('—— 运行环境 ——', `版本：${appInfo.version || ''}`, `系统：${process.platform} ${os.release()} ${process.arch}`, `Electron：${process.versions.electron || ''}`, `资料库：${(() => { try { const st = this.store.stats(); return `${st.files} 个文档 / ${st.slides} 页`; } catch { return ''; } })()}`, '');
    if (withLog) lines.push('—— 最近运行日志 ——', ...logger.tail(200), '');
    const fb = { at, subject: `【PPT智能体反馈】${type}：${String(text).trim().split('\n')[0].slice(0, 40)}`, text: lines.filter((l) => l !== null).join('\n'), replyTo: /@/.test(contact) ? contact : '' };
    const file = path.join(this.feedbackDir(), `${at}.json`);
    fs.writeFileSync(file, JSON.stringify(fb));
    if (!this.mailReady()) { this.log.info('反馈已保存在本机，配置发件邮箱后自动发送'); return { sent: false, queued: true, reason: 'unconfigured' }; }
    try { await this.mailFeedback(fb); fs.unlinkSync(file); this.log.info('反馈已发送'); return { sent: true }; } catch (e) {
      this.log.warn('反馈发送失败，已保存在本机，稍后自动重试', e);
      return { sent: false, queued: true, reason: 'failed', error: e.message };
    }
  }
  mailFeedback(fb) {
    const m = this.config.mail;
    return sendMail({ host: m.host, port: Number(m.port) || (m.secure ? 465 : 587), secure: m.secure !== false, user: m.user, pass: m.pass, from: m.from || m.user, to: FEEDBACK_TO, subject: fb.subject, text: fb.text, replyTo: fb.replyTo });
  }
  async flushFeedback() {
    if (!this.mailReady()) return 0;
    let n = 0;
    for (const f of fs.readdirSync(this.feedbackDir()).filter((x) => x.endsWith('.json')).sort()) {
      const p = path.join(this.feedbackDir(), f);
      try { await this.mailFeedback(JSON.parse(fs.readFileSync(p, 'utf8'))); fs.unlinkSync(p); n++; } catch (e) { this.log.warn('补发反馈失败', e); break; }
    }
    if (n) this.log.info(`已补发 ${n} 条反馈`);
    return n;
  }
  /** 测试发件邮箱：发一封测试邮件到发件邮箱自己 */
  async testMail(mail) {
    const m = { ...(this.config.mail || {}), ...(mail || {}) };
    const from = m.from || m.user;
    await sendMail({ host: m.host, port: Number(m.port) || (m.secure ? 465 : 587), secure: m.secure !== false, user: m.user, pass: m.pass, from, to: from, subject: 'PPT智能体：发件邮箱测试', text: '这是一封测试邮件：发件邮箱配置正确，反馈可以正常发送。' });
    return true;
  }

  // ---------- 智能搜索历史：每次检索记录一条，结果保存在数据目录 cache/search/<id>.json，可随时重新查看 ----------
  searchDir() { const d = path.join(this.cacheDir, 'search'); fs.mkdirSync(d, { recursive: true }); return d; }
  recordSearch(q, opts, useLlm, r) {
    const info = this.store.db.prepare('INSERT INTO search_history(q, task_id, task_ids, use_llm, at, ms, files, light, dark, word, pdf, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(q, opts.taskId || null, JSON.stringify(opts.taskIds || []), useLlm ? 1 : 0, Date.now(), r.timing.total || 0, r.files.length, r.slides.light.length, r.slides.dark.length, r.slides.word.length, (r.slides.pdf || []).length, 'done');
    const id = Number(info.lastInsertRowid);
    try { fs.writeFileSync(path.join(this.searchDir(), `${id}.json`), JSON.stringify(r)); } catch (e) { this.log.warn('保存搜索结果失败', e); }
    // 只保留最近 300 条历史的结果文件
    const old = this.store.db.prepare('SELECT id FROM search_history ORDER BY id DESC LIMIT -1 OFFSET 300').all();
    if (old.length) this.searchHistoryDelete(old.map((x) => x.id));
    return id;
  }
  searchHistory({ limit = 300 } = {}) {
    const tasks = this.store.taskNames(); // 不读扫描清单（以前这里会让窗口黑屏）
    return this.store.db.prepare('SELECT * FROM search_history ORDER BY id DESC LIMIT ?').all(limit)
      .map((h) => {
        let ids = []; try { ids = JSON.parse(h.task_ids || '[]'); } catch { /* ignore */ }
        if (!ids.length && h.task_id) ids = [h.task_id];
        return { ...h, task_ids: ids, task_names: ids.map((id) => tasks.get(id) || `#${id}（已删除）`), task_name: ids.length === 1 ? tasks.get(ids[0]) || '（已删除的任务）' : null, hasResult: fs.existsSync(path.join(this.searchDir(), `${h.id}.json`)) };
      });
  }
  searchHistoryResult(id) {
    const h = this.store.db.prepare('SELECT * FROM search_history WHERE id = ?').get(id);
    if (!h) throw new Error('搜索记录不存在');
    try { const r = JSON.parse(fs.readFileSync(path.join(this.searchDir(), `${id}.json`), 'utf8')); r.historyId = id; r.historyAt = h.at; return r; } catch { throw new Error('该次搜索的结果已不存在，请重新搜索'); }
  }
  searchHistoryDelete(ids) {
    ids = (ids || []).map(Number).filter(Boolean);
    if (!ids.length) return true;
    const ph = ids.map(() => '?').join(',');
    const rows = this.store.db.prepare(`SELECT id, q AS query FROM search_history WHERE id IN (${ph})`).all(...ids);
    if (!rows.length) return true;
    this.trash.put({ kind: 'searchHistory', title: rows.length === 1 ? rows[0].query : `${rows.length} 条搜索历史`, detail: rows.slice(0, 20).map((r) => r.query).join('、'), rows: [this.trash.snap('search_history', `id IN (${ph})`, ids)], files: rows.map((r) => path.join(this.searchDir(), `${r.id}.json`)) });
    this.store.db.prepare(`DELETE FROM search_history WHERE id IN (${ph})`).run(...ids);
    return true;
  }
  searchHistoryClear() { return this.searchHistoryDelete(this.store.db.prepare('SELECT id FROM search_history').all().map((x) => x.id)); }

  async ragAnswer(q, ids) { const r = await this.search.answer(q, ids); if (r && r.text) this.last.save('answer', { q, ids }, r); return r; }

  /** sels: [{slideId}] → 导出 PPTX */
  async exportSlides(slideIds, outPath, opts = {}) {
    let slides = this.store.getSlides(slideIds);
    const sels = [];
    const isMd = /\.md$/i.test(outPath);
    const isDoc = (s) => ((this.store.getFile(s.file_id) || {}).kind || 'ppt') !== 'ppt';
    const wordCount = slides.filter(isDoc).length;
    if (!isMd && wordCount) {
      slides = slides.filter((s) => !isDoc(s));
      if (!slides.length) throw new Error('所选内容都是 Word / PDF 文档的页面，只能导出为 Markdown');
    }
    for (const s of slides) {
      const f = this.store.getFile(s.file_id);
      let src = f.path;
      if (f.meta && f.meta.legacy && f.meta.convertedFrom && fs.existsSync(f.meta.convertedFrom)) src = f.meta.convertedFrom;
      if (!fs.existsSync(src)) throw new Error(`源文件不存在（可能已移动或删除）：${f.path}`);
      sels.push({ path: src, idx: s.idx, ...(opts.sections && opts.sections[s.id] ? { section: opts.sections[s.id] } : {}) });
    }
    if (/\.md$/i.test(outPath)) {
      return exportMarkdown(slides.map((s) => ({ md: s.md, idx: s.idx, filePath: (this.store.getFile(s.file_id) || {}).path })), outPath, opts.title);
    }
    const r = await exportPptx(sels, outPath, { ...opts, log: logger.child('export') });
    return { ...r, skippedWord: wordCount };
  }

  // ===== 导出 Markdown（v3.26）=====
  /** 文件及其页面（轻量：只带序号 / 标题），重复文件取原件的页面 */
  mdExportFiles(fileIds = []) {
    const out = [];
    const q = this.store.db.prepare('SELECT id, idx, title, hidden, theme, (md_user IS NOT NULL OR notes_user IS NOT NULL) AS edited FROM slides WHERE file_id = ? ORDER BY idx');
    for (const id of [...new Set((fileIds || []).map(Number))].slice(0, 5000)) {
      const f = this.store.getFile(id);
      if (!f) continue;
      const t = f.status === 'duplicate' && f.dup_of ? this.store.getFile(f.dup_of) || f : f;
      out.push({ id: f.id, src: t.id, name: f.name, title: f.title || '', path: f.path, kind: f.kind || 'ppt', status: f.status,
        slides: q.all(t.id).map((r) => ({ id: r.id, idx: r.idx, title: r.title || '', hidden: !!r.hidden, theme: r.theme, edited: !!r.edited })) });
    }
    return out;
  }

  /** 页面 id → 按文件分组（保持首次出现的文件顺序） */
  mdExportResolve(slideIds = []) {
    const map = new Map();
    const ids = [...new Set((slideIds || []).map(Number))];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      for (const r of this.store.db.prepare(`SELECT id, file_id FROM slides WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk)) {
        if (!map.has(r.file_id)) map.set(r.file_id, []);
        map.get(r.file_id).push(r.id);
      }
    }
    return [...map].map(([fileId, ids2]) => ({ fileId, slideIds: ids2 }));
  }

  /** items: [{ fileId, slideIds | null（整份） }]，opts: { mode: one|file|page, out, notes, source, title } */
  mdExport(items = [], opts = {}) {
    const n = (items || []).length;
    return this.jobs.run('mdExport', { title: `${opts.title || '导出 Markdown'}（${n} 个文件）`, args: { items, opts }, note: (r) => (r ? `${r.pages} 页 → ${r.path}` : '') }, (h) => this.mdExportRun(items, opts, h))
      .then((r) => { if (r && r.path) this.last.save('mdexport', { ...opts, items }, r); return r; });
  }
  async mdExportRun(items, opts, h) {
    const log = logger.child('export');
    const t0 = Date.now();
    const groups = [];
    for (const it of items || []) {
      const f = this.store.getFile(Number(it.fileId));
      if (!f) continue;
      const t = f.status === 'duplicate' && f.dup_of ? this.store.getFile(f.dup_of) || f : f;
      let slides = Array.isArray(it.slideIds) ? this.store.getSlides(it.slideIds.map(Number)).filter((s) => s.file_id === t.id) : this.store.slidesOf(t.id);
      slides = slides.sort((a, b) => a.idx - b.idx).map((s) => ({ id: s.id, idx: s.idx, title: s.title, md: s.md }));
      if (slides.length) groups.push({ file: { id: f.id, name: f.name, title: f.title, path: f.path, kind: t.kind || f.kind || 'ppt' }, slides });
    }
    const { exportMd } = require('./deliver/mdexport');
    const r = await exportMd(groups, { ...opts, onProgress: (done, total) => { h.update(done, total); this.emit('mdExport', { done, total }); } });
    log.info(`导出 Markdown（${{ one: '合并为一份', file: '每个文件一份', page: '每页一份' }[r.mode]}）：${groups.length} 个文件 ${r.pages} 页 → ${r.path}，用时 ${Date.now() - t0}ms`);
    return { ...r, files: r.files.length, fileCount: groups.length };
  }

  /**
   * 黑白底互转：items = [{slideId, dir: 'auto'|'toLight'|'toDark'}]，导出合并后改写配色，并生成转换后预览
   */
  convertSlides(items, outPath) {
    return this.jobs.run('convert', { title: `${(items || []).length} 页 → ${path.basename(outPath || '')}`, args: { call: 'slides', a: [items, outPath] }, note: (r) => (r ? r.path : '') }, () => this.convertSlidesRun(items, outPath));
  }
  async convertSlidesRun(items, outPath) {
    const log = logger.child('convert');
    const t0 = Date.now();
    const sels = [], dirs = [], srcNames = [];
    for (const it of items) {
      const s = this.store.getSlide(it.slideId, false);
      if (!s) continue;
      const f = this.store.getFile(s.file_id);
      if (!f || (f.kind || 'ppt') !== 'ppt') continue;
      let src = f.path;
      if (f.meta && f.meta.legacy && f.meta.convertedFrom && fs.existsSync(f.meta.convertedFrom)) src = f.meta.convertedFrom;
      if (!fs.existsSync(src)) throw new Error(`源文件不存在：${f.path}`);
      const dir = it.dir === 'keep' ? null : it.dir === 'toLight' || it.dir === 'toDark' ? it.dir : (s.theme === 'dark' ? 'toLight' : 'toDark');
      sels.push({ path: src, idx: s.idx, ns: dir || 'keep' });
      dirs.push(dir);
      srcNames.push({ file: f.name, path: f.path, idx: s.idx, theme: s.theme, dir: dir || 'keep' });
    }
    if (!sels.length) throw new Error('转换队列中没有可转换的 PPT 页面');
    log.info(`开始黑白底互转：${sels.length} 页（黑→白 ${dirs.filter((d) => d === 'toLight').length}，白→黑 ${dirs.filter((d) => d === 'toDark').length}）`);
    const tmp = path.join(this.cacheDir, 'convert', `merge-${Date.now()}.pptx`);
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    await exportPptx(sels, tmp, { log });
    const r = await convertTheme(tmp, outPath, dirs, { log, rules: this.getConvertRules() });
    fs.rmSync(tmp, { force: true });
    // 转换后预览：解析输出文件；有 PowerPoint/LibreOffice 时生成真实截图
    const key = 'conv-' + crypto.createHash('sha1').update(outPath + Date.now()).digest('hex').slice(0, 10);
    if (!this.mediaSrc) this.mediaSrc = new Map();
    this.mediaSrc.set(key, outPath);
    const back = await parsePptx(outPath, { mediaDir: this.mediaDir, mediaKey: key, log });
    let thumbs = null;
    if (this.config.thumbnails !== 'off') {
      try { thumbs = await this.office.thumbnails(outPath, path.join(this.thumbDir, key), key, this.config.thumbnails, 960); } catch (e) { log.warn('转换结果截图失败', e); }
    }
    const preview = back.slides.map((s, i) => ({ id: `${key}-${i}`, idx: s.index, title: s.title, theme: s.theme, bg: s.bg, layout: s.layout, text: s.text, dir: dirs[i], thumb: thumbs && thumbs.images ? thumbs.images[i] : null }));
    // 转换结果加入资料库（“黑白底转换结果”任务），便于用逐页浏览窗口查看、检索与再次导出
    let imported = null;
    try { imported = await this.importOutput(outPath, '黑白底转换结果'); } catch (e) { log.warn('转换结果加入资料库失败', e); }
    // 转换校验：逐页检查转换后的底色是否为目标底色（有截图时按真实渲染判断）
    const got = imported ? this.store.getSlides(imported.slideIds) : [];
    const checks = dirs.map((d, i) => {
      const p = preview[i] || {};
      const theme = (got[i] && got[i].theme) || p.theme;
      const want = d === 'toLight' ? 'light' : d === 'toDark' ? 'dark' : null;
      return { idx: i + 1, want, theme, ok: !want || theme === want };
    });
    const verify = { total: checks.filter((c) => c.want).length, ok: checks.filter((c) => c.want && c.ok).length, failed: checks.filter((c) => !c.ok) };
    for (let i = 0; i < preview.length; i++) if (checks[i]) preview[i].check = checks[i];
    if (verify.failed.length) log.warn(`转换校验：${verify.failed.length} 页未达到目标底色（第 ${verify.failed.map((c) => c.idx).join('、')} 页），可能含整页图片、图表图片或文字在图片中`);
    else log.info(`转换校验：${verify.ok}/${verify.total} 页已转换为目标底色`);
    const result = { ...r, preview, verify, size: fs.statSync(outPath).size, fileId: imported && imported.fileId, slideIds: imported ? imported.slideIds : [], path: outPath, sources: srcNames };
    // 黑白底互转历史：每次转换记录一条（含完整结果，可在“转换历史”中重新查看）
    try {
      const info = this.store.db.prepare('INSERT INTO convert_history(at, ms, out_path, slides, to_light, to_dark, keep, sources, size, verify_ok, verify_total, file_id, result) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(Date.now(), Date.now() - t0, outPath, sels.length, dirs.filter((d) => d === 'toLight').length, dirs.filter((d) => d === 'toDark').length, dirs.filter((d) => !d).length, JSON.stringify(srcNames), result.size, verify.ok, verify.total, result.fileId || null, JSON.stringify(result));
      result.historyId = Number(info.lastInsertRowid);
    } catch (e) { log.warn('保存转换历史失败', e); }
    return result;
  }

  // ---------- AI 智能生成 PPT（v3.18，见 deckagent.js） ----------
  deckState() { return this.deck.state(); }
  /** 相同内容的上次结果 → { at, changed, data } | null（v3.39） */
  lastRun(kind, o) { return this.last.find(kind, o || {}); }
  async panoBuild(o = {}) { const p = await this.pano.build(o); if (p && o.mode !== 'arch') this.last.save('pano', { topic: p.topic }, p.id); return p; }
  deckPlan(desc, opts) { return this.deck.plan(desc, opts || {}); }
  deckCancel() { return this.deck.cancel(); }
  deckSkills() { return this.deck.skills(); }
  deckSkillTemplate() { return this.deck.template(); }
  deckSaveSkill(s) { return this.deck.saveSkill(s || {}); }
  deckCopySkill(id) { return this.deck.copySkill(id); }
  deckDeleteSkill(id) { return this.deck.deleteSkill(id); }
  deckRestoreSkill(id) { return this.deck.restoreSkill(id); }
  deckSetSkill(id) { return this.deck.setActive(id); }
  deckImportSkill(file) { return this.deck.importSkill(file); }
  deckReport(pptPath, info) { return this.deck.writeReport(pptPath, info || {}); }
  genHistorySave(h = {}) { const { last, ...x } = h || {}; const id = this.deck.historySave(x); if (last && id) this.last.save('deck', last, id); return id; }
  genHistory() { return this.deck.history(); }
  genHistoryGet(id) { return this.deck.historyGet(id); }
  genHistoryDelete(ids) { return this.deck.historyDelete(ids || []); }

  // ---------- 手动标签与标签管理（v3.14，见 usertags.js） ----------
  tagFiles(ids, change) { return this.utags.tagFiles(ids, change || {}); }
  tagCatalog() { return this.utags.catalog(); }
  tagColors() { return this.utags.colors(); }
  tagSaveDef(name, patch) { return this.utags.saveDef(name, patch || {}); }
  tagRename(from, to) { return this.utags.rename(from, to); }
  /** 编辑标签：改名（含合并到已有标签）+ 颜色 / 说明，一次操作 */
  async tagEdit(name, patch = {}) {
    const to = String(patch.name || name).trim();
    if (to && to !== name) return this.utags.rename(name, to, patch);
    this.utags.saveDef(name, patch, `修改标签 ${name}`);
    return { title: `修改标签 ${name}` };
  }
  async tagBlock(names) { const r = await this.utags.block(names); const list = [...new Set(names || [])]; if (list.length) this.trash.put({ kind: 'tags', title: list.length === 1 ? `标签「${list[0]}」` : `${list.length} 个标签`, detail: list.slice(0, 30).join('、'), data: { names: list } }); return r; }
  tagRestore(names) { return this.utags.restore(names); }
  tagOps() { return this.utags.ops(); }
  tagUndo(id) { return this.utags.undo(id); }
  tagFileRows(name) { const ids = this.utags.fileIdsOf(name); return ids.slice(0, 20000).map((id) => this.store.liteRow(this.store.q(`SELECT ${this.store.liteCols()} FROM files WHERE id = ?`).get(id))).filter(Boolean); }

  // ---------- LLMWiki 炼丹（v3.13）：资料库 → 持续维护的 Markdown 知识库（见 llmwiki.js） ----------
  wikiState() { return this.wiki.state(); }
  wikiSetConfig(patch) { return this.wiki.setConfig(patch || {}); }
  /** 炼丹与体检 / 修复会读写同一批页面：一个没做完时不能开始另一个（v3.39） */
  wikiFree() { if (this.wiki.job) throw new Error('炼丹正在进行中，完成后再继续'); if (this.wiki.fixing) throw new Error('正在修复 Wiki，完成后再继续'); if (this.wiki.linting) throw new Error('体检正在进行中，完成后再继续'); }
  /** 会重启程序的操作：有任务在进行时不能做（已暂停的可以，之后能继续） */
  assertIdle(what) {
    if (this.running) throw new Error(`有任务正在解析，请等待完成或取消后再${what}`);
    const j = this.jobs.liveRows().find((x) => ['running', 'pausing', 'stopping'].includes(x.status));
    if (j) throw new Error(`「${j.kindLabel}：${j.title}」还在进行，请等待完成或中止后再${what}`);
  }
  wikiIngest(opts = {}) {
    this.wikiFree();
    this.wiki.ingest(opts).then((r) => this.emit('notice', { kind: 'info', cat: 'LLMWiki', label: '查看 LLMWiki', msg: `${r.cancelled ? '炼丹已中止' : '炼丹完成'}：新增 / 更新 ${r.ok} 份资料${r.failed ? `，失败 ${r.failed} 份` : ''}${r.removed ? `，移除 ${r.removed} 份` : ''}`, link: { type: 'view', view: { type: 'llmwiki' } } }))
      .catch((e) => { this.log.warn('[LLMWiki] 炼丹失败', e); this.emit('notice', { kind: 'error', cat: 'LLMWiki', msg: `炼丹失败：${e.message}` }); });
    return this.wiki.state();
  }
  wikiCancel() { return this.wiki.cancel(); }
  wikiQueueAdd(items) { return this.wiki.queueAdd(items || []); }
  wikiQueue() { return this.wiki.queue(); }
  wikiQueueFiles(key) { const it = this.wiki.queueItems().find((x) => x.key === key); return (it ? it.ids : []).slice(0, 20000).map((id) => this.store.liteRow(this.store.q(`SELECT ${this.store.liteCols()} FROM files WHERE id = ?`).get(id))).filter(Boolean); }
  wikiQueueRemove(keys) { return this.wiki.queueRemove(keys || []); }
  wikiQueueClear() { return this.wiki.queueClear(); }
  wikiIngestQueue() {
    this.wikiFree();
    this.wiki.ingestQueue().then((r) => this.emit('notice', { kind: 'info', cat: 'LLMWiki', label: '查看 LLMWiki', msg: `${r.cancelled ? '炼丹已中止' : '队列炼化完成'}：新增 / 更新 ${r.ok} 份资料${r.failed ? `，失败 ${r.failed} 份` : ''}`, link: { type: 'view', view: { type: 'llmwiki' } } }))
      .catch((e) => this.emit('notice', { kind: 'error', cat: 'LLMWiki', msg: `炼丹失败：${e.message}` }));
    return this.wiki.state();
  }
  wikiFileBrief(id) { const f = this.store.getFile(Number(id)); return f ? { id: f.id, name: f.name, path: f.path, kind: f.kind, slide_count: f.slide_count, status: f.status, wiki: this.wiki.slugOf(f.id) } : null; }
  wikiPendingFiles() { return this.wiki.pendingIds().slice(0, 20000).map((id) => this.store.liteRow(this.store.q(`SELECT ${this.store.liteCols()} FROM files WHERE id = ?`).get(id))).filter(Boolean); }
  wikiPages() { return this.wiki.pages(); }
  wikiExplore() { return this.wiki.explore(); }
  wikiPage(slug) { return this.wiki.readPage(slug); }
  wikiQuery(q, opts) { return this.wiki.query(q, opts); }
  wikiAskState() { return this.wiki.askState(); }
  wikiAskAct(action) { return this.wiki.askAct(action); }
  wikiSaveQuery(id) { return this.wiki.saveQuery(id); }
  wikiQueries() { return this.wiki.queries(); }
  wikiThreads(opts) { return this.wiki.threads(opts || {}); }
  wikiThread(id) { return this.wiki.thread(id); }
  wikiArchive(id, on) { return this.wiki.archiveThread(id, on !== false); }
  wikiDeleteThreads(ids) { return this.wiki.deleteThreads(ids || []); }
  // v3.22 LLMWiki 问答与工作：项目与工作模式
  wikiProjects() { return this.wiki.projects(); }
  wikiProjectSave(p) { return this.wiki.projectSave(p || {}); }
  wikiProjectDelete(id) { return this.wiki.projectDelete(id); }
  wikiMoveToProject(o) { return this.wiki.moveToProject(o || {}); }
  workState() { return this.work.state(); }
  workStart(o) { return this.work.step('start', (o || {}).runId, o || {}); }
  workCancel() { return this.work.cancel(); }
  workPause() { return this.work.pause(); }
  workResume() { return this.work.resume(); }
  workRuns(o) { return this.work.runs(o || {}); }
  workRun(id) { return this.work.run(id); }
  workDeleteRuns(ids) { return this.work.deleteRuns(ids || []); }
  workSetConfig(p) { return this.work.setConfig(p || {}); }
  async workTemplateInfo(file) { const pb = require('./make/pptbuild'); return pb.analyzeTemplate(file, { maxSlides: 200 }); }
  async workOutline(file) { return require('./make/pptbuild').outline(file); }
  wikiFilterInfo() { return this.wiki.filterInfo(); }
  wikiDeleteQueries(ids) { return this.wiki.deleteQueries(ids || []); }
  craftOverview() { return this.craft.overview(); }
  craftPagesPage(arg = {}) { return this.pagedOut(arg, () => this.craft.list()); }
  craftDetail(id) { return this.craft.detail(id); }
  craftToggle(a) { return this.craft.toggle(a); }
  craftProbe(topic) { return this.craft.probe(topic); }
  craftBuild() { return this.craft.build(); }
  async wikiLint() { if (!this.wiki.linting) this.wikiFree(); return this.wiki.lint(); }
  wikiLastLint() { return this.wiki.lastLint(); }
  wikiSources() { return this.wiki.sourcesList(); }
  wikiSourceDetail(id) { return this.wiki.sourceDetail(id); }
  wikiRuns() { return this.wiki.runs(); }
  async wikiFix(kinds) { this.wikiFree(); this.wiki.fixing = true; try { return await this.wiki.fix(kinds || []); } finally { this.wiki.fixing = false; } }
  wikiLogs(opts) { return this.wiki.logs(opts || {}); }
  wikiSchema() { return this.wiki.schema(); }
  wikiSaveSchema(text) { return this.wiki.saveSchema(text); }

  // ---------- 字体统一（v3.13）：导入一个 PPT，统一标题 / 正文字体与字号，另存为 *_字体统一.pptx（原文件只读） ----------
  async fontAnalyze(src) {
    if (!fs.existsSync(src)) throw new Error('文件不存在');
    if (/\.ppt$/i.test(src)) throw new Error('旧版 .ppt 请先用 PowerPoint 另存为 .pptx');
    const r = await require('./deliver/fontunify').analyzeFonts(src);
    const st = fs.statSync(src);
    return { ...r, path: src, name: path.basename(src), size: st.size, mtime: Math.round(st.mtimeMs) };
  }
  fontUnify(src, opts = {}) {
    return this.jobs.run('fontUnify', { title: path.basename(String(src || '')), args: { src, opts }, note: (r) => (r ? r.path : '') }, () => this.fontUnifyRun(src, opts));
  }
  async fontUnifyRun(src, opts) {
    const log = logger.child('fontunify');
    if (!fs.existsSync(src)) throw new Error('文件不存在');
    if (/\.ppt$/i.test(src)) throw new Error('旧版 .ppt 请先用 PowerPoint 另存为 .pptx');
    const ext = path.extname(src), base = path.basename(src, ext);
    const dir = opts.outDir && fs.existsSync(opts.outDir) ? opts.outDir : path.dirname(src);
    let out = path.join(dir, `${base}_字体统一${ext}`);
    for (let k = 2; fs.existsSync(out) || out === src; k++) out = path.join(dir, `${base}_字体统一 (${k})${ext}`);
    const t0 = Date.now();
    const clean = (x = {}) => ({ latin: String(x.latin || '').trim(), ea: String(x.ea || '').trim(), size: Number(x.size) > 0 ? Math.min(400, Number(x.size)) : 0 });
    const r = await require('./deliver/fontunify').unifyFonts(src, out, { title: clean(opts.title), body: clean(opts.body), tables: opts.tables !== false, masters: opts.masters !== false });
    log.info(`字体统一 ${src} → ${out}（${r.stats.slides} 页，修改 ${r.stats.runs} 处，${Date.now() - t0}ms）`);
    return { ...r, ms: Date.now() - t0 };
  }

  // ---------- 按文件 / 文件夹批量转换（整份 PPT）：原文件只读，结果另存 ----------
  /** 列出若干文件 / 文件夹中的 PPT（递归，跳过 Office 临时文件与本工具数据目录） */
  listPptx(paths) {
    const exts = /\.(pptx|pptm|ppsx|potx|ppt)$/i;
    const self = path.resolve(this.dataDir).toLowerCase();
    const out = new Map();
    const walk = (p, depth = 0) => {
      let st; try { st = fs.statSync(p); } catch { return; }
      if (st.isDirectory()) {
        if (depth > 30 || path.resolve(p).toLowerCase().startsWith(self)) return;
        let list = []; try { list = fs.readdirSync(p); } catch { return; }
        for (const n of list.sort((a, b) => a.localeCompare(b, 'zh'))) if (!n.startsWith('.') && !n.startsWith('~$')) walk(path.join(p, n), depth + 1);
      } else if (exts.test(p) && !path.basename(p).startsWith('~$')) {
        out.set(path.resolve(p), { path: path.resolve(p), name: path.basename(p), dir: path.dirname(p), size: st.size, mtime: Math.round(st.mtimeMs), legacy: /\.ppt$/i.test(p) });
      }
    };
    for (const p of paths || []) walk(p);
    return [...out.values()];
  }
  /**
   * 转换一份 PPT 的全部页面。direction：toLight（黑底页转白底）| toDark（白底页转黑底）| auto（每页黑白互换）
   * outMode：suffix（原目录下，文件名加 _白底 / _黑底 / _黑白互转）| dir（统一输出到 outDir）；同名文件已存在时自动加序号，绝不覆盖原文件
   */
  convertFile(src, opts = {}) {
    return this.jobs.run('convert', { title: path.basename(String(src || '')), args: { call: 'file', a: [src, opts] }, note: (r) => (r ? r.path : '') }, () => this.convertFileRun(src, opts));
  }
  async convertFileRun(src, { direction = 'auto', outMode = 'suffix', outDir = '', themes: knownThemes = null } = {}) {
    const log = logger.child('convert');
    const t0 = Date.now();
    src = path.resolve(src);
    if (!fs.existsSync(src)) throw new Error('文件不存在');
    if (/\.ppt$/i.test(src)) throw new Error('旧版 .ppt 请先用 PowerPoint 另存为 .pptx 后再转换');
    if (outMode === 'dir' && !outDir) throw new Error('请先选择输出目录');
    // 每页的底色：资料库中已解析且未修改的直接使用，否则临时解析一次
    let themes = Array.isArray(knownThemes) && knownThemes.length ? knownThemes : null;
    const f = this.store.fileByPath(src);
    const st = fs.statSync(src);
    if (themes) { /* 调用方已知每页底色（如智能生成：沿用资料库中源页面的底色） */ } else if (f && f.status === 'parsed' && Math.abs((f.mtime || 0) - st.mtimeMs) < 2000) themes = this.store.slidesOf(f.id).map((s) => s.theme);
    else {
      const tmpMedia = path.join(this.cacheDir, 'convert', `probe-${Date.now()}`);
      try { themes = (await parsePptx(src, { mediaDir: tmpMedia, mediaKey: 'probe', log })).slides.map((s) => s.theme); } finally { fs.rmSync(tmpMedia, { recursive: true, force: true }); }
    }
    const dirs = themes.map((t) => (direction === 'toLight' ? (t === 'dark' ? 'toLight' : null) : direction === 'toDark' ? (t === 'dark' ? null : 'toDark') : (t === 'dark' ? 'toLight' : 'toDark')));
    const suffix = direction === 'toLight' ? '_白底' : direction === 'toDark' ? '_黑底' : '_黑白互转';
    const base = path.basename(src).replace(/\.[^.]+$/, '');
    const ext = path.extname(src).toLowerCase() === '.pptm' ? '.pptx' : path.extname(src);
    const dir = outMode === 'dir' ? path.resolve(outDir) : path.dirname(src);
    fs.mkdirSync(dir, { recursive: true });
    let out = path.join(dir, `${base}${suffix}${ext}`);
    for (let k = 2; fs.existsSync(out) || out === src; k++) out = path.join(dir, `${base}${suffix} (${k})${ext}`);
    log.info(`批量转换：${src} → ${out}（${direction === 'toLight' ? '黑底转白底' : direction === 'toDark' ? '白底转黑底' : '黑白互换'}，${dirs.filter(Boolean).length}/${dirs.length} 页需要转换）`);
    const r = await convertTheme(src, out, dirs, { log, rules: this.getConvertRules() });
    const size = fs.statSync(out).size;
    const srcNames = themes.map((t, i) => ({ file: path.basename(src), path: src, idx: i + 1, theme: t, dir: dirs[i] || 'keep' }));
    const result = { ...r, path: out, src, size, slides: dirs.length, converted: dirs.filter(Boolean).length, toLight: dirs.filter((d) => d === 'toLight').length, toDark: dirs.filter((d) => d === 'toDark').length, sources: srcNames, preview: [], verify: { total: 0, ok: 0, failed: [] }, mode: 'file' };
    try {
      const info = this.store.db.prepare('INSERT INTO convert_history(at, ms, out_path, slides, to_light, to_dark, keep, sources, size, verify_ok, verify_total, file_id, result) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(Date.now(), Date.now() - t0, out, dirs.length, result.toLight, result.toDark, dirs.filter((d) => !d).length, JSON.stringify(srcNames), size, 0, 0, null, JSON.stringify(result));
      result.historyId = Number(info.lastInsertRowid);
    } catch (e) { log.warn('保存转换历史失败', e); }
    return result;
  }

  convertHistory() {
    return this.store.db.prepare(`SELECT id, at, ms, out_path, slides, to_light, to_dark, keep, sources, size, verify_ok, verify_total, file_id, json_extract(result, '$.ops') AS ops, json_extract(result, '$.runs') AS runs, json_extract(result, '$.processed') AS processed, json_extract(result, '$.translate.name') AS lang, json_extract(result, '$.layout.fixed') AS fixed, json_extract(result, '$.layout.left') AS overflow FROM convert_history ORDER BY id DESC LIMIT 500`).all()
      .map((h) => { const src = (() => { try { return JSON.parse(h.sources || '[]'); } catch { return []; } })(); return { ...h, ops: h.ops ? JSON.parse(h.ops) : ['convert'], sources: undefined, srcFiles: [...new Set(src.map((x) => x.file))], exists: fs.existsSync(h.out_path), inLibrary: !!(h.file_id && this.store.getFile(h.file_id)) }; });
  }
  convertHistoryResult(id) {
    const h = this.store.db.prepare('SELECT result, at FROM convert_history WHERE id = ?').get(id);
    if (!h) throw new Error('转换记录不存在');
    const r = JSON.parse(h.result || '{}'); r.historyId = id; r.historyAt = h.at; return r;
  }
  convertHistoryDelete(ids) {
    ids = (ids || []).map(Number).filter(Boolean);
    if (!ids.length) return true;
    const ph = ids.map(() => '?').join(',');
    const snap = this.trash.snap('convert_history', `id IN (${ph})`, ids);
    if (!snap.rows.length) return true;
    this.trash.put({ kind: 'convertHistory', title: `${snap.rows.length} 条 PPT 处理记录`, rows: [snap, this.trash.snap('convert_pairs', `id IN (${ph})`, ids)] });
    this.store.db.prepare(`DELETE FROM convert_pairs WHERE id IN (${ph})`).run(...ids);
    this.store.db.prepare(`DELETE FROM convert_history WHERE id IN (${ph})`).run(...ids);
    return true;
  }

  /** 把本工具生成的文件（转换结果等）解析进资料库，归入同名的固定任务 */
  async importOutput(file, taskName) {
    let task = this.store.listTasksLite().find((t) => t.name === taskName && t.dir === '（本工具生成）');
    const id = task ? task.id : this.store.createTask('（本工具生成）', taskName);
    const log = logger.child('task');
    const engines = await this.office.detect();
    const r = await this.processFile(id, file, engines, log, `[任务#${id}]`, { force: true });
    const counts = this.store.db.prepare("SELECT SUM(action = 'parsed') p, SUM(action = 'failed') f FROM task_files WHERE task_id = ?").get(id);
    this.store.updateTask(id, { status: 'done', total: (counts.p || 0) + (counts.f || 0), parsed: counts.p || 0, failed: counts.f || 0, finished_at: Date.now(), message: `本工具生成的文件，共 ${counts.p || 0} 个` });
    await this.afterLibraryChange(log, '', id);
    this.emitTask(id);
    const f = this.store.fileByPath(file);
    return r === 'parsed' && f ? { fileId: f.id, slideIds: this.store.slidesOf(f.id).map((x) => x.id) } : null;
  }

  /**
   * 智能生成：按描述匹配候选页面并聚类。返回 rows：每行一种不同内容，items[0] 为代表页，其余为相似页。
   * opts: { threshold = 0.75, theme = 'any' | 'light' | 'dark', maxRows = 30, maxPerRow = 12 }
   */
  async smartCandidates(desc, opts = {}) {
    const t0 = Date.now();
    const threshold = Number(opts.threshold) || 0.75;
    const intent = gen.parseIntent(desc);
    const fileMap = new Map(this.store.listFiles({ status: 'parsed' }).map((f) => [f.id, f]));
    const vecs = new Map(this.store.slideVectors().filter((v) => v.kind === 'ppt').map((v) => [v.id, v]));
    const pool = new Map();
    let analysis = null;
    // AI 理解需求（AI 脚本勾选“用于智能生成”时）：把描述整理为检索关键词，再按关键词找页面
    const aiKw = await this.ai.generateKeywords(desc).catch(() => null);
    if (intent.topic || !intent.formats.length || aiKw) {
      const query = aiKw ? [intent.topic || '', ...aiKw.keywords].filter(Boolean).join(' ') : intent.topic || desc;
      const r = await this.searchQuery(query, { useLlm: opts.useLlm, slideLimit: 300, record: false });
      analysis = r.analysis;
      if (aiKw) analysis.aiKeywords = aiKw.keywords;
      for (const x of [...r.slides.light, ...r.slides.dark]) pool.set(x.id, x.score);
    }
    let all = null;
    const feats = new Map();
    const featOf = (s) => { if (!feats.has(s.id)) feats.set(s.id, gen.slideFeatures(s)); return feats.get(s.id); };
    if (intent.formats.length) {
      // 版式要求：在全库中查找满足版式的页面（有主题时只作为加权）
      all = this.store.getSlides([...vecs.keys()], true);
      for (const s of all) {
        const ok = intent.formats.some((fm) => fm.test(featOf(s)));
        const base = pool.get(s.id);
        if (base !== undefined) pool.set(s.id, ok ? base + 0.4 : base * 0.6);
        else if (ok && !intent.topic) pool.set(s.id, 0.5 + (s.notes ? 0.05 : 0));
      }
    }
    const top = Math.max(0, ...pool.values());
    const minScore = intent.topic ? top * (Number(opts.minRelevance) || 0.45) : 0;
    const ids = [...pool.keys()].filter((id) => vecs.has(id) && pool.get(id) >= minScore).sort((a, b) => pool.get(b) - pool.get(a)).slice(0, 400);
    const slides = all ? ids.map((id) => all.find((s) => s.id === id)).filter(Boolean) : this.store.getSlides(ids, true);
    const cands = slides.map((s) => ({ s, score: pool.get(s.id), vec: vecs.get(s.id).vec }));
    let rows = gen.cluster(cands, threshold);
    for (const r of rows) r.feat = featOf(r.rep.s);
    rows = gen.orderRows(rows).slice(0, opts.maxRows || 30);
    const view = (c) => {
      const f = fileMap.get(c.s.file_id) || {};
      return { id: c.s.id, file_id: c.s.file_id, fileName: f.name, filePath: f.path, idx: c.s.idx, title: c.s.title, theme: c.s.theme, thumb: c.s.thumb, bg: c.s.bg, text: String(c.s.text || '').slice(0, 300), notes: c.s.notes ? String(c.s.notes).slice(0, 200) : '', has_video: c.s.has_video, score: Math.round(c.score * 1000) / 1000, sim: Math.round((c.sim || 1) * 1000) / 1000 };
    };
    const out = rows.map((r, i) => {
      const items = [r.rep, ...r.variants.sort((a, b) => b.sim - a.sim)].slice(0, opts.maxPerRow || 12).map(view);
      const pick = (opts.theme === 'light' || opts.theme === 'dark') ? (items.find((x) => x.theme === opts.theme) || items[0]) : items[0];
      return { row: i + 1, title: r.rep.s.title || `第 ${r.rep.s.idx} 页`, formats: gen.FORMATS.filter((fm) => fm.test(r.feat)).map((fm) => fm.label), items, pick: pick.id, total: r.variants.length + 1 };
    });
    logger.child('generate').info(`智能生成「${desc}」：主题「${intent.topic || '-'}」，版式 ${intent.formats.map((f) => f.label).join('/') || '-'}，候选 ${cands.length} 页，阈值 ${threshold} → ${out.length} 组，${Date.now() - t0}ms`);
    return { rows: out, intent: { topic: intent.topic, formats: intent.formats.map((f) => f.label) }, analysis, candidates: cands.length, threshold };
  }

  /** 生成 PPT：可选统一底色（不一致的页按黑白底互转规则转换） */
  /** 智能生成第二步：把生成的新 PPT 统一为白底 / 黑底，另存为 *_白底 / *_黑底（生成的 PPT 与原 PPT 都不改） */
  async unifyDeck(pptPath, slideIds, theme) {
    if (theme !== 'light' && theme !== 'dark') throw new Error('请选择统一为白底或黑底');
    const byId = new Map(this.store.getSlides(slideIds || []).map((s) => [s.id, s]));
    // 生成时 Word / PDF 页面会被跳过：只按 PPT 页面的顺序对应新 PPT 的每一页
    const pages = (slideIds || []).map((id) => byId.get(id)).filter((x) => x && ((this.store.getFile(x.file_id) || {}).kind || 'ppt') === 'ppt');
    const themes = pages.map((x) => x.theme);
    return this.convertFile(pptPath, { direction: theme === 'light' ? 'toLight' : 'toDark', outMode: 'suffix', themes: themes.length ? themes : null });
  }
  async generateDeck(slideIds, outPath, { unifyTheme = 'none', sections = null } = {}) {
    // 第一步：把选择的页面生成新 PPT（保持原样）；sections = { 页面 id: 节名 }（v3.19：同一组的页面放在同一节）
    const base = await this.exportSlides(slideIds, outPath, { includeNotes: true, sections });
    if (unifyTheme !== 'light' && unifyTheme !== 'dark') return base;
    // 第二步：调用黑白底互转，再生成统一为白底 / 黑底的 PPT 文件（另存为 *_白底 / *_黑底，原 PPT 与第一步的文件都不改动）
    const byId = new Map(this.store.getSlides(slideIds).map((s) => [s.id, s]));
    const items = slideIds.map((id) => byId.get(id)).filter(Boolean).map((s) => ({ slideId: s.id, dir: unifyTheme === 'light' ? (s.theme === 'dark' ? 'toLight' : 'keep') : (s.theme === 'dark' ? 'keep' : 'toDark') }));
    const convPath = outPath.replace(/(\.pptx)?$/i, unifyTheme === 'light' ? '_白底.pptx' : '_黑底.pptx');
    const conv = await this.convertSlides(items, convPath);
    return { ...base, converted: { path: convPath, slides: conv.slides, size: conv.size, verify: conv.verify, fileId: conv.fileId, historyId: conv.historyId } };
  }

  // ================= 回收站 =================
  recycleDir() { return path.join(this.dataDir, 'recycle'); }

  /**
   * 把文档移到回收站。moveFile = true：原文件移动到回收站目录；false：只从资料库移除，原文件不动。
   * 被回收的若是“主文件”，其重复副本会自动提升为主文件（解析结果保留）。
   */
  async recycleFiles(fileIds, { moveFile = true, reason = '', refresh = true } = {}) {
    const log = logger.child('recycle');
    let ok = 0; const errors = [];
    for (const id of [...new Set(fileIds)]) {
      const f = this.store.getFile(id);
      if (!f || f.status === 'recycled') continue;
      try {
        let binPath = null, moved = false;
        if (moveFile && fs.existsSync(f.path)) {
          const dir = path.join(this.recycleDir(), `${Date.now()}-${id}`);
          fs.mkdirSync(dir, { recursive: true });
          binPath = path.join(dir, f.name);
          moveFileSafe(f.path, binPath);
          moved = true;
        }
        if (f.status === 'parsed') {
          const dups = this.store.duplicatesOf(id).filter((d) => fs.existsSync(d.path));
          if (dups.length) {
            const heir = dups[0];
            this.store.moveSlides(id, heir.id);
            const keep = this.store.db.prepare('SELECT * FROM files WHERE id = ?').get(id);
            this.store.updateFile(heir.id, { status: 'parsed', dup_of: null, theme: keep.theme, slide_count: keep.slide_count, dark_slides: keep.dark_slides, light_slides: keep.light_slides, video_count: keep.video_count, notes_count: keep.notes_count, lang: keep.lang, tags: keep.tags, auto_tags: keep.auto_tags || keep.tags, manual_tags: keep.manual_tags || [], category: keep.category, terms: keep.terms, md_path: keep.md_path, meta: keep.meta, vec: keep.vec, preview: keep.preview, kind: keep.kind });
            for (const d of dups.slice(1)) this.store.updateFile(d.id, { dup_of: heir.id });
            log.info(`回收主文件，其重复副本提升为主文件：${heir.path}`);
          }
        }
        this.store.addRecycle({ file_id: id, name: f.name, orig_path: f.path, bin_path: binPath, moved, prev_status: f.status, size: f.size, kind: f.kind, slide_count: f.slide_count, reason });
        this.store.updateFile(id, { status: 'recycled' });
        ok++;
        log.info(`移到回收站：${f.path}${moved ? ` → ${binPath}` : '（仅从资料库移除，原文件保留）'}`);
      } catch (e) { errors.push(`${f.name}：${e.message}`); log.error(`移到回收站失败 ${f.path}`, e); }
    }
    if (ok && refresh) await this.afterLibraryChange(log);
    return { ok, errors };
  }

  recycleList() {
    return this.store.listRecycle().map((r) => ({ ...r, exists: r.moved ? fs.existsSync(r.bin_path) : fs.existsSync(r.orig_path) }));
  }

  /** 还原：原文件移回原位置（原位置已有同名文件时还原为“名称(还原)”），恢复解析结果 */
  async restoreRecycled(ids) {
    const log = logger.child('recycle');
    let ok = 0; const errors = [];
    for (const rid of ids) {
      const r = this.store.getRecycle(rid);
      if (!r) continue;
      try {
        let target = r.orig_path;
        if (r.moved) {
          if (!fs.existsSync(r.bin_path)) throw new Error('回收站中的文件已不存在');
          if (fs.existsSync(target)) target = target.replace(/(\.[^.\\/]+)$/, '(还原)$1');
          fs.mkdirSync(path.dirname(target), { recursive: true });
          moveFileSafe(r.bin_path, target);
          fs.rmSync(path.dirname(r.bin_path), { recursive: true, force: true });
        }
        const f = this.store.getFile(r.file_id);
        if (f) {
          const hasSlides = this.store.db.prepare('SELECT COUNT(*) n FROM slides WHERE file_id = ?').get(f.id).n;
          const heir = !hasSlides && f.fingerprint ? this.store.fileByFingerprint(f.fingerprint) : null;
          if (r.prev_status === 'parsed' && !hasSlides && heir) this.store.updateFile(f.id, { status: 'duplicate', dup_of: heir.id, path: target });
          else this.store.updateFile(f.id, { status: r.prev_status === 'parsed' && !hasSlides ? 'failed' : r.prev_status, path: target, error: r.prev_status === 'parsed' && !hasSlides ? '解析结果已丢失，请重新解析' : f.error });
        }
        this.store.removeRecycle(rid);
        ok++;
        log.info(`从回收站还原：${target}`);
      } catch (e) { errors.push(`${r.name}：${e.message}`); log.error(`还原失败 ${r.name}`, e); }
    }
    if (ok) await this.afterLibraryChange(log);
    return { ok, errors };
  }

  /** 彻底删除：删除回收站中的文件（仅限移入回收站的那份）及其解析数据 */
  purgeRecycled(ids) {
    const log = logger.child('recycle');
    let ok = 0; const errors = [];
    for (const rid of ids) {
      const r = this.store.getRecycle(rid);
      if (!r) continue;
      try {
        if (r.moved && r.bin_path) fs.rmSync(path.dirname(r.bin_path), { recursive: true, force: true });
        const f = this.store.getFile(r.file_id);
        if (f && f.status === 'recycled') {
          const mk = crypto.createHash('sha1').update(r.orig_path).digest('hex').slice(0, 16);
          this.store.deleteFile(f.id);
          for (const d of [path.join(this.thumbDir, mk), path.join(this.mediaDir, mk)]) fs.rmSync(d, { recursive: true, force: true });
          if (f.md_path && !this.store.db.prepare('SELECT 1 FROM files WHERE md_path = ?').get(f.md_path)) fs.rmSync(f.md_path, { force: true });
        }
        this.store.removeRecycle(rid);
        ok++;
        log.info(`彻底删除：${r.orig_path}${r.moved ? '（已删除回收站中的文件）' : '（仅删除解析数据，原文件未动）'}`);
      } catch (e) { errors.push(`${r.name}：${e.message}`); log.error(`彻底删除失败 ${r.name}`, e); }
    }
    this.search.invalidate();
    return { ok, errors };
  }

  // ================= 讲解词 / Markdown 编辑与 Agent 生成 =================
  /** 保存用户编辑：f = { notes?, md? }；传 null 表示恢复原文。同步更新全文索引与 Markdown 文件 */
  updateSlideText(id, f) {
    const s = this.store.getSlide(id, false);
    if (!s) throw new Error('页面不存在');
    const patch = {};
    if ('notes' in f) patch.notes_user = f.notes === null || f.notes === s.notes_orig ? null : String(f.notes);
    if ('md' in f) patch.md_user = f.md === null || f.md === s.md_orig ? null : String(f.md);
    this.store.setSlideUser(id, patch);
    const now = this.store.getSlide(id, false);
    const file = this.store.getFile(now.file_id);
    this.store.updateFts(id, { title: tokenize(now.title).join(' '), body: tokenize(now.text).join(' '), notes: tokenize(now.notes).join(' '), meta: tokenize(`${file.name} ${path.basename(file.dir || '')}`).join(' ') });
    this.rewriteMarkdownFile(file);
    this.search.invalidate();
    logger.child('edit').info(`编辑保存：${file.name} 第 ${now.idx} ${file.kind === 'word' ? '节' : '页'}（${Object.keys(f).map((k) => (k === 'notes' ? '讲解词' : 'Markdown')).join('、')}${Object.values(f).some((v) => v === null) ? '，恢复原文' : ''}）`);
    return this.slideDetail(id);
  }

  rewriteMarkdownFile(file) {
    if (!file || !file.md_path) return;
    try {
      const slides = this.store.slidesOf(file.id).map((x) => ({ ...x, index: x.idx }));
      fs.writeFileSync(file.md_path, docToMd({ ...file }, slides));
    } catch (e) { this.log.warn('更新 Markdown 文件失败', e); }
  }

  /** 生成讲解词（v3.24）：页面 Markdown → 初稿与关键词 → 检索 LLMWiki → 按讲解技能整合，结果写入“生成讲解词”（notes_ai），不改原 PPT */
  async generateNotes(id, opts = {}) {
    const e = this.ai.engine();
    if (!e.ok) throw new Error(`生成讲解词需要大模型：${e.reason}`);
    const progressId = opts.progressId;
    const r = await this.notesGen.generate(id, { ...opts, onStep: progressId ? (x) => this.emit('notesGen', { progressId, slideId: id, step: x }) : null });
    return { text: r.text, source: r.model, record: r };
  }
  notesGenState() { return this.notesGen.state(); }
  notesGenSetConfig(p) { return this.notesGen.setConfig(p || {}); }
  notesSkillGet(name) { return this.notesGen.skillGet(name); }
  notesSkillTemplate(cat) { return this.notesGen.skillTemplate(cat); }
  notesSkillSave(a) { return this.notesGen.skillSave(a || {}); }
  notesSkillCopy(name, cat) { return this.notesGen.skillCopy(name, cat); }
  notesSkillDelete(name) { return this.notesGen.skillDelete(name); }
  notesSkillRestore(name) { return this.notesGen.skillRestore(name); }
  notesSkillImport(file, cat) { return this.notesGen.skillImport(file, cat); }
  notesSkillDir() { fs.mkdirSync(this.notesGen.skills.root, { recursive: true }); return this.notesGen.skills.root; }
  notesGenHistory(slideId) { return this.notesGen.history(slideId); }
  notesGenFile(fileId, opts) {
    const e = this.ai.engine();
    if (!e.ok) throw new Error(`生成讲解词需要大模型：${e.reason}`);
    const p = this.notesGen.generateFile(fileId, opts || {}); // 重复启动 / 没有页面等在这里同步抛出
    if (p.reused) return p; // 内容都没变：沿用上次的结果
    p.catch((err) => this.log.warn(`[讲解词] 整份生成出错：${err.message}`)); // 进度与结果经 notesGen 事件推送
    return this.notesGen.jobState();
  }
  notesGenCancel() { return this.notesGen.cancel(); }

  // ================= 讲解词多语言（翻译 + 写回 PPT 备注 / 应用知识库） =================
  /** 讲解词的三个版本：orig 原讲解词、ai 生成讲解词、final 修正讲解词（当前采用的版本） */
  notesVariant(s, variant) { return variant === 'orig' ? s.notes_orig || '' : variant === 'ai' ? s.notes_ai || '' : s.notes || ''; }
  /** 某页已有的译文（来自知识库，重新解析后仍保留） */
  notesI18n(slideId) {
    const s = this.store.getSlide(slideId, false);
    if (!s) return [];
    const f = this.store.getFile(s.file_id);
    return this.store.kbList(f.path, s.idx).map((r) => ({ variant: r.variant, lang: r.lang, text: r.text, source: r.source, writtenBack: !!r.written_back, at: r.at }));
  }
  /** 翻译讲解词：已有译文直接返回；否则调用设置中的 Agent 接口翻译，保存到知识库，并按设置写回 PPT 备注 */
  async translateNotes(slideId, { variant = 'final', lang = 'en', force = false, writeBack } = {}) {
    const s = this.store.getSlide(slideId, false);
    if (!s) throw new Error('页面不存在');
    const f = this.store.getFile(s.file_id);
    const src = this.notesVariant(s, variant);
    if (!src.trim()) throw new Error('该版本的讲解词为空，无法翻译');
    const zh = (src.match(/[\u4e00-\u9fff]/g) || []).length, en = (src.match(/[A-Za-z]+/g) || []).join('').length;
    const srcLang = zh * 3 >= en ? 'zh' : 'en';
    if (lang === srcLang) return { text: src, same: true, lang, variant };
    const hit = !force && this.store.kbGet(f.path, s.idx, variant, lang);
    if (hit) return { text: hit.text, source: hit.source, writtenBack: !!hit.written_back, cached: true, lang, variant };
    const name = LANG_NAMES[lang] || lang;
    const r = await this.ai.require('translate', { text: src, langName: name }); // v3.16：复用 PPT_Agent 的大模型
    const text = r.text;
    const source = r.model;
    this.store.kbPut({ path: f.path, idx: s.idx, variant, lang, text, source, written_back: 0 });
    logger.child('agent').info(`翻译讲解词：${f.name} 第 ${s.idx} ${f.kind === 'word' ? '节' : '页'} → ${name}（${source}，${text.length} 字）`);
    // 解析与翻译都不改动原文件：译文只保存在应用知识库，用户手动点击“写入 PPT 备注”时才写回
    let wb = { writtenBack: false };
    if (writeBack === true) wb = await this.writeBackNotes(slideId, { variant, lang }).catch((e) => ({ writtenBack: false, error: e.message }));
    return { text, source, lang, variant, ...wb };
  }
  /** 把知识库中的译文写回 PPT 备注（Word 文档不支持写回，只保存在知识库） */
  async writeBackNotes(slideId, { variant = 'final', lang = 'en' } = {}) {
    const s = this.store.getSlide(slideId, false);
    const f = s && this.store.getFile(s.file_id);
    if (!f) throw new Error('页面不存在');
    const hit = this.store.kbGet(f.path, s.idx, variant, lang);
    if (!hit) throw new Error('还没有该语言的译文');
    if ((f.kind || 'ppt') !== 'ppt') return { writtenBack: false, error: `${f.kind === 'pdf' ? 'PDF' : 'Word'} 文档不支持写回，译文已保存在应用知识库中` };
    if (!/\.(pptx|pptm|potx|ppsx)$/i.test(f.path)) return { writtenBack: false, error: '旧版 .ppt 不支持写回，译文已保存在应用知识库中' };
    const name = LANG_NAMES[lang] || lang;
    const r = await writeNotes(f.path, s.idx, name, hit.text, { backupDir: path.join(this.dataDir, 'backup'), lang: LANG_TAGS[lang] || lang });
    this.store.kbMarkWritten(f.path, s.idx, variant, lang);
    // 同步文件记录的大小与修改时间，避免下次扫描把自己写入的改动当作“文件已修改”而重新解析
    const st = fs.statSync(f.path);
    this.store.updateFile(f.id, { size: st.size, mtime: Math.round(st.mtimeMs), fingerprint: this.fingerprint(f.name, st.size, st.mtimeMs, f.author) });
    logger.child('agent').info(`译文已写回 PPT 备注：${f.path} 第 ${s.idx} 页【${name}】（原文件已备份到 ${r.backup}）`);
    return { writtenBack: true, backup: r.backup };
  }
  // ================= 完善讲解词：应用内修改过的讲解词（默认不改原 PPT），确认后批量写回 PPT 备注 =================
  /** 待写回的讲解词：修正讲解词（与 PPT 中的原备注不同）+ 尚未写回的译文 */
  notesChanges() {
    const writable = (f) => (f.kind || 'ppt') === 'ppt' && /\.(pptx|pptm|potx|ppsx)$/i.test(f.path) && fs.existsSync(f.path);
    const out = [];
    const rows = this.store.db.prepare(`SELECT s.id, s.file_id, s.idx, s.title, s.notes, s.notes_user, s.notes_user_at, f.name, f.path, f.kind, f.status FROM slides s JOIN files f ON f.id = s.file_id
      WHERE s.notes_user IS NOT NULL AND s.notes_user != COALESCE(s.notes, '') AND f.status IN ('parsed', 'duplicate')`).all();
    for (const r of rows) out.push({ key: `final:${r.id}`, type: 'final', slideId: r.id, fileId: r.file_id, fileName: r.name, path: r.path, idx: r.idx, title: r.title, before: r.notes || '', after: r.notes_user, at: r.notes_user_at || null, writable: writable(r) });
    const kb = this.store.db.prepare(`SELECT k.*, s.id AS sid, s.title, s.notes, s.notes_user, f.id AS fid, f.name, f.kind FROM notes_kb k JOIN files f ON f.path = k.path JOIN slides s ON s.file_id = f.id AND s.idx = k.idx
      WHERE COALESCE(k.written_back, 0) = 0 AND f.status IN ('parsed', 'duplicate')`).all();
    for (const k of kb) out.push({ key: `tr:${k.sid}:${k.variant}:${k.lang}`, type: 'translation', slideId: k.sid, fileId: k.fid, fileName: k.name, path: k.path, idx: k.idx, title: k.title, lang: k.lang, langName: LANG_NAMES[k.lang] || k.lang, variant: k.variant, before: (k.notes_user != null ? k.notes_user : k.notes) || '', after: k.text, at: k.at || null, writable: writable({ kind: k.kind, path: k.path }) });
    return out.sort((a, b) => (b.at || 0) - (a.at || 0));
  }
  notesWritebackHistory() { return this.store.db.prepare('SELECT * FROM notes_writeback ORDER BY id DESC LIMIT 1000').all(); }
  /** 批量写回：按文件分组，每个文件只备份一次、只重写一次；某个文件失败不影响其他文件 */
  async writeBackNotesBatch(keys) {
    const log = logger.child('agent');
    const want = new Set(keys || []);
    const items = this.notesChanges().filter((c) => want.has(c.key));
    const byFile = new Map();
    for (const c of items) { if (!byFile.has(c.path)) byFile.set(c.path, []); byFile.get(c.path).push(c); }
    const done = [], errors = [];
    for (const [file, list] of byFile) {
      if (!list[0].writable) { errors.push({ path: file, error: (list[0].path || '').match(/\.ppt$/i) ? '旧版 .ppt 不支持写回' : /\.docx?$/i.test(file) ? 'Word 文档不支持写回' : '原文件不存在或不可写' }); continue; }
      // 同一页同时有修正讲解词与译文时，先替换正文再追加译文段落
      const entries = list.slice().sort((a, b) => a.idx - b.idx || (a.type === 'final' ? -1 : 1)).map((c) => (c.type === 'final'
        ? { idx: c.idx, text: c.after, replace: true, lang: 'zh-CN' }
        : { idx: c.idx, heading: LANG_NAMES[c.lang] || c.lang, text: c.after, lang: LANG_TAGS[c.lang] || c.lang }));
      try {
        const r = await writeNotesBatch(file, entries, { backupDir: path.join(this.dataDir, 'backup') });
        const f = this.store.getFile(list[0].fileId);
        const st = fs.statSync(file);
        if (f) this.store.updateFile(f.id, { size: st.size, mtime: Math.round(st.mtimeMs), fingerprint: this.fingerprint(f.name, st.size, st.mtimeMs, f.author) });
        const ins = this.store.db.prepare('INSERT INTO notes_writeback(at, path, file_name, idx, title, kind, lang, before, after, backup) VALUES (?,?,?,?,?,?,?,?,?,?)');
        for (const c of list) {
          if (c.type === 'final') this.store.db.prepare('UPDATE slides SET notes = ?, notes_user = NULL, notes_user_at = NULL WHERE id = ?').run(c.after, c.slideId);
          else this.store.kbMarkWritten(c.path, c.idx, c.variant, c.lang);
          ins.run(Date.now(), file, c.fileName, c.idx, c.title, c.type, c.lang || null, c.before, c.after, r.backup);
          done.push(c.key);
        }
        log.info(`讲解词已写回 PPT 备注：${file}（${list.length} 处；原文件已备份到 ${r.backup}）`);
      } catch (e) { log.warn(`讲解词写回失败：${file}`, e); errors.push({ path: file, error: e.message }); }
    }
    return { ok: done.length, files: byFile.size - errors.length, errors };
  }


  // ================= 黑白底互转规则脚本 =================
  rulesFile() { return path.join(this.dataDir, 'convert-rules.json'); }
  getConvertRules() {
    try { return normalizeRules(JSON.parse(fs.readFileSync(this.rulesFile(), 'utf8'))); } catch { return normalizeRules(null); }
  }
  setConvertRules(r) {
    const n = normalizeRules({ ...r, updatedAt: Date.now() });
    fs.writeFileSync(this.rulesFile(), JSON.stringify(n, null, 2));
    logger.child('convert').info('转换规则脚本已更新，下次转换生效');
    return n;
  }
  resetConvertRules() { if (fs.existsSync(this.rulesFile())) this.trash.put({ kind: 'convertRules', title: `自定义转换规则（${new Date().toLocaleString()}）`, files: [this.rulesFile()] }); this.log.info('转换规则已恢复默认（原规则移到回收站）'); return this.getConvertRules(); }
  async convertRulesFromText(request) {
    const out = await this.ai.require('convertRules', { current: this.getConvertRules(), request }); // v3.16：复用 PPT_Agent
    const r = require('./ai/ai').parseJson(out.text);
    if (!r) throw new Error('大模型没有返回有效的规则 JSON');
    return normalizeRules({ ...r, description: request });
  }

  recordView(fileId, kind = 'view') { try { this.store.addView(fileId, kind); } catch { /* ignore */ } }
  recordOpenPath(p) { const f = this.store.fileByPath(p); if (f) this.recordView(f.id, 'open'); }

  /**
   * 总览分析：实时读取文件的修改 / 访问时间（stat 不会改变访问时间），
   * 扣除本工具解析时产生的读取（解析时刻前后 1 小时内的访问时间视为解析造成，回退到解析前记录的访问时间），
   * 再与“在本工具中查看 / 打开”的记录合并，得到“最近一次被打开”。
   */
  /** 总览分析（带缓存）：按设置的刷新频率复用上次的统计结果；force 立即重新统计 */
  // v3.23：统计改为异步——分页读取（只取统计用的列）、分批读取文件时间（每批 64 个，批之间让出主进程），
  // 每日处理 / 查看次数在主进程按天汇总后再发给界面（不再把每一条记录发过去）；并发调用共用同一次计算。
  async analytics({ force = false } = {}) {
    const mode = this.config.analyticsRefresh || 'open';
    const period = { daily: 86400000, weekly: 7 * 86400000 }[mode];
    if (!this.analyticsCache) { try { this.analyticsCache = JSON.parse(await fs.promises.readFile(path.join(this.dataDir, 'analytics-cache.json'), 'utf8')); } catch { this.analyticsCache = null; } }
    const c = this.analyticsCache;
    // v3.24：打开时一律先给上次保存的统计（快照，带 fresh = 数据是否有变化），只有点“刷新”（force）或定期刷新才重算
    const has = c && c.v === 2;
    const due = has && period && Date.now() - c.computedAt >= period;
    if (!force && has && !(mode === 'open' && !c.openedOnce) && !due) return { ...c, mode, nextAt: period ? c.computedAt + period : null, cached: true, fresh: c.ver === this.dataVer() };
    const ver = this.dataVer();
    if (!this.analyticsJob) this.analyticsJob = this.computeAnalytics().finally(() => { this.analyticsJob = null; });
    const data = await this.analyticsJob;
    this.analyticsCache = { ...data, v: 2, ver, computedAt: Date.now(), openedOnce: true };
    fs.promises.writeFile(path.join(this.dataDir, 'analytics-cache.json'), JSON.stringify({ ...this.analyticsCache, openedOnce: false })).catch((e) => this.log.warn('保存统计缓存失败', e));
    return { ...this.analyticsCache, mode, nextAt: period ? this.analyticsCache.computedAt + period : null, cached: false, fresh: true };
  }

  // ================= 统计快照（v3.24） =================
  // 统计类页面打开时先显示上次保存的结果（快照），再用很便宜的数据版本号判断是否有变化（界面显示“有更新”），
  // 用户点“↻ 刷新”才重新计算并保存。快照存 数据目录/cache/snapshots/<名称>-<参数摘要>.json。
  /** 资料库数据版本：文件数 / 最大 id / 最近解析 / 回收数 + 标签修改，供判断快照是否过期（一次轻量查询） */
  dataVer() {
    const f = this.store.db.prepare("SELECT COUNT(*) n, MAX(id) i, MAX(parsed_at) m, SUM(status = 'recycled') r, SUM(status = 'parsed') p, SUM(status = 'duplicate') d FROM files").get();
    let t = '';
    try { const o = this.store.db.prepare('SELECT COUNT(*) n, MAX(id) i FROM tag_ops').get(); const d = this.store.db.prepare('SELECT COUNT(*) n, MAX(updated_at) u FROM tag_defs').get(); t = `${o.n}.${o.i}.${d.n}.${d.u}`; } catch { /* 标签表尚未创建 */ }
    return [f.n, f.i, f.m, f.r, f.p, f.d, t].join('|');
  }
  wikiVer() {
    const f = this.store.db.prepare("SELECT COUNT(*) n, MAX(parsed_at) m, MAX(id) i FROM files WHERE status = 'parsed'").get();
    let w = { n: 0, m: 0 }; try { w = this.store.db.prepare('SELECT COUNT(*) n, MAX(at) m FROM wiki_sources').get(); } catch { /* ignore */ }
    return [f.n, f.m, f.i, w.n, w.m, this.wiki.rulesKey()].join('|');
  }
  snapDefs() {
    return {
      groups: { ver: () => this.dataVer(), run: (a) => this.groups(a) }, // 分组在资料库变化后由 afterLibraryChange 重算（groupsCache），刷新时直接取
      tagCatalog: { ver: () => this.dataVer(), run: () => this.utags.catalog() },
      wikiExplore: { ver: () => this.wikiVer(), run: () => this.wiki.explore() },
      searchSuggestions: { ver: () => this.dataVer(), run: (a) => this.searchSuggestions(a) },
    };
  }
  snapFile(key) { return path.join(this.dataDir, 'cache', 'snapshots', `${key.split(':')[0]}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}.json`); }
  snapKey(name, args) { const a = { ...(args || {}) }; for (const k of ['token', 'offset', 'limit', 'snap']) delete a[k]; return `${name}:${JSON.stringify(Object.keys(a).sort().map((k) => [k, a[k]]))}`; }
  async snapLoad(key) {
    this.snapMem = this.snapMem || new Map();
    if (this.snapMem.has(key)) return this.snapMem.get(key);
    try { const s = JSON.parse(await fs.promises.readFile(this.snapFile(key), 'utf8')); if (s && s.key === key) { this.snapMem.set(key, s); return s; } } catch { /* 还没有快照 */ }
    return null;
  }
  /**
   * 取统计：mode = 'get' 有快照就直接返回（不论是否过期），没有才计算；'refresh' 重新计算并保存。
   * 返回 { data, at, ms, fresh }；同一份统计的并发调用共用一次计算。
   */
  async snap(name, args = {}, mode = 'get') {
    const def = this.snapDefs()[name];
    if (!def) throw new Error(`未知的统计：${name}`);
    const key = this.snapKey(name, args);
    if (mode !== 'refresh') { const s = await this.snapLoad(key); if (s) return { data: s.data, at: s.at, ms: s.ms, fresh: s.ver === def.ver(), cached: true }; }
    this.snapJobs = this.snapJobs || new Map();
    if (!this.snapJobs.has(key)) {
      this.snapJobs.set(key, (async () => {
        const t0 = Date.now(); const ver = def.ver();
        const data = await this.jobs.run('snap', { title: SNAP_NAME[name] || name, args: { name, args }, quiet: true }, () => def.run(args, mode === 'refresh'));
        const s = { key, ver, at: Date.now(), ms: Date.now() - t0, data };
        this.snapMem.set(key, s);
        fs.promises.mkdir(path.dirname(this.snapFile(key)), { recursive: true }).then(() => fs.promises.writeFile(this.snapFile(key), JSON.stringify(s))).catch((e) => this.log.warn('保存统计快照失败', e));
        if (mode === 'refresh') this.log.info(`[统计] 刷新 ${name}（${s.ms}ms）`);
        return s;
      })().finally(() => this.snapJobs.delete(key)));
    }
    const s = await this.snapJobs.get(key);
    return { data: s.data, at: s.at, ms: s.ms, fresh: true, cached: false };
  }
  /** 只检查快照是否过期（不计算） */
  /** 数据版本（v3.34）：页面显示保存的清单时，用它判断“有更新” */
  dataRev() { let wiki = ''; try { wiki = String(this.wikiVer()); } catch { /* 还没有 Wiki */ } return { lib: String(this.dataVer()), wiki }; }
  async snapInfo(name, args = {}) {
    if (name === 'analytics') { const c = this.analyticsCache; return c ? { at: c.computedAt, fresh: c.ver === this.dataVer(), has: true } : { has: false }; }
    const def = this.snapDefs()[name];
    if (!def) return { has: false };
    const s = await this.snapLoad(this.snapKey(name, args));
    return s ? { at: s.at, ms: s.ms, fresh: s.ver === def.ver(), has: true } : { has: false };
  }

  async computeAnalytics() {
    const now = Date.now();
    const views = new Map(this.store.viewStats().map((v) => [v.file_id, v]));
    const rows = await this.store.paged("SELECT id, name, path, dir, kind, size, slide_count, author, category, mtime, ctime, atime_pre, parsed_at FROM files WHERE status IN ('parsed', 'duplicate')", [], (r) => r);
    const files = [];
    const tick = ticker(15);
    for (let i = 0; i < rows.length; i += 64) {
      const batch = rows.slice(i, i + 64);
      const sts = await Promise.all(batch.map((f) => fs.promises.stat(f.path).catch(() => null)));
      batch.forEach((f, k) => {
        const st = sts[k];
        const v = views.get(f.id) || { views: 0, opens: 0, last: null };
        let atime = st ? Math.round(st.atimeMs) : null;
        if (atime && f.parsed_at && atime >= f.parsed_at - 5000 && atime <= f.parsed_at + 3600 * 1000) atime = f.atime_pre && f.atime_pre < f.parsed_at - 5000 ? f.atime_pre : null;
        const mtimeNow = st ? Math.round(st.mtimeMs) : f.mtime;
        const candidates = [atime, mtimeNow, v.last].filter(Boolean);
        files.push({
          id: f.id, name: f.name, path: f.path, dir: f.dir, kind: f.kind || 'ppt', size: f.size, slide_count: f.slide_count, author: f.author, category: f.category,
          mtime: mtimeNow, modifiedSinceParse: st ? Math.abs(st.mtimeMs - f.mtime) > 2000 : false, ctime: f.ctime || (st ? Math.round(st.birthtimeMs || st.ctimeMs) : null),
          atime, views: v.views || 0, opens: v.opens || 0, lastView: v.last, lastOpen: candidates.length ? Math.max(...candidates) : null, exists: !!st, parsed_at: f.parsed_at,
        });
      });
      await tick();
    }
    // 近 30 天每日的处理 / 查看：按天汇总（次数 + 涉及的文件 id）
    const since = now - 31 * 86400000;
    const byDay = (list) => {
      const m = new Map();
      for (const r of list) { const d = new Date(r.at); d.setHours(0, 0, 0, 0); const k = d.getTime(); let e = m.get(k); if (!e) m.set(k, (e = { d: k, n: 0, ids: new Set() })); e.n++; if (r.file_id) e.ids.add(r.file_id); }
      return [...m.values()].map((e) => ({ d: e.d, n: e.n, ids: [...e.ids] }));
    };
    const viewDays = byDay(this.store.viewDaily(since));
    await tick();
    const historyDays = byDay(this.store.historyDaily(since));
    return { now, files, viewDays, historyDays };
  }

  /** 资料库总览：tasksOnly 时只返回任务与其文件 id（界面复用已加载的文件列表） */
  async overview({ tasksOnly = false } = {}) {
    const files = tasksOnly ? [] : await this.store.listLibraryAsync();
    const tasks = this.store.listTasksLite().filter((t) => !t.parent_id).map((t) => ({ id: t.id, name: t.name, dir: t.dir, status: t.status, fileIds: this.store.taskFileIdList(t.id) }));
    return { tasks, files: files.filter((f) => f.status !== 'recycled') };
  }

  stats() { return { ...this.store.stats(), dataDir: this.dataDir, running: this.running, queued: this.queue.length }; }

  // ================= 资源与优先级（v3.11） =================
  perfCfg() { return { ...DEFAULT_CONFIG.perf, ...(this.config.perf || {}) }; }
  /** 界面上有鼠标 / 键盘操作时调用（渲染进程节流后每秒最多一次） */
  userActivity() { this.lastUserAt = Date.now(); }
  /** 用户最近 3 秒内是否在操作界面 */
  userBusy(ms = 3000) { return Date.now() - (this.lastUserAt || 0) < ms; }

  /**
   * 开始解析下一个文件前的关口：
   * 1) 只在空闲期解析（perf.idleOnly）：用户停止操作 idleSec 秒后才继续；
   * 2) 用户正在操作（perf.yieldOnActivity）：多个子任务并行时只保留最早的一个继续，其余等待；每个文件之间多等 150ms；
   * 3) 主进程内存超过 perf.memLimitMB：先回收内存，仍超过则暂缓（最多 30 秒）再继续；
   * 4) 超过 perf.bigFileMB 的大文件同一时间只解析一个。返回释放大文件锁的函数（或 null）。
   */
  async resourceGate(id, file, log, tag) {
    const p = this.perfCfg();
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let shown = '';
    const wait = (msg) => { if (msg !== shown) { shown = msg; this.emitTask(id, { current: msg }); } };
    const memSince = Date.now();
    let memLogged = false;
    for (;;) {
      if (this.cancelled.has(id)) return null;
      if (p.idleOnly && Date.now() - (this.lastUserAt || 0) < Math.max(5, Number(p.idleSec) || 60) * 1000) { wait(`等待空闲：您正在操作界面，停止操作 ${p.idleSec} 秒后继续解析`); await sleep(1000); continue; }
      if (p.yieldOnActivity !== false && this.userBusy()) {
        const lead = Math.min(...this.inLoop);
        if (this.inLoop.size > 1 && id !== lead) { wait('让路：您正在操作界面，本子任务稍后继续'); await sleep(600); continue; }
        await sleep(150);
      }
      const limit = Number(p.memLimitMB) || 0;
      if (limit && this.memUsedMB() > limit && Date.now() - memSince < 30000) {
        this.releaseMemory();
        const rss = Math.round(this.memUsedMB());
        if (rss > limit) {
          if (!memLogged) { memLogged = true; log.warn(`${tag} 内存占用 ${rss}MB 超过上限 ${limit}MB，暂缓开始下一个文件`); }
          wait(`内存占用 ${rss}MB 超过上限 ${limit}MB，等待释放后继续`);
          await sleep(1000);
          continue;
        }
      }
      break;
    }
    let size = 0;
    try { size = (await fs.promises.stat(file)).size; } catch { /* 文件不存在：后面按失败处理 */ }
    // 磁盘空间（v3.11）：数据目录所在磁盘剩余不足时暂停任务，可从断点继续
    const free = this.freeSpace();
    if (free !== null && free < Math.max(MIN_FREE_BYTES, size * 0.5)) { this.pauseForSpace(id, null, log, tag, `数据目录所在磁盘剩余 ${fmtBytes(free)}`); return null; }
    if (size > (Number(p.bigFileMB) || 64) * 1048576) {
      if (this.bigBusy) wait(`等待其他大文件解析完成：${path.basename(file)}（${Math.round(size / 1048576)}MB）`);
      const release = await this.acquireBig();
      if (this.cancelled.has(id)) { release(); return null; }
      return release;
    }
    return null;
  }

  /** 并发读取文件大小（每批 64 个，批与批之间让出主进程）：返回 Map(路径 → 字节数) */
  async statSizes(files, isCancelled = () => false, onProgress = null, mtimes = null) {
    const out = new Map();
    let last = Date.now();
    for (let i = 0; i < files.length; i += 64) {
      if (isCancelled()) break;
      const batch = files.slice(i, i + 64);
      const st = await Promise.all(batch.map((f) => fs.promises.stat(f).then((x) => [x.size, x.mtimeMs], () => [0, 0])));
      batch.forEach((f, k) => { out.set(f, st[k][0]); if (mtimes) mtimes.set(f, st[k][1]); });
      if (onProgress && Date.now() - last > 500) { last = Date.now(); onProgress(Math.min(files.length, i + 64)); }
    }
    return out;
  }

  /**
   * 文件夹特征值（v3.12）：每个文件夹直接包含的文档（文件名 + 大小 + 修改时间，按名称排序）算 MD5。
   * 文件夹里的文档没有新增 / 删除 / 改名 / 修改时特征值不变，增量扫描时整个文件夹跳过，不再逐个文件检查。
   */
  dirSignatures(files, sizes, mtimes) {
    const by = new Map();
    for (const f of files) { const d = path.dirname(f); if (!by.has(d)) by.set(d, []); by.get(d).push(f); }
    const out = new Map();
    for (const [dir, list] of by) {
      list.sort();
      const h = crypto.createHash('md5');
      let bytes = 0, mtime = 0;
      for (const f of list) {
        const sz = (sizes && sizes.get(f)) || 0, mt = Math.floor(((mtimes && mtimes.get(f)) || 0) / 1000);
        bytes += sz; if (mt * 1000 > mtime) mtime = mt * 1000;
        h.update(`${path.basename(f)}|${sz}|${mt}\n`);
      }
      out.set(dir, { dir, files: list.length, bytes, mtime, sig: h.digest('hex'), list });
    }
    return out;
  }

  /**
   * 任务的目录树（v3.12）：原始文件夹结构（只列含文档的文件夹及其上级），每个节点带子树合计的文档数、大小、最近修改时间、
   * 已解析数，以及变化状态：same（特征值与上次处理完成时相同）/ changed（有变化）/ new（还没有处理过）。
   * 返回扁平数组 [{ path, name, parent, depth, direct, files, bytes, mtime, parsed, dirs: { same, changed, new } }]，界面负责展开与排序。
   */
  taskTree(id) {
    const t = this.store.getTaskLite(id);
    if (!t) return { nodes: [], roots: [] };
    let roots = [];
    try { const r = JSON.parse(this.store.getTask(id).roots || 'null'); if (Array.isArray(r)) roots = r; } catch { /* ignore */ }
    if (!roots.length) roots = [t.dir];
    roots = roots.map((r) => path.resolve(r));
    const stats = this.store.dirStats(id);
    const parsedBy = new Map(this.store.db.prepare("SELECT dir, COUNT(*) n FROM files WHERE status = 'parsed' AND dir IN (SELECT dir FROM dir_stats WHERE task_id = ?) GROUP BY dir").all(id).map((r) => [r.dir, r.n]));
    const nodes = new Map();
    const node = (p) => {
      let n = nodes.get(p);
      if (!n) { n = { path: p, name: roots.includes(p) ? p : path.basename(p) || p, parent: null, direct: 0, files: 0, bytes: 0, mtime: 0, parsed: 0, dirs: { same: 0, changed: 0, new: 0 }, state: null }; nodes.set(p, n); }
      return n;
    };
    for (const r of roots) node(r);
    for (const d of stats) {
      const n = node(d.dir);
      n.direct = d.files; n.state = !d.sig_done ? 'new' : d.sig_done === d.sig ? 'same' : 'changed';
      const parsed = parsedBy.get(d.dir) || 0;
      // 向上累加到根
      let cur = d.dir, child = null;
      for (let guard = 0; guard < 64; guard++) {
        const x = node(cur);
        if (child && !child.parent) child.parent = cur;
        x.files += d.files; x.bytes += d.bytes || 0; x.parsed += parsed; if ((d.mtime || 0) > x.mtime) x.mtime = d.mtime || 0;
        x.dirs[n.state]++;
        if (roots.includes(cur)) break;
        const up = path.dirname(cur);
        if (up === cur) break;
        child = x; cur = up;
      }
    }
    const list = [...nodes.values()].filter((n) => n.files > 0 || roots.includes(n.path));
    const depthOf = (n) => { let d = 0, p = n.parent; while (p && d < 64) { d++; p = (nodes.get(p) || {}).parent; } return d; };
    for (const n of list) n.depth = depthOf(n);
    return { roots, nodes: list, scannedAt: stats.reduce((a, d) => Math.max(a, d.scanned_at || 0), 0) };
  }

  /** 目录树下钻：某个文件夹（含子文件夹）中扫描到的文档及解析状态（v3.12） */
  dirFiles(taskId, dir) {
    const t = this.store.getTask(taskId);
    if (!t) return [];
    let list = [];
    try { list = JSON.parse(t.scan_list || '[]'); } catch { list = []; }
    const d = path.resolve(dir), pre = d.endsWith(path.sep) ? d : d + path.sep;
    list = list.filter((p) => p === d || p.startsWith(pre)).slice(0, 20000);
    const cols = this.store.liteCols();
    const rows = new Map();
    const st = this.store.db.prepare(`SELECT ${cols} FROM files WHERE path IN (SELECT value FROM json_each(?))`);
    for (let i = 0; i < list.length; i += 2000) for (const r of st.all(JSON.stringify(list.slice(i, i + 2000)))) rows.set(r.path, this.store.liteRow(r));
    return list.map((p) => rows.get(p) || { path: p, name: path.basename(p), dir: path.dirname(p), ext: path.extname(p).toLowerCase(), kind: KIND_OF.get(path.extname(p).toLowerCase()), status: 'pending', action: 'pending' });
  }

  /** 数据目录所在磁盘的剩余空间（字节）；不支持时返回 null */
  freeSpace(dir = this.dataDir) {
    try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
  }

  /**
   * 估算解析这些文件需要的存储空间：按已有资料库的“数据目录大小 / 已解析原文件大小”比例估算；
   * 资料库还很小时用经验值（不生成截图约 3%，生成页面截图约 25%）
   */
  estimateSpace(bytesTotal, fileCount) {
    const parsed = this.store.db.prepare("SELECT COUNT(*) n, COALESCE(SUM(size), 0) b FROM files WHERE status = 'parsed'").get();
    const thumbs = (this.config.thumbnails || 'auto') !== 'off';
    let ratio = thumbs ? 0.25 : 0.03;
    if (parsed.n >= 50 && parsed.b > 0 && this.dataUsage) ratio = Math.min(1, Math.max(0.01, this.dataUsage / parsed.b));
    const need = Math.round(bytesTotal * ratio + fileCount * 20 * 1024); // 每个文档另加约 20KB（数据库记录 / Markdown）
    return { need, ratio, free: this.freeSpace(), thumbs };
  }

  /** 第一次执行任务时估算需要的存储空间：写日志、发通知，并记下来（启动选择数据目录时提示） */
  checkSpace(id, task, bytesTotal, fileCount, log, tag) {
    const est = this.estimateSpace(bytesTotal, fileCount);
    const msg = `预计需要存储空间约 ${fmtBytes(est.need)}（${fileCount} 个文档，原文件共 ${fmtBytes(bytesTotal)}${est.thumbs ? '，含页面截图' : ''}）；数据目录所在磁盘剩余 ${est.free === null ? '未知' : fmtBytes(est.free)}`;
    log.info(`${tag} ${msg}`);
    this.store.updateTask(id, { space_need: est.need });
    this.emit('spaceEstimate', { dataDir: this.dataDir, taskId: id, name: task.name, need: est.need, free: est.free, bytesTotal, at: Date.now() });
    if (est.free !== null && est.need > est.free * 0.9) this.emit('notice', { kind: 'warn', msg: `任务「${task.name}」${msg}，空间可能不够：解析中空间不足时任务会自动暂停，清理空间或换到更大的数据目录后可从断点继续`, link: { type: 'view', view: { type: 'settings', focus: 'datadir' } }, label: '数据目录', cat: '任务' });
    // 后台更新“数据目录大小”，用于下次估算比例
    this.measureDataUsage().catch(() => {});
  }

  /** 数据目录占用（字节，异步分片统计；用于估算比例） */
  async measureDataUsage() {
    if (this.measuring) return this.dataUsage;
    this.measuring = true;
    try {
      let total = 0;
      const tk = ticker(15);
      const stack = [this.dataDir];
      while (stack.length) {
        const d = stack.pop();
        let list = [];
        try { list = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
        for (const e of list) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) stack.push(p);
          else { try { total += (await fs.promises.stat(p)).size; } catch { /* ignore */ } }
          const y = tk(); if (y) await y;
        }
      }
      this.dataUsage = total;
      return total;
    } finally { this.measuring = false; }
  }

  /** 磁盘空间不足：暂停任务并通知（继续时从断点开始） */
  pauseForSpace(id, task, log, tag, why) {
    if (this.spacePaused && this.spacePaused.has(id)) return;
    (this.spacePaused = this.spacePaused || new Set()).add(id);
    setTimeout(() => this.spacePaused.delete(id), 5000);
    const t = task || this.store.getTask(id) || {};
    log.warn(`${tag} ${why}，已暂停任务；清理空间（或在“设置 → 目录与数据”换到更大的磁盘）后点击“继续”从断点继续`);
    try { this.pauseTask(t.parent_id || id); } catch { /* ignore */ }
    this.emit('notice', { kind: 'error', msg: `磁盘空间不足（${why}），任务「${t.name || id}」已暂停；清理空间后点击“继续”从断点继续`, link: { type: 'task', id: t.parent_id || id }, label: '查看任务', cat: '任务' });
  }

  /** 程序占用的内存（MB）：main.js 注入 totalMemMB（全部进程合计，app.getAppMetrics），否则只算主进程 */
  memUsedMB() {
    try { if (this.totalMemMB) return this.totalMemMB(); } catch { /* ignore */ }
    return process.memoryUsage().rss / 1048576;
  }
  /** 超过内存上限时释放可重建的缓存（检索缓存、相似分组缓存、图片来源表）并回收内存 */
  releaseMemory() {
    if (Date.now() - (this.releasedAt || 0) < 30000) { forceGc(); return; }
    this.releasedAt = Date.now();
    try { this.search.cache = null; } catch { /* ignore */ }
    this.groupsCache = null;
    if (this.snapMem) this.snapMem.clear(); // 统计快照：需要时再从文件读
    if (this.mediaSrc) this.mediaSrc.clear();
    if (this.onReleaseMemory) { try { this.onReleaseMemory(); } catch { /* ignore */ } }
    forceGc();
    this.log.warn(`内存占用超过上限，已释放检索 / 分组缓存`);
  }

  /**
   * 收尾计算进度（v3.12.1）：文件都处理完后的全库计算（标签 / 相似分组 / 黑白底对应 / 页面关联）可能要几分钟，
   * 记在 postInfo 中随任务事件推给界面（预计时间那一行改为显示“收尾计算：阶段 进度”），不再停在 100% 像假死。
   */
  postPhase(taskId, label, done = 0, total = 0, force = false) {
    if (this.libJob) this.libJob.update(done, total, label);
    if (!taskId) return;
    if (!this.postInfo) this.postInfo = new Map();
    const now = Date.now();
    const prev = this.postInfo.get(taskId);
    if (!force && prev && prev.label === label && now - (prev.at || 0) < 500) { prev.done = done; prev.total = total; return; }
    const step = ['生成标签与分类', '相似分组', '黑白底对应页', '页面关键词与标签', '页面关联'].indexOf(label);
    this.postInfo.set(taskId, { label, done, total, at: now, step: step + 1, steps: 5 });
    this.emitTask(taskId, { current: `收尾计算（${step + 1}/5）：${label}${total ? ` ${done}/${total}` : ''}` });
  }

  /** 大文件锁：同一时间只解析一个大文件 */
  acquireBig() {
    let release;
    const mine = new Promise((r) => { release = () => { this.bigBusy = false; r(); }; });
    const prev = this.bigChain || Promise.resolve();
    this.bigChain = prev.then(() => mine);
    return prev.then(() => { this.bigBusy = true; return release; });
  }

  async rebuildAll() {
    this.log.info('重新计算标签、分组与对应关系');
    await this.afterLibraryChange();
  }

  /** 智能总结：fileIds / taskIds（取这些任务的文档）/ all（全部已解析文档） */
  summaryStart({ fileIds = [], taskIds = [], all = false, force = false } = {}) {
    let ids = [...fileIds];
    if (all) ids = this.store.db.prepare("SELECT id FROM files WHERE status = 'parsed' ORDER BY id").all().map((r) => r.id);
    else if (taskIds.length) ids = [...new Set(taskIds.flatMap((t) => [...this.taskFileIds(t)]))];
    return this.summary.start(ids, { force });
  }

  /** 修复资料库中已有记录的乱码（文件名、标题、作者、页标题 / 正文 / 讲解词），分页执行不阻塞界面；返回修复数量 */
  repairTextEncoding(log = this.log) {
    return this.jobs.run('textFix', { title: '修复已有记录的乱码文字', args: {}, note: (r) => (r ? `文件 ${r.files} 个，页面 ${r.slides} 页` : '') }, () => this.repairTextRun(log));
  }
  async repairTextRun(log) {
    const tk = ticker(20);
    let files = 0, slides = 0;
    const fileRows = this.store.db.prepare('SELECT id, name, title, author, dir FROM files').all();
    const upd = this.store.db.prepare('UPDATE files SET name = ?, title = ?, author = ? WHERE id = ?');
    const meta = new Map();
    for (const f of fileRows) {
      const p = tk(); if (p) await p;
      const n = fixMojibake(f.name || ''), t = fixMojibake(f.title || ''), a = fixMojibake(f.author || '');
      if (n !== (f.name || '') || t !== (f.title || '') || a !== (f.author || '')) { upd.run(n, t, a, f.id); files++; }
      meta.set(f.id, `${n} ${path.basename(f.dir || '')}`);
    }
    const sel = this.store.db.prepare('SELECT id, file_id, title, text, notes FROM slides WHERE id > ? ORDER BY id LIMIT ?');
    const updS = this.store.db.prepare('UPDATE slides SET title = ?, text = ?, notes = ? WHERE id = ?');
    let last = -1;
    for (;;) {
      const rows = sel.all(last, 2000);
      for (const r of rows) {
        const t = fixMojibake(r.title || ''), x = fixMojibake(r.text || ''), no = fixMojibake(r.notes || '');
        if (t !== (r.title || '') || x !== (r.text || '') || no !== (r.notes || '')) {
          updS.run(t, x, no, r.id);
          this.store.updateFts(r.id, { title: tokenize(t).join(' '), body: tokenize(x).join(' '), notes: tokenize(no).join(' '), meta: tokenize(meta.get(r.file_id) || '').join(' ') });
          slides++;
        }
      }
      if (rows.length < 2000) break;
      last = rows[rows.length - 1].id;
      await new Promise((r) => setImmediate(r));
    }
    if (files || slides) { this.search.invalidate(); this.libraryDirty = true; this.kickLibraryRefresh(); }
    log.info(`[乱码修复] 检查 ${fileRows.length} 个文档：修复文件名 / 标题 / 作者 ${files} 个，页面文字 ${slides} 页`);
    return { files, slides, checked: fileRows.length };
  }

  /** 插件脚本：检查（试运行一次示例文档）；通过后才把“生效”打开 */
  async pluginCheck(patch = {}) {
    const cfg = { ...((this.config.plugins || {}).summary || {}), ...patch };
    const r = await require('./refine/ppt_agent/scriptRunner').check(cfg);
    this.log[r.ok ? 'info' : 'warn'](`[智能总结] 检查脚本 ${cfg.script || '（未设置）'}：${r.ok ? `通过（${r.ms}ms）` : r.error}`);
    return r;
  }
  async pluginEnable(on, patch = {}) {
    if (on) {
      const r = await this.pluginCheck(patch);
      if (!r.ok) return { ...r, enabled: false };
      this.setConfig({ plugins: { summary: { ...patch, enabled: true } } });
      this.summary.resume();
      return { ...r, enabled: true };
    }
    this.setConfig({ plugins: { summary: { ...patch, enabled: false } } });
    this.summary.changed();
    return { ok: true, enabled: false };
  }
  pluginExample() { return PptAgentHarness.examplePath(); }

  // ================= 词条（v3.21） =================
  /** 词条清单：内置（可修改 / 停用 / 恢复）+ 自定义 */
  glossaryList() {
    return {
      rows: glossary.list().map((c) => ({ id: c.id, cat: c.cat, zh: c.zh, en: c.en, builtin: !!c.builtin, edited: !!c.edited, enabled: !c.disabled })),
      categories: [...glossary.CATEGORY_NAMES], builtinCats: [...glossary.BUILTIN_CATS], rev: glossary.rev(), dirty: !!this.glossaryDirty,
    };
  }
  glossaryCfg() { const g = this.config.glossary || {}; return { disabled: [...(g.disabled || [])], edits: { ...(g.edits || {}) }, custom: (g.custom || []).map((x) => ({ ...x })) }; }
  glossaryCommit(g, what) {
    g.disabled = [...new Set(g.disabled.map(Number))].sort((a, b) => a - b);
    this.setConfig({ glossary: g });
    glossary.configure(g);
    this.search.invalidate();
    this.glossaryDirty = true;
    this.log.info(`[词条] ${what}`);
    return this.glossaryList();
  }
  /** 新建或修改：row = { id?, cat, zh, en }（zh / en 为数组或逗号分隔）；内置词条的修改记在 edits */
  glossarySave(row = {}) {
    const zh = glossary.splitList(row.zh), en = glossary.splitList(row.en).map((x) => x.toLowerCase());
    if (!zh.length && !en.length) throw new Error('请至少填写一个中文或英文词');
    const cat = String(row.cat || '').trim() || '自定义';
    const g = this.glossaryCfg();
    const id = row.id === undefined || row.id === null || row.id === '' ? null : Number(row.id);
    const b = id !== null && id < glossary.CUSTOM_BASE ? glossary.BUILTIN[id] : null;
    if (b) {
      const same = b.cat === cat && JSON.stringify(b.zh) === JSON.stringify(zh) && JSON.stringify(b.en) === JSON.stringify(en);
      if (same) delete g.edits[id]; else g.edits[id] = { cat, zh, en };
      return this.glossaryCommit(g, `修改内置词条 #${id}：${zh[0] || en[0]}`);
    }
    if (id !== null) {
      const x = g.custom.find((c) => Number(c.id) === id);
      if (!x) throw new Error('词条不存在');
      Object.assign(x, { cat, zh, en });
      return this.glossaryCommit(g, `修改词条 #${id}：${zh[0] || en[0]}`);
    }
    const nid = Math.max(glossary.CUSTOM_BASE - 1, ...g.custom.map((c) => Number(c.id) || 0)) + 1;
    g.custom.push({ id: nid, cat, zh, en });
    return this.glossaryCommit(g, `新建词条 #${nid}：${zh[0] || en[0]}`);
  }
  /** 启用 / 停用（内置与自定义都可） */
  glossaryEnable(ids = [], on = true) {
    const g = this.glossaryCfg();
    const set = new Set(ids.map(Number));
    const dis = new Set(g.disabled);
    for (const id of set) if (id < glossary.CUSTOM_BASE) { if (on) dis.delete(id); else dis.add(id); }
    g.disabled = [...dis];
    for (const c of g.custom) if (set.has(Number(c.id))) { if (on) delete c.disabled; else c.disabled = true; }
    return this.glossaryCommit(g, `${on ? '启用' : '停用'} ${set.size} 个词条`);
  }
  /** 删除自定义词条；内置词条不能删除（改为停用），恢复内置 = 去掉修改并启用 */
  glossaryDelete(ids = []) {
    const set = new Set(ids.map(Number));
    const g = this.glossaryCfg();
    const before = g.custom.length;
    const gone = g.custom.filter((c) => set.has(Number(c.id)));
    if (gone.length) this.trash.put({ kind: 'glossary', title: gone.length === 1 ? `词条「${[].concat(gone[0].zh || [])[0] || [].concat(gone[0].en || [])[0] || gone[0].id}」` : `${gone.length} 个自定义词条`, detail: gone.slice(0, 20).map((c) => [].concat(c.zh || [])[0] || [].concat(c.en || [])[0]).join('、'), data: { custom: gone } });
    g.custom = g.custom.filter((c) => !set.has(Number(c.id)));
    const dis = new Set(g.disabled);
    let builtin = 0;
    for (const id of set) if (id < glossary.CUSTOM_BASE) { dis.add(id); builtin++; }
    g.disabled = [...dis];
    return this.glossaryCommit(g, `删除 ${before - g.custom.length} 个自定义词条${builtin ? `，停用 ${builtin} 个内置词条` : ''}`);
  }
  glossaryRestore(ids = []) {
    const g = this.glossaryCfg();
    const set = new Set(ids.map(Number));
    for (const id of set) delete g.edits[id];
    g.disabled = g.disabled.filter((id) => !set.has(Number(id)));
    return this.glossaryCommit(g, `恢复 ${set.size} 个内置词条`);
  }
  /** 导出为文本：每行“分类|中文同义词,...|English,...”（与内置词表同格式） */
  glossaryExport(ids = null) {
    const set = ids && ids.length ? new Set(ids.map(Number)) : null;
    return glossary.list().filter((c) => (set ? set.has(c.id) : true)).map((c) => `${c.cat}|${c.zh.join(',')}|${c.en.join(',')}`).join('\r\n') + '\r\n';
  }
  /** 导入文本（同上格式，或制表符 / CSV 三列）：与已有词条中文首词相同的更新，其余新建 */
  glossaryImport(text = '') {
    const g = this.glossaryCfg();
    let added = 0, updated = 0, bad = 0;
    const byZh = new Map(glossary.list().map((c) => [c.zh[0] || c.en[0], c]));
    let nid = Math.max(glossary.CUSTOM_BASE - 1, ...g.custom.map((c) => Number(c.id) || 0));
    for (const line0 of String(text).replace(/^﻿/, '').split(/\r?\n/)) {
      const line = line0.trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.includes('|') ? line.split('|') : line.includes('\t') ? line.split('\t') : line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => x.replace(/^"|"$/g, ''));
      if (parts.length < 3) { bad++; continue; }
      const [cat, zhS, enS] = parts;
      if (/^(分类|category)$/i.test(cat.trim())) continue;
      const zh = glossary.splitList(zhS), en = glossary.splitList(enS).map((x) => x.toLowerCase());
      if (!zh.length && !en.length) { bad++; continue; }
      const ex = byZh.get(zh[0] || en[0]);
      const row = { cat: cat.trim() || '自定义', zh, en };
      if (ex && ex.builtin) {
        const b = glossary.BUILTIN[ex.id];
        if (b.cat === row.cat && b.zh.join() === zh.join() && b.en.join() === en.join()) delete g.edits[ex.id]; else g.edits[ex.id] = row;
        updated++;
      } else if (ex) { Object.assign(g.custom.find((c) => Number(c.id) === ex.id) || {}, row); updated++; }
      else { const c = { id: ++nid, ...row }; g.custom.push(c); byZh.set(zh[0] || en[0], { ...c, builtin: false }); added++; }
    }
    const r = this.glossaryCommit(g, `导入词条：新增 ${added}，更新 ${updated}${bad ? `，无法识别 ${bad} 行` : ''}`);
    return { ...r, added, updated, bad };
  }
  /** 把词条改动应用到资料库：重算概念命中、标签、分类与页面关联（后台分片） */
  glossaryApply() {
    this.glossaryDirty = false;
    this.libraryDirty = true;
    this.kickLibraryRefresh(200);
    return { started: true, waiting: this.runningSet.size > 0 || this.queue.length > 0 };
  }
  /** 启动时跳过的补算（v3.21）：手动执行页面关联补算 */
  computeRelationsNow() { if (this.running) throw new Error('有解析任务正在执行，结束后再试'); this.computeRelations().then(() => this.emit('library', { at: Date.now() })).catch((e) => this.log.warn('补算页面关联失败', e)); return true; }

  // ================= PPT_Agent（v3.11） =================
  /** 保存 PPT_Agent 设置；apiKey 为明文时加密保存（空字符串 = 清除） */
  pptAgentSetConfig(patch = {}) {
    // v3.20：明文 Key → 加密、丢弃界面传来的 apiKeyEnc / hasApiKey，统一由通用模块 agent-model 处理
    const { patch: p, keyChanged } = require('./agent-model').sanitizePatch(this.ai.llm, patch);
    const key = keyChanged ? (p.llm.apiKeyEnc ? 'x' : '') : undefined;
    const r = this.setConfig({ pptAgent: p, __internal: true });
    if (p.allowNetwork !== undefined) this.log.info(`[PPT_Agent] ${p.allowNetwork ? '已允许' : '已关闭'}连接内网大模型${p.allowNetwork ? `（${this.ai.llm.status().host}）` : ''}`);
    if (key !== undefined) this.log.info(`[PPT_Agent] API Key 已${key ? '更新（加密保存）' : '清除'}`);
    this.summary.lastPoll = 0;
    this.summary.changed();
    return r;
  }
  pptAgentTest(patch = {}) { return this.ai.llm.test(patch); }

  /** 设置轮询范围（任务 / 子任务 id） */
  pptAgentSetScopes(ids = []) {
    this.setConfig({ pptAgent: { scopes: [...new Set(ids.map(Number).filter(Boolean))] } });
    this.summary.lastPoll = 0;
    this.summary.changed();
    return this.summary.state();
  }

  /** 对所选任务 / 子任务立即开始总结入库；poll：同时加入轮询范围（之后新解析的文档也会自动总结） */
  pptAgentRun({ taskIds = [], force = false, poll = true } = {}) {
    if (this.summary.heldAtStart) { this.summary.heldAtStart = false; this.summary.paused = false; }
    const ids = [...new Set(taskIds.map(Number).filter(Boolean))];
    if (poll) this.pptAgentSetScopes([...(this.config.pptAgent || {}).scopes || [], ...ids]);
    const files = new Set();
    for (const t of ids) for (const id of this.store.taskFileIdList(t)) files.add(id);
    const r = this.summary.start([...files], { force });
    this.summary.lastPoll = Date.now();
    return { ...r, files: files.size };
  }

  /**
   * 管理界面的任务列表：每个总任务与子任务的已解析文档数、已有总结数、排队 / 进行中 / 失败数、是否在轮询范围内。
   * 统计用 SQL 汇总（上万个文档也只返回数量）。
   */
  pptAgentTasks() {
    const live = "SELECT id FROM tasks WHERE (deleted IS NULL OR deleted = 0)";
    const per = new Map(this.store.db.prepare(`SELECT tf.task_id tid, COUNT(DISTINCT f.id) docs, COUNT(DISTINCT s.file_id) done FROM task_files tf JOIN files f ON f.id = tf.file_id AND f.status = 'parsed' LEFT JOIN doc_summaries s ON s.file_id = f.id WHERE tf.task_id IN (${live}) GROUP BY tf.task_id`).all().map((r) => [r.tid, r]));
    const fam = new Map(this.store.db.prepare(`SELECT t.parent_id pid, COUNT(DISTINCT f.id) docs, COUNT(DISTINCT s.file_id) done FROM task_files tf JOIN tasks t ON t.id = tf.task_id AND t.parent_id IS NOT NULL AND (t.deleted IS NULL OR t.deleted = 0) JOIN files f ON f.id = tf.file_id AND f.status = 'parsed' LEFT JOIN doc_summaries s ON s.file_id = f.id GROUP BY t.parent_id`).all().map((r) => [r.pid, r]));
    // 队列中的文档属于哪些任务
    const active = this.summary.jobs.filter((j) => ['queued', 'running', 'failed'].includes(j.status));
    const jobBy = new Map(active.map((j) => [j.fileId, j.status]));
    const jobCount = new Map();
    if (active.length) {
      const rows = this.store.db.prepare('SELECT DISTINCT tf.task_id tid, tf.file_id fid FROM task_files tf WHERE tf.file_id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...jobBy.keys()]));
      const parentOf = new Map(this.store.listTasksLite().map((t) => [t.id, t.parent_id]));
      const add = (tid, st) => { const c = jobCount.get(tid) || { queued: 0, running: 0, failed: 0 }; c[st]++; jobCount.set(tid, c); };
      const seen = new Set();
      for (const r of rows) {
        const st = jobBy.get(r.fid);
        if (!seen.has(`${r.tid}:${r.fid}`)) { seen.add(`${r.tid}:${r.fid}`); add(r.tid, st); }
        const pid = parentOf.get(r.tid);
        if (pid && !seen.has(`${pid}:${r.fid}`)) { seen.add(`${pid}:${r.fid}`); add(pid, st); }
      }
    }
    const scopes = new Set(this.summary.scopes());
    const lite = this.store.listTasksLite();
    const hasKids = new Set(lite.filter((t) => t.parent_id).map((t) => t.parent_id));
    return lite.filter((t) => !t.deleted).map((t) => {
      const kids = !t.parent_id && hasKids.has(t.id);
      const c = (kids ? fam.get(t.id) : per.get(t.id)) || { docs: 0, done: 0 };
      const j = jobCount.get(t.id) || { queued: 0, running: 0, failed: 0 };
      return { id: t.id, name: t.name, dir: t.dir, parent_id: t.parent_id || null, part_no: t.part_no || null, part_label: t.part_label || '', status: t.status, hasChildren: kids,
        docs: c.docs, summarized: c.done, pending: Math.max(0, c.docs - c.done), queued: j.queued + j.running, failed: j.failed, inScope: scopes.has(t.id) || (t.parent_id && scopes.has(t.parent_id)) };
    });
  }

  /** 管理界面下钻：任务中的文档（kind：docs 全部已解析 / done 已有总结 / pending 待总结） */
  pptAgentTaskFiles(taskId, kind = 'docs') {
    const cols = this.store.liteCols().split(', ').map((c) => `f.${c}`).join(', ');
    const where = kind === 'done' ? 'AND s.file_id IS NOT NULL' : kind === 'pending' ? 'AND s.file_id IS NULL' : '';
    return this.store.db.prepare(`SELECT DISTINCT ${cols}, s.md_path AS summary_md FROM task_files tf JOIN files f ON f.id = tf.file_id AND f.status = 'parsed' LEFT JOIN doc_summaries s ON s.file_id = f.id
      WHERE tf.task_id IN (SELECT id FROM tasks WHERE (id = ? OR parent_id = ?) AND (deleted IS NULL OR deleted = 0)) ${where} LIMIT 20000`).all(taskId, taskId).map(this.store.liteRow);
  }

  close() { this.closed = true; if (this.mcp) this.mcp.close(); if (this.jobs) this.jobs.close(); clearInterval(this.schedTimer); clearInterval(this.statTimer); if (this.summary) this.summary.close(); this.store.close(); }
}

/** 移动文件（跨磁盘时复制后删除） */
function moveFileSafe(from, to) {
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

/** 内置讲解词模板：根据标题、要点、表格与图表组织成口语化讲解 */
async function borderLuminance(pngPath) {
  const { PNG } = require('pngjs');
  const png = PNG.sync.read(fs.readFileSync(pngPath));
  const { width: w, height: h, data } = png;
  const bw = Math.max(2, Math.round(w * 0.04)), bh = Math.max(2, Math.round(h * 0.06));
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  let sum = 0, n = 0;
  const step = Math.max(1, Math.round(w / 200));
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      if (x >= bw && x < w - bw && y >= bh && y < h - bh) continue;
      const i = (y * w + x) * 4;
      sum += 0.2126 * lin(data[i]) + 0.7152 * lin(data[i + 1]) + 0.0722 * lin(data[i + 2]);
      n++;
    }
  }
  return n ? sum / n : imageLuminance(fs.readFileSync(pngPath), pngPath);
}

module.exports = { AgentService, DEFAULT_CONFIG, DOC_TYPES, localRoots };
