'use strict';
// 交付：导出 PPT / Markdown、PPT 处理记录与转换规则、讲解词生成 / 翻译 / 写回（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const logger = require('../base/logger');
const { writeNotes, writeNotesBatch } = require('../deliver/noteswriter');
const { exportPptx, exportMarkdown } = require('../deliver/exporter');
const { normalizeRules } = require('../deliver/converter');

const LANG_NAMES = { zh: '中文', en: 'English', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', ru: 'Русский', pt: 'Português', it: 'Italiano', ar: 'العربية', th: 'ไทย', vi: 'Tiếng Việt', id: 'Bahasa Indonesia', ms: 'Bahasa Melayu', tr: 'Türkçe', nl: 'Nederlands', pl: 'Polski', hi: 'हिन्दी' };
const LANG_TAGS = { zh: 'zh-CN', en: 'en-US', ja: 'ja-JP', ko: 'ko-KR', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', ru: 'ru-RU', pt: 'pt-BR', it: 'it-IT', ar: 'ar-SA', th: 'th-TH', vi: 'vi-VN', id: 'id-ID', ms: 'ms-MY', tr: 'tr-TR', nl: 'nl-NL', pl: 'pl-PL', hi: 'hi-IN' };

class Deliver {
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
    const { exportMd } = require('../deliver/mdexport');
    const r = await exportMd(groups, { ...opts, onProgress: (done, total) => { h.update(done, total); this.emit('mdExport', { done, total }); } });
    log.info(`导出 Markdown（${{ one: '合并为一份', file: '每个文件一份', page: '每页一份' }[r.mode]}）：${groups.length} 个文件 ${r.pages} 页 → ${r.path}，用时 ${Date.now() - t0}ms`);
    return { ...r, files: r.files.length, fileCount: groups.length };
  }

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

  /** archived = 只列已归档的；否则只列没归档的 */
  convertHistory(archived = false) {
    return this.store.db.prepare(`SELECT id, at, ms, out_path, slides, to_light, to_dark, keep, sources, size, verify_ok, verify_total, file_id, json_extract(result, '$.ops') AS ops, json_extract(result, '$.runs') AS runs, json_extract(result, '$.processed') AS processed, json_extract(result, '$.translate.name') AS lang, json_extract(result, '$.layout.fixed') AS fixed, json_extract(result, '$.layout.left') AS overflow FROM convert_history WHERE archived IS ${archived ? 'NOT NULL' : 'NULL'} ORDER BY id DESC LIMIT ${archived ? 5000 : 500}`).all()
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

  /** 生成讲解词（v3.24）：页面 Markdown → 初稿与关键词 → 检索 LLMWiki → 按讲解技能整合，结果写入“生成讲解词”（notes_ai），不改原 PPT */
  async generateNotes(id, opts = {}) {
    const e = this.ai.engine();
    if (!e.ok) throw new Error(`生成讲解词需要大模型：${e.reason}`);
    const progressId = opts.progressId;
    const r = await this.notesGen.generate(id, { ...opts, onStep: progressId ? (x) => this.emit('notesGen', { progressId, slideId: id, step: x }) : null });
    return { text: r.text, source: r.model, record: r };
  }

  notesGenFile(fileId, opts) {
    const e = this.ai.engine();
    if (!e.ok) throw new Error(`生成讲解词需要大模型：${e.reason}`);
    const p = this.notesGen.generateFile(fileId, opts || {}); // 重复启动 / 没有页面等在这里同步抛出
    if (p.reused) return p; // 内容都没变：沿用上次的结果
    p.catch((err) => this.log.warn(`[讲解词] 整份生成出错：${err.message}`)); // 进度与结果经 notesGen 事件推送
    return this.notesGen.jobState();
  }

  notesSkillDir() { fs.mkdirSync(this.notesGen.skills.root, { recursive: true }); return this.notesGen.skills.root; }
  /** 讲解词的三个版本：orig 原讲解词、ai 生成讲解词、final 修正讲解词（当前采用的版本） */
  notesVariant(s, variant) { return variant === 'orig' ? s.notes_orig || '' : variant === 'ai' ? s.notes_ai || '' : s.notes || ''; }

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
}

module.exports = Deliver;
