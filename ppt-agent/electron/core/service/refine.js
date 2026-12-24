'use strict';
// 炼知识：PPT_Agent 文档总结、LLMWiki 炼丹、全景图（AgentService 的一部分，见 index.js）
const { PptAgentHarness } = require('../refine/ppt_agent/harness');

class Refine {
  /** 智能总结：fileIds / taskIds（取这些任务的文档）/ all（全部已解析文档） */
  summaryStart({ fileIds = [], taskIds = [], all = false, force = false } = {}) {
    let ids = [...fileIds];
    if (all) ids = this.store.db.prepare("SELECT id FROM files WHERE status = 'parsed' ORDER BY id").all().map((r) => r.id);
    else if (taskIds.length) ids = [...new Set(taskIds.flatMap((t) => [...this.taskFileIds(t)]))];
    return this.summary.start(ids, { force });
  }

  /** 插件脚本：检查（试运行一次示例文档）；通过后才把“生效”打开 */
  async pluginCheck(patch = {}) {
    const cfg = { ...((this.config.plugins || {}).summary || {}), ...patch };
    const r = await require('../refine/ppt_agent/scriptRunner').check(cfg);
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

  /** 保存 PPT_Agent 设置；apiKey 为明文时加密保存（空字符串 = 清除） */
  pptAgentSetConfig(patch = {}) {
    // v3.20：明文 Key → 加密、丢弃界面传来的 apiKeyEnc / hasApiKey，统一由通用模块 agent-model 处理
    const { patch: p, keyChanged } = require('../agent-model').sanitizePatch(this.ai.llm, patch);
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

  /** 炼丹与体检 / 修复会读写同一批页面：一个没做完时不能开始另一个（v3.39） */
  wikiFree() { if (this.wiki.job) throw new Error('炼丹正在进行中，完成后再继续'); if (this.wiki.fixing) throw new Error('正在修复 Wiki，完成后再继续'); if (this.wiki.linting) throw new Error('体检正在进行中，完成后再继续'); }

  wikiIngest(opts = {}) {
    this.wikiFree();
    this.wiki.ingest(opts).then((r) => this.emit('notice', { kind: 'info', cat: 'LLMWiki', label: '查看 LLMWiki', msg: `${r.cancelled ? '炼丹已中止' : '炼丹完成'}：新增 / 更新 ${r.ok} 份资料${r.failed ? `，失败 ${r.failed} 份` : ''}${r.removed ? `，移除 ${r.removed} 份` : ''}`, link: { type: 'view', view: { type: 'llmwiki' } } }))
      .catch((e) => { this.log.warn('[LLMWiki] 炼丹失败', e); this.emit('notice', { kind: 'error', cat: 'LLMWiki', msg: `炼丹失败：${e.message}` }); });
    return this.wiki.state();
  }

  wikiQueueFiles(key) { const it = this.wiki.queueItems().find((x) => x.key === key); return (it ? it.ids : []).slice(0, 20000).map((id) => this.store.liteRow(this.store.q(`SELECT ${this.store.liteCols()} FROM files WHERE id = ?`).get(id))).filter(Boolean); }

  wikiIngestQueue() {
    this.wikiFree();
    this.wiki.ingestQueue().then((r) => this.emit('notice', { kind: 'info', cat: 'LLMWiki', label: '查看 LLMWiki', msg: `${r.cancelled ? '炼丹已中止' : '队列炼化完成'}：新增 / 更新 ${r.ok} 份资料${r.failed ? `，失败 ${r.failed} 份` : ''}`, link: { type: 'view', view: { type: 'llmwiki' } } }))
      .catch((e) => this.emit('notice', { kind: 'error', cat: 'LLMWiki', msg: `炼丹失败：${e.message}` }));
    return this.wiki.state();
  }

  wikiFileBrief(id) { const f = this.store.getFile(Number(id)); return f ? { id: f.id, name: f.name, path: f.path, kind: f.kind, slide_count: f.slide_count, status: f.status, wiki: this.wiki.slugOf(f.id) } : null; }
  wikiPendingFiles() { return this.wiki.pendingIds().slice(0, 20000).map((id) => this.store.liteRow(this.store.q(`SELECT ${this.store.liteCols()} FROM files WHERE id = ?`).get(id))).filter(Boolean); }
  wikiArchive(id, on) { return this.wiki.archiveThread(id, on !== false); }
  async wikiLint() { if (!this.wiki.linting) this.wikiFree(); return this.wiki.lint(); }
  async wikiFix(kinds) { this.wikiFree(); this.wiki.fixing = true; try { return await this.wiki.fix(kinds || []); } finally { this.wiki.fixing = false; } }
  async panoBuild(o = {}) { const p = await this.pano.build(o); if (p && o.mode !== 'arch') this.last.save('pano', { topic: p.topic }, p.id); return p; }
}

module.exports = Refine;
