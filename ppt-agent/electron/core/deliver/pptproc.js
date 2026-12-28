'use strict';
// PPT 处理（v3.35）：黑白底互转 + 字体统一 + 翻译（v3.38）合在一处。来源可以是本机文件 / 资料库 / 导出篮；按页勾选；几项处理按顺序串行（v4.5）。
// 原文件只读，结果一律另存（同名加序号）。每份输出记一条处理历史（沿用 convert_history 表，result.ops 标明做了哪些处理）。
const fs = require('fs');
const path = require('path');
const { jobCtx } = require('../base/yieldy');
const { exportPptx } = require('./exporter');
const { convertTheme } = require('./converter');
const { unifyFonts, analyzeFonts, pageTexts, ROLES } = require('./fontunify');
const { Translator, translatePptx, langOf } = require('./ppttrans');
const { repairLayout } = require('./pptlayout');
const { uniquePath } = require('../base/util');

const STEPS = ['translate', 'convert', 'font', 'fix']; // 没有指定顺序时按这个顺序
const PPT_RE = /\.(pptx|pptm|potx|ppsx)$/i;
const same = (a, b) => Math.abs((a || 0) - b) < 2000;
const cleanFont = (x = {}) => ({ latin: String(x.latin || '').trim(), ea: String(x.ea || '').trim(), size: Number(x.size) > 0 ? Math.min(400, Number(x.size)) : 0 });
const hasFont = (x) => !!(x.latin || x.ea || x.size);
const nums = (l) => [...new Set((l || []).map(Number).filter((n) => n > 0))].sort((a, b) => a - b);

/** 两次排版检查合成一份：同一处以后一次为准，修正过程接在一起 */
function mergeLay(a, b) {
  if (!a) return b;
  const at = new Map(b.issues.map((x) => [`${x.page}|${x.key}`, x])); const issues = [...b.issues];
  for (const x of a.issues) { const y = at.get(`${x.page}|${x.key}`); if (y) y.fix = [...x.fix, ...y.fix]; else issues.push(x.left ? { ...x, left: false, fix: [...x.fix, '统一字体后放得下'] } : x); }
  issues.sort((x, y) => x.page - y.page); const left = issues.filter((x) => x.left).length;
  return { pages: b.pages, issues, shortened: a.shortened + b.shortened, shrunk: a.shrunk + b.shrunk, left, fixed: issues.length - left };
}

class PptProc {
  constructor(svc) {
    this.svc = svc; this.log = svc.log;
    this.writing = new Set(); // 正在写的输出文件：几个处理同时进行时不会取到同一个文件名
    this.store.db.exec('CREATE TABLE IF NOT EXISTS convert_pairs (id INTEGER PRIMARY KEY, data TEXT)'); // 译文对照（可能很长，不放在历史的 result 里）
  }
  get store() { return this.svc.store; }

