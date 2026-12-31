'use strict';
// 资料库：文件与页面的清单和详情、分批读取、分类、打开记录、改文字、移到回收站（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('../base/logger');
const { docToMd } = require('../collect/markdown');
const { tokenize } = require('../base/textproc');

/** 移动文件（跨磁盘时复制后删除） */
function moveFileSafe(from, to) {
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

class Library {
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
  taskDetailPage(arg = {}) { return this.pagedOut(arg, async () => { const d = await this.taskDetail(arg.id); if (!d) return { rows: [], head: { _null: true } }; const { files, ...head } = d; return { rows: files, head: { ...head, _rows: 'files' } }; }); }
  groupsPage(arg = {}) { return this.pagedOut(arg, async () => ({ rows: (await this.snap('groups', { sort: arg.sort, order: arg.order, taskId: arg.taskId || null }, arg.snap)).data, weight: (g) => g.members.length + 1 })); }
  analyticsPage(arg = {}) { return this.pagedOut(arg, async () => { const { files, ...head } = await this.analytics({ force: arg.force || arg.snap === 'refresh' }); return { rows: files || [], head: { ...head, _rows: 'files' } }; }); }
  wikiSourcesPage(arg = {}) { return this.pagedOut(arg, () => this.wiki.sourcesList()); }
  summaryListPage(arg = {}) { return this.pagedOut(arg, () => this.summary.list()); }
  craftPagesPage(arg = {}) { return this.pagedOut(arg, () => this.craft.list()); }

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

  recordView(fileId, kind = 'view') { try { this.store.addView(fileId, kind); } catch { /* ignore */ } }
  recordOpenPath(p) { const f = this.store.fileByPath(p); if (f) this.recordView(f.status === 'duplicate' && f.dup_of ? f.dup_of : f.id, 'open'); }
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
}

module.exports = Library;
