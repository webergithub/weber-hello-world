'use strict';
// 全景图（v3.29，智能模块）：输入一个主题词 → 从资料库（解析出的页面）与 LLMWiki 资料中检索 → 按固定框架（维度）整理成全景图。
// UI 规范“知识构建类 AI 输出”：只写资料中能确认的事实，每一条都注明来源（S 编号 = 资料库中的某一页）；资料中没有的维度留白
// （“待补充（留白）”），不靠常识补；支持增量更新（只加入上次之后的新资料）与全部重建；结果存成 数据目录/panorama/<编号>_<主题>/
// 下的 panorama.json + Markdown，可导出 PowerPoint / Word / Markdown / HTML。
// 大模型只经 service.ai（任务 panoKeywords / panoBuild / panoTranslate）；不可用时用离线规则按维度关键词归类（页标题即条目）。
// 中英文：每个文字节点是 { zh, en }；生成时用当前语言，保存后马上在后台排队翻译另一种语言（异步任务 panoTranslate，v3.34），每译完一批就存一次；
// 界面切换语言只换显示，不等大模型；还没译到的文字先显示原文。
const fs = require('fs');
const path = require('path');
const { ticker } = require('../base/yieldy');
const { track, StopError } = require('../base/jobs');
const writer = require('./panowriter');
const archm = require('./panoarch'); // v3.30 业务 / 技术架构

const FRAMEWORK = [
  { key: 'scope', zh: '定义与范围', en: 'Definition & Scope', re: /定义|概述|概念|简介|什么是|范围|总体|overview|introduc|definition|what is|scope/i },
  { key: 'drivers', zh: '驱动因素与痛点', en: 'Drivers & Pain Points', re: /痛点|挑战|问题|驱动|背景|现状|需求|瓶颈|pain|challenge|problem|driver|background|issue/i },
  { key: 'tech', zh: '关键技术', en: 'Key Technologies', re: /技术|架构|平台|算法|模型|数据|传感|网络|technolog|architect|platform|algorithm|model|data|sensor|network/i },
  { key: 'solutions', zh: '解决方案与产品', en: 'Solutions & Products', re: /方案|产品|系统|功能|模块|服务|solution|product|system|feature|module|service/i },
  { key: 'scenarios', zh: '应用场景', en: 'Use Cases', re: /场景|应用|用例|流程|业务|scenario|use case|application|process|workflow/i },
  { key: 'cases', zh: '典型案例', en: 'Reference Cases', re: /案例|客户|项目|实践|落地|试点|case|customer|project|deployment|reference|pilot/i },
  { key: 'players', zh: '主要参与者', en: 'Key Players', re: /厂商|伙伴|供应商|生态|合作|竞争|参与方|机构|vendor|partner|supplier|ecosystem|competit|player|stakeholder/i },
  { key: 'standards', zh: '标准与政策', en: 'Standards & Policy', re: /标准|政策|规范|法规|合规|认证|指南|standard|policy|regulat|complian|certif|guideline/i },
  { key: 'value', zh: '价值与效益', en: 'Value & Benefits', re: /价值|效益|收益|提升|降低|节省|效率|成本|ROI|benefit|value|saving|efficien|improve|cost/i },
  { key: 'trends', zh: '趋势与展望', en: 'Trends & Outlook', re: /趋势|未来|展望|演进|路线|规划|下一步|trend|future|outlook|roadmap|evolution|next/i },
];
const LANG_NAME = { zh: '简体中文', en: 'English' };
const MAX_SOURCES = 80;
const MAX_ITEMS = 12;
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const other = (lang) => (lang === 'en' ? 'zh' : 'en');
const hasCjk = (s) => /[一-鿿]/.test(String(s || ''));
const safeName = (s, max = 40) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, max) || '全景图';

class Panorama {
  constructor(svc) {
    this.svc = svc;
    this.job = null;
    this.feed = [];
    this.ready = false;
    this.tr = new Map(); // 正在后台翻译：全景图 id → { lang, done, total }
  }
  get db() { return this.svc.store.db; }
  root() { return path.join(this.svc.dataDir, 'panorama'); }
  init() {
    if (this.ready) return;
    this.db.exec(`CREATE TABLE IF NOT EXISTS panoramas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, dir TEXT, lang TEXT, langs TEXT, dims INTEGER DEFAULT 0, items INTEGER DEFAULT 0,
      blanks INTEGER DEFAULT 0, sources INTEGER DEFAULT 0, files INTEGER DEFAULT 0, engine TEXT, created_at INTEGER, updated_at INTEGER)`);
    // v3.29：增量补充的未读条目数（红色角标）
    if (!this.db.prepare('PRAGMA table_info(panoramas)').all().some((c) => c.name === 'unread')) this.db.exec('ALTER TABLE panoramas ADD COLUMN unread INTEGER DEFAULT 0');
    this.ready = true;
  }