  /** 实际读取的文件：旧版 .ppt 用资料库解析时转换好的 .pptx */
  real(p) {
    if (PPT_RE.test(p)) return p;
    const f = this.store.fileByPath(p);
    const c = f && f.meta && f.meta.convertedFrom;
    if (c && fs.existsSync(c)) return c;
    throw new Error('旧版 .ppt 请先用 PowerPoint 另存为 .pptx');
  }
  /** 一个文件的页面清单：资料库中已解析且没改过的直接用，否则临时解析 */
  async file(p) {
    p = path.resolve(p);
    if (!fs.existsSync(p)) throw new Error(`文件不存在：${p}`);
    const st = fs.statSync(p);
    const base = { path: p, real: this.real(p), name: path.basename(p), dir: path.dirname(p), size: st.size, mtime: Math.round(st.mtimeMs) };
    let f = this.store.fileByPath(p);
    if (f && f.status === 'duplicate' && f.dup_of) f = { ...(this.store.getFile(f.dup_of) || f), mtime: f.mtime };
    if (f && f.status === 'parsed' && same(f.mtime, st.mtimeMs)) {
      const slides = this.store.slidesOf(f.id);
      if (slides.length) return { ...base, fileId: f.id, slides: slides.map((s) => ({ no: s.idx, id: s.id, title: s.title || '', theme: s.theme, hidden: !!s.hidden, section: s.section || '' })) };
    }
    const x = await this.svc.work.parseUpload(this.real(p));
    return { ...base, slides: x.slides.map((s) => ({ no: s.index, title: s.title || '', theme: s.theme, hidden: !!s.hidden, section: s.section || '' })) };
  }
  /** 一页的预览（版式渲染；资料库页面有截图时用截图） */
  async page(p, no) {
    p = path.resolve(p); no = Number(no);
    const f = this.store.fileByPath(p);
    if (f && f.status === 'parsed' && fs.existsSync(p) && same(f.mtime, fs.statSync(p).mtimeMs)) {
      const s = this.store.slidesOf(f.id, true).find((x) => x.idx === no);
      if (s) return { no, title: s.title, theme: s.theme, bg: s.bg, layout: s.layout, thumb: s.thumb, text: s.text };
    }
    const x = await this.svc.work.parseUpload(this.real(p));
    const s = x.slides.find((q) => q.index === no);
    if (!s) throw new Error(`没有第 ${no} 页`);
    return { no, title: s.title, theme: s.theme, bg: s.bg, layout: s.layout, text: s.text };
  }
  /** 导出篮 / 选中的页面 → 按文件分组（保持加入顺序） */
  resolve(ids = []) {
    const m = new Map(); let skipped = 0;
    for (const s of this.store.getSlides(ids.map(Number), false)) {
      const f = this.store.getFile(s.file_id);
      if (!f || (f.kind || 'ppt') !== 'ppt') { skipped++; continue; }
      if (!m.has(f.path)) m.set(f.path, []);
      m.get(f.path).push(s.idx);
    }
    const order = ids.map(Number);
    const seq = this.store.getSlides(order, false).map((s) => ({ id: s.id, no: s.idx, path: (this.store.getFile(s.file_id) || {}).path }));
    return { files: [...m].map(([p, pages]) => ({ path: p, pages })), skipped, seq: order.map((id) => seq.find((x) => x.id === id)).filter(Boolean).map((x) => ({ path: x.path, no: x.no })) };
  }
  fonts(p, o) { return analyzeFonts(this.real(path.resolve(p)), o || {}); }
  texts(p, no, over) { return pageTexts(this.real(path.resolve(p)), no, over || {}); }

