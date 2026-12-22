'use strict';
// v3.35 工作模式 · 按模板提示词写洞察报告（纯函数）：
// - original.md 中的 🔵 标记（识别到的提示词，用户可增删）；
// - 每条提示词 → 内部 / 外部检索词（大模型不可用时的规则版）；案例对象名、参考案例页的识别；
// - 资料.md（每页的检索结果，编号 S页-序号，可手工增删）；
// - 交稿校验：提示词是否都回答、提示词 / 案例对象名是否残留、数字是否有出处、是否超过槽位容量。
const one = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const flat = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const PB = '🔵';

// ---------- original.md 的 🔵 标记 ----------
/** 在一页的 Markdown 中给提示词加上 🔵（列表行 / 段落 / 表格单元格） */
function markPrompts(md, prompts) {
  const keys = [...new Set((prompts || []).filter((p) => p.where !== '备注').map((p) => flat(p.text)))].filter(Boolean);
  if (!keys.length) return md;
  const hit = (t) => { const f = flat(t).replace(/^🔵/, ''); return f && keys.some((k) => f === k || (k.length >= 6 && f.length <= k.length * 1.05 && f.includes(k))); };
  let notes = false;
  return String(md).split('\n').map((l) => {
    if (/^###\s*(?:🗣\s*)?备注/.test(l)) notes = true;
    if (notes || /^#{1,2}\s|^<sub>/.test(l)) return l;
    if (/^\s*\|/.test(l)) return l.split(/(?<!\\)\|/).map((c) => (hit(c.replace(/\\\|/g, '|')) ? c.replace(/^(\s*)/, `$1${PB} `) : c)).join('|');
    const m = /^(\s*(?:[-*+]\s+)?)(.*)$/.exec(l);
    if (hit(m[2])) return `${m[1]}${PB} ${m[2]}`;
    const k = keys.find((x) => x.length >= 6 && flat(m[2]).includes(x)); // 一段里只有后半句是蓝色
    if (k) { const i = [...m[2]].findIndex((_, j, a) => flat(a.slice(j).join('')).startsWith(k)); if (i > 0) return `${m[1]}${[...m[2]].slice(0, i).join('')}${PB} ${[...m[2]].slice(i).join('')}`; }
    return l;
  }).join('\n');
}
/** 读回标记：on = 带 🔵 的文字，off = 没带的；extra = 用户自己加的行（调用方与模板比对） */
function readMarks(page) {
  const on = new Set(), off = new Set(), lines = [];
  const take = (t) => {
    const s = String(t).replace(/^\s*(?:[-*+]|\d+[.)、])\s+/, '').replace(/\*\*/g, '').replace(/\\\|/g, '|').trim();
    if (!s) return;
    const i = s.indexOf(PB);
    if (i < 0) { off.add(flat(s)); return; }
    const rest = s.slice(i + PB.length).replace(/^\s*(?:提示词?\s*[：:]\s*)?/, '').trim();
    if (!rest) return;
    on.add(flat(rest)); if (i > 0) on.add(flat(s.replace(PB, '')));
    lines.push(rest);
  };
  for (const l of String((page && page.body) || '').split('\n')) if (/^\s*\|/.test(l)) l.split(/(?<!\\)\|/).forEach(take); else take(l);
  return { on, off, lines };
}
/** original.md → pptfill.scanSlides 的 marks；没有任何 🔵 的旧文件返回 null（沿用自动识别） */
function marksOf(orig) {
  const pages = (orig && orig.pages) || [];
  if (!pages.some((p) => p.body.includes(PB))) return null;
  return new Map(pages.map((p) => [p.no, readMarks(p)]));
}

// ---------- 洞察对象 / 案例对象 ----------
const TAIL = /(?:的)?(?:全景|市场|行业|客户|账户|数字化|信息化|智能化|智慧化|战略|投资|业务|经营|年度|项目|ICT|AI|IT|\/|与|和|及|\s|[0-9]{4}年?)*(?:洞察|分析|调研|研究|报告|汇报|方案|规划|画像|介绍|概况|作战地图|白皮书|模板|(?<![（(])(?:样例|示例)|insight|report|analysis).*$/i;
const cleanName = (s) => String(s || '')
  .replace(TAIL, '').replace(/(?:做|进行|开展|写|出)$/, '').replace(/^[《“"'\s]+|[》”"'\s：:，,。、|｜—-]+$/g, '').trim();
/** 从用户的话里猜洞察对象（大模型不可用时）：“生成 X 的洞察报告”“对 X 做洞察”“洞察对象：X” */
function guessSubject(text) {
  const s = String(text || '').split(/\r?\n/).find((x) => x.trim()) || '';
  let m = /(?:洞察|分析|研究|调研)?(?:对象|目标客户|客户)\s*(?:是|为|[：:])\s*([^，,。；;\n]{2,40})/.exec(s);
  if (m) return cleanName(m[1]) || one(m[1], 40);
  m = /^(?:请|帮我|帮忙)*(?:关于|针对|对|围绕)\s*([^，,。；;\n]{2,60})/.exec(s); if (m) { const t = cleanName(m[1].replace(/(?:进行|做|开展|生成|完成).*$/, '')); if (t) return one(t, 40); }
  m = /(?:生成|输出|写|做|制作|撰写|完成|出|整理|给出)(?:一份|一个|份|个)?\s*(?:关于|针对|对|有关)?\s*([^，,。；;\n]{2,60})/.exec(s) || /(?:关于|针对|对|围绕)\s*([^，,。；;\n]{2,60})/.exec(s);
  const t = cleanName((m ? m[1] : s).replace(/(?:进行|做|开展|生成|完成|，|,).*$/, ''));
  return one(t || cleanName(s) || s, 40);
}
/** 案例对象名：封面标题去掉“…洞察报告”之类；含“（示例）”的写法同时给出不带括号的名字 */
function guessCaseSubjects(info, subject) {
  const first = (info.slides || [])[0]; if (!first) return [];
  const all = (info.slides || []).map((s) => `${s.title || ''}\n${s.caseText || ''}\n${(s.labels || []).map((x) => x.text).join('\n')}`).join('\n');
  const cands = [first.title, ...(first.labels || []).map((x) => x.text)].map(cleanName).filter((x) => x.length >= 3 && x.length <= 30);
  const out = [];
  for (const c of cands) for (const v of [c, c.replace(/[（(][^）)]*[)）]/g, '').trim()]) if (v.length >= 3 && all.split(v).length > 2 && !out.includes(v) && !flat(subject).includes(flat(v))) out.push(v);
  // 案例单独成页的模板：案例页标题里、对应的提示词页没有的那一段（【案例】客户概况：滨海机场 → 滨海机场）
  const list = info.slides || [];
  for (const [no, cs] of pairCasePages(list)) {
    const own = flat((list.find((x) => x.no === no) || {}).title);
    for (const n of cs) for (const seg of String((list.find((x) => x.no === n) || {}).title || '').split(/[：:｜|（()）【】\[\]〔〕—–·,，]|\s-\s/)) {
      const v = cleanName(seg); // 标题里出现过的名称：要像机构名，或在别处也出现
      if (v.length < 3 || v.length > 30 || own.includes(flat(v)) || flat(subject).includes(flat(v)) || out.includes(v)) continue;
      if (ORG.test(v) || all.split(v).length > 2) out.push(v);
    }
  }
  return out.slice(0, 6);
}
const ORG = /(?:机场|集团|公司|银行|医院|大学|学院|学校|地铁|铁路|航空|港口?|电网|电力|能源|保险|证券|政府|管委会|委员会|研究院|中心|局|厅|部|市|省|区|县|园区|airport|group|bank|inc|ltd|corp)$/i;

// ---------- 检索词 ----------
const VERBS = '请|需要?|此处|这里|应当?|先|再|并|然后|可以?|检索|搜索|查找|查询|收集|搜集|调研|统计|填写|填入|列出|列举|说明|描述|分析|介绍|概括|总结|归纳|提炼|梳理|对比|比较|判断|给出|注明|补充|写出|写清|整理|用一句话';
const LEAD = new RegExp(`^(?:\\s*(?:${VERBS}|从[^，,]{0,24}?中|结合[^，,]{0,16}[，,]|根据[^，,]{0,16}[，,]))+\\s*`);
const JUNK = /(?:以及|并|和|与)?(?:做成|画成|标注)[^，,；;。]*|[（(][^）)]*[)）]|(?:不要|不得|必须|控制在|不超过)[^，,；;。]*|\d+\s*(?:字|条|句)(?:以内|左右)?|[“”"《》]/g;
const NO_SEARCH = /后面各页|前面各页|各页的结论|全文|本报告|一句话|^\s*(?:请)?(?:注明)?(?:出处|来源)|判断.*(?:高|中|低)|(?:行动|项目|方向性|工作)建议|字以内/;
/** 提示词 → 检索短语（去掉“请…说明…”之类的动作词） */
function promptQuery(p) {
  const t = String(p.text || p).replace(/^\s*[【\[（(]?\s*(?:提示词?|填写说明|要求)\s*[】\])）]?\s*[：:]?\s*/, '');
  if (NO_SEARCH.test(t) || JUDGE.test(t) || /[（(][^）)]*(?:填写|填入|填)[^）)]*[）)]/.test(t)) return ''; // 判断与句中填空：用同页其他资料作答
  const m = /^([^：:]{2,12})[：:]\s*(.+)$/.exec(t);
  const body = m ? m[2] : t;
  const parts = body.replace(/根据[^，,]*[，,]|结合[^，,]*[，,]/g, '').replace(JUNK, ' ').split(/[，,；;。！!？?\n]/).map((x) => x.replace(LEAD, '').replace(/^(?:该|此|本|其)(?:机场|公司|企业|客户|对象|城市|国家|单位)?的?/, '').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 3);
  if (parts.length > 1 && /^.{0,6}(?:官网|年报|公告|网站|资料库)/.test(parts[0])) parts.shift(); // “请搜索官网与年报，说明…”：前半句是去哪里查
  const q = one((parts[0] || '').replace(/^(?:与|和)?洞察对象(?:最)?(?:相似|相近|类似|同类)的?\s*\d*\s*个?/, '同类').replace(/^\d+\s*(?:个|条|项|~\s*\d+\s*条?)\s*/, ''), 28).replace(/…$/, '').replace(/^的/, '');
  const lab = (p.label || (m && m[1]) || '').split(/\s*·\s*/).filter((x) => x && !/^(最新值|同比|来源|正文|标题|小结|近期|中期|远期)/.test(x)).slice(0, 1).join(' ');
  const s = [q.length < 6 || /最近|数据|名称|情况/.test(q) ? lab : '', q].filter(Boolean).join(' ').trim();
  return /^(同比增速|供应商名称与合同时间|数据|填写)$/.test(s) ? '' : s;
}
const JUDGE = /^\s*(?:请)?(?:判断|评估|给出|用)?\s*高\s*[\/、]\s*中\s*[\/、]\s*低|^\s*(?:请)?说明理由/; // 要自己下的判断，搜不到
const GENERIC_CELL = /^(?:最近|供应商名称|数据|名称|时间|招标)/;
const JUDGE_COL = /判断|优先级|来源|出处|同比|理由|评级/;
/** 大模型不可用时：每页最多 4 条内部、3 条外部 */
function heuristicQueries(pg, subject) {
  if (isLate(pg)) return { internal: [], external: [] }; // 摘要 / 封面 / 目录：用其他页的资料与结论
  const qs = [];
  // v3.36 表格里的提示词（标签“行 · 列”）：一行查一次，检索词 = 行名 + 要填的列名
  const rowsOf = new Map(); const rest = [];
  for (const p of pg.prompts || []) {
    const m = /^(.+?) · (.+)$/.exec(p.label || ''); if (!m) { rest.push(p); continue; }
    if (!rowsOf.has(m[1])) rowsOf.set(m[1], []);
    if (JUDGE_COL.test(m[2]) || JUDGE.test(p.text)) continue;
    const q = promptQuery({ text: p.text }); // 格子里写明了查什么就用它，否则用列名
    rowsOf.get(m[1]).push(q.length >= 6 && !GENERIC_CELL.test(q) ? q : /最新值|数值|数据/.test(m[2]) ? '' : m[2]);
  }
  const tq = [...rowsOf].filter(([, cols]) => cols.length).map(([row, cols]) => one(`${row} ${[...new Set(cols)].filter(Boolean).slice(0, 2).join(' ')}`.trim(), 60));
  for (const p of rest) { const q = promptQuery(p); if (q && !qs.some((x) => flat(x).includes(flat(q)) || flat(q).includes(flat(x)))) qs.push(q); }
  qs.push(...tq);
  if (!qs.length && (pg.prompts || []).some((p) => !NO_SEARCH.test(p.text))) qs.push(String(pg.title || '').replace(/^[一二三四五六七八九十\d]+[、.．]\s*/, '').split(/[：:]/)[0]);
  const withS = (q) => (subject && !flat(q).includes(flat(subject)) ? `${subject} ${q}` : q);
  return { internal: qs.slice(0, 5).map(withS), external: qs.slice(0, 4).map(withS) };
}
/** 后面写（要引用前面各页结论）的页：封面、目录、摘要、结论、总结 */
const LATE = /摘要|概要|总览|核心(?:洞察|观点|结论)|关键(?:结论|发现)|目录|总结|小结与|结语|executive summary|key takeaways|agenda/i;
const isLate = (pg) => pg.layout === 'title' || LATE.test(pg.title || '') || (pg.prompts || []).some((p) => /(?:后面|前面|其他|其余|以上|各)(?:各)?页|全文的?结论/.test(p.text || p));

// ---------- 参考案例页（没有提示词，只给写法作参考） ----------
const EX = /示例|样例|范例|样张|填写参考|参考样式|example|sample/i;
const grams = (s) => { const t = flat(String(s).replace(/[（(].*?[)）]|示例|样例|范例|案例|模板|填写/g, '')).replace(/[^\p{L}\p{N}]/gu, ''); const o = new Set(); for (let i = 0; i < t.length - 1; i++) o.add(t.slice(i, i + 2)); return o; };
const sim = (a, b) => { const x = grams(a), y = grams(b); if (!x.size || !y.size) return 0; let n = 0; for (const g of x) if (y.has(g)) n++; return n / Math.min(x.size, y.size); };
/** 标题里明确写了“这是案例 / 示例”：【案例】…、案例：…、…（案例）；“标杆案例：…”是正常的栏目，不算 */
const CASE_MARK = /^\s*[【\[（(〔]\s*(?:参考)?(?:案例|示例|样例|范例|参考)[^】\]）)〕]{0,6}[】\]）)〕]|^\s*(?:参考)?(?:案例|示例|样例|范例)\s*\d*\s*[：:｜|-]|[【\[（(〔](?:参考)?(?:案例|示例|样例|范例)[】\]）)〕]\s*$/;
const isCaseTitle = (t) => EX.test(t || '') || CASE_MARK.test(t || '');
/** 栏目名：文字框的固定栏目名 + 表头 + 短标签；同一套栏目名 = 同一页的案例版 */
const labelsOf = (s) => new Set([...(s.slots || []).flatMap((x) => [x.label, ...(x.kind === 'table' ? x.header || [] : [])]), ...(s.labels || []).map((x) => x.text)].map((x) => flat(x).replace(/[：:]$/, '')).filter((x) => x.length >= 2 && x.length <= 18 && x !== flat(s.title)));
const sameLabels = (a, b) => { const x = labelsOf(a), y = labelsOf(b); let n = 0; for (const v of y) if (x.has(v)) n++; return n >= 2 ? n / Math.min(x.size, y.size) : 0; };
/** → Map(提示词页的页码 → [案例页页码])；案例页只作参考，不进入新报告 */
function pairCasePages(slides) {
  const pages = slides.filter((s) => (s.prompts || []).length);
  const out = new Map();
  if (!pages.length) return out;
  for (const s of slides) {
    if ((s.prompts || []).length || String(s.caseText || '').length < 30) continue;
    const best = pages.map((p) => { const t = sim(p.title, s.title), l = sameLabels(p, s); return { p, t, v: Math.max(t, l >= 0.6 ? 0.6 + l * 0.4 : 0) }; }).sort((a, b) => b.v - a.v || b.t - a.t || Math.abs(a.p.no - s.no) - Math.abs(b.p.no - s.no))[0];
    const prev = [...pages].reverse().find((p) => p.no < s.no);
    const to = best && best.v >= 0.6 ? best.p : isCaseTitle(s.title) ? (best && best.v >= 0.3 ? best.p : prev) : null;
    if (to) out.set(to.no, [...(out.get(to.no) || []), s.no]);
  }
  return out;
}

