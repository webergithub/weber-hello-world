'use strict';
// v3.35 工作模式 · 先查资料再写（WorkAgent 的方法）：
//   对 plan.md 中有提示词 / 检索词的每一页，由程序保证执行检索（不靠大模型自觉）：
//   内部 = 企业 Wiki + 资料库页面（排除上传的模板本身）；外部 = 联网搜索 + 读取网页（只在“允许工作模式联网搜集”打开且填写了搜索地址时）；
//   取出与检索词相关的段落，去重，编号 S页-序号 写进 资料.md（可手工增删）；再由大模型核对缺口，换检索词补查一轮。
// 撰写时把本页资料连同案例写法、槽位容量一起交给大模型，交稿由 workinsight.pageIssues 校验，不合格退回修改（最多两次）。
const fs = require('fs');
const path = require('path');
const wp = require('./workplan');
const wi = require('./workinsight');
const agent = require('./agent-model/agent-loop.cjs');
const { one } = wi;

const PER_PAGE = 12; // 每页资料条数上限
const uniq = (a) => a.filter((x, i) => x && a.findIndex((y) => wi.flat(y) === wi.flat(x)) === i);

const methods = {
  /** 工作中是否走“提示词 → 检索 → 作答”：plan.md 里有提示词或检索词 */
  needResearch(pg) { return !!((pg.prompts || []).length || (pg.queries && (pg.queries.internal.length || pg.queries.external.length))); },
  /** 摘要 / 封面 / 目录没写检索词时不单独检索（用其他页的资料） */
  toSearch(pg) { return !!(pg.queries && (pg.queries.internal.length || pg.queries.external.length)) || !wi.isLate(pg); },
  webReady() { const c = this.cfg(); return !!(c.allowWeb && c.searchUrl); },
  /** 资料.md → { byPage: Map(页码 → { items, gaps }), text } */
  research(r) {
    const text = this.readDoc(r, 'research');
    const x = wi.parseResearchMd(text);
    return { text, pages: x.pages, byPage: new Map(x.pages.map((p) => [p.no, p])) };
  },
  async pipeResearch(runId, { pages = null, redo = true } = {}) {
    const r = this.row(runId);
    if (!r) throw new Error('工作记录不存在');
    const { plan, warnings } = wp.parsePlanMd(this.readDoc(r, 'plan'));
    if (!plan.pages.length) throw new Error(warnings[0] || 'plan.md 中没有页面');
    const only = Array.isArray(pages) && pages.length ? new Set(pages.map(Number)) : null;
    const have = this.research(r).byPage;
    const list = plan.pages.filter((p) => this.needResearch(p) && this.toSearch(p) && (!only || only.has(p.no)) && (redo || only || !have.has(p.no)));
    if (!list.length) throw new Error('plan.md 中没有需要检索的页（在页面下写“- 检索：”或“- 提示词：”）');
    const back = r.stage === 'content' || r.stage === 'done' ? r.stage : 'plan';
    return this.runJob(runId, 'research', `检索资料 ${list.length} 页`, async (ctx, job) => {
      if (!only) this.backupDoc(r, 'research');
      const s = await this.collect(r, plan, list, { ctx, job, base: 0, total: list.length });
      return { status: 'review', stage: back, reason: job.cancel ? 'cancelled' : 'completed', answer: `${job.cancel ? '已中止：' : ''}资料.md 已更新：${s.pages} 页、内部 ${s.internal} 条、外部 ${s.external} 条${s.gaps ? `，仍缺 ${s.gaps} 项` : ''}${s.internal + s.external ? '' : '。没有检索到相关资料，可在 资料.md 中手工补充'}。` };
    }, { pages, redo });
  },
  /** 逐页检索并写 资料.md；→ 统计 */
  async collect(r, plan, list, { ctx, job, base = 0, total = list.length }) {
    const st = { pages: 0, internal: 0, external: 0, gaps: 0 };
    const web = this.webReady();
    if (!web && list.some((p) => p.queries && p.queries.external.length)) {
      const c = this.cfg();
      ctx.push({ type: 'stage', stage: 'research', level: 'warn', text: c.allowWeb ? '没有填写搜索地址，只检索内部资料（工作模式设置 → 搜索地址）' : '没有允许联网搜集，只检索内部资料（工作模式设置 → 允许联网）' });
    }
    const cache = this.researchCache = new Map(); // 同一份工作里各页共用：同样的检索词、网页不重复请求
    for (let i = 0; i < list.length; i++) {
      if (!(await job.h.gate()) || job.cancel) break;
      const pg = list[i];
      this.progress(job, base + i, total, `检索第 ${pg.no} 页的资料（${i + 1}/${list.length}）：${one(pg.title, 30)}`);
      const t1 = Date.now();
      try {
        const res = await this.collectPage(r, plan, pg, { ctx, job, web, cache });
        const text = wi.replaceResearch(this.readDoc(r, 'research'), { no: pg.no, title: pg.title, items: res.items, gaps: res.gaps }, { title: plan.title, subject: plan.subject });
        this.writeDoc(r, 'research', text);
        const n = (k) => res.items.filter((x) => x.kind === k).length;
        st.pages++; st.internal += n('内部'); st.external += n('外部'); st.gaps += res.gaps.length;
        ctx.push({ type: 'research', no: pg.no, title: pg.title, ok: res.items.length > 0, internal: n('内部'), external: n('外部'), gaps: res.gaps, ms: Date.now() - t1, detail: [...res.log, '', ...res.items.map((x) => `[${x.id}] ${x.kind} · ${one(x.title, 80)}${x.ref ? `｜${one(x.ref, 120)}` : ''}`)].join('\n') });
      } catch (e) {
        if (job.cancel) break;
        ctx.push({ type: 'research', no: pg.no, title: pg.title, ok: false, internal: 0, external: 0, gaps: [], ms: Date.now() - t1, error: one(e.message, 300) });
        this.svc.log.warn(`[工作] #${r.id} 第 ${pg.no} 页检索失败：${e.message}`);
      }
      ctx.save();
    }
    this.researchCache = null;
    return st;
  },
  async collectPage(r, plan, pg, { ctx, job, web, cache }) {
    const subject = plan.subject || '';
    const items = []; const log = []; const used = { internal: [], external: [] };
    const keep = ((this.research(r).byPage.get(pg.no) || {}).items || []).filter((x) => x.kind === '补充'); // 用户手工补充的资料保留
    let q = pg.queries && (pg.queries.internal.length || pg.queries.external.length) ? pg.queries : wi.heuristicQueries(pg, subject);
    const add = (x) => {
      const k = wi.flat(x.ref || x.title);
      const same = items.find((y) => wi.flat(y.ref || y.title) === k);
      if (same) { if (x.text && !wi.flat(same.text).includes(wi.flat(x.text).slice(0, 60))) same.text = one2(`${same.text}\n${x.text}`, 2200); return; }
      items.push(x);
    };
    const round = async (qs, limitI, limitE) => {
      const iq = uniq(qs.internal || []).filter((x) => !used.internal.includes(x)).slice(0, limitI);
      const eq = web ? uniq(qs.external || []).filter((x) => !used.external.includes(x)).slice(0, limitE) : [];
      used.internal.push(...iq); used.external.push(...eq);
      const hasRefs = this.refList(r).some((x) => x.use === 'data'); let nR = 0;
      for (const k of iq) {
        if (job.cancel) throw new Error('已中止');
        if (hasRefs) for (const x of await this.searchRefs(r, k, subject)) { add(x); nR++; } // v3.36 用户附上的资料
        for (const x of await this.searchInside(r, k, subject, cache, log)) add(x);
      }
      if (hasRefs && iq.length) log.push(`参考附件：命中 ${nR} 处`);
      const lists = await Promise.all(eq.map((k) => this.searchOutside(r, k, subject, { cache, log, signal: job.abort.signal })));
      for (const l of lists) for (const x of l) add(x);
    };
    await round(q, 5, 5);
    // 缺口：大模型逐条核对提示词，换检索词补查一轮
    let gaps = [];
    if ((pg.prompts || []).length && used.internal.length + used.external.length) {
      const ask = async () => { const res = await this.svc.ai.require('workGap', { subject, title: pg.title, prompts: pg.prompts, used: [...used.internal, ...used.external], evidence: wi.evidenceText(items.concat(keep), 14000, subject) }, { signal: job.abort.signal, timeoutMs: 120000 }); return this.svc.ai.parseJson(res.text) || {}; };
      try {
        let j = await ask();
        const nq = { internal: arr(j.queries && j.queries.internal), external: arr(j.queries && j.queries.external) };
        if (arr(j.missing).length && (nq.internal.length || nq.external.length)) {
          const n0 = items.length;
          log.push(`补查：${arr(j.missing).join('；')}`);
          await round(nq, 3, 3);
          if (items.length > n0) j = await ask();
        }
        gaps = arr(j.missing).slice(0, 8);
      } catch (e) { if (job.cancel) throw new Error('已中止'); log.push(`核对资料缺口失败：${e.message}`); }
    }
    // 排序：相关度；内外部都要留位置
    const inn = items.filter((x) => x.kind === '内部').sort((a, b) => b.score - a.score), ext = items.filter((x) => x.kind === '外部').sort((a, b) => b.score - a.score);
    const nE = Math.min(ext.length, Math.max(PER_PAGE / 2, PER_PAGE - inn.length));
    const out = [...inn.slice(0, PER_PAGE - nE), ...ext.slice(0, nE), ...keep];
    out.forEach((x, i) => { x.id = `S${pg.no}-${i + 1}`; });
    return { items: out, gaps, log };
  },
  /** 内部：Wiki 资料 + 资料库页面（不含上传的模板本身） */
  async searchInside(r, query, subject, cache, log) {
    const key = `i|${query}`;
    if (cache.has(key)) return cache.get(key);
    const out = []; const ts = wi.terms(query);
    // 企业资料多是方案与别的项目：检索词中的洞察对象名不出现也可能有用（同类做法），去掉对象名再算一次相关度
    const bare = subject ? query.split(subject).join(' ').trim() : query; const tb = wi.terms(bare);
    const rate = (t) => Math.max(wi.score(t, ts), tb.length ? wi.score(t, tb) * 0.9 : 0);
    const self = new Set([r.template_name, path.basename(this.tplPath(r) || '')].map((x) => wi.flat(x)));
    let nW = 0, nL = 0;
    try {
      const list = await this.svc.wiki.retrieve(query, 5);
      if (bare && bare !== query) for (const x of await this.svc.wiki.retrieve(bare, 5)) if (!list.some((y) => y.slug === x.slug)) list.push(x);
      for (const x of list) {
        if (nW >= 5) break;
        if (self.has(wi.flat(x.title)) || self.has(wi.flat(`${x.title}.pptx`))) continue;
        const text = `${x.summary || ''}\n${(x.points || []).slice(0, 10).map((p) => `- ${p}`).join('\n')}`.trim();
        const v = Math.max(rate(`${x.title} ${text}`), subject ? wi.score(`${x.title} ${text}`, wi.terms(subject)) * 0.8 : 0);
        if (!text || v < 0.25) continue;
        out.push({ kind: '内部', title: `Wiki：${x.title}`, ref: x.slug, query, text, score: v + 0.1 }); nW++;
      }
    } catch (e) { log.push(`Wiki 检索失败（${query}）：${e.message}`); }
    try {
      const all = [];
      for (const k of bare && bare !== query ? [query, bare] : [query]) {
        const s = await this.svc.searchQuery(k, { slideLimit: 40, record: false, useLlm: false });
        for (const x of [...(s.slides.light || []), ...(s.slides.dark || []), ...(s.slides.word || []), ...(s.slides.pdf || [])].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 14)) if (!all.some((y) => y.id === x.id)) all.push(x);
      }
      const files = new Map();
      for (const sl of this.svc.store.getSlides(all.map((x) => x.id), true)) {
        if (nL >= 6) break;
        if (!files.has(sl.file_id)) files.set(sl.file_id, this.svc.store.getFile(sl.file_id) || {});
        const f = files.get(sl.file_id);
        if (self.has(wi.flat(f.name))) continue;
        const text = one2(`${sl.text || ''}${sl.notes ? `\n讲解词：${sl.notes}` : ''}`, 900);
        const v = rate(`${f.name} ${sl.title} ${text}`);
        if (text.length < 15 || v < 0.3) continue;
        out.push({ kind: '内部', title: `《${f.name}》第 ${sl.idx} 页${sl.title ? `：${one(sl.title, 50)}` : ''}`, ref: `资料库《${f.name}》第 ${sl.idx} 页`, query, text, score: v }); nL++;
      }
    } catch (e) { log.push(`资料库检索失败（${query}）：${e.message}`); }
    log.push(`内部“${query}”：Wiki ${nW} 条、资料库 ${nL} 页`);
    cache.set(key, out.map((x) => ({ ...x })));
    return out;
  },
  /** 外部：搜索 → 按标题 / 摘要筛掉不相关的 → 读取前几个网页，取相关段落 */
  async searchOutside(r, query, subject, { cache, log, signal }) {
    const key = `e|${query}`;
    if (cache.has(key)) return cache.get(key);
    const c = this.cfg();
    const opts = { fetchImpl: (u, init) => (this.svc.ai.llm.fetchImpl || globalThis.fetch)(u, init), searchUrl: c.searchUrl, onLog: (t) => this.svc.log.info(`[工作] #${r.id} ${t}`) };
    const ts = wi.terms(query), sj = wi.terms(subject);
    const ctx = { signal: signal || new AbortController().signal };
    const out = [];
    try {
      const res = await agent.webSearchTool(opts).execute({ query, limit: 8 }, ctx);
      const found = ((res.meta && res.meta.results) || []).map((x) => ({ ...x, v: wi.score(`${x.title} ${x.snippet} ${x.url}`, ts) + (sj.length ? wi.score(`${x.title} ${x.snippet}`, sj) * 0.6 : 0) })).filter((x) => x.v >= 0.3).sort((a, b) => b.v - a.v);
      const top = found.slice(0, 3);
      const pages = await Promise.all(top.map(async (x) => {
        const k = `u|${x.url}`;
        if (!cache.has(k)) cache.set(k, agent.webFetchTool({ ...opts, maxChars: 60000 }).execute({ url: x.url }, ctx).then((p) => (p.isError ? '' : String(p.content || ''))).catch((e) => { log.push(`读取失败 ${one(x.url, 80)}：${one(e.message, 80)}`); return ''; }));
        const body = wi.passages(await cache.get(k), query, { subject });
        const text = [x.snippet, body].filter(Boolean).join('\n');
        return text.length < 20 || (!body && x.v < 0.6) ? null : { kind: '外部', title: one(x.title, 120), ref: x.url, query, text, score: x.v + (body ? 0.2 : 0) };
      }));
      out.push(...pages.filter(Boolean));
      for (const x of found.slice(3, 6)) if (x.snippet && x.snippet.length > 40) out.push({ kind: '外部', title: one(x.title, 120), ref: x.url, query, text: x.snippet, score: x.v - 0.2 });
      log.push(`外部“${query}”：找到 ${((res.meta && res.meta.results) || []).length} 条，相关 ${found.length} 条，读取 ${pages.filter(Boolean).length} 个网页`);
    } catch (e) { if (signal && signal.aborted) throw new Error('已中止'); log.push(`外部“${query}”失败：${one(e.message, 160)}`); }
    cache.set(key, out.map((x) => ({ ...x })));
    return out;
  },

  /** 一页的撰写材料：槽位（容量 / 栏目名 / 案例写法）、资料、前面各页摘要 → 提示词文本与校验用的数据 */
  insightBrief(r, plan, pg, { info, fillMode, res, done, late, extraCase = '' }) {
    const src = info.slides.find((s) => s.no === (pg.ref || pg.no)) || { slots: [], labels: [], caseText: '', prompts: [] };
    const cases = [src, ...(pg.casePages || []).map((n) => info.slides.find((s) => s.no === n)).filter(Boolean)].map((s) => s.caseText).concat(extraCase).filter(Boolean).join('\n\n');
    const caseSubjects = plan.caseSubjects || [];
    // 写着案例对象名的固定文字（如封面标题）也要改写
    const labels = (src.labels || []).filter((x) => caseSubjects.some((c) => wi.flat(x.text).includes(wi.flat(c)))).map((x) => ({ id: x.id, kind: 'label', label: '', prompts: [], example: x.text, max: x.max, name: '固定文字' }));
    const slots = [...(src.slots || []), ...labels];
    const page = (res.byPage.get(pg.no) || { items: [], gaps: [] });
    // 归纳类页面（摘要 / 目录 / 结论）的数字来自前面各页，它们的资料也算出处
    const others = late ? [...res.byPage.values()].filter((p) => p.no !== pg.no).flatMap((p) => p.items) : [];
    const L = [];
    if (plan.subject) L.push(`洞察对象：${plan.subject}${caseSubjects.length ? `（模板案例写的是“${caseSubjects.join('、')}”，只学写法，不得出现它的名字和数字）` : ''}`);
    if ((pg.prompts || []).length) L.push('', '# 模板提示词（本页必须逐条回答，成品中不得保留提示词原文）', ...pg.prompts.map((p, i) => `${i + 1}. ${p.label ? `〔${p.label}〕` : ''}${p.text}`));
    if (pg.pattern) L.push('', `# 仿写要点\n${pg.pattern}`);
    if (fillMode && slots.length) {
      const cap = (s) => (s.max ? `≤ ${s.max} 字${s.example ? `，篇幅参照案例（约 ${s.example.length} 字）` : s.max > 160 ? `，写 ${Math.round(s.max * 0.4)}~${Math.round(s.max * 0.75)} 字为宜` : ''}` : '');
      L.push('', '# 要填的槽位（写进 fill，slot 用方括号里的编号，全部都要写）');
      for (const s of slots) {
        if (s.kind === 'table') L.push(`[${s.id}] 表格，列：${s.header.join(' | ')}；每格 ≤ ${s.max} 字${s.merged ? `；有合并单元格，保持 ${s.rows.length} 行` : `；原有 ${s.rows.length} 行，可按需要增减（≤ ${Math.max(8, s.rows.length + 2)} 行）`}。用 table.rows 给出全部数据行（含第一列），原有行：`, ...s.rows.map((x) => `    ${x.map((c) => one(c, 60)).join(' | ')}`));
        else if (s.kind === 'chart') L.push(`[${s.id}] 图表：用 table 给出新对象的数据（第一列为类别 / 时间，其余列为同一单位的纯数字，单位写在表头），程序会重新画图；找不到数据时 lines 写“待补充：缺什么数据”。原图的数据格式：`, ...[s.header, ...s.rows].slice(0, 4).map((x) => `    ${x.join(' | ')}`));
        else {
          L.push(`[${s.id}] ${s.kind === 'label' ? '固定文字（含案例对象的名字，改成新对象）' : s.label ? `“${s.label}”下面的正文（栏目名会保留，不要重复写）` : s.name || '文本框'}，${cap(s)}`);
          const ld = (s.leads || []).filter(Boolean); if (ld.length) L.push(`    每项一条，以原来的栏目名开头：${ld.join('、')}`);
          if (s.inline) L.push('    句中填空：把整句重新写完整（空填上，前后文字可保留也可改顺），不要只写空里的内容');
          for (const p of s.prompts || []) L.push(`    提示词：${one(p, 300)}`);
          if (s.example) L.push(`    ${s.kind === 'label' ? '原文' : '案例写法'}：${one(s.example, 500)}`);
        }
      }
    } else if (cases) L.push('', `# 案例内容（只学结构、句式与粒度，不抄事实）\n${cases.slice(0, 3000)}`);
    if (fillMode && (pg.casePages || []).length) { const t = pg.casePages.map((n) => (info.slides.find((s) => s.no === n) || {}).caseText).filter(Boolean).join('\n'); if (t) L.push('', `# 参考案例页（只学写法）\n${t.slice(0, 2500)}`); }
    if (fillMode && extraCase) L.push('', `# 参考案例附件中对应的页（只学结构、句式与粒度，其中的名字与数字不得使用）\n${extraCase}`);
    if (page.items.length) L.push('', '# 本页资料（资料.md；事实与数字只能来自这里，引用处写 [编号]，程序会移到备注的依据中）', wi.evidenceText(page.items, 14000, plan.subject));
    else if (this.needResearch(pg) && !late) L.push('', '# 本页资料\n（没有检索到。先用 wiki_search / library_search 等工具再查；仍没有时写“待补充：缺什么”，不要编造）');
    if (page.gaps && page.gaps.length) L.push('', `# 已知还缺的资料\n${page.gaps.map((g) => `- ${g}`).join('\n')}`);
    if (done.length) L.push('', late ? '# 其他页已写好的内容（本页要从中归纳，数字与它们保持一致）' : '# 前面已写好的页（避免重复，口径一致）', ...done.map((p) => `- 第 ${p.no} 页｜${wi.digest(p, late ? 700 : 120)}`));
    return { text: L.join('\n'), src, slots, cases, items: page.items, others, evidence: [...page.items, ...others].map((x) => `${x.title}\n${x.text}`).join('\n') + (late ? '\n' + done.map((p) => wi.digest(p, 3000)).join('\n') : '') };
  },
};
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => one(x, 160)).filter(Boolean);
const one2 = (s, n) => { s = String(s || '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

module.exports = { methods };
