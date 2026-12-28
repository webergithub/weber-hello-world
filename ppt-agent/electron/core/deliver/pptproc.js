'use strict';
// PPT 处理（v3.35）：黑白底互转 + 字体统一 + 翻译（v3.38）合在一处。来源可以是本机文件 / 资料库 / 导出篮；按页勾选；几项处理按顺序串行（v4.5），一页一页来（v4.9）。
// 原文件只读，结果一律另存（同名加序号）。每份输出记一条处理历史（沿用 convert_history 表，result.ops 标明做了哪些处理）。
const fs = require('fs');
const path = require('path');
const { jobCtx } = require('../base/yieldy');
const { exportPptx } = require('./exporter');
const { convertTheme } = require('./converter');
const { unifyFonts, analyzeFonts, pageTexts, partsOf, ROLES } = require('./fontunify');
const { Translator, translatePptx, mainScript, langOf } = require('./ppttrans');
const { repairLayout } = require('./pptlayout');
const { uniquePath } = require('../base/util');
const { openZip } = require('../base/zip');
const { saveEdited } = require('../base/zipwriter');
const { Layer } = require('../base/ziplayer');
const { parsePptx } = require('../collect/pptx');

const STEPS = ['translate', 'convert', 'font', 'fix']; // 没有指定顺序时按这个顺序
const NAME = { translate: '翻译', convert: '黑白底互转', font: '字体统一', fix: 'AI 校验' }, AI = ['translate', 'fix']; // AI = 要用大模型的步骤
const STOP_AFTER = 3; // 大模型连着几次没成功就整个停下来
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

/** 逐页的统计加起来（数字相加，一层以内的对象同样处理） */
function addUp(a, b) { const o = { ...(a || {}) }; for (const [k, v] of Object.entries(b || {})) o[k] = typeof v === 'number' ? (o[k] || 0) + v : v && typeof v === 'object' ? addUp(o[k], v) : v; return o; }