  // ---------- 过程 ----------
  step(level, kind, text, extra = {}) {
    const e = { at: Date.now(), level, kind, text, ...extra };
    this.feed.push(e);
    if (this.feed.length > 300) this.feed.splice(0, this.feed.length - 300);
    const log = this.svc.log;
    if (log) (level === 'error' ? log.error : level === 'warn' ? log.warn : log.info).call(log, `[全景图] ${text}`);
    this.emit();
    return e;
  }
  emit() { this.svc.emit('pano', this.state()); }
  state() { return { running: !!this.job, label: this.job ? (this.job.h && this.job.h.status === 'paused' ? `已暂停：${this.job.label}` : this.job.label) : '', id: this.job ? this.job.id : null, topic: this.job ? this.job.topic : '', started: this.job ? this.job.started : null, feed: this.feed.slice(-120) }; }
  cancel() { if (this.job) { if (this.job.h && this.job.h.stop) this.job.h.stop(); else { this.job.cancel = true; this.job.abort.abort(); this.step('warn', 'cancel', '已中止'); } } return true; }
  /** 改用排队的后台任务翻译（v3.34） */
  registerJobs(jobs) {
    jobs.register('panoTranslate', { run: (a, h) => this.runTranslate(a, h) });
    jobs.register('panoBuild', { restart: (a) => this.build(a) });
  }

