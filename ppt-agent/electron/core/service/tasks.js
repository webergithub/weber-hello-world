'use strict';
// 任务：添加、排队、开始 / 暂停 / 继续 / 停止、定时监测、总任务与子任务、进度与剩余时间、目录树（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { splitFiles } = require('../collect/splitter');
const { KIND_OF, localRoots } = require('./common');

class Tasks {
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

  static nextSlot(time, now = Date.now()) { const s = Tasks.lastSlot(time, now); const d = new Date(s); d.setDate(d.getDate() + 1); return d.getTime(); }

  watchInfo() {
    const w = this.config.watch;
    const tasks = this.store.listTasksLite().filter((t) => t.watch);
    return { ...w, next: w.enabled ? Tasks.nextSlot(w.time) : null, tasks: tasks.map((t) => ({ id: t.id, name: t.name, dir: t.dir, status: t.status, last_watch_at: t.last_watch_at, watch_summary: t.watch_summary, finished_at: t.finished_at, neverRun: !t.run_started })) };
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
    const slot = Tasks.lastSlot(w.time, now);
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
          // 后台重算让路（v4.4）：停下它，任务结束后再一起算；不让新任务等几分钟，也避免两次全库计算交叉
          if (this.libJob && !this.libJob.cancelled) { this.libraryDirty = true; this.libYield = true; this.libJob.hide = true; this.libJob.stop(); }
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

  // 任务状态事件只带轻量字段（不含 scan_list），并附上队列信息，界面各处用同一份数据
  emitTask(id, extra = {}) {
    const t = this.store.getTaskLite(id) || { id };
    this.emit('task', { ...t, running: this.runningSet.has(id), queued: this.queue.includes(id), queuePos: this.queue.indexOf(id) + 1, eta: this.etaFor(t), ...extra });
    // 子任务变化时同步刷新总任务（数量合计与统一状态）
    if (t.parent_id && !extra.noParent) this.refreshParent(t.parent_id);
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
}

module.exports = Tasks;