/** 各页的排版检查结果合成整份的 */
const sumLay = (m) => [...m.values()].reduce((a, b) => ({ pages: a.pages + b.pages, issues: [...a.issues, ...b.issues], shortened: a.shortened + b.shortened, shrunk: a.shrunk + b.shrunk, left: a.left + b.left, fixed: a.fixed + b.fixed }));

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
    // 每页单独校验时给大模型的“整份 PPT 的字体字号”：前面的步骤会换字体的，按换好以后的来
    S.styleOf = (x, unified) => {
      for (const [k, r] of [['标题', 'title'], ['小标题', 'sub'], ['内容', 'body']]) {
        const f = unified && S.font ? S.font[r] : S.translate && S.translate.lang.font ? { ea: S.translate.lang.font } : null; if (!f || !hasFont(f)) continue;
        const q = x[k] || {}; x[k] = { font: [f.ea, f.latin].filter(Boolean).join(' / ') || q.font || '', size: f.size || q.size || null };
      }
    };
    if (S.fix && !task) throw new Error('AI 校验请在 PPT 处理的任务中使用');
    if (S.translate) S.translate.tr = new Translator(this.svc, { ...o.translate, since: task ? task.since : 0 });
    const out = { mode: 'each', keep: true, dir: '', ...(o.out || {}) };
    if (out.dir && !fs.existsSync(out.dir)) fs.mkdirSync(out.dir, { recursive: true });
    if (out.mode === 'merge' && !out.file) throw new Error('请选择保存位置');
    const go = async (x) => { try { return await this.one({ ...x, S, library: out.library, h, task }); } finally { this.writing.delete(x.target); } };
    const rows = [];
    // 翻译后面还有别的步骤：翻译稿另存一份（中间稿）；mid = 去掉扩展名的保存位置
    const mid = S.translate && S.steps.indexOf('translate') < S.steps.length - 1;
    if (task && task.cont && task.chain && task.chain.chosen) { // 从 AI 校验那一步接着做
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
    return { src: f.path, file: f.name, no: s.no, title: s.title, theme, section: s.section, on, dir, roles: it.roles && it.roles[s.no] };
  }

  /**
   * 生成一份输出（v4.9 逐页，用户要求）：一页一页来，每一页按 S.steps 的顺序走完全部步骤再做下一页；全部做完后一次写成文件。
   * 每个步骤叠一层修改（ziplayer.js）：第 k 步读第 k-1 层、写第 k 层，所以“翻译稿”就是翻译那一层，“校验前的样子”就是 AI 校验前一层。
   * 母版 / 版式 / 主题几页共用，在第一页之前先改好。某一页的某一步没做成：这一页跳过这一步（保留原来的内容）继续，记在 log 里，可以只重做没完成的；
   * 大模型连着 STOP_AFTER 页都不成功、或者每一页都不成功时整个停下来报错。
   * 继续（task.cont = retry）从头走一遍，但译过的句子、校验过的页都有记录，不会再请求大模型。
   * chain = 用户选用之后，从 AI 校验那一步接着做：{ k（第几步）, pages, want, name, st（前几步的结果）, fix, chosen }，文件是校验前留下的那份。
   * 要等用户选用时，各页做到 AI 校验为止，返回 { waiting }，不生成输出。
   */
  async one({ pages, want, target, rebuild, name, S, library, h, i, n, task, chain = null, mid = '' }) {
    const t0 = Date.now(), log = this.log; const { steps, convert, font, translate, fix } = S; const F = this.svc.fix;
    const tmpDir = path.join(this.svc.cacheDir, 'pptproc', `${Date.now()}-${Math.round(Math.random() * 1e6)}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const plog = task && task.log; const all = (at, label) => h.update(Math.round((i + at) * 1000) / 1000, n, label || '');
    const inner = (update, fn) => jobCtx.run(Object.assign(Object.create(h), { update }), fn); // 仍可暂停 / 关闭，进度折算到整批
    const dirs = pages.map((p) => p.dir), picked = pages.map((p, k) => (p.on ? k + 1 : 0)).filter(Boolean);
    const files = [...new Set(pages.map((p) => p.src))];
    const st = chain ? { ...chain.st } : { tr: null, pairs: null, fr: null, cr: null, lay: null, draft: null };
    const iT = steps.indexOf('translate'), iF = steps.indexOf('font'), iC = steps.indexOf('convert'), iX = steps.indexOf('fix'), k0 = chain ? chain.k : 0;
    // 排版检查：译完马上做（翻译稿要能直接用）；后面还要统一字体的，换好字体再量一次；中间有 AI 校验时不用，AI 校验自己会再量
    const repairs = iT < 0 || chain || translate.fix === false ? [] : [iT, ...(iF > iT && !(iX > iT && iX < iF) ? [iF] : [])];
    let file = null, root = null, runId = chain ? chain.fix : 0, kept = !!chain;
    const L = []; const under = (k) => (k > k0 ? L[k - 1] : root); // 第 k 步的输入
    try {
      let src = chain ? F.source(chain.fix) : this.real(pages[0].src), seq = 0;
      const next = (ext) => path.join(tmpDir, `s${++seq}${ext}`);
      const say = (label) => { all(0.02, label); if (plog) plog.tick(0.5, label); };
      if (plog && !chain) plog.begin('prep');
      if (rebuild) {
        const to = next('.pptx'), sec = files.length === 1 && pages.some((p) => p.section);
        say('组合所选页面');
        await inner((d, t, label) => say(label || '组合所选页面'), () => exportPptx(pages.map((p) => ({ path: this.real(p.src), idx: p.no, ns: p.dir || (p.on ? 'on' : 'keep'), ...(sec ? { section: p.section } : {}) })), to, { log }));
        src = to;
      }
      file = await openZip(src); root = new Layer(file); for (let k = k0; k < steps.length; k++) L[k] = new Layer(under(k));
      const slides = (await partsOf(root)).slides; if (slides.length !== pages.length) throw new Error(`文件页数不对（${slides.length} / ${pages.length}）`);
      const topic = name.replace(/\.[^.]+$/, ''), notes = !!(translate && translate.notes), whole = picked.length === pages.length;
      const roles = {}; pages.forEach((x, q) => { if (x.roles) roles[q + 1] = x.roles; });
      const fontOpt = font && { ...font, roles };
      const rules = iC >= 0 ? this.svc.getConvertRules() : null; let colors = null, script = null;
      const pairs = [], lines = new Map(); // `页|原译文` → 对照行（精简后更新）
      const layOf = steps.map(() => new Map()); // 每一步：页 → 排版检查结果
      const addPairs = (m) => { for (const r of m.values()) { pairs.push(r); const q = `${r.page}|${r.dst}`; if (!lines.has(q)) lines.set(q, []); lines.get(q).push(r); } };

      // ---------- 几页共用的部分：版式上的固定文字、母版 / 版式 / 主题的字体与底色 ----------
      const warn = [];
      for (let k = k0; k < steps.length; k++) {
        await h.check();
        if (steps[k] === 'translate') {
          say('读取文字'); script = await mainScript(root, { pages: picked, notes, h, layouts: whole });
          if (whole) {
            translate.tr.tell = (t) => say(`翻译版式上的固定文字：${t}`);
            try { const r = await translatePptx(root, L[k], translate.tr, { pages: [], layouts: true, main: script, h, topic }); st.tr = addUp(st.tr, { ...r.stats, left: r.left }); addPairs(r.pairs); } catch (e) { if (h.cancelled || (e && e.stopped)) throw e; warn.push(`版式上的固定文字没有译出：${e.message}`); }
          }
        } else if (steps[k] === 'font') await unifyFonts(under(k), L[k], { ...fontOpt, pages: picked, only: 'shared' });
        else if (steps[k] === 'convert' && dirs.some(Boolean)) { const r = await convertTheme(under(k), L[k], dirs, { log, rules, only: 'shared' }); colors = r.colors; st.cr = addUp(st.cr, r.stats); }
      }
      if (iX >= k0 && iX >= 0 && !chain) {
        const list = picked.map((no) => ({ no, title: pages[no - 1].title, theme: pages[no - 1].theme }));
        runId = F.open({ name, path: pages[0].src, list, total: pages.length, real: iX === 0 && !rebuild ? src : null, opts: fix, old: task.cont && task.fix }); task.setFix(runId);
      }
      const chosen = !!chain, wait = iX >= 0 && fix.wait && !chosen; const last = wait ? iX : steps.length - 1; // 要等用户选用的：这一次只做到 AI 校验
      if (plog && !chain) { plog.done([`${files.length > 1 ? `${files.length} 个文件，` : ''}共 ${pages.length} 页，处理 ${picked.length} 页`, ...warn]); plog.setPages(picked.map((no) => ({ no, title: pages[no - 1].title || '', ...(files.length > 1 || pages[no - 1].no !== no ? { src: `${files.length > 1 ? `${path.basename(pages[no - 1].file)} ` : ''}第 ${pages[no - 1].no} 页` } : {}) }))); }
      let style = null;

      /** 第 no 页的第 k 步 → { note, part（有没做完的部分） } */
      const step = async (k, no, tell) => {
        const from = under(k), to = L[k], back = []; let part = ''; const quiet = (fn) => inner(() => {}, fn);
        if (steps[k] === 'translate') {
          translate.tr.tell = tell; tell('读取文字');
          const r = await translatePptx(from, to, translate.tr, { pages: [no], layouts: false, main: script, notes, h, topic, onProgress: (d, t) => tell(`已翻译 ${d} / ${t} 段`) });
          st.tr = addUp(st.tr, { ...r.stats, left: r.left }); addPairs(r.pairs);
          back.push(r.stats.done ? `译出 ${r.stats.done} 段` : r.left ? '' : '没有需要翻译的文字'); if (r.left) part = `${r.left} 段没有译出，保留原文`;
        } else if (steps[k] === 'font') {
          const r = await quiet(() => unifyFonts(from, to, { ...fontOpt, pages: [no], only: 'pages' })); st.fr = addUp(st.fr, r.stats); back.push(`统一 ${r.stats.runs} 处`);
        } else if (steps[k] === 'convert') {
          const d = dirs[no - 1]; if (d) st.cr = addUp(st.cr, (await quiet(() => convertTheme(from, to, dirs, { log, rules, only: no, colors }))).stats);
          back.push(d ? (d === 'toLight' ? '转为白底' : '转为黑底') : '不用转');
        } else if (chosen) {
          const xml = F.pick(runId, no); if (xml) to.put(slides[no - 1], xml); back.push(xml ? '采用新版' : '保留原版');
        } else {
          if (!style) { style = await F.deckStyle({ real: root }); S.styleOf(style, iF >= 0 && iF < iX); }
          const p = await F.pageNow(runId, no, { zip: from, media: src, base: style, tell }, h);
          if (p.status === 'done' && p.choice === 'new' && !wait) to.put(slides[no - 1], p.xml);
          back.push(p.status === 'done' ? `有新版：${p.summary}` : p.summary || '不用改');
        }
        if (repairs.includes(k)) {
          const r = await quiet(() => repairLayout(to, root, to, {
            pages: [no], check: () => h.check(), onProgress: (what, d, t) => tell(what === '精简表达' ? `精简放不下的文字 ${d} / ${t}` : '检查排版'), shorten: (items, pr) => translate.tr.shorten(items, h, pr),
            onText: (page, old, now) => { const x = `${page}|${old}`, l = lines.get(x); if (!l) return; for (const q of l) { if (!q.long) q.long = q.dst; q.dst = now; q.state = 'short'; } lines.delete(x); lines.set(`${page}|${now}`, [...(lines.get(`${page}|${now}`) || []), ...l]); },
          }));
          layOf[k].set(no, r); if (r.issues.length) back.push(`修正排版 ${r.fixed} 处${r.left ? `，${r.left} 处仍放不下` : ''}`);
        }
        return { note: back.filter(Boolean).join('，'), part };
      };
      const layAll = () => { const m = new Map(); for (const x of layOf) for (const [no, r] of x) m.set(no, mergeLay(m.get(no), r)); return m.size ? sumLay(m) : st.lay; };
      const bad = steps.map(() => []); // 每一步没做成的 [页, 原因]
      const factsOf = (k) => {
        const l = layOf[k].size && sumLay(layOf[k]), F1 = runId ? F.stats(runId) : null;
        const f = { translate: () => [st.tr && `译出 ${st.tr.done} 段`, st.tr && st.tr.left > 0 && `${st.tr.left} 段没有译出，保留原文`], font: () => [st.fr && `统一字体 ${st.fr.runs} 处`],
          convert: () => [...[['toLight', '转为白底'], ['toDark', '转为黑底']].map(([d, t]) => { const c = dirs.filter((q) => q === d).length; return c > 0 && `${t} ${c} 页`; }), !dirs.some(Boolean) && '所选页面已经是这个底色'],
          fix: () => [`有新版 ${F1.changed} 页，不用改 ${F1.same} 页${F1.failed ? `，失败 ${F1.failed} 页` : ''}`, !wait && `采用新版 ${F.picked(runId).pages.length} 页`] }[steps[k]]();
        if (l) f.push(`检查排版 ${l.pages} 页，${l.issues.length ? `修正 ${l.fixed} 处${l.left ? `，${l.left} 处仍放不下` : ''}` : '没有发现问题'}`);
        if (bad[k].length) f.push(`第 ${bad[k].map(([p]) => p).join('、')} 页没有完成，保留原来的内容`);
        return f;
      };

      // ---------- 一页一页来 ----------
      const W = { translate: 6, fix: chosen ? 1 : 6, font: 1, convert: 1 }, todo = steps.map((s, k) => k).slice(k0, last + 1), sum = todo.reduce((x, k) => x + W[steps[k]], 0); const row = steps.map(() => 0); // 每一步的大模型连着几页没成功
      for (const [q, no] of picked.entries()) {
        const end = q === picked.length - 1; let acc = 0;
        for (const k of todo) {
          await h.check(); if (task) task.at(k);
          if (k === iX && !chosen && end) { // 校验前的内容都齐了：留一份，以后对照、改选、重做都用它
            await F.keep(runId, under(k)); kept = true; F.live.set(runId, { zip: under(k), media: src });
            task.save({ k, pages, want, name, fix: runId, chosen: false, st: { tr: iT >= 0 && iT < k ? st.tr : null, pairs: iT >= 0 && iT < k ? pairs : null, lay: iT >= 0 && iT < k ? layAll() : null, draft: st.draft, fr: iF >= 0 && iF < k ? st.fr : null, cr: iC >= 0 && iC < k ? st.cr : null } }, runId);
          }
          const at = 0.04 + (0.88 * (q + acc / sum)) / picked.length, title = `第 ${q + 1} / ${picked.length} 页 · ${NAME[steps[k]]}`; acc += W[steps[k]];
          const tell = (t) => { all(at, `${title}：${t}`); if (plog) plog.cellTick(t); };
          all(at, title); if (plog) plog.cell(no, steps[k]);
          try {
            const r = await step(k, no, tell); if (plog) plog.cellEnd(r.part ? 'part' : 'done', [r.note, r.part].filter(Boolean).join('，'));
            row[k] = 0;
          } catch (e) {
            if (h.cancelled || (e && e.stopped)) throw e;
            const msg = String((e && e.message) || e); bad[k].push([no, msg]); if (plog) plog.cellEnd('failed', '保留原来的内容', msg);
            log.warn(`[PPT 处理] 《${name}》第 ${no} 页的${NAME[steps[k]]}没有完成：${msg}`);
            if (bad[k].length === picked.length) throw new Error(msg);
            if (AI.includes(steps[k]) && ++row[k] >= STOP_AFTER) throw new Error(`大模型连着 ${row[k]} 次没有成功，先停下来：${msg}`);
          }
          if (end) { // 这一步各页都轮到了
            if (k === iT && mid) { const f = next(path.extname(src)); await saveEdited(L[k], new Map(), f); st.draft = this.saveDraft(f, mid, task); log.info(`[PPT 处理] 翻译稿：${name} → ${st.draft.path}`); }
            if (plog) plog.stepEnd(steps[k], k === iX && wait ? 'choose' : 'done', factsOf(k), k === iT && mid ? { path: st.draft.path, name: st.draft.name } : null);
          }
        }
        await new Promise((r) => setImmediate(r));
      }
      if (runId && !chosen) { F.live.delete(runId); F.shotsLater(runId).catch((e) => log.warn(`[AI 校验排版] 无法生成截图：${e.message}`)); }
      if (wait) return { waiting: runId };
      if (iT >= 0 && !chain) st.pairs = pairs; st.lay = layAll(); if (iX >= 0) st.fix = F.picked(runId);

      // ---------- 写成文件 ----------
      await h.check(); if (plog) plog.begin('save');
      all(0.94, '检查生成的文件'); if (plog) plog.tick(0.3, '检查生成的文件');
      const cur = next(path.extname(target)); await saveEdited(L[steps.length - 1], new Map(), cur);
      const back = await parsePptx(cur, { mediaDir: path.join(tmpDir, 'm'), mediaKey: 'probe', log });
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
    } finally {
      if (runId) { if (!kept && root && L.length) await F.keep(runId, under(iX)).catch(() => {}); F.live.delete(runId); } // 停在半路：做过的页仍然可以对照
      if (file) file.close(); fs.rmSync(tmpDir, { recursive: true, force: true });
    }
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
