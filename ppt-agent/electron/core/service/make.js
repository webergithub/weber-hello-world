'use strict';
// 做 PPT：工作模式、智能生成（AgentService 的一部分，见 index.js）
const logger = require('../base/logger');
const gen = require('../make/generate');

class Make {
  workStart(o) { return this.work.step('start', (o || {}).runId, o || {}); }
  async workTemplateInfo(file) { const pb = require('../make/pptbuild'); return pb.analyzeTemplate(file, { maxSlides: 200 }); }
  async workOutline(file) { return require('../make/pptbuild').outline(file); }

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

  /** 智能生成第一步：把选择的页面生成新 PPT（保持原样）；sections = { 页面 id: 节名 }（v3.19：同一组的页面放在同一节） */
  generateDeck(slideIds, outPath, { sections = null } = {}) { return this.exportSlides(slideIds, outPath, { includeNotes: true, sections }); }

  /** 智能生成第二步：把生成的新 PPT 统一为白底 / 黑底，另存为 *_白底 / *_黑底（生成的 PPT 与原 PPT 都不改） */
  async unifyDeck(pptPath, slideIds, theme) {
    if (theme !== 'light' && theme !== 'dark') throw new Error('请选择统一为白底或黑底');
    const byId = new Map(this.store.getSlides(slideIds || []).map((s) => [s.id, s]));
    // 生成时 Word / PDF 页面会被跳过：只按 PPT 页面的顺序对应新 PPT 的每一页，底色沿用资料库中源页面的（有截图时比重新解析准）
    const pages = (slideIds || []).map((id) => byId.get(id)).filter((x) => x && ((this.store.getFile(x.file_id) || {}).kind || 'ppt') === 'ppt');
    const r = await this.proc.run({ items: [{ path: pptPath, themes: pages.map((x) => x.theme) }], convert: { direction: theme === 'light' ? 'toLight' : 'toDark' } });
    return r.rows[0];
  }

  genHistorySave(h = {}) { const { last, ...x } = h || {}; const id = this.deck.historySave(x); if (last && id) this.last.save('deck', last, id); return id; }
}

module.exports = Make;
