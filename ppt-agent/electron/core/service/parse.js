'use strict';
// 解析：扫描目录、去重、解析页面、截图、入库；页面图片从原文件按需读取；修复乱码（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('../base/logger');
const { parsePptx, quickProps } = require('../collect/pptx');
const { parseDocx } = require('../collect/docx');
const { parsePdf, quickPdfProps } = require('../collect/pdf');
const { slideToMd, docToMd } = require('../collect/markdown');
const { tokenize, detectLang } = require('../base/textproc');
const { hashVector, mean } = require('../base/vectors');
const { fileTerms } = require('../organize/tagger');
const { slideKeywords } = require('../organize/relations');
const { imageLuminance } = require('../collect/image');
const { ticker } = require('../base/yieldy');
const { fixMojibake, fixParsed } = require('../base/textfix');
const { DOC_TYPES, KIND_OF, DEFAULT_CONFIG } = require('./common');
const { fmtBytes } = require('../base/util');

const ZH_COLL = new Intl.Collator('zh');
const FORMAT_NAME = { ppt: 'PPTX', word: 'DOCX', pdf: 'PDF' };
const LEGACY = new Set(Object.values(DOC_TYPES).flatMap((t) => t.legacy));
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '$recycle.bin', 'recycler', 'system volume information', 'windows', 'windows.old', '$windows.~bt', '$windows.~ws', '$winreagent',
  'program files', 'program files (x86)', 'programdata', 'appdata', 'msocache', 'recovery', 'perflogs', 'config.msi', 'intel', 'amd', 'nvidia',
  '.cache', '.trash', '.npm', '.gradle', '.m2', '.cargo', '.rustup', '.conda', 'anaconda3', 'miniconda3', 'site-packages', '__pycache__']);
// 全盘扫描时跳过的系统路径（Linux / macOS）
const SKIP_ROOT_PATHS = ['/proc', '/sys', '/dev', '/run', '/snap', '/boot', '/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32', '/etc', '/var/lib', '/var/cache', '/var/log', '/opt/pw-browsers',
  '/System', '/Library', '/private', '/Applications', '/cores', '/Volumes/Recovery'];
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

class Parse {
  enabledExts() {
    const types = (this.config.docTypes && this.config.docTypes.length ? this.config.docTypes : ['ppt']).filter((k) => DOC_TYPES[k]);
    return new Set(types.flatMap((k) => DOC_TYPES[k].exts));
  }

  docTypes() { return Object.entries(DOC_TYPES).map(([key, t]) => ({ key, label: t.label, exts: t.exts })); }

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
  }

  fingerprint(name, size, mtime, author) {
    return crypto.createHash('sha1').update(`${name}|${size}|${Math.floor(mtime / 1000)}|${author || ''}`).digest('hex');
  }

  async processFile(taskId, file, engines, log, tag, { force = false, shots = true, isCancelled = () => false } = {}) {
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
      if (kind === 'ppt' && shots && this.config.thumbnails !== 'off') {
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

  /**
   * 把本工具生成的文件（转换结果等）解析进资料库，归入同名的固定任务。
   * v4.4：只做这一份文件的解析与入库（很快）。以前在这里等 Office 截图和全库的标签 / 分组 / 关联重算，资料多时要几分钟，看起来像卡死；
   * 现在截图由调用方补（applyShots），全库重算在空闲时合并成一次（kickLibraryRefresh）。
   */
  async importOutput(file, taskName, { isCancelled } = {}) {
    let task = this.store.listTasksLite().find((t) => t.name === taskName && t.dir === '（本工具生成）');
    const id = task ? task.id : this.store.createTask('（本工具生成）', taskName);
    const log = logger.child('task');
    const engines = await this.office.detect();
    const r = await this.processFile(id, file, engines, log, `[任务#${id}]`, { force: true, shots: false, isCancelled });
    const counts = this.store.db.prepare("SELECT SUM(action = 'parsed') p, SUM(action = 'failed') f FROM task_files WHERE task_id = ?").get(id);
    this.store.updateTask(id, { status: 'done', total: (counts.p || 0) + (counts.f || 0), parsed: counts.p || 0, failed: counts.f || 0, finished_at: Date.now(), message: `本工具生成的文件，共 ${counts.p || 0} 个` });
    this.search.invalidate();
    this.libraryRev = (this.libraryRev || 0) + 1; this.groupsCache = null;
    this.libraryDirty = true; this.kickLibraryRefresh();
    this.emitTask(id); this.emit('library', { at: Date.now() });
    const f = this.store.fileByPath(file);
    if (r !== 'parsed' || !f) throw new Error((f && f.error) || '文件无法解析');
    return { fileId: f.id, slideIds: this.store.slidesOf(f.id).map((x) => x.id) };
  }

  /** 用已经生成好的截图（thumbs 下的相对路径，按页码顺序）补上资料库文件的页面截图，并按截图校正黑白底 */
  async applyShots(fileId, images, engine) {
    const f = this.store.getFile(fileId);
    const slides = f && f.status === 'parsed' ? this.store.slidesOf(fileId) : [];
    if (!slides.length || images.length !== slides.length) return false;
    const key = f.meta && f.meta.mediaKey; if (!key) return false;
    const dir = path.join(this.thumbDir, key); fs.mkdirSync(dir, { recursive: true });
    const set = this.store.db.prepare('UPDATE slides SET thumb = ?, theme = ? WHERE id = ?');
    let dark = 0; const list = [];
    for (const s of slides) {
      const to = path.join(dir, `slide-${s.idx}.png`);
      fs.copyFileSync(path.join(this.thumbDir, images[s.idx - 1]), to);
      const lum = await borderLuminance(to).catch(() => null);
      const theme = lum == null ? s.theme : lum < 0.3 ? 'dark' : 'light';
      if (theme === 'dark') dark++;
      list.push(`${key}/slide-${s.idx}.png`); set.run(list[list.length - 1], theme, s.id);
    }
    const k = dark / slides.length;
    this.store.updateFile(fileId, { preview: { engine, images: list }, theme: k >= 0.6 ? 'dark' : k <= 0.4 ? 'light' : 'mixed', dark_slides: dark, light_slides: slides.length - dark });
    this.emit('library', { at: Date.now() });
    return true;
  }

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
      const { openZip } = require('../base/zip');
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
}

module.exports = Parse;