  /**
   * o = { items: [{ path, pages: [页码] | null, dirs: { 页码: toLight|toDark }, themes: [调用方已知的每页底色], roles: { 页码: { key: 归类 } } }], seq: [{ path, no }]（合并时的页面顺序，可省略）,
   *   steps: 执行顺序（STEPS 的排列，省略时按 STEPS 的顺序；只做有设置的几步）,
   *   convert: { direction: auto|toLight|toDark } | null, font: { title, sub, body, diagram, tables, masters } | null,
   *   translate: { to（ppttrans.LANGS 的代码或语言名称）, notes（含讲解词）, terms（每行 原文=译文）, fresh（不用以前的译文）, fix（检查并修正排版，默认是） } | null,
   *   fix: { font, layout, note, wait（校验后等用户选用） } | null（AI 校验，只在任务中可用，见 proctasks.js）,
   *   out: { mode: 'each'|'merge', keep（each：保留没选的页面）, dir（空 = 原目录）, file（merge）, library } }
   */
  run(o = {}) {
    const items = o.items || [], n = items.length;
    return this.svc.jobs.run('pptProc', { title: `${this.opsText(o, this.stepsOf(o))}：${n === 1 ? path.basename(items[0].path) : `${n} 个文件`}`, args: o, total: n, note: (r) => (r && r.rows[0] ? r.rows.filter((x) => x.path).map((x) => x.path).slice(0, 3).join('；') : '') }, (h) => this.runNow(o, h));
  }
  stepsOf(o) { const l = [...new Set([...(Array.isArray(o.steps) ? o.steps : []), ...STEPS])]; return l.filter((k) => STEPS.includes(k) && o[k]); }
  opsText(o, steps) { return steps.map((k) => ({ translate: () => `翻译为${langOf(o.translate.to).name}`, convert: () => '黑白底互转', font: () => '字体统一', fix: () => 'AI 校验' })[k]).map((f) => f()).join(' → '); }
  /** 检查并整理设置 */
  normalize(o) {
    const steps = this.stepsOf(o); if (!steps.length) throw new Error('请选择要做的处理');
    const convert = o.convert ? { direction: ['toLight', 'toDark'].includes(o.convert.direction) ? o.convert.direction : 'auto' } : null;
    let font = null;
    if (o.font) {
      font = { tables: o.font.tables !== false, masters: o.font.masters !== false };
      for (const r of ROLES) font[r] = cleanFont(o.font[r]);
      if (!ROLES.some((r) => hasFont(font[r]))) throw new Error('请至少填写一种字体或字号');
    }
    const translate = o.translate ? { ...o.translate, lang: langOf(o.translate.to) } : null;
    const fix = o.fix ? { font: o.fix.font !== false, layout: o.fix.layout !== false, note: String(o.fix.note || ''), wait: !!o.fix.wait || steps.length === 1 } : null; // 只做校验时一定由用户选用
    if (fix && !fix.font && !fix.layout) throw new Error('AI 校验请至少选择“字体”或“排版”');
    return { steps, convert, font, translate, fix };
  }
  async runNow(o, h, task = null) {
    const t0 = Date.now();
    const items = (o.items || []).filter((x) => x && x.path);
    if (!items.length) throw new Error('请先选择 PPT 页面');
    const S = this.normalize(o); const { convert } = S;
    if (S.fix && !task) throw new Error('AI 校验请在 PPT 处理的任务中使用');
    if (S.translate) S.translate.tr = new Translator(this.svc, o.translate);
    const out = { mode: 'each', keep: true, dir: '', ...(o.out || {}) };
    if (out.dir && !fs.existsSync(out.dir)) fs.mkdirSync(out.dir, { recursive: true });
    if (out.mode === 'merge' && !out.file) throw new Error('请选择保存位置');
    const go = async (x) => { try { return await this.one({ ...x, S, library: out.library, h, task }); } finally { this.writing.delete(x.target); } };
    const rows = [];
    // 翻译后面还有别的步骤：翻译稿另存一份（中间稿）；mid = 去掉扩展名的保存位置
    const mid = S.translate && S.steps.indexOf('translate') < S.steps.length - 1;
    if (task && task.cont && task.chain) { // 从 AI 校验那一步接着做
      const c = task.chain;
      rows.push(await go({ pages: c.pages, want: c.want, target: this.claim(c.want, ''), name: c.name, chain: c, i: 0, n: 1 }));
    } else if (out.mode === 'merge') {
      const pages = [];
      for (const it of items) {
        const f = await this.file(it.path);
        const want = Array.isArray(it.pages) ? new Set(nums(it.pages)) : null;
        for (const s of f.slides) if (!want || want.has(s.no)) pages.push(this.plan(f, s, it, convert, true));
      }
      if (Array.isArray(o.seq) && o.seq.length) { const at = new Map(o.seq.map((x, i) => [`${path.resolve(x.path)}|${x.no}`, i])); pages.forEach((p, i) => { p.o = at.has(`${p.src}|${p.no}`) ? at.get(`${p.src}|${p.no}`) : 1e6 + i; }); pages.sort((a, b) => a.o - b.o); }
      if (!pages.length) throw new Error('请先选择 PPT 页面');
      if (items.some((it) => path.resolve(it.path) === path.resolve(out.file))) throw new Error('不能保存到原文件，请换一个文件名');
      const file = path.resolve(out.file);
      if (this.writing.has(file)) throw new Error('另一个处理正在写这个文件，请换一个文件名');
      this.writing.add(file);
      rows.push(await go({ pages, want: file, target: file, rebuild: true, name: path.basename(file), mid: mid && `${file.slice(0, file.length - path.extname(file).length)}_翻译稿`, i: 0, n: 1 }));
    } else {
      for (let i = 0; i < items.length; i++) {
        if (!(await h.gate())) break;
        const it = items[i];
        h.update(i, items.length, path.basename(it.path));
        try {
          const f = await this.file(it.path);
          const want = Array.isArray(it.pages) ? new Set(nums(it.pages)) : null;
          const pages = f.slides.map((s) => this.plan(f, s, it, convert, !want || want.has(s.no))).filter((p) => out.keep || p.on);
          if (!pages.some((p) => p.on)) throw new Error('没有选择页面');
          const dirs = pages.filter((p) => p.dir).map((p) => p.dir);
          const sfx = { translate: () => `_${S.translate.lang.name}`, font: () => '_字体统一', fix: () => '_AI校正',
            convert: () => (convert.direction === 'toLight' ? '_白底' : convert.direction === 'toDark' ? '_黑底' : dirs.length && dirs.every((d) => d === dirs[0]) ? (dirs[0] === 'toLight' ? '_白底' : '_黑底') : '_黑白互转') };
          // 整份、方向一致时在原文件结构上直接改；否则重新组合页面，让没选的页面和不同方向的页面各用自己的母版
          const all = pages.length === f.slides.length;
          const mixed = !!convert && (new Set(dirs).size > 1 || pages.some((p) => !p.on));
          const rebuild = !all || mixed;
          const ext0 = path.extname(this.real(f.path)).toLowerCase();
          const ext = rebuild || (convert && ext0 === '.pptm') ? '.pptx' : ext0;
          const stem = path.join(out.dir || path.dirname(f.path), path.basename(f.name, path.extname(f.name)));
          const file = stem + S.steps.map((k) => sfx[k]()).join('') + ext;
          rows.push({ ...(await go({ pages, want: file, target: this.claim(file, f.path), rebuild, name: f.name, mid: mid && `${stem}${sfx.translate()}_翻译稿`, i, n: items.length })), src: f.path });
        } catch (e) {
          if (e && e.stopped) throw e;
          if (items.length === 1) throw e;
          rows.push({ src: it.path, name: path.basename(it.path), error: e.message });
          this.log.warn(`[PPT 处理] ${it.path} 失败：${e.message}`);
        }
      }
    }
    h.update(items.length, items.length);
    return { rows, waiting: rows.some((r) => r.waiting), ok: rows.filter((r) => !r.error).length, failed: rows.filter((r) => r.error).length, ms: Date.now() - t0 };
  }
  emit(d) { this.svc.emit('pptProc', d); }
  /** 输出文件名：不覆盖已有文件，也避开其他处理正在写的 */
  claim(p, src) { const t = uniquePath(p, [src, ...this.writing]); this.writing.add(t); return t; }

