'use strict';
// 底座：设置、回收站登记、日志、意见反馈、内存 / 磁盘空间 / 用户操作时让路（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const os = require('os');
const { sendMail } = require('../base/mailer');
const logger = require('../base/logger');
const { ticker } = require('../base/yieldy');
const { DEFAULT_CONFIG } = require('./common');
const { fmtBytes } = require('../base/util');

/** PPT_Agent 设置合并（llm 子项单独合并） */
function mergeAgent(cur, patch) {
  const d = DEFAULT_CONFIG.pptAgent, c = cur || {}, p = patch || {};
  return { ...d, ...c, ...p, llm: { ...d.llm, ...(c.llm || {}), ...(p.llm || {}) }, scopes: (p.scopes || c.scopes || d.scopes).map(Number).filter(Boolean) };
}
/** 先写临时文件再改名：写到一半退出不会留下半个文件 */
function writeSafe(f, text) { const t = `${f}.tmp`; try { fs.writeFileSync(t, text); fs.renameSync(t, f); } catch { fs.rmSync(t, { force: true }); fs.writeFileSync(f, text); } }
const MIN_FREE_BYTES = 512 * 1024 * 1024; // 数据目录所在磁盘至少保留 512MB，低于时暂停解析任务
// 主动回收内存（内存超过上限时用）：运行时打开 gc 接口，10 秒内最多一次
let gcFn = null, gcAt = 0;
try { require('v8').setFlagsFromString('--expose_gc'); gcFn = require('vm').runInNewContext('gc'); } catch { gcFn = null; }
function forceGc() { if (gcFn && Date.now() - gcAt > 10000) { gcAt = Date.now(); try { gcFn(); } catch { /* ignore */ } } }
// 反馈接收地址只在主进程中使用，不传给界面
const FEEDBACK_TO = 'weber.liuweibo@huawei.com';

