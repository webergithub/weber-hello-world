'use strict';
// PPT 翻译（v3.38）：逐段翻译每个文本框、组合、表格、SmartArt、图表（可选讲解词）中的文字，写回原来的位置，保留每段的格式。
// 一段里有几种格式时用 <r1>…</r1> 标记交给大模型，译文按标记还原；页码 / 日期等域用 <f1/>。
// 译文按“语言 + 术语 + 原文”缓存（ppt_tm 表）：同一句话全篇译法一致，中途关闭后再做不重复请求。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const { openZip } = require('../base/zip');
const { saveEdited } = require('../base/zipwriter');
const { pausable, StopError } = require('../base/jobs');
const { kids, all, NS_A } = require('../base/ooxml');
const { Deck, partsOf } = require('./fontunify');

// 代码 → [中文名, 给大模型的名称, a:rPr 的 lang, 需要指定的字体（原字体多半没有这种文字）, 从右到左]
const LANGS = {
  en: ['英文', 'English', 'en-US'], zh: ['简体中文', '简体中文', 'zh-CN'], 'zh-Hant': ['繁体中文', '繁體中文', 'zh-TW'],
  ja: ['日文', '日本語', 'ja-JP', 'Yu Gothic'], ko: ['韩文', '한국어', 'ko-KR', 'Malgun Gothic'], de: ['德文', 'Deutsch', 'de-DE'], fr: ['法文', 'Français', 'fr-FR'],
  es: ['西班牙文', 'Español', 'es-ES'], pt: ['葡萄牙文', 'Português', 'pt-BR'], it: ['意大利文', 'Italiano', 'it-IT'], ru: ['俄文', 'Русский', 'ru-RU'],
  ar: ['阿拉伯文', 'العربية', 'ar-SA', 'Arial', true], th: ['泰文', 'ไทย', 'th-TH', 'Leelawadee UI'], vi: ['越南文', 'Tiếng Việt', 'vi-VN', 'Arial'], id: ['印尼文', 'Bahasa Indonesia', 'id-ID'],
};
/** 目标语言：内置代码，或用户自己写的语言名称 */
function langOf(code) {
  const c = String(code || '').trim();
  const l = Object.prototype.hasOwnProperty.call(LANGS, c) ? LANGS[c] : null;
  if (l) return { code: c, name: l[0], ask: l[1], tag: l[2], font: l[3] || '', rtl: !!l[4] };
  const name = c.replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 30);
  if (!name) throw new Error('请选择目标语言');
  return { code: name, name, ask: name, tag: '', font: '', rtl: false };
}
const HAN = /[\u3400-\u9fff\uf900-\ufaff]/, KANA = /[\u3040-\u30ff]/, HANGUL = /[\uac00-\ud7af]/, LETTER = /\p{L}/u;
const isCjk = (code) => /^(zh|ja|ko)/.test(code);
/** 一段文字的大致语种：zh / ja / ko / latin / other */
const scriptOf = (t) => (KANA.test(t) ? 'ja' : HANGUL.test(t) ? 'ko' : HAN.test(t) ? 'zh' : /[\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f]/.test(t) ? 'other' : 'latin');
/** 不需要翻译：没有文字（数字、符号）、缩写 / 型号 / 网址、已经是目标语言（全篇主要不是这种语言时） */
function skip(text, lang, main) {
  const t = text.replace(/<\/?[rf]\d+\/?>/g, '').trim();
  if (!LETTER.test(t)) return true;
  if (/^(https?:\/\/|www\.)\S+$|^\S+@\S+\.\S+$/i.test(t)) return true;
  const s = scriptOf(t);
  if (s === 'latin' && (t.length <= 1 || /^[A-Z0-9][A-Z0-9 .\-_/&+%:#()]*$/.test(t)) && t.length <= 24 && !/[A-Z]{4,} [A-Z]{4,}/.test(t)) return true;
  if (s === 'latin' && lang.code === 'en' && main !== 'latin') return true; // 中文材料里本来就是英文的部分
  if (lang.code === 'zh' && s === 'zh' && main !== 'zh') return true;
  return false;
}

// ---------- 一段 ↔ 带标记的文字 ----------
const RUNLIKE = (n) => n.nodeName !== 'a:pPr' && n.nodeName !== 'a:endParaRPr';
const xs = new XMLSerializer();
const fmtKey = (r) => { const p = kids(r, 'a:rPr')[0]; if (!p) return ''; return xs.serializeToString(p).replace(/\s(lang|altLang|dirty|err|smtClean|xmlns(:\w+)?|noProof|bmk)="[^"]*"/g, ''); };
/** → { text, plain, write(译文, lang) }；没有文字时返回 null */
function encode(p) {
  const parts = []; const fmts = []; const fields = [];
  for (const c of kids(p)) {
    if (!RUNLIKE(c)) continue;
    if (c.nodeName === 'a:r') {
      const t = (kids(c, 'a:t')[0] || {}).textContent || '';
      if (!t) continue;
      const key = fmtKey(c); let g = fmts.findIndex((f) => f.key === key);
      if (!t.trim() && parts.length && parts[parts.length - 1].g != null) g = parts[parts.length - 1].g; // 空白跟着前一段的格式
      if (g < 0) { fmts.push({ key, node: c, n: 0 }); g = fmts.length - 1; }
      fmts[g].n += t.trim().length;
      const last = parts[parts.length - 1];
      if (last && last.g === g) last.t += t; else parts.push({ g, t });
    } else if (c.nodeName === 'a:br') { const last = parts[parts.length - 1]; if (last && last.g != null) last.t += '\n'; else parts.push({ g: 0, t: '\n' }); } else { fields.push(c); parts.push({ f: fields.length }); }
  }
  const plain = parts.map((x) => x.t || '').join('');
  if (!plain.trim() || !fmts.length) return null;
  const used = new Set(parts.filter((x) => x.g != null && x.t.trim()).map((x) => x.g));
  const tagged = used.size > 1 && parts.length <= 16;
  const text = parts.map((x) => (x.f ? `<f${x.f}/>` : tagged && x.t.trim() ? `<r${x.g + 1}>${x.t}</r${x.g + 1}>` : x.t)).join('').trim();
  const main = fmts.reduce((b, f, i) => (f.n > fmts[b].n ? i : b), 0);
  const write = (out, lang) => {
    const doc = p.ownerDocument;
    const segs = []; let cur = main; const seen = new Set();
    for (const tok of String(out).split(/(<\/?r\d+>|<f\d+\/>)/)) {
      let m;
      if ((m = /^<r(\d+)>$/.exec(tok))) cur = fmts[m[1] - 1] ? m[1] - 1 : main;
      else if (/^<\/r\d+>$/.test(tok)) cur = main;
      else if ((m = /^<f(\d+)\/>$/.exec(tok))) { if (fields[m[1] - 1] && !seen.has(m[1])) { seen.add(m[1]); segs.push({ node: fields[m[1] - 1] }); } } else if (tok) segs.push({ g: cur, t: tok });
    }
    fields.forEach((node, i) => { if (!seen.has(String(i + 1))) segs.push({ node }); });
    for (const c of kids(p)) if (RUNLIKE(c)) p.removeChild(c);
    const end = kids(p, 'a:endParaRPr')[0] || null;
    const add = (n) => (end ? p.insertBefore(n, end) : p.appendChild(n));
    for (const s of segs) {
      if (s.node) { add(s.node); continue; }
      s.t.split('\n').forEach((line, i) => {
        if (i) add(doc.createElementNS(NS_A, 'a:br'));
        if (!line) return;
        const r = fmts[s.g].node.cloneNode(true); // 沿用原来的字体、颜色、加粗、超链接
        const t = kids(r, 'a:t')[0]; while (t.firstChild) t.removeChild(t.firstChild); t.appendChild(doc.createTextNode(line));
        if (lang) dress(doc, r, lang);
        add(r);
      });
    }
    if (lang && lang.rtl) { let pr = kids(p, 'a:pPr')[0]; if (!pr) { pr = doc.createElementNS(NS_A, 'a:pPr'); p.insertBefore(pr, p.firstChild); } pr.setAttribute('rtl', '1'); const al = pr.getAttribute('algn'); if (!al || al === 'l') pr.setAttribute('algn', 'r'); }
  };
  return { text, plain: plain.replace(/\s+/g, ' ').trim(), write };
}
/** 译文的语言标记；目标文字原字体多半没有时换成能显示的字体 */
function dress(doc, r, lang) {
  let pr = kids(r, 'a:rPr')[0];
  if (!pr) { pr = doc.createElementNS(NS_A, 'a:rPr'); r.insertBefore(pr, r.firstChild); }
  if (lang.tag) pr.setAttribute('lang', lang.tag);
  for (const a of ['altLang', 'err', 'dirty']) if (pr.hasAttribute(a)) pr.removeAttribute(a);
  if (lang.font) require('./fontunify').applyRun(doc, pr, isCjk(lang.code) ? { ea: lang.font } : { latin: lang.font });
}

/** 一页中的全部段落（文本框、组合、表格），顺序固定：[{ key, kind, p, enc }] */
function slideUnits(doc) {
  const out = [];
  const push = (key, kind, p) => { const enc = encode(p); if (enc) out.push({ key, kind, p, enc }); };
  all(doc, 'p:sp').forEach((sp, i) => {
    const tb = kids(sp, 'p:txBody')[0]; if (!tb) return;
    const nv = kids(sp, 'p:nvSpPr')[0], pr = nv && kids(nv, 'p:nvPr')[0], ph = pr && kids(pr, 'p:ph')[0];
    const type = ph ? ph.getAttribute('type') || 'body' : '';
    if (type === 'sldNum') return;
    kids(tb, 'a:p').forEach((p, k) => push(`${i}.${k}`, /itle$/i.test(type) && type !== 'subTitle' ? '标题' : '文字', p));
  });
  all(doc, 'a:tbl').forEach((t, i) => kids(t, 'a:tr').forEach((tr, r) => kids(tr, 'a:tc').forEach((tc, c) => { const tb = kids(tc, 'a:txBody')[0]; if (tb) kids(tb, 'a:p').forEach((p, k) => push(`t${i}.${r}.${c}.${k}`, '表格', p)); })));
  return out;
}
/** SmartArt（数据与图形）、讲解词：普通段落 */
const looseUnits = (doc, kind, pre) => all(doc, 'a:p').map((p, k) => ({ key: `${pre}${k}`, kind, p, enc: encode(p) })).filter((u) => u.enc);
/** 图表：标题等富文本 + 缓存的分类 / 系列名 */
function chartUnits(doc, pre) {
  const out = looseUnits(doc, '图表', `${pre}p`);
  let k = 0;
  for (const c of [...all(doc, 'c:strCache'), ...all(doc, 'c:strLit')]) for (const v of all(c, 'c:v')) {
    const t = (v.textContent || '').trim(); k++;
    if (t) out.push({ key: `${pre}v${k}`, kind: '图表', enc: { text: t, plain: t, write: (x) => { while (v.firstChild) v.removeChild(v.firstChild); v.appendChild(doc.createTextNode(String(x).replace(/\n/g, ' '))); } } });
  }
  return out;
}

/** 术语对照：每行“原文 = 译文” */
const parseTerms = (s) => String(s || '').split(/\r?\n/).map((l) => /^\s*(.+?)\s*(?:=|＝|→|\t)\s*(.+?)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]).slice(0, 500);

class Translator {
  /** since（fresh 时）：这个时间以后译的可以用——任务中止后继续，不重译已经译好的页 */
  constructor(svc, { to, terms = '', fresh = false, since = 0 }) {
    this.svc = svc; this.lang = langOf(to); this.terms = parseTerms(terms); this.fresh = !!fresh; this.since = since; this.tell = () => {}; this.mem = new Map();
    svc.store.db.exec('CREATE TABLE IF NOT EXISTS ppt_tm (k TEXT PRIMARY KEY, dst TEXT, at INTEGER)');
    this.salt = `${this.lang.code}|${JSON.stringify(this.terms)}|`;
  }
  key(t) { return crypto.createHash('sha1').update(this.salt + t).digest('hex'); }
  known(t) {
    if (this.mem.has(t)) return this.mem.get(t);
    if (this.fresh && !this.since) return null;
    const r = this.svc.store.db.prepare('SELECT dst FROM ppt_tm WHERE k = ? AND at >= ?').get(this.key(t), this.fresh ? this.since : 0);
    if (r) this.mem.set(t, r.dst);
    return r ? r.dst : null;
  }
  learn(t, dst) { this.mem.set(t, dst); this.svc.store.db.prepare('INSERT OR REPLACE INTO ppt_tm(k, dst, at) VALUES (?,?,?)').run(this.key(t), dst, Date.now()); }
  /** 一次大模型请求（可暂停） → { 编号: 文字 }；tell 报告正在等什么（界面上一直看得到动静） */
  async ask(task, input, h, signal) {
    let n = 0; this.tell('等待大模型回复');
    const r = await pausable(h, signal, (sg) => this.svc.ai.require(task, input, { signal: sg, timeoutMs: this.svc.ai.waitMs(240), onDelta: (d) => { n += String(d || '').length; this.tell(`大模型正在回复，已收到 ${n} 字`); } }));
    if (r.aborted) throw new StopError();
    const j = require('../ai/ai').parseJson(typeof r === 'string' ? r : r && r.text);
    const t = j && (j.t || j.items || j);
    if (!t || typeof t !== 'object') throw new Error('大模型返回的不是要求的 JSON 格式');
    return Array.isArray(t) ? Object.fromEntries(t.map((x) => [x.id, x.text])) : t;
  }
  /** 同时最多 3 个请求；某一批失败时：全部失败才报错 */
  async pool(batches, h, fn) {
    const abort = new AbortController(); const stop = () => abort.abort();
    const prev = h.onStop; h.onStop = () => { stop(); if (prev) prev(); };
    let i = 0, bad = 0, err = null;
    const work = async () => { while (i < batches.length) { const b = batches[i++]; try { await fn(b, abort.signal); } catch (e) { if (h.cancelled || (e && e.stopped)) throw new StopError(); bad++; err = e; this.svc.log.warn(`[PPT 翻译] 一批文字没有完成：${e.message}`); this.tell(`有一批没有完成：${e.message}`); if (bad >= 3 && bad === i) { i = batches.length; } } } };
    try { await Promise.all(Array.from({ length: Math.min(3, batches.length) }, work)); } finally { h.onStop = prev; }
    if (bad && bad === batches.length) throw err;
  }
  /** 把 texts（去重后的带标记原文，附页码与类型）翻译完；没译出的换小一点的批再试一次（超时的不再等一遍）；progress(done, total) */
  async translate(list, h, topic, progress) {
    const todo = list.filter((x) => this.known(x.text) == null);
    const total = todo.length; let done = 0;
    for (let round = 0; round < 2; round++) {
      const left = todo.filter((x) => !this.mem.has(x.text));
      if (!left.length) break;
      const batches = []; let b = [], n = 0;
      for (const x of left) { if (b.length && (b.length >= (round ? 10 : 30) || n + x.text.length > (round ? 800 : 2500))) { batches.push(b); b = []; n = 0; } b.push(x); n += x.text.length; }
      if (b.length) batches.push(b);
      await this.pool(batches, h, async (bt, signal) => {
        const src = bt.map((x) => x.text).join('\n');
        const t = await this.ask('pptTranslate', { to: this.lang.ask, topic, terms: this.terms.filter(([a]) => src.includes(a)), items: bt.map((x, i) => ({ id: String(i + 1), page: x.page, kind: x.kind, text: x.text })) }, h, signal);
        bt.forEach((x, i) => { const v = clean(t[String(i + 1)]); if (v && !this.mem.has(x.text)) { this.learn(x.text, v); done++; } });
        progress(done, total);
      }).catch((e) => { if (round || (e && e.stopped) || /超时/.test(e.message)) throw e; this.tell(`再试一次：${e.message}`); });
    }
    return todo.filter((x) => !this.mem.has(x.text)).length;
  }
  /** 精简：[{ src, text, max }] → 每项对应的更短说法（没有变短的返回 null） */
  async shorten(items, h, progress) {
    const key = (x) => `精简|${x.max}|${x.text}`; const out = items.map((x) => this.known(key(x))); const batches = []; // 精简过的也记下来：继续、重做时结果一样
    const need = items.map((x, i) => ({ ...x, i })).filter((x) => out[x.i] == null);
    for (let i = 0; i < need.length; i += 30) batches.push(need.slice(i, i + 30));
    let done = 0;
    await this.pool(batches, h, async (bt, signal) => {
      const t = await this.ask('pptShorten', { to: this.lang.ask, items: bt.map((x, k) => ({ id: String(k + 1), max: x.max, source: x.src, text: x.text })) }, h, signal);
      bt.forEach((x, k) => { const v = clean(t[String(k + 1)]); if (v && bare(v).length < bare(x.text).length && bare(v)) { out[x.i] = v; this.learn(key(x), v); } });
      done += bt.length; progress(done, need.length);
    }).catch((e) => { if (e && e.stopped) throw e; this.svc.log.warn(`[PPT 翻译] 精简表达失败，改为只缩小字号：${e.message}`); });
    return out;
  }
}
const clean = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\r/g, '').trim() : '');
const bare = (t) => String(t).replace(/<\/?[rf]\d+\/?>/g, '').trim();

/**
 * 翻译 inPath 的所选页面，写到 outPath。
 * layouts = 版式 / 母版上固定的文字也译（默认只在译全部页时）；main = 全篇主要语种（逐页翻译时先用 mainScript 算好）
 * → { stats, pairs: Map(`页|key` → { page, key, kind, src, dst }), left: 没译出的条数 }
 */
async function translatePptx(inPath, outPath, tr, { pages = null, notes = false, h, onProgress = () => {}, topic = '', layouts = null, main = null }) {
  const zip = await openZip(inPath);
  try {
    const { deck, docs } = await readDocs(zip, { pages, notes, h, layouts });
    if (!main) main = mainOf(docs);
    const uniq = new Map(); let units = 0, skipped = 0;
    for (const d of docs) for (const u of d.units) { units++; if (skip(u.enc.text, tr.lang, main)) { skipped++; u.skip = true; } else if (!uniq.has(u.enc.text)) uniq.set(u.enc.text, { text: u.enc.text, page: d.page, kind: u.kind }); }
    const left = await tr.translate([...uniq.values()], h, topic, onProgress);
    await h.check();
    const pairs = new Map(); const edits = new Map(); let done = 0; const names = new Map();
    for (const d of docs) {
      let n = 0;
      for (const u of d.units) {
        if (u.skip) continue;
        const dst = tr.known(u.enc.text);
        const row = { page: d.page, key: u.key, kind: u.kind, src: u.enc.plain, dst: dst == null ? '' : bare(dst).replace(/\s+/g, ' ') };
        if (d.type !== 'diagramData') pairs.set(`${d.page}|${u.key}`, row);
        if (dst == null) { row.state = 'left'; continue; }
        u.enc.write(dst, tr.lang); n++; done++;
        if (u.kind === '图表') names.set(u.enc.plain, bare(dst));
      }
      if (n) edits.set(d.part, xs.serializeToString(d.doc));
      if (n && d.type === 'chart') { // 图表内嵌的工作簿：在 PowerPoint 中点“编辑数据”时不变回原文
        const pk = (await deck.rels(d.part)).find((r) => r.type === 'package' && /\.xlsx$/i.test(r.abs) && zip.has(r.abs));
        if (pk && !edits.has(pk.abs)) { const b = await workbook(await zip.buffer(pk.abs), names).catch(() => null); if (b) edits.set(pk.abs, b); }
      }
    }
    await saveEdited(zip, edits, outPath);
    return { stats: { units, skipped, done, uniq: uniq.size }, pairs, left };
  } finally { zip.close(); }
}
/** 所选页面里要翻译的部件与段落 */
async function readDocs(zip, { pages, notes, h, layouts }) {
  const deck = new Deck(zip); const parts = await partsOf(zip, deck);
  const want = pages ? new Set(pages) : null;
  const docs = []; const seen = new Set();
  const open = async (part) => new DOMParser().parseFromString(await zip.text(part), 'text/xml');
  const take = async (part, page, make, type) => { if (seen.has(part) || !zip.has(part)) return; seen.add(part); const doc = await open(part); docs.push({ part, page, doc, type, units: make(doc) }); };
  for (let i = 0; i < parts.slides.length; i++) {
    if (want && !want.has(i + 1)) continue;
    await h.check();
    const page = i + 1, part = parts.slides[i];
    await take(part, page, slideUnits, 'slide');
    let c = 0;
    for (const r of await deck.rels(part)) {
      if (r.type === 'chart') { c++; await take(r.abs, page, (d) => chartUnits(d, `c${c}.`), 'chart'); } else if (r.type === 'diagramDrawing' || r.type === 'diagramData') await take(r.abs, page, (d) => looseUnits(d, 'SmartArt', r.type === 'diagramData' ? 'd' : 'g'), r.type);
      else if (notes && r.type === 'notesSlide') await take(r.abs, page, (d) => slideUnits(d).map((u) => ({ ...u, key: `n${u.key}`, kind: '讲解词' })), 'notes');
    }
  }
  // 版式 / 母版上固定的文字（不是占位符）：整份处理时一起翻译
  if (layouts == null ? !want || want.size >= parts.slides.length : layouts) for (const part of [...parts.masters, ...parts.layouts]) await take(part, 0, (d) => { const fixed = new Set(all(d, 'p:sp').map((sp, i) => (all(sp, 'p:ph').length ? null : String(i))).filter(Boolean)); return slideUnits(d).filter((u) => /^t/.test(u.key) || fixed.has(u.key.split('.')[0])).map((u) => ({ ...u, kind: '版式' })); }, 'layout');
  return { deck, docs };
}
const mainOf = (docs) => { const cnt = {}; for (const d of docs) for (const u of d.units) { const s = scriptOf(u.enc.plain); cnt[s] = (cnt[s] || 0) + (s === 'latin' ? u.enc.plain.length / 3 : u.enc.plain.length); } return Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(([k]) => k)[0] || 'latin'; };
/** 所选页面主要是哪种文字 */
async function mainScript(file, o) { const zip = await openZip(file); try { return mainOf((await readDocs(zip, o)).docs); } finally { zip.close(); } }
async function workbook(buf, names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-xl-'));
  try {
    const f = path.join(dir, 'a.xlsx'), o = path.join(dir, 'b.xlsx'); fs.writeFileSync(f, buf);
    const z = await openZip(f);
    try {
      const edits = new Map();
      for (const part of z.names().filter((n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$|^xl\/tables\/table\d+\.xml$/.test(n))) {
        const doc = new DOMParser().parseFromString(await z.text(part), 'text/xml'); let n = 0;
        for (const t of all(doc, 't')) { const v = names.get((t.textContent || '').trim()); if (v) { while (t.firstChild) t.removeChild(t.firstChild); t.appendChild(doc.createTextNode(v)); n++; } }
        for (const c of all(doc, 'tableColumn')) { const v = names.get((c.getAttribute('name') || '').trim()); if (v) { c.setAttribute('name', v); n++; } }
        if (n) edits.set(part, xs.serializeToString(doc));
      }
      if (!edits.size) return null;
      await saveEdited(z, edits, o);
    } finally { z.close(); }
    return fs.readFileSync(o);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { LANGS, langOf, encode, slideUnits, looseUnits, skip, parseTerms, scriptOf, isCjk, bare, Translator, translatePptx, mainScript };