/** 两页有多像（0–1）：栏目名相同优先（b 的栏目认不出来时看文字里有没有这些栏目名），其次标题相近、冒号前相同 */
const headOf = (t) => flat(String(t || '').replace(/^\s*(?:[一二三四五六七八九十]+|\d+)\s*[、.．]\s*/, '').split(/[：:|｜—]/)[0]);
const pageLike = (a, b, text = '') => {
  const la = [...labelsOf(a)], t = flat(text);
  const inText = la.length >= 2 && t ? la.filter((x) => t.includes(x)).length / la.length : 0;
  const l = Math.max(sameLabels(a, b), la.length * inText >= 2 ? inText : 0);
  const h = headOf(a.title);
  return Math.max(sim(a.title, b.title), l >= 0.6 ? 0.6 + l * 0.4 : 0, h.length >= 3 && h === headOf(b.title) ? 0.7 : 0);
};
/** 从文件名里取对象名（滨海机场数字化洞察报告.pptx → 滨海机场），取不到像机构名的返回空 */
const nameSubject = (file, subject = '') => { const v = cleanName(String(file).replace(/\.[^.]+$/, '').replace(/^[【\[（(]?(?:参考)?(?:案例|示例|样例|范例|参考)[】\]）)]?[\s_：:—-]*/, '').split(/[_\s—]/)[0]); return v.length >= 3 && v.length <= 30 && ORG.test(v) && !flat(subject).includes(flat(v)) ? v : ''; };

