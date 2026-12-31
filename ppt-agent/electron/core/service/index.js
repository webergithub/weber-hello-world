'use strict';
// 业务编排（v261224 按使用故事线拆开；以前是一个三千多行的 service.js）：
//   tasks.js    任务：添加、排队、开始 / 暂停 / 继续 / 停止、定时监测、总任务与子任务、进度与剩余时间、目录树
//   parse.js    解析：扫描目录、去重、解析页面、截图、入库；页面图片从原文件按需读取；修复乱码
//   library.js  资料库：文件与页面的清单和详情、分批读取、分类、打开记录、改文字、移到回收站
//   organize.js 整理：标签、词条、相似分组、页面关联；资料变化后的后台重算
//   refine.js   炼知识：PPT_Agent 文档总结、LLMWiki 炼丹、全景图
//   find.js     找与问：智能搜索、搜索历史、推荐词
//   make.js     做 PPT：工作模式、智能生成
//   deliver.js  交付：导出 PPT / Markdown、PPT 处理记录与转换规则、讲解词生成 / 翻译 / 写回
//   stats.js    统计：概览、总览分析、上次结果快照（先显示上次的，点刷新才重算）
//   system.js   底座：设置、回收站登记、日志、意见反馈、内存 / 磁盘空间 / 用户操作时让路
// 各部分是一个只有方法的类，方法合并到 AgentService 上，互相用 this 调用；模块自己的数据与逻辑在各步骤目录（wiki / work / deck / pano / utags …）
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const logger = require('../base/logger');
const { Store } = require('../base/db');
const glossary = require('../base/glossary');
const { SearchEngine } = require('../find/search');
const { Office } = require('../collect/office');
const { PptAgentHarness } = require('../refine/ppt_agent/harness');
const { AiGateway } = require('../ai/ai');
const { DOC_TYPES, DEFAULT_CONFIG, localRoots } = require('./common');

const PARTS = [require('./tasks'), require('./parse'), require('./library'), require('./organize'), require('./refine'), require('./find'), require('./make'), require('./deliver'), require('./stats'), require('./system')];

class AgentService extends EventEmitter {
  /** userDir = 用户目录：大模型设置在那里也存一份，各数据目录通用 */
  constructor(dataDir, { userDir = null } = {}) {
    super();
    this.dataDir = dataDir; this.userLlm = userDir ? path.join(userDir, 'llm.json') : null;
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
    this.wiki = new (require('../refine/llmwiki').LlmWiki)(this); // LLMWiki 炼丹（v3.13）
    this.utags = new (require('../organize/usertags').UserTags)(this); // 手动标签与标签管理（v3.14）
    this.deck = new (require('../make/deckagent').DeckAgent)(this); // AI 智能生成 PPT（v3.18）
    this.notesGen = new (require('../deliver/notesgen').NotesGen)(this); // 讲解词生成：初稿 + 关键词（skill 工具选择讲解技能）→ LLMWiki → 按技能整合（v3.24）
    this.work = new (require('../make/workagent').WorkAgent)(this); // LLMWiki 工作模式（v3.22，DeepSeek Harness Agent 框架）
    this.mcp = new (require('../ai/mcp').McpManager)(this); // MCP 服务：给问答与工作模式的外部工具（v3.41）
    this.pano = new (require('../refine/panorama').Panorama)(this); // 全景图（v3.29）
    this.proc = new (require('../deliver/pptproc').PptProc)(this); // PPT 处理：黑白底互转 + 字体统一（v3.35）
    this.fix = new (require('../deliver/aifix').AiFix)(this); // AI 校验字体和排版：逐页新旧对比（v4.4）
    this.ptasks = new (require('../deliver/proctasks').ProcTasks)(this); // PPT 处理的任务：每个 PPT 一个，几步按顺序串行（v4.5）
    this.procFiles = new (require('../deliver/procfiles').ProcFiles)(this); // PPT 处理中用过的文件（v4.8）
    this.utags.init();
    this.trash = new (require('../base/trash').Trash)({ db: this.store.db, root: path.join(dataDir, 'recycle-bin'), log: this.log }); // 应用回收站（v3.24）
    this.trash.onChange = () => this.emit('trash', { count: this.trash.count() });
    this.registerTrashKinds();
    this.gs = new (require('../find/appindex').AppIndex)(this); // 全局搜索（v3.39）
    this.jobs = new (require('../base/jobs').Jobs)(this); // 异步任务中心（v3.34）
    this.craft = new (require('../refine/craft').Craft)(this); // 写作经验库：炼丹越多，生成的 PPT 越好（v3.40）
    this.last = new (require('../base/lastrun').LastRun)(this); // 相同内容默认显示上次结果（v3.39）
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
    require('../base/yieldy').setBusyProbe(() => this.perfCfg().yieldOnActivity !== false && this.userBusy());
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
    J.register('craft', { restart: () => this.craft.build() });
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
    J.register('pptProc', { max: 3, run: (a, h) => (a.task ? this.ptasks.work(a, h) : this.proc.runNow(a, h)) }); // 几个 PPT 同时处理，每个 PPT 内部一步一步来
    J.register('pptImport', { run: (a, h) => this.proc.runImport(a, h) });
    J.register('pptShots', { run: (a, h) => (a.fix ? this.fix.shots(a.fix, h) : this.proc.runShots(a, h)) });
    J.register('pptFix', { max: 2, run: (a, h) => this.fix.work(a, h) });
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

  close() { this.closed = true; clearTimeout(this.refreshTimer); if (this.mcp) this.mcp.close(); if (this.jobs) this.jobs.close(); clearInterval(this.schedTimer); clearInterval(this.statTimer); if (this.summary) this.summary.close(); this.store.close(); }
}

for (const P of PARTS) {
  for (const [to, from] of [[AgentService.prototype, P.prototype], [AgentService, P]]) {
    for (const k of Reflect.ownKeys(from)) {
      if (['constructor', 'prototype', 'length', 'name'].includes(k)) continue;
      if (Object.prototype.hasOwnProperty.call(to, k)) throw new Error(`AgentService 有两个 ${String(k)}`);
      Object.defineProperty(to, k, Object.getOwnPropertyDescriptor(from, k));
    }
  }
}

module.exports = { AgentService, DEFAULT_CONFIG, DOC_TYPES, localRoots };