  /** 翻译稿另存一份。同一个任务重新做时覆盖自己上次写的；用户改过的、正打开着的不动，另取文件名 */
  saveDraft(cur, mid, task) {
    const mark = (p) => { const s = fs.statSync(p); return { path: p, name: path.basename(p), size: s.size, mtime: Math.round(s.mtimeMs) }; };
    const put = (to) => { const part = `${to}.part`; fs.mkdirSync(path.dirname(to), { recursive: true }); try { fs.copyFileSync(cur, part); fs.renameSync(part, to); } catch (e) { fs.rmSync(part, { force: true }); throw e; } return mark(to); };
    const old = task && task.draft; let d = null;
    if (old && fs.existsSync(old.path)) { const m = mark(old.path); if (m.size === old.size && m.mtime === old.mtime) try { d = put(old.path); } catch { /* 正在 PowerPoint 中打开 */ } }
    if (!d) { const to = this.claim(mid + path.extname(cur), ''); try { d = put(to); } finally { this.writing.delete(to); } }
    if (task) task.saveDraft(d);
    return d;
  }

  /** 一页要做什么：on = 被选中；dir = 要转换的方向（已经是目标底色的不转） */
  plan(f, s, it, convert, on) {
    let dir = null;
    const theme = (it.themes && it.themes[s.no - 1]) || s.theme;
    if (on && convert) {
      const own = it.dirs && it.dirs[s.no];
      const d = own || convert.direction;
      dir = own === 'keep' ? null : d === 'toLight' ? (theme === 'dark' ? 'toLight' : null) : d === 'toDark' ? (theme === 'dark' ? null : 'toDark') : theme === 'dark' ? 'toLight' : 'toDark';
    }
    return { src: f.path, file: f.name, no: s.no, theme, section: s.section, on, dir, roles: it.roles && it.roles[s.no] };
  }