// ---------- 资料.md ----------
const R_PAGE = /^##\s*第\s*(\d+)\s*页\s*(?:[｜|:：]\s*(.*))?$/;
const R_ITEM = /^###\s*\[(S\d+-\d+)\]\s*(内部|外部|补充)?\s*[·・|｜:：]?\s*(.*)$/;
function researchToMd({ title, subject, pages }) {
  const L = [`# 资料：${title || ''}`, '', `- 洞察对象：${subject || ''}`, '- 每条资料以“### [S页-序号] 内部 / 外部 · 标题”开头，可直接修改、删除，或照样补充自己的资料；撰写时以本文件为准。', ''];
  for (const p of pages) L.push(researchPageMd(p));
  return L.join('\n');
}
function researchPageMd(p) {
  const L = [`## 第 ${p.no} 页｜${p.title || ''}`, ''];
  for (const x of p.items || []) L.push(`### [${x.id}] ${x.kind || '补充'} · ${one(x.title, 160)}`, ...(x.ref ? [`- 出处：${one(x.ref, 400)}`] : []), ...(x.query ? [`- 检索词：${one(x.query, 120)}`] : []), '', String(x.text || '').replace(/^#{1,3}\s/gm, '').replace(/\n{3,}/g, '\n\n').trim(), '');
  if ((p.gaps || []).length) L.push('### 仍缺的资料', ...p.gaps.map((g) => `- ${one(g, 200)}`), '');
  if (!(p.items || []).length && !(p.gaps || []).length) L.push('（没有检索到相关资料）', '');
  return L.join('\n');
}
function parseResearchMd(md) {
  const pages = []; const warnings = [];
  let pg = null, it = null, gap = false;
  for (const l of String(md || '').replace(/^\ufeff/, '').split(/\r?\n/)) {
    let m = R_PAGE.exec(l);
    if (m) { pg = { no: +m[1], title: (m[2] || '').trim(), items: [], gaps: [] }; pages.push(pg); it = null; gap = false; continue; }
    if (!pg) continue;
    m = R_ITEM.exec(l);
    if (m) { it = { id: m[1], kind: m[2] || '补充', title: m[3].trim(), ref: '', query: '', text: [] }; pg.items.push(it); gap = false; continue; }
    if (/^###\s*仍缺/.test(l)) { gap = true; it = null; continue; }
    if (/^###\s+/.test(l)) { it = { id: `S${pg.no}-${pg.items.length + 1}`, kind: '补充', title: l.replace(/^###\s+/, '').trim(), ref: '', query: '', text: [] }; pg.items.push(it); gap = false; continue; }
    if (gap) { const g = /^\s*[-*]\s+(.*)$/.exec(l); if (g) pg.gaps.push(g[1].trim()); continue; }
    if (!it) continue;
    const kv = /^\s*[-*]\s*(出处|检索词)\s*[：:]\s*(.*)$/.exec(l);
    if (kv && !it.text.join('').trim()) { it[kv[1] === '出处' ? 'ref' : 'query'] = kv[2].trim(); continue; }
    it.text.push(l);
  }
  const ids = new Set();
  for (const p of pages) for (const x of p.items) { x.text = x.text.join('\n').trim(); if (ids.has(x.id)) warnings.push(`资料编号 ${x.id} 重复`); ids.add(x.id); }
  if (!pages.length) warnings.push('没有找到任何页面（每页以“## 第 N 页｜标题”开头）');
  return { pages, warnings };
}
/** 替换 / 插入一页的资料，保留其他页的手工修改 */
function replaceResearch(md, p, head) {
  if (!String(md || '').trim()) return researchToMd({ ...head, pages: [p] });
  const lines = String(md).split(/\r?\n/);
  const heads = lines.map((l, i) => { const m = R_PAGE.exec(l); return m ? { i, no: +m[1] } : null; }).filter(Boolean);
  const block = researchPageMd(p).split('\n');
  const at = heads.find((h) => h.no === p.no);
  if (at) { const nx = heads.find((h) => h.i > at.i); lines.splice(at.i, (nx ? nx.i : lines.length) - at.i, ...block); } else { const af = heads.find((h) => h.no > p.no); if (af) lines.splice(af.i, 0, ...block); else lines.push(...(lines[lines.length - 1].trim() ? [''] : []), ...block); }
  return lines.join('\n');
}
/** 给大模型看的资料：按页取全部，其他页只取标题相近的不带（避免串页）；总长控制 */
function evidenceText(items, max = 14000, subject = '') {
  const sj = terms(subject); const about = (x) => !sj.length || x.kind === '补充' || score(`${x.title} ${x.text}`, sj) >= 0.3;
  const out = []; let n = 0;
  const each = Math.max(400, Math.min(1500, Math.floor(max / Math.max(1, items.length))));
  for (const x of items) { const t = `[${x.id}]（${x.kind}）${one(x.title, 120)}${x.ref ? `｜出处：${one(x.ref, 200)}` : ''}${about(x) ? '' : '（没有提到洞察对象：只能作同类做法 / 对标参照，不能当成它的事实）'}\n${String(x.text).slice(0, each)}`; if (n + t.length > max) break; out.push(t); n += t.length; }
  return out.join('\n\n');
}

// ---------- 网页 / 长文 → 与检索词相关的段落 ----------
const STOP = new Set('的了和与及在是为对中等或请将其以于从个年月日有这那'.split(''));
function terms(q) {
  const out = new Set();
  for (const w of String(q).toLowerCase().match(/[a-z0-9][a-z0-9.+-]{1,}|[\u4e00-\u9fff]+/g) || []) { if (/^[a-z0-9]/.test(w)) { out.add(w); continue; } const c = [...w]; if (c.length === 1) continue; for (let i = 0; i < c.length - 1; i++) if (!STOP.has(c[i]) && !STOP.has(c[i + 1])) out.add(c[i] + c[i + 1]); }
  return [...out];
}
// 英文缩写 / 产品名（A-CDM、RFID）比中文二字组更能说明相关，权重 3
const wOf = (x) => (/^[a-z]/.test(x) && x.length >= 3 ? 3 : 1);
const score = (t, ts) => { const s = String(t).toLowerCase(); let n = 0, all = 0; for (const x of ts) { const w = wOf(x); all += w; if (s.includes(x)) n += w; } return all ? n / all : 0; };
function passages(text, query, { max = 1100, subject = '' } = {}) {
  const ts = terms(query), sj = terms(subject);
  const ps = String(text || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').split(/\n{1,}/).map((x) => x.replace(/^[#>*\-\s|]+|[\s|]+$/g, '').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 20 && !/cookie|javascript|版权所有|备案号|登录|注册|订阅|copyright|all rights reserved|privacy policy/i.test(x));
  const rated = ps.map((t, i) => ({ t: one(t, 420), i, v: score(t, ts) * 2 + score(t, sj) + (/\d/.test(t) ? 0.25 : 0) })).filter((x) => x.v > 0.45).sort((a, b) => b.v - a.v);
  const pick = []; let n = 0;
  for (const x of rated) { if (n + x.t.length > max) { if (n > max * 0.5) break; continue; } if (pick.some((y) => y.t === x.t)) continue; pick.push(x); n += x.t.length; }
  return pick.sort((a, b) => a.i - b.i).map((x) => x.t).join('\n');
}

// ---------- 交稿校验 ----------
const UNIT = '%|％|个百分点|倍|亿|万|千|百万|元|美元|欧元|人次|人|架次|架|吨|家|个|项|台|套|条|座|公里|平方米|小时|分钟|秒|天|次|名|m\\b|km\\b|million|billion|bn\\b|mn\\b';
const NUM = new RegExp(`\\d[\\d,，]*(?:\\.\\d+)?\\s*(?:${UNIT})?`, 'gi');
const EXEMPT = /建议|预计|目标|计划|示意|测算|估算|假设|预期|待补充|争取|力争|拟|可在|里程碑|近期|中期|远期|阶段/;
const digits = (s) => String(s).replace(/[,，\s]/g, '').replace(/％/g, '%');
/** 一段文字里需要出处的数字（去掉年份、序号、小整数） */
function numbersIn(t) {
  const out = [];
  for (const m of String(t || '').matchAll(NUM)) {
    const raw = m[0].trim(), n = digits(raw).match(/^\d+(?:\.\d+)?/)[0];
    const unit = digits(raw).slice(n.length);
    if (/^(19|20)\d{2}$/.test(n) && (!unit || unit === '年')) continue;
    if (!unit && Number(n) < 100 && !n.includes('.')) continue;
    if (/^(个|项|条|家|次|台|套|名|天|座)$/.test(unit) && Number(n) <= 12) continue;
    const pre = String(t)[m.index - 1] || '';
    if (/[A-Za-z\-/]/.test(pre)) continue; // 型号 / 编号，如 A-CDM 2.0、T5
    out.push({ raw, n });
  }
  return out;
}
function hasNumber(n, hay) {
  if (new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(hay)) return true;
  // 不同写法：4200 万 ↔ 4200万人次 / 42 million / 0.42 亿；四舍五入到 1 位小数
  const v = Number(n); if (!v) return true;
  const alt = [v / 100, v * 100, v / 10000, v * 10000, v * 10, v / 10].map((x) => String(Math.round(x * 1e4) / 1e4)).filter((x) => x.replace('.', '').replace(/^0+|0+$/g, '').length >= 2);
  if (alt.some((x) => new RegExp(`(?<![\\d.])${x.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(hay))) return true;
  const near = hay.match(/\d+(?:\.\d+)?/g) || [];
  return near.some((x) => { const y = Number(x); if (!y || !x.includes('.')) return false; return [1, 100, 10, 0.01, 0.1].some((k) => Math.abs(y * k - v) <= 0.5 * 10 ** -((n.split('.')[1] || '').length) && String(v).length >= 2); });
}
/** 一页写好的内容 → [{ where, slot, lines[] }] 便于逐处检查 */
function partsOf(page) {
  const L = [{ where: '标题', lines: [page.title || ''] }, { where: '副标题', lines: [page.subtitle || ''] }];
  for (const f of page.fill || []) L.push({ where: f.label || `槽位 ${f.slot}`, slot: String(f.slot), lines: f.table ? [...(f.table.rows || []).map((r) => r.join(' ｜ '))] : (f.lines || []).map((x) => x.text) });
  if ((page.bullets || []).length) L.push({ where: '要点', lines: page.bullets.map((x) => x.text) });
  if ((page.cases || []).length) L.push({ where: '案例', lines: page.cases.map((x) => x.text) });
  if (page.table) L.push({ where: '表格', lines: page.table.rows.map((r) => r.join(' ｜ ')) });
  return L.filter((x) => x.lines.some(Boolean));
}
/**
 * 交稿校验（大模型每次 write_page 时执行，也用于生成后的检查）。
 * → [{ level: 'error'（必须改）| 'warn'（最多退回两次）, code, text }]
 */
function pageIssues(page, { slots = [], prompts = [], evidence = '', requirement = '', caseText = '', caseSubjects = [], subject = '', fillMode = false, answers = null } = {}) {
  const out = [];
  const add = (level, code, text) => out.push({ level, code, text });
  const parts = partsOf(page);
  const all = parts.flatMap((p) => p.lines).join('\n');
  const fl = flat(all);
  // 1 提示词残留
  const left = prompts.filter((p) => flat(p.text).length >= 8 && fl.includes(flat(p.text)));
  if (left.length) add('error', 'prompt', `还留着提示词原文，请换成写好的内容：${left.slice(0, 3).map((p) => `“${one(p.text, 40)}”`).join('、')}`);
  // 2 案例对象名残留
  const cs = caseSubjects.filter((x) => x && fl.includes(flat(x)) && !flat(subject).includes(flat(x)));
  if (cs.length) add('error', 'case', `出现了案例对象的名字“${cs[0]}”：案例只用来学写法，内容必须是“${subject || '新的洞察对象'}”的`);
  // 3 槽位
  if (fillMode) {
    const by = new Map((page.fill || []).map((f) => [String(f.slot), f]));
    const need = slots.filter((s) => s.kind !== 'label' && !(by.get(s.id) && ((by.get(s.id).lines || []).length || (by.get(s.id).table && by.get(s.id).table.rows.length))));
    if (need.length) add('error', 'slot', `这些槽位没有写：${need.map((s) => `[${s.id}]${s.label ? ` ${s.label}` : ` ${s.kind === 'table' ? '表格' : s.kind === 'chart' ? '图表' : s.name || ''}`}`).join('、')}（没有资料时写“待补充：缺什么”）`);
    const bad = [...by.keys()].filter((k) => !slots.some((s) => s.id === k));
    if (bad.length) add('error', 'slot', `没有这些槽位编号：${bad.join('、')}；可用的是 ${slots.map((s) => s.id).join('、')}`);
    for (const s of slots) {
      const f = by.get(s.id); if (!f) continue;
      const n = (f.lines || []).reduce((k, x) => k + x.text.length, 0);
      if (s.max && s.kind !== 'table' && n > s.max * 1.1) add('warn', 'long', `[${s.id}]${s.label ? ` ${s.label}` : ''} 写了 ${n} 字，超过这一块能放下的 ${s.max} 字，请精简`);
      if (s.kind === 'text' && s.leads && s.leads.filter(Boolean).length > 1) { const tops = (f.lines || []).filter((x) => !x.level); const miss = s.leads.filter(Boolean).filter((ld) => !tops.some((x) => flat(x.text).startsWith(flat(ld).replace(/[：:]$/, '')))); if (miss.length && tops.length !== s.leads.length) add('warn', 'lead', `[${s.id}] 缺少这几项：${miss.join('、')}（每项一条，以原来的栏目名开头）`); }
      if (f.table && s.header && s.header.length && f.table.rows.some((r) => r.length !== s.header.length)) add('warn', 'cols', `[${s.id}] 表格每行应有 ${s.header.length} 列（${s.header.join(' / ')}）`);
      if (s.merged && f.table && f.table.rows.length !== s.rows.length) add('warn', 'rows', `[${s.id}] 表格有合并单元格，请保持 ${s.rows.length} 行`);
    }
  } else if (answers && prompts.length) {
    const got = new Set(answers.map((a) => Number(a && a.no)));
    const miss = prompts.map((_, i) => i + 1).filter((n) => !got.has(n));
    if (miss.length) add('warn', 'answers', `answers 缺少第 ${miss.join('、')} 条提示词的回答（没有资料的写“待补充：缺什么”）`);
  }
  // 4 数字出处
  const hay = digits(`${evidence}\n${requirement}`), ch = digits(caseText);
  const bad = [];
  for (const p of parts) for (const l of p.lines) { if (EXEMPT.test(l)) continue; for (const x of numbersIn(l)) if (!hasNumber(x.n, hay)) bad.push({ ...x, fromCase: !!ch && hasNumber(x.n, ch), where: p.where }); }
  const fc = bad.filter((x) => x.fromCase);
  if (fc.length) add('error', 'casenum', `这些数字来自模板案例，不是“${subject || '新对象'}”的：${[...new Set(fc.map((x) => x.raw))].slice(0, 8).join('、')}。请换成资料中的数字，或写“待补充”`);
  const un = bad.filter((x) => !x.fromCase);
  if (un.length) add('warn', 'number', `这些数字在资料中找不到出处：${[...new Set(un.map((x) => x.raw))].slice(0, 8).join('、')}。请核对资料后改正、换算关系写清楚，或删除 / 写“待补充”`);
  return out;
}

/** 文字中的 [S3-1] 标记 → 收集为来源并从正文去掉 */
const CITE = /\s*[\[【(（]\s*(S\d+-\d+(?:\s*[,，、;；]\s*S\d+-\d+)*)\s*[\]】)）]/g;
function takeCites(page) {
  const ids = [];
  const cut = (t) => String(t || '').replace(CITE, (_, x) => { ids.push(...x.match(/S\d+-\d+/g)); return ''; }).replace(/\s+([，。；、,.;])/g, '$1').trim();
  page.title = cut(page.title); page.subtitle = cut(page.subtitle);
  for (const k of ['bullets', 'cases']) for (const x of page[k] || []) x.text = cut(x.text);
  for (const f of page.fill || []) { for (const x of f.lines || []) x.text = cut(x.text); if (f.table) f.table.rows = f.table.rows.map((r) => r.map(cut)); }
  if (page.table) page.table.rows = page.table.rows.map((r) => r.map(cut));
  page.notes = cut(page.notes);
  return [...new Set(ids)];
}
/** 来源编号 → 完整出处 */
function expandSources(list, ids, items) {
  const by = new Map(items.map((x) => [x.id, x]));
  const out = []; const push = (s) => { if (s && !out.includes(s)) out.push(s); };
  const full = (id) => { const x = by.get(id); return x ? `[${id}] ${one(x.title, 100)}${x.ref && !x.title.includes(x.ref) ? `｜${one(x.ref, 200)}` : ''}` : ''; };
  for (const id of ids) push(full(id));
  for (const s of list || []) { const m = String(s).match(/S\d+-\d+/g); if (m && m.some((id) => by.has(id))) m.forEach((id) => push(full(id))); else push(s); }
  return out.slice(0, 16);
}
/** 写好的一页 → 给后面页面看的摘要 */
const digest = (pg, n = 500) => one(`${pg.title}：${partsOf(pg).filter((x) => x.where !== '标题').map((x) => `${/^(要点|案例|表格|副标题)$/.test(x.where) ? '' : `${x.where}—`}${x.lines.filter(Boolean).join('；')}`).join('。')}`, n);

module.exports = { PB, markPrompts, readMarks, marksOf, guessSubject, guessCaseSubjects, promptQuery, heuristicQueries, isLate, pairCasePages, pageLike, nameSubject, researchToMd, researchPageMd, parseResearchMd, replaceResearch, evidenceText, terms, score, passages, numbersIn, hasNumber, pageIssues, partsOf, takeCites, expandSources, digest, flat, one };
