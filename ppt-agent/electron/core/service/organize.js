'use strict';
// 整理：标签、词条、相似分组、页面关联；资料变化后的后台重算（AgentService 的一部分，见 index.js）
const fs = require('fs');
const { fileConcepts, computeTags } = require('../organize/tagger');
const glossary = require('../base/glossary');
const { computeGroups, computePairs, normSlideTitle } = require('../organize/similarity');
const { slideKeywords, pageTags, computeLinks } = require('../organize/relations');
const { ticker } = require('../base/yieldy');

class Organize {
  /** 暂停后在空闲时补算标签 / 分组 / 关联（分片执行，不阻塞界面）；有任务在跑就等它结束 */
  kickLibraryRefresh(delay = 3000) {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      if (this.closed || !this.libraryDirty || this.runningSet.size || this.queue.length || this.refreshing || this.jobs.pending('pptImport')) return; // 还有文件在加入：等最后一份一起算
      this.libraryDirty = false;
      this.log.info('[资料库] 空闲时补算标签、相似分组与页面关联');
      this.refreshing = this.afterLibraryChange(this.log, '[资料库]').then(() => this.emit('library', { at: Date.now() }))
        .catch((e) => { this.libraryDirty = true; this.log.warn('后台补算失败', e); })
        .finally(() => { this.refreshing = null; if (this.libraryDirty && !this.closed) this.kickLibraryRefresh(); }); // 计算期间又有变化：再算一次
    }, delay);
  }

  /** 资料库变化后：重算标签/分类、相似分组、黑白底对应（异步任务，可暂停 / 强制关闭；关闭后标为未完成，可重新启动） */
  async afterLibraryChange(log = this.log, tag = '', taskId = null) {
    try {
      return await this.jobs.run('library', { title: taskId ? `任务 #${taskId} 解析后更新资料库` : '更新标签、相似分组与页面关联', args: {}, quiet: true }, (h) => { this.libJob = h; return this.libraryChangeRun(log, tag, taskId); });
    } catch (e) {
      if (!e.stopped) throw e;
      this.libraryRev = (this.libraryRev || 0) + 1; this.groupsCache = null; this.search.invalidate();
      if (this.libYield) { this.libYield = false; log.info(`${tag} 有新的解析任务，标签、分组与关联等它结束后再一起计算`); return null; }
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

  /** 启动时跳过的补算（v3.21）：手动执行页面关联补算 */
  computeRelationsNow() { if (this.running) throw new Error('有解析任务正在执行，结束后再试'); this.computeRelations().then(() => this.emit('library', { at: Date.now() })).catch((e) => this.log.warn('补算页面关联失败', e)); return true; }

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

  async rebuildAll() {
    this.log.info('重新计算标签、分组与对应关系');
    await this.afterLibraryChange();
  }

  /** 编辑标签：改名（含合并到已有标签）+ 颜色 / 说明，一次操作 */
  async tagEdit(name, patch = {}) {
    const to = String(patch.name || name).trim();
    if (to && to !== name) return this.utags.rename(name, to, patch);
    this.utags.saveDef(name, patch, `修改标签 ${name}`);
    return { title: `修改标签 ${name}` };
  }

  async tagBlock(names) { const r = await this.utags.block(names); const list = [...new Set(names || [])]; if (list.length) this.trash.put({ kind: 'tags', title: list.length === 1 ? `标签「${list[0]}」` : `${list.length} 个标签`, detail: list.slice(0, 30).join('、'), data: { names: list } }); return r; }
  tagFileRows(name) { const ids = this.utags.fileIdsOf(name); return ids.slice(0, 20000).map((id) => this.store.liteRow(this.store.q(`SELECT ${this.store.liteCols()} FROM files WHERE id = ?`).get(id))).filter(Boolean); }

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
}

module.exports = Organize;
