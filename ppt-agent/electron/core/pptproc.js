'use strict';
// PPT 处理（v3.35）：黑白底互转 + 字体统一合在一处。来源可以是本机文件 / 资料库 / 导出篮；按页勾选；两项处理可一次完成。
// 原文件只读，结果一律另存（同名加序号）。每份输出记一条处理历史（沿用 convert_history 表，result.ops 标明做了哪些处理）。
const fs = require('fs');
const path = require('path');
const { jobCtx } = require('./yieldy');
const { exportPptx } = require('./exporter');
const { convertTheme } = require('./converter');
const { unifyFonts, analyzeFonts, pageTexts, ROLES } = require('./fontunify');

const PPT_RE = /\.(pptx|pptm|potx|ppsx)$/i;
const same = (a, b) => Math.abs((a || 0) - b) < 2000;
const cleanFont = (x = {}) => ({ latin: String(x.latin || '').trim(), ea: String(x.ea || '').trim(), size: Number(x.size) > 0 ? Math.min(400, Number(x.size)) : 0 });
const hasFont = (x) => !!(x.latin || x.ea || x.size);
const nums = (l) => [...new Set((l || []).map(Number).filter((n) => n > 0))].sort((a, b) => a - b);

function uniq(dir, base, ext, avoid = []) {
  let out = path.join(dir, `${base}${ext}`);
  for (let k = 2; fs.existsSync(out) || avoid.includes(out); k++) out = path.join(dir, `${base} (${k})${ext}`);
  return out;
}

