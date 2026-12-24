'use strict';
// v3.36 工作模式 · 参考附件（WorkAgent 的方法）：除模板外再附上几份文件——
//   案例（写好的同类报告）：按栏目名 / 标题找到与本页对应的页，只作写法参考，不当事实；它的对象名、数字不得留在新报告里；
//   资料（洞察对象的年报、规划、访谈等）：与 Wiki / 资料库一起参加内部检索，优先保留，写进 资料.md。
// 附件复制进会话（工作文件夹 上传/参考/），原文件只读。支持 PPT / Word / PDF / Markdown / 文本。
const fs = require('fs');
const path = require('path');
const wi = require('./workinsight');
const { slideToMd } = require('../collect/markdown');
const { one } = wi;

const REF_DIR = path.join('上传', '参考');
const REF_EXT = /\.(pptx|potx|pptm|docx|pdf|md|markdown|txt)$/i;
const MAX_REFS = 20, UNIT = 1600;
const CASE_NAME = /案例|样例|示例|范例|样板|参考报告|case|sample|example/i;
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

/** 去掉“## 第 N 页：标题”和底色说明两行，只留正文 */
const bodyMd = (md) => String(md || '').replace(/^##[^\n]*\n+(?:<sub>[^\n]*<\/sub>\n*)?/, '').trim();
/** 长文字按段落切成小段（每段一个检索单位） */
function chunk(text, title = '') {
  const out = []; let cur = '', head = title;
  const push = () => { if (cur.trim().length > 10) out.push({ no: out.length + 1, title: one(head, 60), text: cur.trim() }); cur = ''; };
  for (const l of String(text).split(/\r?\n/)) {
    const h = /^#{1,4}\s+(.+)$/.exec(l);
    if (h) { push(); head = h[1]; continue; }
    if (cur.length + l.length > UNIT) push();
    cur += `${l}\n`;
  }
  push();
  return out;
}

const unitText = (ref, no) => (ref.units.find((u) => u.no === no) || {}).text || '';
const methods = {
  refList(r) { return J(r && r.refs, []); },
  refPath(x) { const p = path.join(this.svc.dataDir, x.rel || ''); return x.rel && fs.existsSync(p) ? p : x.src; },
  /** 这次工作自己的文件（模板 + 附件）的名字，带不带扩展名都算 → 检索 Wiki / 资料库时跳过 */
  ownFiles(r) {
    const names = [r.template_name, r.template ? path.basename(this.tplPath(r) || '') : '', ...this.refList(r).map((x) => x.name)].filter(Boolean);
    return new Set(names.flatMap((n) => [n, n.replace(/\.[^.]+$/, '')]).map((n) => wi.flat(n)).filter(Boolean));
  },
  /** 解析一份附件 → { name, unit（页 / 段）, units: [{ no, title, text }], info（PPT 的槽位分析） }；按 路径 + 修改时间 缓存 */
  async parseRef(file) {
    const st = fs.statSync(file);
    const k = `${path.resolve(file)}|${st.mtimeMs}|${st.size}`;
    if (!this.refCache) this.refCache = new Map();
    if (this.refCache.has(k)) return this.refCache.get(k);
    const name = path.basename(file), ext = path.extname(file).toLowerCase();
    const p = (async () => {
      if (/\.(pptx|potx|pptm)$/.test(ext)) {
        const [info, x] = await Promise.all([this.tplInfo(file), this.parseUpload(file)]);
        return { name, unit: '页', info, units: x.slides.map((s, i) => ({ no: s.index || i + 1, title: s.title || '', text: `${bodyMd(s.md)}${s.notes ? `\n讲解词：${s.notes}` : ''}`.trim() })) };
      }
      if (ext === '.docx' || ext === '.pdf') {
        const x = ext === '.docx' ? await require('../collect/docx').parseDocx(file, { log: this.svc.log }) : await require('../collect/pdf').parsePdf(file, { log: this.svc.log });
        return { name, unit: ext === '.pdf' ? '页' : '节', units: x.slides.map((s, i) => ({ no: s.index || i + 1, title: s.title || '', text: bodyMd(slideToMd(s, ext === '.pdf' ? 'pdf' : 'word')) || s.text || '' })).filter((u) => u.text.trim()) };
      }
      if (st.size > 20 * 1048576) throw new Error('文本文件超过 20 MB');
      const buf = fs.readFileSync(file); let t = buf.toString('utf8');
      if (t.includes('\ufffd')) { try { t = new TextDecoder('gb18030').decode(buf); } catch { /* 保持 utf8 */ } }
      return { name, unit: '段', units: chunk(t.replace(/^\ufeff/, ''), name.replace(/\.[^.]+$/, '')) };
    })();
    this.refCache.set(k, p);
    p.catch(() => this.refCache.delete(k));
    while (this.refCache.size > MAX_REFS + 4) this.refCache.delete(this.refCache.keys().next().value);
    return p;
  },
  /** 与模板某一页对应的案例页：栏目名相同优先，其次标题相近 → [{ no, title, text, v }] */
  matchCase(ref, src, limit = 1) {
    const list = ref.info ? ref.info.slides.map((s) => ({ no: s.no, title: s.title, text: s.caseText || unitText(ref, s.no), v: wi.pageLike(src, s, unitText(ref, s.no)) })) : ref.units.map((u) => ({ ...u, v: wi.pageLike(src, { title: u.title, slots: [], labels: [] }, u.text) }));
    return list.filter((x) => x.v >= 0.5 && x.text.length >= 20).sort((a, b) => b.v - a.v).slice(0, limit);
  },
  /** 附件是案例还是资料：文件名写了案例 / 示例，或多数页面与模板的提示词页一一对应 */
  async guessUse(file, tplFile) {
    if (CASE_NAME.test(path.basename(file))) return 'case';
    try {
      const ref = await this.parseRef(file);
      const pages = (await this.tplInfo(tplFile)).slides.filter((s) => (s.prompts || []).length);
      const hit = pages.filter((s) => this.matchCase(ref, s).length).length;
      return pages.length && hit >= 2 && hit >= pages.length * 0.4 ? 'case' : 'data';
    } catch { return 'data'; }
  },
  /** 新建工作时预览：能否读取、多少页、算案例还是资料 */
  async refProbe({ files = [], template = '' } = {}) {
    const out = [];
    for (const f of files.slice(0, MAX_REFS)) {
      const name = path.basename(f);
      if (!REF_EXT.test(f)) { out.push({ path: f, name, error: '不支持的格式（可用 PPT / Word / PDF / Markdown / 文本，旧版 .ppt / .doc 请先另存）' }); continue; }
      try { const x = await this.parseRef(f); if (!x.units.length) throw new Error('没有可用的文字'); out.push({ path: f, name, unit: x.unit, n: x.units.length, use: template ? await this.guessUse(f, template) : CASE_NAME.test(name) ? 'case' : 'data' }); } catch (e) { out.push({ path: f, name, error: one(e.message, 120) }); }
    }
    return out;
  },
  /** 添加附件：[{ path, use? }] → 复制进会话 */
  async refAdd(runId, files) {
    const r = this.row(runId); if (!r) throw new Error('工作记录不存在');
    if (this.job && this.job.runId === r.id) throw new Error('工作进行中，完成或中止后再修改参考附件');
    const list = this.refList(r); const bad = [];
    for (const f of files || []) {
      const src = String(f.path || f);
      if (list.some((x) => x.src === src)) continue;
      if (list.length >= MAX_REFS) { bad.push(`最多 ${MAX_REFS} 份附件`); break; }
      if (!REF_EXT.test(src) || !fs.existsSync(src)) { bad.push(`${path.basename(src)}：${fs.existsSync(src) ? '不支持的格式' : '找不到文件'}`); continue; }
      try {
        const x = await this.parseRef(src); // 先确认读得出来
        if (!x.units.length) throw new Error('没有可用的文字');
        const dir = path.join(this.runDir(r), REF_DIR); fs.mkdirSync(dir, { recursive: true });
        const ext = path.extname(src), base = path.basename(src, ext); let out = path.join(dir, base + ext);
        for (let i = 2; fs.existsSync(out); i++) out = path.join(dir, `${base}(${i})${ext}`);
        fs.copyFileSync(src, out);
        const use = f.use === 'case' || f.use === 'data' ? f.use : await this.guessUse(src, this.tplPath(r));
        list.push({ name: path.basename(src), src, rel: path.relative(this.svc.dataDir, out), use, unit: x.unit, n: x.units.length });
      } catch (e) { bad.push(`${path.basename(src)}：${one(e.message, 120)}`); }
    }
    this.save(r.id, { refs: list });
    if (list.length) this.svc.log.info(`[工作] #${r.id} 参考附件 ${list.length} 份：${list.map((x) => `${x.name}（${x.use === 'case' ? '案例' : '资料'}）`).join('、')}`);
    return { refs: list, bad };
  },
  /** 改用途 / 移出（文件仍留在工作文件夹中） */
  refSet(runId, src, patch = {}) {
    const r = this.row(runId); if (!r) throw new Error('工作记录不存在');
    if (this.job && this.job.runId === r.id) throw new Error('工作进行中，完成或中止后再修改参考附件');
    let list = this.refList(r);
    if (patch.remove) list = list.filter((x) => x.src !== src);
    else if (patch.use === 'case' || patch.use === 'data') list = list.map((x) => (x.src === src ? { ...x, use: patch.use } : x));
    this.save(r.id, { refs: list });
    return { refs: list };
  },
  async openRefs(r, use) {
    const out = [];
    for (const x of this.refList(r)) { if (use && x.use !== use) continue; try { out.push({ ...x, doc: await this.parseRef(this.refPath(x)) }); } catch (e) { this.svc.log.warn(`[工作] #${r.id} 参考附件《${x.name}》读取失败：${e.message}`); } }
    return out;
  },
  /** 案例附件写的是谁：封面标题与文件名 */
  async refSubjects(r, subject) {
    const out = [];
    for (const x of await this.openRefs(r, 'case')) {
      const info = x.doc.info || { slides: x.doc.units.map((u) => ({ no: u.no, title: u.title, caseText: u.text, labels: [] })) };
      for (const v of [...wi.guessCaseSubjects(info, subject), wi.nameSubject(x.name, subject)]) if (v && !out.includes(v)) out.push(v);
    }
    return out.slice(0, 6);
  },
  isInsightPlan(plan) { return plan.pages.some((p) => (p.prompts || []).length); },
  async allCaseSubjects(r, plan) { return [...new Set([...(plan.caseSubjects || []), ...await this.refSubjects(r, plan.subject)])]; },
  /** 过程记录：每份附件怎么用（案例对应模板的哪几页） */
  async refNotes(r) {
    const list = await this.openRefs(r); if (!list.length) return [];
    if (!r.template) return list.map((x) => `参考附件《${x.name}》：${x.use === 'case' ? '案例，规划页面与撰写时参考它的结构和写法' : `资料，${x.doc.units.length} ${x.doc.unit}，检索时优先使用`}`);
    const all = (await this.tplInfo(this.tplPath(r))).slides; const asked = all.filter((s) => (s.prompts || []).length);
    const pages = asked.length ? asked : all.filter((s) => (s.slots || []).length);
    return list.map((x) => {
      if (x.use !== 'case') return `参考附件《${x.name}》：资料，${x.doc.units.length} ${x.doc.unit}，检索时优先使用`;
      const hit = pages.map((s) => [s.no, (this.matchCase(x.doc, s)[0] || {}).no]).filter((y) => y[1]);
      return `参考附件《${x.name}》：案例，${hit.length ? `对应模板 ${hit.map(([a, b]) => `第 ${a} 页 ← 第 ${b} ${x.doc.unit}`).join('、')}` : '没有找到与模板对应的页，可在撰写时查阅'}`;
    });
  },
  /** 本页对应的案例附件页 → 文字（只学写法） */
  async refCases(r, src) {
    const out = [];
    for (const x of await this.openRefs(r, 'case')) for (const c of this.matchCase(x.doc, src)) out.push({ v: c.v, text: `《${x.name}》第 ${c.no} ${x.doc.unit}${c.title ? `｜${c.title}` : ''}\n${c.text.slice(0, 1800)}` });
    return out.sort((a, b) => b.v - a.v).slice(0, 2).map((x) => x.text).join('\n\n');
  },
  /** 在附件中检索（默认只查“资料”）→ 与 searchInside 同结构 */
  async searchRefs(r, query, subject, { use = 'data', limit = 4 } = {}) {
    const bare = subject ? query.split(subject).join(' ').trim() : query;
    const ts = wi.terms(query), tb = wi.terms(bare); const out = [];
    for (const x of await this.openRefs(r, use)) {
      for (const u of x.doc.units) {
        const hay = `${u.title} ${u.text}`;
        const v = Math.max(wi.score(hay, ts), tb.length ? wi.score(hay, tb) * 0.95 : 0);
        if (v < 0.3) continue;
        const body = u.text.length > 1200 ? wi.passages(u.text, query, { max: 1100, subject }) || u.text.slice(0, 900) : u.text;
        out.push({ kind: '内部', title: `附件《${x.name}》第 ${u.no} ${x.doc.unit}${u.title ? `：${one(u.title, 50)}` : ''}`, ref: `附件《${x.name}》第 ${u.no} ${x.doc.unit}`, query, text: body, score: v + 0.5, att: true }); // 用户特意附上的资料排在前面
      }
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  },
};
module.exports = { methods, REF_EXT, chunk };
