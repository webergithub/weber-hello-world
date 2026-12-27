'use strict';
// PPT 处理（v3.35）：黑白底互转 + 字体统一 + 翻译（v3.38）合在一处。来源可以是本机文件 / 资料库 / 导出篮；按页勾选；两项处理可一次完成。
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

const PPT_RE = /\.(pptx|pptm|potx|ppsx)$/i;
const same = (a, b) => Math.abs((a || 0) - b) < 2000;
const cleanFont = (x = {}) => ({ latin: String(x.latin || '').trim(), ea: String(x.ea || '').trim(), size: Number(x.size) > 0 ? Math.min(400, Number(x.size)) : 0 });
const hasFont = (x) => !!(x.latin || x.ea || x.size);
const nums = (l) => [...new Set((l || []).map(Number).filter((n) => n > 0))].sort((a, b) => a - b);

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
   *   convert: { direction: auto|toLight|toDark } | null, font: { title, sub, body, diagram, tables, masters } | null,
   *   translate: { to（ppttrans.LANGS 的代码或语言名称）, notes（含讲解词）, terms（每行 原文=译文）, fresh（不用以前的译文）, fix（检查并修正排版，默认是） } | null,
   *   rid: 界面给的编号，随进度事件返回（可以同时进行几个处理，v4.4）,
   *   out: { mode: 'each'|'merge', keep（each：保留没选的页面）, dir（空 = 原目录）, file（merge）, library } }
   */
  run({ rid = '', ...o } = {}) {
    const items = o.items || [];
    const n = items.length;
    const ops = [o.translate && `翻译为${langOf(o.translate.to).name}`, o.convert && '黑白底互转', o.font && '字体统一'].filter(Boolean).join(' + ');
    const title = `${ops}：${n === 1 ? path.basename(items[0].path) : `${n} 个文件`}`;
    return this.svc.jobs.run('pptProc', { title, args: o, total: n, note: (r) => (r && r.rows[0] ? r.rows.filter((x) => x.path).map((x) => x.path).slice(0, 3).join('；') : '') }, (h) => { h.rid = rid; return this.runNow(o, h); }).then((r) => {
      if (r && r.ok && !r.failed && this.svc.last) this.svc.last.save('proc', o, { ok: r.ok, failed: 0, rows: r.rows.map((x) => ({ path: x.path, name: x.name, historyId: x.historyId })) });
      return r;
    });
  }
  async runNow(o, h) {
    const t0 = Date.now();
    const items = (o.items || []).filter((x) => x && x.path);
    if (!items.length) throw new Error('请先选择 PPT 页面');
    const convert = o.convert ? { direction: ['toLight', 'toDark'].includes(o.convert.direction) ? o.convert.direction : 'auto' } : null;
    let font = null;
    if (o.font) {
      font = { tables: o.font.tables !== false, masters: o.font.masters !== false };
      for (const r of ROLES) font[r] = cleanFont(o.font[r]);
      if (!ROLES.some((r) => hasFont(font[r]))) throw new Error('请至少填写一种字体或字号');
    }
    const translate = o.translate ? { ...o.translate, lang: langOf(o.translate.to), tr: new Translator(this.svc, o.translate) } : null;
    if (!convert && !font && !translate) throw new Error('请选择要做的处理');
    const out = { mode: 'each', keep: true, dir: '', ...(o.out || {}) };
    if (out.dir && !fs.existsSync(out.dir)) fs.mkdirSync(out.dir, { recursive: true });
    if (out.mode === 'merge' && !out.file) throw new Error('请选择保存位置');
    const rows = [];
    if (out.mode === 'merge') {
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
      try { rows.push(await this.one({ pages, target: file, rebuild: true, name: path.basename(file), convert, font, translate, library: out.library, h, i: 0, n: 1 })); } finally { this.writing.delete(file); }
    } else {
      for (let i = 0; i < items.length; i++) {
        if (!(await h.gate())) break;
        const it = items[i];
        h.update(i, items.length, path.basename(it.path));
        this.emit({ path: it.path, status: 'running', i, n: items.length, job: h.id, rid: h.rid });
        let target = '';
        try {
          const f = await this.file(it.path);
          const want = Array.isArray(it.pages) ? new Set(nums(it.pages)) : null;
          const pages = f.slides.map((s) => this.plan(f, s, it, convert, !want || want.has(s.no))).filter((p) => out.keep || p.on);
          if (!pages.some((p) => p.on)) throw new Error('没有选择页面');
          const dirs = pages.filter((p) => p.dir).map((p) => p.dir);
          const suffix = (translate ? `_${translate.lang.name}` : '') + (convert ? (convert.direction === 'toLight' ? '_白底' : convert.direction === 'toDark' ? '_黑底' : dirs.length && dirs.every((d) => d === dirs[0]) ? (dirs[0] === 'toLight' ? '_白底' : '_黑底') : '_黑白互转') : '') + (font ? '_字体统一' : '');
          // 整份、方向一致时在原文件结构上直接改；否则重新组合页面，让没选的页面和不同方向的页面各用自己的母版
          const all = pages.length === f.slides.length;
          const mixed = !!convert && (new Set(dirs).size > 1 || pages.some((p) => !p.on));
          const rebuild = !all || mixed;
          const ext0 = path.extname(this.real(f.path)).toLowerCase();
          const ext = rebuild || (convert && ext0 === '.pptm') ? '.pptx' : ext0;
          target = this.claim(path.join(out.dir || path.dirname(f.path), path.basename(f.name, path.extname(f.name)) + suffix + ext), f.path);
          const r = await this.one({ pages, target, rebuild, name: f.name, convert, font, translate, library: out.library, h, i, n: items.length });
          rows.push({ ...r, src: f.path });
          this.emit({ path: it.path, status: 'done', out: r.path, i, n: items.length, rid: h.rid });
        } catch (e) {
          if (e && e.stopped) throw e;
          rows.push({ src: it.path, name: path.basename(it.path), error: e.message });
          this.emit({ path: it.path, status: 'failed', error: e.message, i, n: items.length, rid: h.rid });
          this.log.warn(`[PPT 处理] ${it.path} 失败：${e.message}`);
        } finally { this.writing.delete(target); }
      }
    }
    if (items.length === 1 && rows[0] && rows[0].error) throw new Error(rows[0].error);
    h.update(items.length, items.length);
    return { rows, ok: rows.filter((r) => !r.error).length, failed: rows.filter((r) => r.error).length, ms: Date.now() - t0 };
  }
  emit(d) { this.svc.emit('pptProc', d); }
  /** 输出文件名：不覆盖已有文件，也避开其他处理正在写的 */
  claim(p, src) { const t = uniquePath(p, [src, ...this.writing]); this.writing.add(t); return t; }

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

  /** 生成一份输出 */
  async one({ pages, target, rebuild, name, convert, font, translate, library, h, i, n }) {
    const t0 = Date.now();
    const log = this.log;
    const tmpDir = path.join(this.svc.cacheDir, 'pptproc', `${Date.now()}-${Math.round(Math.random() * 1e6)}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    let told = 0;
    const say = (at, label) => { h.update(Math.round((i + at) * 100) / 100, n, `${name}：${label || ''}`); if (Date.now() - told > 250) { told = Date.now(); this.emit({ path: pages[0].src, status: 'running', i, n, pct: at, label, job: h.id, rid: h.rid }); } };
    const prog = (from, to) => ({ update: (d, t, label) => say(from + (to - from) * (t ? Math.min(1, d / t) : 0), label) });
    const T = translate ? { re: 0.05, tr: 0.7, font: 0.75, conv: 0.8, fix: 0.92 } : { re: 0.2, tr: 0.2, font: 0.5, conv: 0.8, fix: 0.8 };
    const inner = (job, fn) => jobCtx.run(Object.assign(Object.create(h), { update: job.update }), fn); // 仍可暂停 / 关闭，进度折算到整批
    const dirs = pages.map((p) => p.dir);
    const files = [...new Set(pages.map((p) => p.src))];
    try {
      let cur = this.real(pages[0].src);
      if (rebuild) {
        const next = path.join(tmpDir, 'merge.pptx');
        const sec = files.length === 1 && pages.some((p) => p.section);
        await inner(prog(0, T.re), () => exportPptx(pages.map((p) => ({ path: this.real(p.src), idx: p.no, ns: p.dir || (p.on ? 'on' : 'keep'), ...(sec ? { section: p.section } : {}) })), next, { log }));
        cur = next;
      }
      await h.check();
      const final = path.join(tmpDir, `out${path.extname(target)}`);
      let fr = null, cr = null, tr = null, lay = null;
      const picked = pages.map((p, k) => (p.on ? k + 1 : 0)).filter(Boolean);
      const before = cur; // 翻译前的文件：排版检查时作对照
      const rows = new Map(); // `页|原译文` → 对照行（精简后更新）
      if (translate) {
        const next = path.join(tmpDir, `trans${path.extname(cur)}`); const p = prog(T.re, T.tr);
        say(T.re, '读取文字');
        tr = await translatePptx(cur, next, translate.tr, { pages: picked, notes: !!translate.notes, h, topic: name.replace(/\.[^.]+$/, ''), onProgress: (d, t) => p.update(d, t, `翻译 ${d} / ${t} 段`) });
        for (const r of tr.pairs.values()) { const k = `${r.page}|${r.dst}`; if (!rows.has(k)) rows.set(k, []); rows.get(k).push(r); }
        cur = next;
      }
      if (font) {
        const next = path.join(tmpDir, `font${path.extname(cur)}`);
        const roles = {}; pages.forEach((p, k) => { if (p.roles) roles[k + 1] = p.roles; });
        fr = await inner(prog(T.tr, T.font), () => unifyFonts(cur, next, { ...font, pages: picked, roles }));
        cur = next;
      }
      if (convert && dirs.some(Boolean)) { const next = path.join(tmpDir, `conv${path.extname(target)}`); cr = await inner(prog(T.font, T.conv), () => convertTheme(cur, next, dirs, { log, rules: this.svc.getConvertRules() })); cur = next; }
      if (translate && translate.fix !== false) {
        const p = prog(T.conv, T.fix);
        lay = await repairLayout(cur, before, final, {
          pages: picked, check: () => h.check(), onProgress: (what, d, t) => p.update(what === '精简表达' ? 0.4 + 0.5 * (t ? d / t : 0) : 0.4 * (t ? d / t : 0), 1, `${what} ${d} / ${t}`),
          shorten: (items, pr) => translate.tr.shorten(items, h, pr),
          onText: (page, old, now) => { const k = `${page}|${old}`, l = rows.get(k); if (!l) return; for (const r of l) { if (!r.long) r.long = r.dst; r.dst = now; r.state = 'short'; } rows.delete(k); rows.set(`${page}|${now}`, [...(rows.get(`${page}|${now}`) || []), ...l]); },
        });
        cur = final;
      }
      if (cur !== final) fs.copyFileSync(cur, final); // 选中的页面都已是目标底色
      await h.check();
      say(translate ? 0.93 : 0.85, '校验');
      const back = await require('../collect/pptx').parsePptx(final, { mediaDir: path.join(tmpDir, 'm'), mediaKey: 'probe', log });
      if (back.slides.length !== pages.length) throw new Error(`生成的文件页数不对（${back.slides.length} / ${pages.length}）`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const part = `${target}.part`;
      fs.copyFileSync(final, part); fs.renameSync(part, target);
      const themes = back.slides.map((s) => s.theme);
      const checks = dirs.map((d, k) => ({ idx: k + 1, want: d === 'toLight' ? 'light' : d === 'toDark' ? 'dark' : null, theme: themes[k] })).map((c) => ({ ...c, ok: !c.want || c.want === c.theme }));
      const verify = { total: checks.filter((c) => c.want).length, ok: checks.filter((c) => c.want && c.ok).length, failed: checks.filter((c) => !c.ok) };
      if (verify.failed.length) log.warn(`[PPT 处理] 第 ${verify.failed.map((c) => c.idx).join('、')} 页未达到目标底色，可能是整页图片或文字在图片中`);
      const sources = pages.map((p) => ({ file: p.file, path: p.src, idx: p.no, theme: p.theme, dir: p.dir || 'keep', on: p.on }));
      const size = fs.statSync(target).size;
      const res = { kind: 'process', path: target, name: path.basename(target), size, slides: pages.length, processed: pages.filter((p) => p.on).length, converted: dirs.filter(Boolean).length,
        toLight: dirs.filter((d) => d === 'toLight').length, toDark: dirs.filter((d) => d === 'toDark').length, ops: [translate && 'translate', convert && 'convert', font && 'font'].filter(Boolean), runs: fr ? fr.stats.runs : 0, byRole: fr ? fr.stats.byRole : null,
        stats: cr ? cr.stats : null, font: font || null, translate: tr ? { to: translate.lang.code, name: translate.lang.name, ...tr.stats, left: tr.left } : null, layout: lay, verify, sources, fileId: null, slideIds: [], themes };
      await this.record(res, { ms: Date.now() - t0, library, pairs: tr && [...tr.pairs.values()] });
      log.info(`[PPT 处理] ${res.ops.map((x) => (x === 'translate' ? `翻译为${res.translate.name} ${res.translate.done} 段${lay ? `（排版修正 ${lay.fixed} 处${lay.left ? `，剩 ${lay.left} 处放不下` : ''}）` : ''}` : x === 'convert' ? `黑白底互转 ${res.converted} 页` : `字体统一 ${res.runs} 处`)).join('，')}：${name} → ${target}（${pages.length} 页，处理 ${res.processed} 页，${Date.now() - t0}ms）`);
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