  /**
   * 生成一份输出：按 S.steps 的顺序一步一步做，前一步的结果是后一步的输入。
   * chain = 从 AI 校验那一步接着做：{ k（第几步）, pages, want, name, st（前几步的结果）, chosen }，文件是当时留下的那份。
   * 要等用户选用时返回 { waiting }，不生成输出。
   */
  async one({ pages, want, target, rebuild, name, S, library, h, i, n, task, chain = null, mid = '' }) {
    const t0 = Date.now(), log = this.log; const { steps, convert, font, translate, fix } = S;
    const tmpDir = path.join(this.svc.cacheDir, 'pptproc', `${Date.now()}-${Math.round(Math.random() * 1e6)}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    let slot = [0, 0.05]; const plog = task && task.log; // 正在做的这一步占整体进度的哪一段；每步的记录（proclog.js）
    const say = (at, label) => { h.update(Math.round((i + at) * 100) / 100, n, label || ''); if (plog) plog.tick((at - slot[0]) / (slot[1] - slot[0]), label); };
    const prog = (from, to) => ({ update: (d, t, label) => say(from + (to - from) * (t ? Math.min(1, d / t) : 0), label) });
    const inner = (job, fn) => jobCtx.run(Object.assign(Object.create(h), { update: job.update }), fn); // 仍可暂停 / 关闭，进度折算到整批
    // 每步占多少进度：调用大模型的步骤慢得多
    const W = { translate: 6, fix: 6, font: 1, convert: 1 }, sum = steps.reduce((x, k) => x + W[k], 0); let acc = 0.05;
    const span = steps.map((k) => { const from = acc; acc += (0.85 * W[k]) / sum; return [from, acc]; });
    const dirs = pages.map((p) => p.dir), picked = pages.map((p, k) => (p.on ? k + 1 : 0)).filter(Boolean);
    const files = [...new Set(pages.map((p) => p.src))];
    const st = chain ? chain.st : { tr: null, pairs: null, fr: null, cr: null, lay: null, draft: null };
    // 排版检查：译完马上做（翻译稿要能直接用）；后面还要统一字体的，换好字体再量一次；中间有 AI 校验时不用，AI 校验自己会再量
    const iT = steps.indexOf('translate'), iF = steps.indexOf('font'), iX = steps.indexOf('fix');
    const repairs = iT < 0 || translate.fix === false ? [] : [iT, ...(iF > iT && !(iX > iT && iX < iF) ? [iF] : [])];
    try {
      let cur = chain ? this.svc.fix.source(task.chain.fix) : this.real(pages[0].src), seq = 0;
      const next = (ext = path.extname(cur)) => path.join(tmpDir, `s${++seq}${ext}`);
      if (plog && !chain) plog.begin('prep');
      if (rebuild) {
        const to = next('.pptx'), sec = files.length === 1 && pages.some((p) => p.section);
        await inner(prog(0, 0.05), () => exportPptx(pages.map((p) => ({ path: this.real(p.src), idx: p.no, ns: p.dir || (p.on ? 'on' : 'keep'), ...(sec ? { section: p.section } : {}) })), to, { log }));
        cur = to;
      }
      if (plog && !chain) plog.done([`${files.length > 1 ? `${files.length} 个文件，` : ''}共 ${pages.length} 页，处理 ${picked.length} 页`]);
      let before = null; const lines = new Map(); // 翻译前的文件（排版检查时作对照）；`页|原译文` → 对照行（精简后更新）
      for (let k = chain ? chain.k : 0; k < steps.length; k++) {
        await h.check(); if (task) task.at(k); slot = span[k];
        if (plog) plog.begin(steps[k]);
        const [from, to] = span[k], fixing = repairs.includes(k) && (k === iT || !!before), end = fixing ? from + (to - from) * 0.8 : to, p = prog(from, end);
        const facts = [];
        if (steps[k] === 'translate') {
          const f = next(); before = cur;
          say(from, '翻译：读取文字');
          const tr = await translatePptx(cur, f, translate.tr, { pages: picked, notes: !!translate.notes, h, topic: name.replace(/\.[^.]+$/, ''), onProgress: (d, t) => p.update(d, t, `翻译 ${d} / ${t} 段`) });
          st.pairs = [...tr.pairs.values()]; st.tr = { ...tr.stats, left: tr.left }; facts.push(`译出 ${tr.stats.done} 段`, tr.left > 0 && `${tr.left} 段没有译出，保留原文`);
          for (const r of st.pairs) { const q = `${r.page}|${r.dst}`; if (!lines.has(q)) lines.set(q, []); lines.get(q).push(r); }
          cur = f;
        } else if (steps[k] === 'font') {
          const f = next(), roles = {}; pages.forEach((x, q) => { if (x.roles) roles[q + 1] = x.roles; });
          say(from, '统一字体');
          st.fr = (await inner(p, () => unifyFonts(cur, f, { ...font, pages: picked, roles }))).stats; cur = f; facts.push(`统一字体 ${st.fr.runs} 处`);
        } else if (steps[k] === 'convert') {
          say(from, '黑白底互转');
          if (dirs.some(Boolean)) { const f = next(path.extname(target)); st.cr = (await inner(p, () => convertTheme(cur, f, dirs, { log, rules: this.svc.getConvertRules() }))).stats; cur = f; }
          facts.push(...[['toLight', '转为白底'], ['toDark', '转为黑底']].map(([d, t]) => { const l = dirs.filter((q) => q === d).length; return l > 0 && `${t} ${l} 页`; }), !dirs.some(Boolean) && '所选页面已经是这个底色');
        } else {
          const F = this.svc.fix, c = chain && chain.k === k ? chain : { k, pages, want, name, st, chosen: false };
          if (!c.fix) { c.fix = await F.create({ file: cur, keep: cur !== this.real(pages[0].src), name, path: pages[0].src, pages: picked, opts: fix }); task.save(c, c.fix); }
          if (task.cont === 'choose' && c === chain) { c.chosen = true; task.save(c, c.fix); } else {
            await F.work({ id: c.fix, retry: c === chain }, new Proxy(h, { get: (t, q) => (q === 'update' ? (d, t2, label) => p.update(d, t2, `AI 校验 ${d} / ${t2} 页${label ? `：${label}` : ''}`) : typeof t[q] === 'function' ? t[q].bind(t) : t[q]), set: (t, q, v) => { t[q] = v; return true; } }));
            h.onStop = null;
          }
          const fs1 = F.stats(c.fix), found = [`有新版 ${fs1.changed} 页，不用改 ${fs1.same} 页${fs1.failed ? `，失败 ${fs1.failed} 页` : ''}`];
          if (fix.wait && !c.chosen) { if (plog) plog.halt('choose', '', found); return { waiting: c.fix }; }
          const f = next(), got = await F.apply(c.fix, f); st.fix = got; if (got.pages.length) cur = f;
          facts.push(...found, `采用新版 ${got.pages.length} 页`);
        }
        if (fixing) {
          const f = next(), q = prog(end, to);
          const lay = await repairLayout(cur, before, f, {
            pages: picked, check: () => h.check(), onProgress: (what, d, t) => q.update(what === '精简表达' ? 0.4 + 0.5 * (t ? d / t : 0) : 0.4 * (t ? d / t : 0), 1, `${what} ${d} / ${t}`),
            shorten: (items, pr) => translate.tr.shorten(items, h, pr),
            onText: (page, old, now) => { const x = `${page}|${old}`, l = lines.get(x); if (!l) return; for (const r of l) { if (!r.long) r.long = r.dst; r.dst = now; r.state = 'short'; } lines.delete(x); lines.set(`${page}|${now}`, [...(lines.get(`${page}|${now}`) || []), ...l]); },
          });
          cur = f; st.lay = mergeLay(st.lay, lay);
          facts.push(`检查排版 ${lay.pages} 页，${lay.issues.length ? `修正 ${lay.fixed} 处${lay.left ? `，${lay.left} 处仍放不下` : ''}` : '没有发现问题'}`);
        }
        if (k === iT && mid) { st.draft = this.saveDraft(cur, mid, task); log.info(`[PPT 处理] 翻译稿：${name} → ${st.draft.path}`); }
        if (plog) plog.done(facts, k === iT && mid ? { path: st.draft.path, name: st.draft.name } : null);
      }
      await h.check(); slot = [0.9, 1]; if (plog) plog.begin('save');
      say(0.92, '检查生成的文件');
      const back = await require('../collect/pptx').parsePptx(cur, { mediaDir: path.join(tmpDir, 'm'), mediaKey: 'probe', log });
      if (back.slides.length !== pages.length) throw new Error(`生成的文件页数不对（${back.slides.length} / ${pages.length}）`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const part = `${target}.part`;
      fs.copyFileSync(cur, part); fs.renameSync(part, target);
      const themes = back.slides.map((s) => s.theme);
      const checks = dirs.map((d, k) => ({ idx: k + 1, want: d === 'toLight' ? 'light' : d === 'toDark' ? 'dark' : null, theme: themes[k] })).map((c) => ({ ...c, ok: !c.want || c.want === c.theme }));
      const verify = { total: checks.filter((c) => c.want).length, ok: checks.filter((c) => c.want && c.ok).length, failed: checks.filter((c) => !c.ok) };
      if (verify.failed.length) log.warn(`[PPT 处理] 第 ${verify.failed.map((c) => c.idx).join('、')} 页未达到目标底色，可能是整页图片或文字在图片中`);
      const sources = pages.map((p) => ({ file: p.file, path: p.src, idx: p.no, theme: p.theme, dir: p.dir || 'keep', on: p.on }));
      const { fr, cr, tr, lay } = st;
      const res = { kind: 'process', path: target, name: path.basename(target), size: fs.statSync(target).size, slides: pages.length, processed: picked.length, converted: dirs.filter(Boolean).length,
        toLight: dirs.filter((d) => d === 'toLight').length, toDark: dirs.filter((d) => d === 'toDark').length, ops: steps, runs: fr ? fr.runs : 0, byRole: fr ? fr.byRole : null,
        stats: cr, font: font || null, translate: tr ? { to: translate.lang.code, name: translate.lang.name, ...tr } : null, layout: lay, ...(st.draft ? { draft: st.draft } : {}), ...(st.fix ? { fix: st.fix } : {}), verify, sources, fileId: null, slideIds: [], themes };
      await this.record(res, { ms: Date.now() - t0, library, pairs: st.pairs });
      if (plog) plog.done([`${pages.length} 页`, verify.total > 0 && `底色校验 ${verify.ok} / ${verify.total}`, library && '正在后台加入资料库'], { path: target, name: res.name });
      const said = { translate: () => `翻译为${res.translate.name} ${tr.done} 段${lay ? `（排版修正 ${lay.fixed} 处${lay.left ? `，剩 ${lay.left} 处放不下` : ''}）` : ''}`, convert: () => `黑白底互转 ${res.converted} 页`, font: () => `字体统一 ${res.runs} 处`, fix: () => `AI 校正 ${st.fix.pages.length} 页` };
      log.info(`[PPT 处理] ${steps.map((k) => said[k]()).join(' → ')}：${name} → ${target}（${pages.length} 页，处理 ${res.processed} 页，${Date.now() - t0}ms）`);
      return res;
    } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  }
  /** 记一条处理历史，并在后台排队：加入资料库、生成截图 */
  async record(res, { ms, library = false, pairs = null }) {
    if (library) res.library = 'wait';
    try {
      const info = this.store.db.prepare('INSERT INTO convert_history(at, ms, out_path, slides, to_light, to_dark, keep, sources, size, verify_ok, verify_total, file_id, result) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(Date.now(), ms, res.path, res.slides, res.toLight, res.toDark, res.sources.filter((x) => x.dir === 'keep').length, JSON.stringify(res.sources), res.size, res.verify.ok, res.verify.total, null, JSON.stringify(res));
      res.historyId = Number(info.lastInsertRowid);
      if (pairs) this.store.db.prepare('INSERT OR REPLACE INTO convert_pairs(id, data) VALUES (?, ?)').run(res.historyId, JSON.stringify(pairs));
      if (library) this.importLater(res);
      await this.shotsLater(res).catch((e) => this.log.warn(`[PPT 处理] 无法生成截图：${e.message}`));
    } catch (e) { this.log.warn('保存处理历史失败', e); }
  }
  /** 译文对照：[{ page（结果中的页码）, key, kind, src, dst, state: ''|short|left, long }] */
  pairs(id) { const r = this.store.db.prepare('SELECT data FROM convert_pairs WHERE id = ?').get(Number(id)); return r ? JSON.parse(r.data) : []; }

  // ---------- 加入资料库（v4.4）：处理完马上可以看结果，入库在后台排队；失败 / 关闭了不影响结果文件，可以重试 ----------
  importLater(res) { return this.svc.jobs.enqueue('pptImport', { title: res.name, args: { id: res.historyId }, key: String(res.historyId) }); }
  /** 界面点“加入资料库 / 重试” */
  importNow(id) { const r = this.result(id); if (!r) throw new Error('处理记录不存在'); this.patch(id, { library: 'wait', libraryError: '' }); this.importLater({ name: r.name, historyId: Number(id) }); return true; }
  result(id) { const r = this.store.db.prepare('SELECT result FROM convert_history WHERE id = ?').get(Number(id)); return r ? JSON.parse(r.result || '{}') : null; }
  /** 改结果中的几项（截图、入库各自在后台完成，先读最新的再改，不互相覆盖） */
  patch(id, p) { const r = this.result(id); if (r) this.store.db.prepare('UPDATE convert_history SET result = ? WHERE id = ?').run(JSON.stringify({ ...r, ...p }), Number(id)); }
  async runImport({ id }, h) {
    const r = this.result(id);
    if (!r) return '记录已删除';
    try {
      if (!fs.existsSync(r.path)) throw new Error('结果文件已不存在');
      await h.check();
      h.update(0, 1, '解析并入库');
      const got = await this.svc.importOutput(r.path, 'PPT 处理结果', { isCancelled: () => h.cancelled });
      this.store.db.prepare('UPDATE convert_history SET file_id = ? WHERE id = ?').run(got.fileId, Number(id));
      this.patch(id, { ...got, library: 'done', libraryError: '' });
      h.update(1, 1);
      const now = this.result(id);
      if (now && now.thumbs) await this.svc.applyShots(got.fileId, now.thumbs, now.shotBy).catch((e) => this.log.warn(`[PPT 处理] 补资料库截图失败：${e.message}`)); // 截图先做好了
      return `${got.slideIds.length} 页`;
    } catch (e) {
      this.patch(id, { library: h.cancelled ? 'stopped' : 'failed', libraryError: h.cancelled ? '' : e.message });
      if (this.svc.libraryDirty) this.svc.kickLibraryRefresh();
      throw e;
    } finally { this.emit({ imported: Number(id) }); }
  }

  // ---------- 结果的真实截图：装了 PowerPoint / LibreOffice 时，在后台排队生成 ----------
  async shotsLater(res) {
    if ((this.svc.config.thumbnails || 'auto') === 'off') return;
    const d = await this.svc.office.detect();
    if (!d.powerpoint && !(d.soffice && d.pdftoppm)) return;
    this.svc.jobs.enqueue('pptShots', { title: res.name, args: { id: res.historyId }, key: String(res.historyId) });
  }
  async runShots({ id }, h = {}) {
    const row = this.store.db.prepare('SELECT out_path, result FROM convert_history WHERE id = ?').get(Number(id));
    if (!row || !fs.existsSync(row.out_path)) return '';
    const dir = this.svc.thumbDir, key = `proc-${id}`;
    if (fs.existsSync(dir)) for (const x of fs.readdirSync(dir)) { // 记录已删除一个月以上的截图不再保留
      const m = /^proc-(\d+)$/.exec(x); if (!m || this.store.db.prepare('SELECT 1 FROM convert_history WHERE id = ?').get(Number(m[1]))) continue;
      if (Date.now() - fs.statSync(path.join(dir, x)).mtimeMs > 30 * 864e5) fs.rmSync(path.join(dir, x), { recursive: true, force: true });
    }
    const ac = new AbortController(); h.onStop = () => ac.abort();
    const pages = (JSON.parse(row.result || '{}').slides) || 20;
    const t = await this.svc.office.thumbnails(row.out_path, path.join(dir, key), key, this.svc.config.thumbnails || 'auto', 1280, { timeout: Math.min(600000, 90000 + pages * 3000), signal: ac.signal });
    if (!t || !t.images) return '没有生成截图';
    this.patch(id, { thumbs: t.images, shotBy: t.engine });
    const now = this.result(id);
    if (now && now.fileId) await this.svc.applyShots(now.fileId, t.images, t.engine).catch((e) => this.log.warn(`[PPT 处理] 补资料库截图失败：${e.message}`)); // 已经入库
    this.emit({ shots: Number(id) });
    return `${t.images.length} 页`;
  }
}

module.exports = { PptProc };
