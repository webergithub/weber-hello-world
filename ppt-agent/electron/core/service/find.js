'use strict';
// 找与问：智能搜索、搜索历史、推荐词（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const logger = require('../base/logger');

class Find {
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
        if (file) { r.files.push({ file: { ...file, terms: undefined }, mainLang: this.search.mainLang(file), tier: 4, tierLabel: '总结命中', nameScore: 0, tagScore: 0, contentScore: 0, hits: 0, matched: h.matched, summary: h.md_path, summaryHit: true }); have.add(h.file_id); }
      }
    } catch (e) { this.log.warn('关联文档总结失败', e); }
    if (opts.record !== false) { r.historyId = this.recordSearch(q, opts, useLlm, r); if (r.historyId) this.last.save('search', { q, taskIds: opts.taskIds, useLlm: opts.useLlm }, r.historyId); }
    return r;
  }

  async ragAnswer(q, ids) { const r = await this.search.answer(q, ids); if (r && r.text) this.last.save('answer', { q, ids }, r); return r; }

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
}

module.exports = Find;