class System {
  loadConfig() {
    try {
      const c = this.readConfig();
      if (!c) return this.shareLlm(JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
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
      return this.shareLlm({ ...DEFAULT_CONFIG, ...c, watch: { ...DEFAULT_CONFIG.watch, ...(c.watch || {}) }, wheel: { ...DEFAULT_CONFIG.wheel, ...(c.wheel || {}) }, mail: { ...DEFAULT_CONFIG.mail, ...(c.mail || {}) }, split: { ...DEFAULT_CONFIG.split, ...(c.split || {}) }, plugins: { ...(c.plugins || {}), summary: { ...DEFAULT_CONFIG.plugins.summary, ...((c.plugins || {}).summary || {}) } } });
    } catch { return JSON.parse(JSON.stringify(DEFAULT_CONFIG)); }
  }

  /** config.json；读不出来（写到一半断电、文件损坏）时用上一次的备份 */
  readConfig() {
    for (const f of [this.configFile, `${this.configFile}.bak`]) {
      try { const c = JSON.parse(fs.readFileSync(f, 'utf8')); if (c && typeof c === 'object') { if (f !== this.configFile) this.log.warn('config.json 无法读取，已用备份恢复设置'); return c; } } catch { /* 试下一个 */ }
    }
    return null;
  }
  writeConfig() { try { JSON.parse(fs.readFileSync(this.configFile, 'utf8')); fs.copyFileSync(this.configFile, `${this.configFile}.bak`); } catch { /* 第一次保存，或当前文件已损坏：不覆盖备份 */ } writeSafe(this.configFile, JSON.stringify(this.config, null, 2)); }

  /**
   * 大模型设置跟着用户走（v4.9）：config.json 在数据目录里，换数据目录、把新版 exe 放到别的文件夹都会“变回以前的”。
   * 保存时在用户目录另存一份 llm.json（Key 仍是加密的），打开哪个数据目录都用最近保存的那份；llmAt = 保存时间。
   */
  shareLlm(c) {
    if (!this.userLlm) return c;
    const pa = mergeAgent(c.pptAgent), set = !!(pa.llm.baseURL && pa.llm.model); const own = c.llmAt || (set ? 1 : 0);
    let u = null; try { u = JSON.parse(fs.readFileSync(this.userLlm, 'utf8')); } catch { /* 还没有 */ }
    if (u && u.llm && u.at > own) return { ...c, llmAt: u.at, pptAgent: mergeAgent(pa, Object.fromEntries(['llm', 'allowNetwork', 'engine'].filter((k) => u[k] !== undefined).map((k) => [k, u[k]]))) };
    if (set && !u) this.keepLlm(pa, own);
    return c;
  }
  keepLlm(pa, at) { try { fs.mkdirSync(path.dirname(this.userLlm), { recursive: true }); writeSafe(this.userLlm, JSON.stringify({ at, llm: pa.llm, allowNetwork: !!pa.allowNetwork, ...(pa.engine ? { engine: pa.engine } : {}) }, null, 2)); } catch (e) { this.log.warn(`大模型设置没有同步到用户目录：${e.message}`); } }

  getConfig() {
    const pa = mergeAgent(this.config.pptAgent);
    const llm = { ...pa.llm, hasApiKey: !!pa.llm.apiKeyEnc };
    delete llm.apiKeyEnc; // API Key 不发给界面
    return { ...this.config, pptAgent: { ...pa, llm }, ai: this.ai ? this.ai.state() : null };
  }

  setConfig(patch) {
    if (patch && patch.pptAgent && patch.pptAgent.llm && !patch.__internal) { patch = { ...patch, pptAgent: { ...patch.pptAgent, llm: { ...patch.pptAgent.llm } } }; delete patch.pptAgent.llm.apiKeyEnc; delete patch.pptAgent.llm.apiKey; delete patch.pptAgent.llm.hasApiKey; }
    if (patch && patch.__internal) { patch = { ...patch }; delete patch.__internal; }
    const w0 = this.config.watch || DEFAULT_CONFIG.watch;
    const watch = { ...w0, ...(patch.watch || {}) };
    // 开启监测或修改时间点时，从“现在”开始计算下一次，避免立即补扫当天早已过去的时间点
    if (patch.watch && (watch.enabled !== w0.enabled || watch.time !== w0.time) && patch.watch.since === undefined) watch.since = Date.now();
    this.config = { ...this.config, ...patch, watch, wheel: { ...(this.config.wheel || DEFAULT_CONFIG.wheel), ...(patch.wheel || {}) }, mail: { ...(this.config.mail || DEFAULT_CONFIG.mail), ...(patch.mail || {}) }, split: { ...(this.config.split || DEFAULT_CONFIG.split), ...(patch.split || {}) }, perf: { ...DEFAULT_CONFIG.perf, ...(this.config.perf || {}), ...(patch.perf || {}) }, pptAgent: mergeAgent(this.config.pptAgent, patch.pptAgent), plugins: { ...(this.config.plugins || {}), ...(patch.plugins || {}), summary: { ...DEFAULT_CONFIG.plugins.summary, ...((this.config.plugins || {}).summary || {}), ...((patch.plugins || {}).summary || {}) } } };
    if (patch.mail) setImmediate(() => this.flushFeedback().catch(() => {}));
    const p = patch.pptAgent;
    if (p && (p.llm || p.allowNetwork !== undefined || p.engine)) { this.config.llmAt = Date.now(); if (this.userLlm) this.keepLlm(this.config.pptAgent, this.config.llmAt); }
    this.writeConfig();
    // 文档类型变化会影响是否关联 Word 内容：后台重算页面关联
    if (patch.docTypes && this.store) setImmediate(() => this.computeRelations().catch((e) => this.log.warn('重算页面关联失败', e)));
    this.log.info('配置已更新', { thumbnails: this.config.thumbnails });
    return this.getConfig();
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
    T.register('genHistory', { label: '挑选页面的生成记录', check: () => this.deck.hdb() });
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
        for (const g of d.gens || []) this.deck.hdb().prepare('UPDATE gen_history SET project_id = ? WHERE id = ? AND project_id = 1').run(d.id, g);
      },
    });
    T.register('workRun', { label: '工作记录' });
    T.register('panorama', { label: '全景图', check: () => this.pano.init() });
    T.register('convertHistory', { label: 'PPT 处理记录' });
    T.register('pptTask', { label: 'PPT 处理任务' });
    T.register('procFiles', { label: '上传过的文件' });
    T.register('pptFix', { label: 'AI 校验字体和排版记录' });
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

  /** 会重启程序的操作：有任务在进行时不能做（已暂停的可以，之后能继续） */
  assertIdle(what) {
    if (this.running) throw new Error(`有任务正在解析，请等待完成或取消后再${what}`);
    const j = this.jobs.liveRows().find((x) => ['running', 'pausing', 'stopping'].includes(x.status));
    if (j) throw new Error(`「${j.kindLabel}：${j.title}」还在进行，请等待完成或中止后再${what}`);
  }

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
}

module.exports = System;