class PptProc {
  constructor(svc) { this.svc = svc; this.log = svc.log; }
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
   * o = { items: [{ path, pages: [页码] | null, dirs: { 页码: toLight|toDark }, roles: { 页码: { key: 归类 } } }], seq: [{ path, no }]（合并时的页面顺序，可省略）,
   *   convert: { direction: auto|toLight|toDark } | null, font: { title, sub, body, diagram, tables, masters } | null,
   *   out: { mode: 'each'|'merge', keep（each：保留没选的页面）, dir（空 = 原目录）, file（merge）, library } }
   */
  run(o = {}) {
    const items = o.items || [];
    const n = items.length;
    const ops = [o.convert && '黑白底互转', o.font && '字体统一'].filter(Boolean).join(' + ');
    const title = `${ops}：${n === 1 ? path.basename(items[0].path) : `${n} 个文件`}`;
    return this.svc.jobs.run('pptProc', { title, args: o, total: n, note: (r) => (r && r.rows[0] ? r.rows.filter((x) => x.path).map((x) => x.path).slice(0, 3).join('；') : '') }, (h) => this.runNow(o, h));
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
    if (!convert && !font) throw new Error('请选择要做的处理');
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
      const r = await this.one({ pages, target: out.file, rebuild: true, name: path.basename(out.file), convert, font, library: out.library, h, i: 0, n: 1 });
      rows.push(r);
    } else {
      for (let i = 0; i < items.length; i++) {
        if (!(await h.gate())) break;
        const it = items[i];
        h.update(i, items.length, path.basename(it.path));
        this.emit({ path: it.path, status: 'running', i, n: items.length });
        try {
          const f = await this.file(it.path);
          const want = Array.isArray(it.pages) ? new Set(nums(it.pages)) : null;
          const pages = f.slides.map((s) => this.plan(f, s, it, convert, !want || want.has(s.no))).filter((p) => out.keep || p.on);
          if (!pages.some((p) => p.on)) throw new Error('没有选择页面');
          const dirs = pages.filter((p) => p.dir).map((p) => p.dir);
          const suffix = (convert ? (convert.direction === 'toLight' ? '_白底' : convert.direction === 'toDark' ? '_黑底' : dirs.length && dirs.every((d) => d === dirs[0]) ? (dirs[0] === 'toLight' ? '_白底' : '_黑底') : '_黑白互转') : '') + (font ? '_字体统一' : '');
          // 整份、方向一致时在原文件结构上直接改；否则重新组合页面，让没选的页面和不同方向的页面各用自己的母版
          const all = pages.length === f.slides.length;
          const mixed = !!convert && (new Set(dirs).size > 1 || pages.some((p) => !p.on));
          const rebuild = !all || mixed;
          const ext0 = path.extname(this.real(f.path)).toLowerCase();
          const ext = rebuild || (convert && ext0 === '.pptm') ? '.pptx' : ext0;
          const target = uniq(out.dir || path.dirname(f.path), path.basename(f.name, path.extname(f.name)) + suffix, ext, [f.path]);
          const r = await this.one({ pages, target, rebuild, name: f.name, convert, font, library: out.library, h, i, n: items.length });
          rows.push({ ...r, src: f.path });
          this.emit({ path: it.path, status: 'done', out: r.path, i, n: items.length });
        } catch (e) {
          if (e && e.stopped) throw e;
          rows.push({ src: it.path, name: path.basename(it.path), error: e.message });
          this.emit({ path: it.path, status: 'failed', error: e.message, i, n: items.length });
          this.log.warn(`[PPT 处理] ${it.path} 失败：${e.message}`);
        }
      }
    }
    if (items.length === 1 && rows[0] && rows[0].error) throw new Error(rows[0].error);
    h.update(items.length, items.length);
    return { rows, ok: rows.filter((r) => !r.error).length, failed: rows.filter((r) => r.error).length, ms: Date.now() - t0 };
  }
  emit(d) { this.svc.emit('pptProc', d); }

  /** 一页要做什么：on = 被选中；dir = 要转换的方向（已经是目标底色的不转） */
  plan(f, s, it, convert, on) {
    let dir = null;
    if (on && convert) {
      const own = it.dirs && it.dirs[s.no];
      const d = own || convert.direction;
      dir = own === 'keep' ? null : d === 'toLight' ? (s.theme === 'dark' ? 'toLight' : null) : d === 'toDark' ? (s.theme === 'dark' ? null : 'toDark') : s.theme === 'dark' ? 'toLight' : 'toDark';
    }
    return { src: f.path, file: f.name, no: s.no, theme: s.theme, section: s.section, on, dir, roles: it.roles && it.roles[s.no] };
  }

  /** 生成一份输出 */
  async one({ pages, target, rebuild, name, convert, font, library, h, i, n }) {
    const t0 = Date.now();
    const log = this.log;
    const tmpDir = path.join(this.svc.cacheDir, 'pptproc', `${Date.now()}-${Math.round(Math.random() * 1e6)}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const prog = (from, to) => ({ update: (d, t, label) => h.update(Math.round((i + from + (to - from) * (t ? d / t : 0)) * 100) / 100, n, `${name}：${label || ''}`) });
    const inner = (job, fn) => jobCtx.run(Object.assign(Object.create(h), { update: job.update }), fn); // 仍可暂停 / 关闭，进度折算到整批
    const dirs = pages.map((p) => p.dir);
    const files = [...new Set(pages.map((p) => p.src))];
    try {
      let cur = this.real(pages[0].src);
      if (rebuild) {
        const next = path.join(tmpDir, 'merge.pptx');
        const sec = files.length === 1 && pages.some((p) => p.section);
        await inner(prog(0, 0.2), () => exportPptx(pages.map((p) => ({ path: this.real(p.src), idx: p.no, ns: p.dir || (p.on ? 'on' : 'keep'), ...(sec ? { section: p.section } : {}) })), next, { log }));
        cur = next;
      }
      await h.check();
      const final = path.join(tmpDir, `out${path.extname(target)}`);
      let fr = null, cr = null;
      if (font) {
        const next = convert && dirs.some(Boolean) ? path.join(tmpDir, `font${path.extname(cur)}`) : final;
        const picked = pages.map((p, k) => (p.on ? k + 1 : 0)).filter(Boolean);
        const roles = {}; pages.forEach((p, k) => { if (p.roles) roles[k + 1] = p.roles; });
        fr = await inner(prog(0.2, 0.5), () => unifyFonts(cur, next, { ...font, pages: picked, roles }));
        cur = next;
      }
      if (convert && dirs.some(Boolean)) { cr = await inner(prog(0.5, 0.8), () => convertTheme(cur, final, dirs, { log, rules: this.svc.getConvertRules() })); cur = final; }
      if (cur !== final) fs.copyFileSync(cur, final); // 选中的页面都已是目标底色
      await h.check();
      h.update(i + 0.85, n, `${name}：校验`);
      const back = await require('./pptx').parsePptx(final, { mediaDir: path.join(tmpDir, 'm'), mediaKey: 'probe', log });
      if (back.slides.length !== pages.length) throw new Error(`生成的文件页数不对（${back.slides.length} / ${pages.length}）`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const part = `${target}.part`;
      fs.copyFileSync(final, part); fs.renameSync(part, target);
      let imported = null, themes = back.slides.map((s) => s.theme);
      if (library) {
        h.update(i + 0.9, n, `${name}：加入资料库`);
        try { imported = await this.svc.importOutput(target, 'PPT 处理结果'); if (imported) themes = this.store.getSlides(imported.slideIds).map((s) => s.theme); } catch (e) { log.warn('处理结果加入资料库失败', e); }
      }
      const checks = dirs.map((d, k) => ({ idx: k + 1, want: d === 'toLight' ? 'light' : d === 'toDark' ? 'dark' : null, theme: themes[k] })).map((c) => ({ ...c, ok: !c.want || c.want === c.theme }));
      const verify = { total: checks.filter((c) => c.want).length, ok: checks.filter((c) => c.want && c.ok).length, failed: checks.filter((c) => !c.ok) };
      if (verify.failed.length) log.warn(`[PPT 处理] 第 ${verify.failed.map((c) => c.idx).join('、')} 页未达到目标底色，可能是整页图片或文字在图片中`);
      const sources = pages.map((p) => ({ file: p.file, path: p.src, idx: p.no, theme: p.theme, dir: p.dir || 'keep', on: p.on }));
      const size = fs.statSync(target).size;
      const res = { kind: 'process', path: target, name: path.basename(target), size, slides: pages.length, processed: pages.filter((p) => p.on).length, converted: dirs.filter(Boolean).length,
        toLight: dirs.filter((d) => d === 'toLight').length, toDark: dirs.filter((d) => d === 'toDark').length, ops: [convert && 'convert', font && 'font'].filter(Boolean), runs: fr ? fr.stats.runs : 0, byRole: fr ? fr.stats.byRole : null,
        stats: cr ? cr.stats : null, font: font || null, verify, sources, fileId: imported && imported.fileId, slideIds: imported ? imported.slideIds : [], themes };
      try {
        const info = this.store.db.prepare('INSERT INTO convert_history(at, ms, out_path, slides, to_light, to_dark, keep, sources, size, verify_ok, verify_total, file_id, result) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(Date.now(), Date.now() - t0, target, pages.length, res.toLight, res.toDark, dirs.filter((d) => !d).length, JSON.stringify(sources), size, verify.ok, verify.total, res.fileId || null, JSON.stringify(res));
        res.historyId = Number(info.lastInsertRowid);
      } catch (e) { log.warn('保存处理历史失败', e); }
      log.info(`[PPT 处理] ${res.ops.map((x) => (x === 'convert' ? `黑白底互转 ${res.converted} 页` : `字体统一 ${res.runs} 处`)).join('，')}：${name} → ${target}（${pages.length} 页，处理 ${res.processed} 页，${Date.now() - t0}ms）`);
      return res;
    } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  }
}

module.exports = { PptProc };