  // ---------- 存储 ----------
  dirOf(row) { return row && row.dir ? path.join(this.svc.dataDir, row.dir) : null; }
  list() {
    this.init();
    return this.db.prepare('SELECT * FROM panoramas ORDER BY updated_at DESC').all().map((r) => ({ ...r, langs: String(r.langs || '').split(',').filter(Boolean), path: this.dirOf(r) }));
  }
  row(id) { this.init(); return this.db.prepare('SELECT * FROM panoramas WHERE id = ?').get(Number(id)); }
  load(id) {
    const r = this.row(id);
    if (!r) throw new Error('全景图不存在（可能已移到回收站）');
    const f = path.join(this.dirOf(r), 'panorama.json');
    let p;
    try { p = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`读取全景图失败：${e.message}`); }
    return this.fillLocal({ ...p, id: r.id, dir: this.dirOf(r) });
  }
  get(id) { const p = this.load(id); return { ...p, stats: writer.stats(p), langs: this.langsOf(p), tr: this.trState(p) }; }
  /** 另一种语言的翻译情况：{ lang, done, total, status }，都译好了为 null */
  trState(p) {
    const lang = this.missingLang(p);
    if (!lang) return null;
    const all = this.nodes(p).filter((n) => n.v && String(n.v[other(lang)] || '').trim());
    const j = this.svc.jobs ? this.svc.jobs.last('panoTranslate', String(p.id)) : null;
    const h = j && this.svc.jobs.live.get(j.id);
    return { lang, done: all.filter((n) => String(n.v[lang] || '').trim()).length, total: all.length, status: h ? h.status : j ? j.status : '', error: (j && !h && j.error) || '', jobId: j ? j.id : null };
  }
  missingLang(p) { const have = this.langsOf(p); return ['zh', 'en'].find((l) => !have.includes(l)) || null; }
  /** 哪些语言是完整的（每个文字节点都有该语言） */
  langsOf(p) {
    const nodes = this.nodes(p);
    return ['zh', 'en'].filter((l) => nodes.every((n) => !n.v || !String(n.v[other(l)] || '').trim() || String(n.v[l] || '').trim()));
  }
  nodes(p) {
    const out = [{ id: 'title', v: p.title }, { id: 'summary', v: p.summary }];
    (p.dims || []).forEach((d, i) => { out.push({ id: `d${i}`, v: d.name }); (d.items || []).forEach((it, j) => out.push({ id: `d${i}i${j}`, v: it.text })); });
    out.push(...archm.nodes(p.arch));
    return out;
  }
  save(p, { touch = true } = {}) {
    this.init();
    this.fillLocal(p);
    const st = writer.stats(p);
    const now = touch || !p.updated ? Date.now() : p.updated;
    p.updated = now;
    let r = p.id ? this.row(p.id) : null;
    if (!r) {
      const ins = this.db.prepare('INSERT INTO panoramas(topic, lang, created_at, updated_at) VALUES (?, ?, ?, ?)').run(p.topic, p.lang, now, now);
      p.id = Number(ins.lastInsertRowid);
      const rel = path.join('panorama', `${p.id}_${safeName(p.topic)}`);
      this.db.prepare('UPDATE panoramas SET dir = ? WHERE id = ?').run(rel, p.id);
      r = this.row(p.id);
    }
    const dir = this.dirOf(r);
    fs.mkdirSync(dir, { recursive: true });
    const { dir: _d, stats: _s, langs: _l, ...data } = p;
    writer.writeText(path.join(dir, 'panorama.json'), JSON.stringify({ format: 'ppta-panorama', version: 1, ...data }, null, 2));
    const langs = this.langsOf(p);
    writer.writeText(path.join(dir, '全景图.md'), writer.toMd(p, langs.includes('zh') ? 'zh' : p.lang));
    if (langs.includes('en')) writer.writeText(path.join(dir, 'panorama.en.md'), writer.toMd(p, 'en'));
    this.db.prepare('UPDATE panoramas SET topic = ?, lang = ?, langs = ?, dims = ?, items = ?, blanks = ?, sources = ?, files = ?, engine = ?, updated_at = ?, unread = ? WHERE id = ?')
      .run(p.topic, p.lang, langs.join(','), st.dims, st.items, st.blanks, st.sources, st.files, p.engine || '', now, st.unread, p.id);
    return p;
  }
  backup(p) {
    try {
      const dir = path.join(p.dir || this.dirOf(this.row(p.id)), '历史版本');
      fs.mkdirSync(dir, { recursive: true });
      const z = (n) => String(n).padStart(2, '0'); const d = new Date();
      fs.copyFileSync(path.join(p.dir || this.dirOf(this.row(p.id)), 'panorama.json'), path.join(dir, `panorama_${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.json`));
    } catch { /* 第一次没有旧版本 */ }
  }
  /** 删除 → 应用回收站（表行 + 文件夹） */
  remove(ids = []) {
    this.init();
    let n = 0;
    for (const id of ids.map(Number)) {
      const r = this.row(id); if (!r) continue;
      const dir = this.dirOf(r);
      this.svc.trash.put({ kind: 'panorama', title: `全景图：${r.topic}`, detail: '全景图文件夹（JSON、Markdown、历史版本）一并移到回收站', rows: [this.svc.trash.snap('panoramas', 'id = ?', [id])], files: dir && fs.existsSync(dir) ? [dir] : [] });
      this.db.prepare('DELETE FROM panoramas WHERE id = ?').run(id);
      n++;
    }
    if (n) this.svc.log.info(`[全景图] ${n} 个全景图移到回收站`);
    return { removed: n };
  }

  // ---------- 生成 ----------
  /**
   * opts = { topic, lang, taskIds }（新建）| { id, mode: 'update' | 'rebuild', lang }
   * 返回完整的全景图
   */
  async build(opts = {}) {
    this.init();
    if (opts.mode === 'arch' && opts.id) return this.buildArch(opts.id, opts.lang);
    if (this.job) throw new Error('正在生成全景图，请等当前任务结束或中止');
    const old = opts.id ? this.load(opts.id) : null;
    const mode = old ? (opts.mode === 'rebuild' ? 'rebuild' : 'update') : 'new';
    const topic = clip(old ? old.topic : opts.topic, 60);
    if (!topic) throw new Error('请输入一个主题词');
    const lang = opts.lang === 'en' || opts.lang === 'zh' ? opts.lang : old ? old.lang : hasCjk(topic) ? 'zh' : 'en';
    const taskIds = old ? ((old.scope || {}).taskIds || []) : (opts.taskIds || []).map(Number);
    const t0 = Date.now();
    this.feed = [];
    this.job = { id: old ? old.id : null, topic, label: '理解主题', started: t0, abort: new AbortController() };
    this.trackJob(`${{ new: '生成', update: '增量更新', rebuild: '全部重建' }[mode]}：${topic}`, old ? { id: old.id, mode, lang } : { topic, lang, taskIds });
    const signal = this.job.abort.signal;
    const stopped = async () => !(await this.job.h.gate()) || this.job.cancel; // 暂停时停在步骤之间
    const ai = this.svc.ai;
    const eng = ai.engine();
    let after = null, fail = '';
    try {
      this.step('info', 'start', `${mode === 'new' ? '开始生成' : mode === 'update' ? '增量更新' : '全部重建'}全景图：「${topic}」，语言：${LANG_NAME[lang]}，${eng.ok ? `大模型：${eng.model}` : '离线整理（大模型不可用：按维度关键词归类）'}`);
      // 1. 主题的中英文名与检索关键词
      let keywords = [];
      const names = { zh: hasCjk(topic) ? topic : '', en: hasCjk(topic) ? '' : topic };
      if (eng.ok) {
        const kr = await ai.run('panoKeywords', { topic }, { timeoutMs: 60000, signal });
        if (await stopped()) return this.stopped();
        const kj = kr.ok ? require('../ai/ai').parseJson(kr.text) : null;
        if (kj) { keywords = (Array.isArray(kj.keywords) ? kj.keywords : []).map((x) => clip(x, 30)).filter(Boolean).slice(0, 16); if (kj.zh) names.zh = names.zh || clip(kj.zh, 40); if (kj.en) names.en = names.en || clip(kj.en, 60); }
        this.step(kj ? 'info' : 'warn', 'keywords', kj ? `主题：${names.zh || '-'} / ${names.en || '-'}；检索关键词：${keywords.join('、') || '（无）'}` : `大模型没有给出关键词（${kr.error || '格式不对'}），直接用主题词检索`, { detail: kr.ok ? kr.text.slice(0, 1500) : '' });
      }
      const query = [...new Set([topic, names.zh, names.en, ...keywords].filter(Boolean))].join(' ');
      // 2. 检索资料：LLMWiki 资料 + 资料库页面
      this.job.label = '检索资料';
      let wikiSrc = [];
      try { wikiSrc = await this.svc.wiki.retrieve(query, 12); } catch (e) { this.step('warn', 'wiki', `查 LLMWiki 失败：${e.message}`); }
      if (await stopped()) return this.stopped();
      const r = await this.svc.searchQuery(query, { slideLimit: 400, record: false, taskIds });
      if (await stopped()) return this.stopped();
      const score = new Map();
      for (const arr of Object.values(r.slides || {})) for (const x of arr || []) score.set(x.id, Math.max(score.get(x.id) || 0, x.score || 0.5));
      const wikiOf = new Map(wikiSrc.map((w) => [w.file_id, w]));
      const tk = ticker();
      for (const w of wikiSrc) {
        const p = tk(); if (p) await p;
        for (const s of this.db.prepare('SELECT id FROM slides WHERE file_id = ? ORDER BY idx LIMIT 12').all(w.file_id)) if (!score.has(s.id)) score.set(s.id, 0.3);
      }
      const known = new Set(old && mode === 'update' ? (old.sources || []).map((s) => s.slideId) : []);
      const ids = [...score.keys()].filter((id) => !known.has(id)).sort((a, b) => score.get(b) - score.get(a)).slice(0, 600);
      const files = new Map();
      const fileOf = (id) => { if (!files.has(id)) files.set(id, this.svc.store.getFile(id) || {}); return files.get(id); };
      const flt = this.svc.wiki.filterFor ? this.svc.wiki.filterFor() : null;
      const slides = this.svc.store.getSlides(ids, true)
        .filter((s) => fileOf(s.file_id).status !== 'recycled' && fileOf(s.file_id).id && String(`${s.title || ''}${s.text || ''}`).trim().length >= 6 && !(flt && flt.isNoise(s.title) && String(s.text || '').trim().length < 20))
        .sort((a, b) => (score.get(b.id) || 0) - (score.get(a.id) || 0))
        .slice(0, mode === 'update' ? 60 : MAX_SOURCES);
      const base = old && mode === 'update' ? (old.sources || []) : [];
      let next = base.reduce((m, s) => Math.max(m, Number(String(s.ref).slice(1)) || 0), 0);
      const runAt = Date.now();
      const fresh = slides.map((s) => { const f = fileOf(s.file_id); const w = wikiOf.get(s.file_id); return { ...(mode === 'update' ? { unread: runAt } : {}), ref: `S${++next}`, slideId: s.id, fileId: s.file_id, fileName: f.name, filePath: f.path, kind: f.kind || 'ppt', idx: s.idx, title: clip(s.title, 80), text: clip(s.text, 400), notes: clip(s.notes, 200), wiki: w ? w.slug : '' }; });
      this.step('info', 'search', `检索资料（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：LLMWiki ${wikiSrc.length} 份资料，资料库命中 ${score.size} 页${mode === 'update' ? `，其中新资料 ${fresh.length} 页` : `，选出 ${fresh.length} 页`}（来自 ${new Set(fresh.map((s) => s.fileId)).size} 份文件）`, { detail: fresh.slice(0, 40).map((s) => `${s.ref} 《${s.fileName}》第${s.idx}页 ${s.title}`).join('\n') });
      if (mode === 'update' && !fresh.length) { this.step('info', 'done', '没有新的资料，全景图保持不变'); return this.get(old.id); }
      if (!fresh.length && !base.length) throw new Error('资料库中没有找到与这个主题相关的资料：换个主题词，或先解析 / 炼化更多资料');
      if (await stopped()) return this.stopped();
      // 3. 整理成全景图
      this.job.label = eng.ok ? '大模型整理' : '离线整理';
      const sources = [...base, ...fresh];
      const refSet = new Set(sources.map((s) => s.ref));
      const prevDims = old && mode === 'update' ? old.dims : null;
      let built = null;
      const list = this.sourceList(fresh);
      if (eng.ok) {
        const b0 = Date.now();
        const existing = prevDims ? prevDims.map((d) => `## ${writer.tx(d.name, lang)}\n${(d.items || []).map((it) => `- ${writer.tx(it.text, lang)}`).join('\n') || '（空）'}`).join('\n') : '';
        const br = await ai.run('panoBuild', { topic, lang: LANG_NAME[lang], framework: FRAMEWORK.map((f) => f[lang]), existing, sources: list }, { timeoutMs: 300000, signal });
        if (await stopped()) return this.stopped();
        const bj = br.ok ? require('../ai/ai').parseJson(br.text) : null;
        if (bj && Array.isArray(bj.dims)) { built = bj; this.step('info', 'reply', `大模型整理完成（${((Date.now() - b0) / 1000).toFixed(1)} 秒${br.usage ? `，输入 ${br.usage.inputTokens || 0} / 输出 ${br.usage.outputTokens || 0} tokens` : ''}）`, { detail: br.text.slice(0, 6000) }); }
        else this.step('warn', 'reply', `大模型没有给出要求的 JSON（${br.error || '格式不对'}），改用离线规则整理`, { detail: br.ok ? br.text.slice(0, 3000) : '' });
      }
      const dims = this.merge(prevDims, built ? this.fromAi(built, refSet, lang) : this.offline(fresh, lang), lang, runAt);
      // 业务 / 技术架构（v3.30）：同一批资料，同样“只写有来源的组件、没有资料的层留白”
      this.job.label = eng.ok ? '整理业务 / 技术架构' : '离线整理架构';
      const archNew = await this.archStep(eng, { topic, lang, list, fresh, refSet, existing: old && mode === 'update' ? old.arch : null, signal });
      if (await stopped()) return this.stopped();
      const arch = archm.merge(old && mode === 'update' && old.arch ? old.arch : null, archNew, lang, runAt);
      const st0 = { items: dims.reduce((n, d) => n + d.items.length, 0), blanks: dims.filter((d) => !d.items.length).length };
      const p = old && mode === 'update' ? { ...old } : { topic, lang, created: Date.now(), runs: [], id: old ? old.id : null, dir: old ? old.dir : null };
      if (old && mode === 'rebuild') { p.created = old.created; p.runs = old.runs || []; }
      p.lang = lang;
      p.scope = { taskIds };
      p.keywords = keywords;
      p.dims = dims;
      p.arch = arch;
      p.sources = this.usedSources(sources, dims, arch);
      const titleText = built && built.title ? clip(built.title, 60) : (names[lang] || topic);
      const sumText = built && built.summary ? clip(built.summary, 300) : this.offlineSummary(topic, p, lang);
      if (!old || mode === 'rebuild' || !p.title) { p.title = { [lang]: titleText }; if (names[other(lang)] && mode !== 'update') p.title[other(lang)] = names[other(lang)]; }
      p.summary = { [lang]: sumText };
      p.engine = built ? eng.model : '离线整理';
      const newItems = mode === 'update' ? dims.reduce((n, d) => n + d.items.filter((it) => it.unread === runAt).length, 0) + archm.countUnread(arch.biz, runAt) + archm.countUnread(arch.tech, runAt) : 0;
      p.runs = [...(p.runs || []), { at: Date.now(), mode, added: fresh.length, items: st0.items, newItems, engine: p.engine, ms: Date.now() - t0 }].slice(-50);
      if (old) this.backup(old);
      this.save(p);
      this.job.id = p.id;
      after = p.id;
      this.step('info', 'done', `全景图已${mode === 'new' ? '生成' : mode === 'update' ? `增量补充 ${newItems} 条（红色角标标出）` : '重建'}：${dims.length} 个维度、${st0.items} 条（${st0.blanks} 个维度待补充），引用 ${p.sources.length} 页资料，用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
      return this.get(p.id);
    } catch (e) {
      if (this.job.cancel) return this.stopped();
      fail = e.message;
      this.step('error', 'error', `生成失败：${e.message}`);
      throw e;
    } finally {
      this.endJob(fail);
      if (after) this.translateLater(after);
    }
  }
  trackJob(title, args) {
    const j = this.job;
    j.h = track(this.svc, 'panoBuild', { title, args, onStop: () => { if (!j.cancel) { j.cancel = true; j.abort.abort(); this.step('warn', 'cancel', '已中止'); } }, onPause: () => this.emit() });
  }
  endJob(fail = '') {
    const j = this.job;
    this.job = null;
    if (j && j.h) j.h.finish(j.cancel ? 'stopped' : fail ? 'failed' : 'done', { error: j.cancel ? '' : fail });
    this.emit();
  }
  stopped() { this.step('warn', 'cancel', '全景图生成已中止，未保存'); return null; }

  /** 大模型结果 → 维度（按框架对齐；条目必须引用已知的来源编号，没有依据的条目丢弃） */
  fromAi(bj, refSet, lang) {
    const out = FRAMEWORK.map((f) => ({ key: f.key, name: { zh: f.zh, en: f.en }, items: [] }));
    const byName = new Map(FRAMEWORK.map((f, i) => [norm(f[lang]), i]));
    let dropped = 0, extra = 0;
    (bj.dims || []).forEach((d, k) => {
      let i = byName.get(norm(d.name));
      if (i == null) { const j = FRAMEWORK.findIndex((f) => norm(d.name).includes(norm(f[lang])) || norm(f[lang]).includes(norm(d.name))); if (j >= 0) i = j; }
      if (i == null && k < FRAMEWORK.length && norm(d.name) === '') i = k;
      let target;
      if (i != null) target = out[i];
      else { if (extra >= 2 || !clip(d.name, 20)) return; extra++; target = { key: `x${extra}`, name: { [lang]: clip(d.name, 20) }, items: [] }; out.push(target); }
      for (const it of Array.isArray(d.items) ? d.items : []) {
        const text = clip(typeof it === 'string' ? it : it && it.text, 80);
        const refs = [...new Set((it && Array.isArray(it.refs) ? it.refs : []).map((r) => `S${String(r).replace(/^\[?S/i, '').replace(/\]$/, '')}`).filter((r) => refSet.has(r)))];
        if (!text || !refs.length) { dropped++; continue; }
        target.items.push({ text: { [lang]: text }, refs: refs.slice(0, 6) });
      }
    });
    if (dropped) this.step('warn', 'verify', `有 ${dropped} 条没有注明有效的来源编号，已按“只写有依据的内容”丢弃`);
    return out;
  }
  /** 离线：按维度关键词把页面归类，页标题即条目 */
  offline(fresh, lang) {
    const out = FRAMEWORK.map((f) => ({ key: f.key, name: { zh: f.zh, en: f.en }, items: [] }));
    for (const s of fresh) {
      const head = `${s.title} ${clip(s.text, 120)}`;
      const i = FRAMEWORK.findIndex((f) => f.re.test(s.title || '')) >= 0 ? FRAMEWORK.findIndex((f) => f.re.test(s.title || '')) : FRAMEWORK.findIndex((f) => f.re.test(head));
      if (i < 0) continue;
      const text = clip(s.title || String(s.text || '').split(/\n/)[0], 60);
      if (!text) continue;
      out[i].items.push({ text: { [hasCjk(text) ? 'zh' : 'en']: text }, refs: [s.ref] });
    }
    // 离线时条目就是原文标题：原文是什么语言就放在什么语言里，另一种语言留给“翻译”
    for (const d of out) d.items = this.dedupe(d.items, lang).slice(0, MAX_ITEMS);
    return out;
  }
  dedupe(items, lang) {
    const seen = new Map(); const out = [];
    for (const it of items) {
      const k = norm(writer.tx(it.text, lang));
      if (!k) continue;
      if (seen.has(k)) {
        const o = seen.get(k); const before = o.refs.length;
        o.refs = [...new Set([...o.refs, ...it.refs])].slice(0, 6);
        if (it.unread && o.refs.length > before && !o.unread) o.unread = it.unread; // 原有条目补充了新来源，也算新补充
        continue;
      }
      seen.set(k, it); out.push(it);
    }
    return out;
  }
  /** 增量更新：新条目加到原有维度后面（同名去重，来源合并）；全部重建 / 新建直接用新的 */
  merge(prev, dims, lang, runAt = Date.now()) {
    if (!prev) return dims.map((d) => ({ ...d, items: this.dedupe(d.items, lang).slice(0, MAX_ITEMS) }));
    const out = prev.map((d) => ({ ...d, items: (d.items || []).map((it) => ({ ...it, refs: [...(it.refs || [])] })) }));
    for (const d of dims) {
      for (const it of d.items) it.unread = runAt; // 增量补充的条目：未读（界面红色角标），看过后 markRead 清除
      let t = out.find((x) => x.key === d.key) || out.find((x) => norm(writer.tx(x.name, lang)) === norm(writer.tx(d.name, lang)));
      if (!t) { if (!d.items.length) continue; t = { ...d, items: [] }; out.push(t); }
      t.items = this.dedupe([...t.items, ...d.items], lang).slice(0, MAX_ITEMS + 8);
    }
    return out;
  }
  /** 给大模型的资料片段：[S编号] 《文件》第 N 页｜标题｜正文｜讲解词 */
  sourceList(list) {
    return list.map((s) => `[${s.ref}] 《${clip(s.fileName, 30)}》第${s.idx}页｜${s.title || '（无标题）'}｜${clip(s.text, 220)}${s.notes ? `｜讲解词：${clip(s.notes, 120)}` : ''}`).join('\n');
  }
  /** 业务 / 技术架构（v3.30）：大模型 panoArch（组件与解读都要有来源编号），不可用或格式不对时离线按层关键词归类 */
  async archStep(eng, { topic, lang, list, fresh, refSet, existing, signal }) {
    if (eng.ok) {
      const t0 = Date.now();
      const r = await this.svc.ai.run('panoArch', { topic, lang: LANG_NAME[lang], biz: archm.BIZ.map((f) => f[lang]), tech: archm.TECH.map((f) => f[lang]), existing: existing ? archm.toText(existing, lang) : '', sources: list }, { timeoutMs: 300000, signal });
      if (this.job && this.job.cancel) return archm.emptyArch();
      const j = r.ok ? require('../ai/ai').parseJson(r.text) : null;
      if (j && (j.biz || j.tech)) {
        const { arch, dropped } = archm.fromAi(j, refSet, lang);
        const cnt = (k) => arch[k].layers.reduce((n, l) => n + l.items.length, 0);
        this.step('info', 'arch', `业务 / 技术架构整理完成（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：业务组件 ${cnt('biz')} 个、技术组件 ${cnt('tech')} 个，解读 ${arch.biz.notes.length + arch.tech.notes.length} 条`, { detail: r.text.slice(0, 6000) });
        if (dropped) this.step('warn', 'verify', `架构中有 ${dropped} 个组件 / 解读没有注明有效的来源编号，已丢弃`);
        return arch;
      }
      this.step('warn', 'arch', `大模型没有给出要求的架构 JSON（${r.error || '格式不对'}），改用离线规则整理架构`, { detail: r.ok ? r.text.slice(0, 3000) : '' });
    }
    const arch = archm.offline(fresh);
    this.step('info', 'arch', `离线整理架构：业务组件 ${arch.biz.layers.reduce((n, l) => n + l.items.length, 0)} 个、技术组件 ${arch.tech.layers.reduce((n, l) => n + l.items.length, 0)} 个（按层的关键词归类页面标题）`);
    return arch;
  }
  /** 为已有的全景图（v3.29 生成的，没有架构）用已有的来源补出业务 / 技术架构 */
  async buildArch(id, langOpt) {
    if (this.job) throw new Error('正在生成全景图，请等当前任务结束或中止');
    const old = this.load(id);
    const lang = langOpt === 'en' || langOpt === 'zh' ? langOpt : old.lang;
    const t0 = Date.now();
    this.feed = [];
    this.job = { id: old.id, topic: old.topic, label: '整理业务 / 技术架构', started: t0, abort: new AbortController() };
    this.trackJob(`生成架构图：${old.topic}`, { id: old.id, mode: 'arch', lang });
    const eng = this.svc.ai.engine();
    let after = null, fail = '';
    try {
      this.step('info', 'start', `生成业务 / 技术架构：「${old.topic}」，用已有的 ${(old.sources || []).length} 页资料`);
      if (!(old.sources || []).length) throw new Error('这个全景图没有来源资料，请先“⟳ 全部重建”');
      const refSet = new Set(old.sources.map((s) => s.ref));
      const archNew = await this.archStep(eng, { topic: old.topic, lang, list: this.sourceList(old.sources), fresh: old.sources, refSet, existing: null, signal: this.job.abort.signal });
      if (!(await this.job.h.gate())) return this.stopped();
      const p = { ...old, arch: archm.merge(null, archNew, lang) };
      const n = archm.KIND_KEYS.reduce((a, k) => a + p.arch[k].layers.reduce((x, l) => x + l.items.length, 0), 0);
      p.runs = [...(p.runs || []), { at: Date.now(), mode: 'arch', added: 0, items: n, engine: eng.ok ? eng.model : '离线整理', ms: Date.now() - t0 }].slice(-50);
      this.backup(old);
      this.save(p);
      after = p.id;
      this.step('info', 'done', `业务 / 技术架构已生成：${n} 个组件，用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
      return this.get(id);
    } catch (e) {
      if (this.job && this.job.cancel) return this.stopped();
      fail = e.message;
      this.step('error', 'error', `生成架构失败：${e.message}`);
      throw e;
    } finally { this.endJob(fail); if (after) this.translateLater(after); }
  }
  /** 只保留被引用的来源（编号不变） */
  usedSources(sources, dims, arch = null) {
    const used = new Set([...dims.flatMap((d) => d.items.flatMap((it) => it.refs)), ...archm.refsOf(arch)]);
    return sources.filter((s) => used.has(s.ref));
  }
  offlineSummary(topic, p, lang) {
    const st = writer.stats(p);
    return lang === 'en'
      ? `Compiled from ${st.sources} pages in ${st.files} files of the library: ${st.items} items across ${st.dims - st.blanks} dimensions; ${st.blanks} dimensions have no material yet.`
      : `根据资料库中 ${st.files} 份文件的 ${st.sources} 页资料整理：${st.dims - st.blanks} 个维度共 ${st.items} 条，${st.blanks} 个维度暂无资料（留白）。`;
  }

  // ---------- 中英文（v3.34：后台提前翻译，切换语言时直接显示） ----------
  /** 不需要大模型就能补上的译文：框架维度名称内置双语，标题与主题词同语言时用主题词 */
  fillLocal(p) {
    for (const d of p.dims || []) { const f = FRAMEWORK.find((x) => x.key === d.key); if (f) d.name = { zh: f.zh, en: f.en }; }
    if (p.arch) archm.fixNames(p.arch);
    if (p.title && p.topic) { const l = hasCjk(p.topic) ? 'zh' : 'en'; if (!p.title[l]) p.title[l] = p.topic; }
    return p;
  }
  /** 把缺的语言加入后台翻译队列；force = false 时：这份内容已经译过一次（译完、失败或被关闭）的不再自动重试 */
  translateLater(id, { force = false } = {}) {
    if (!this.svc.jobs || !this.svc.ai.engine().ok) return null;
    let p;
    try { p = this.load(id); } catch { return null; }
    const lang = this.missingLang(p);
    if (!lang) return null;
    const last = this.svc.jobs.last('panoTranslate', String(id));
    if (!force && last && last.created_at >= (p.updated || 0) && ['done', 'failed', 'stopped'].includes(last.status)) return null;
    return this.svc.jobs.enqueue('panoTranslate', { title: `${p.topic} → ${LANG_NAME[lang]}`, args: { id: p.id }, key: String(p.id), front: force });
  }
  async runTranslate({ id }, h) {
    let left = 0;
    for (const lang of ['zh', 'en']) if (!this.langsOf(this.load(id)).includes(lang)) left += (await this.translate(id, lang, { h })).left;
    this.save(this.load(id), { touch: false });
    return left ? `有 ${left} 处没有译文，显示原文` : '';
  }
  /** 等同一个全景图的生成 / 更新做完（它会整体保存，译文以新内容为准） */
  async notBuilding(id, h) { while (this.job && this.job.id === id) { if (h && h.cancelled) return; await new Promise((r) => setTimeout(r, 300)); } }
  /**
   * 把缺少 lang 译文的节点分批翻译，每批译完就存盘（暂停、关闭、退出都不丢已译的部分）。
   * 翻译期间全景图可能被更新 / 标为已读：每批都重新读取最新内容，只写回“原文没变”的节点。
   */
  async translate(id, lang, { h = null, size = 40 } = {}) {
    if (lang !== 'zh' && lang !== 'en') throw new Error('只支持中文 / English');
    const from = other(lang);
    const need = (p) => this.nodes(p).filter((n) => n.v && !String(n.v[lang] || '').trim() && String(n.v[from] || '').trim());
    const abort = new AbortController();
    if (h) h.onStop = () => abort.abort();
    const tried = new Map(); // 原文 → 试过几次（没有给出译文的最多再试一次）
    let p = this.load(id);
    const total0 = need(p).length;
    if (total0 && this.svc.log) this.svc.log.info(`[全景图] 后台翻译「${p.topic}」为 ${LANG_NAME[lang]}：${total0} 处文字`);
    let done = 0;
    try {
      for (;;) {
        if (h) await h.check();
        await this.notBuilding(id, h);
        p = this.load(id);
        const todo = need(p).filter((n) => (tried.get(n.v[from]) || 0) < 2);
        const left = need(p).length;
        const total = done + left;
        this.tr.set(Number(id), { lang, done, total });
        if (h) h.update(done, total, LANG_NAME[lang]);
        this.svc.emit('panoLang', { id: Number(id), lang, done, total, status: 'running' });
        if (!todo.length) { if (h) h.update(done, total); return { left, done }; }
        const part = todo.slice(0, size);
        const r = await this.svc.ai.require('panoTranslate', { to: LANG_NAME[lang], topic: p.topic, items: part.map((n) => ({ id: n.id, text: n.v[from] })) }, { timeoutMs: 180000, signal: abort.signal });
        if (h && h.cancelled) throw new StopError();
        const j = require('../ai/ai').parseJson(typeof r === 'string' ? r : r && r.text);
        const t = j && (j.t || j.items || j);
        if (!t || typeof t !== 'object') throw new Error('大模型返回的译文不是要求的 JSON 格式');
        const bySrc = new Map();
        for (const n of part) { tried.set(n.v[from], (tried.get(n.v[from]) || 0) + 1); const v = String(t[n.id] || '').trim(); if (v) bySrc.set(n.v[from], clip(v, n.id === 'summary' ? 400 : 120)); }
        await this.notBuilding(id, h);
        const now = this.load(id);
        for (const n of need(now)) { const v = bySrc.get(n.v[from]); if (v) { n.v[lang] = v; done++; } }
        this.save(now, { touch: false });
      }
    } finally {
      this.tr.delete(Number(id));
      this.svc.emit('panoLang', { id: Number(id), lang, status: 'end' });
    }
  }

  /** 标为已读：nodeIds = ['d0i3', …]（条目）/ ['S12', …]（来源）；不传 = 全部已读。不改更新时间、不备份 */
  markRead(id, nodeIds = null) {
    const p = this.load(id);
    const want = nodeIds ? new Set(nodeIds) : null;
    let n = 0;
    (p.dims || []).forEach((d, i) => (d.items || []).forEach((it, j) => { if (it.unread && (!want || want.has(`d${i}i${j}`))) { delete it.unread; n++; } }));
    for (const s of p.sources || []) if (s.unread && (!want || want.has(s.ref))) { delete s.unread; n++; }
    n += archm.markRead(p.arch, want);
    if (n) this.save(p, { touch: false });
    return this.get(id);
  }

  /** 导出：format = md | html | pptx | docx */
  /** 架构图 SVG（界面：css 变量跟随浅色 / 深色；exportMode：固定浅色，供画成 PNG） */
  archSvg(id, kind, lang, { exportMode = false, fit = null } = {}) {
    const p = this.load(id);
    const l = lang === 'en' || lang === 'zh' ? lang : p.lang;
    const box = fit && Number(fit.w) > 0 && Number(fit.h) > 0 ? { w: Math.min(4000, Number(fit.w)), h: Math.min(4000, Number(fit.h)) } : null;
    return writer.archDiagram(p, kind, l, exportMode ? {} : { css: true, header: false, fit: box });
  }
  export(id, opts = {}) {
    const p = this.load(id);
    const r = writer.exportPanorama(p, opts);
    this.svc.log.info(`[全景图] 导出「${p.topic}」${opts.format === 'svg' || opts.format === 'png' ? `的${opts.kind === 'tech' ? '技术' : '业务'}架构图` : ''}为 ${opts.format}（${opts.lang === 'en' ? 'English' : '中文'}）：${r.path}`);
    return r;
  }
}

module.exports = { Panorama, FRAMEWORK };
