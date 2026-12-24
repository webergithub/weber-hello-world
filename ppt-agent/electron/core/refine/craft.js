'use strict';
// 写作经验库（v3.40，用户要求“喂给应用的 PPT 炼丹数据越多，生成的 PPT 效果越好”）
// 炼丹原来只留下“知识”（概要、要点、概念），这里另外留下“写法”：
//   提炼：每份 PPT 的故事线（页型顺序）+ 每页的页型、版面、标题句式、内容骨架、质量分（离线规则；接了大模型时在同一次炼丹请求里补充“值得学的地方”）
//   检索：写某一页时，按主题 + 页型找最像的范例（范例里的对象名与数字先隐去，只学写法）；整理框架时，统计同类 PPT 的常见故事线
//   回流：范例用过后，页面被采用 → 加分，被要求重写 → 减分；用户手工改过的页面自己也成为范例
// 资料越多：同主题范例越近、统计越稳、页型越全；单份资料的偏差越小。

const { tokenize } = require('../base/textproc');
const pv = require('../make/pptvisual');
const { ticker } = require('../base/yieldy');
const { track } = require('../base/jobs');

const REV = 1; // 提炼规则版本：改了规则后加 1，下次炼丹时重新提炼
const J = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };
const one = (s, n = 200) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const flat = (s) => String(s || '').toLowerCase().replace(/[\s　《》“”"'’‘（）()【】\[\]·•,，.。:：;；\-—–_/|]+/g, '');

/** 页型：[key, 名称, 标题强规则, 标题弱规则, 版式, 空模板时的标题, 要求]；判断见 scoreRole（标题 + 正文 + 结构 + 位置一起打分） */
const ROLES = [
  ['cover', '封面', null, null, 'title', '', '标题点明主题与核心主张，副标题写清对象与场合'],
  ['agenda', '目录', null, null, 'content', '目录', '列出各章名称，每条不超过 12 字'],
  ['section', '章节页', null, null, 'section', '', '章节名简短，概括本章要讲的内容'],
  ['summary', '核心结论', /摘要|核心结论|核心观点|主要结论|总结|小结|要点回顾|一页看懂|executive summary|key takeaway/i, /结论|summary/i, 'content', '核心结论', '先给结论，再列支撑结论的 3 条事实'],
  ['background', '背景趋势', /背景|形势|趋势|政策|概况|background|trend|landscape/i, /行业|市场|环境|概述|简介|介绍|进入.{0,10}阶段|overview|introduction|market/i, 'content', '背景与趋势', '只写与结论有关的变化，给出时间与来源'],
  ['pain', '现状痛点', /痛点|瓶颈|挑战|存在.{0,3}问题|主要问题|不足|短板|差距|challenge|pain point|\bgaps?\b/i, /现状|问题|困难|仅|只有|滞后|落后|无法|不同步|不清|割裂|problem|issue/i, 'content', '现状与痛点', '每个痛点给出表现、影响和一个数字'],
  ['goal', '目标思路', /目标|愿景|总体思路|建设思路|定位|goal|vision|objective/i, /思路|原则|战略|策略|达到|strategy/i, 'content', '目标与思路', '目标可衡量：指标、基线、目标值、时间'],
  ['solution', '方案举措', /方案|举措|措施|建设内容|产品(功能|介绍)|功能(介绍|清单)|(以|围绕).{2,20}为(核心|抓手|主线)|solution|approach/i, /解决|能力|功能|应用|产品|feature|capabilit/i, 'content', '方案概述', '围绕痛点逐条对应，写清做什么、怎么做'],
  ['arch', '架构', /架构|技术路线|底座|分层|architecture/i, /平台|体系|框架|platform|framework/i, 'content', '总体架构', '分层写清每层的组成与接口'],
  ['flow', '流程场景', /流程|链路|闭环|workflow|journey/i, /机制|步骤|场景|协同|process|scenario/i, 'content', '业务流程', '按先后写环节，标出改变前后的差别'],
  ['data', '数据分析', /数据分析|关键数据|从.{0,8}\d.{0,8}(到|至).{0,6}\d|指标|同比|环比|增长率|占比|排名|metrics?|\bkpis?\b/i, /数据|增长|下降|改善|规模|统计|旅客量|data|growth/i, 'content', '关键数据', '标题写从数据得出的结论，数据进表格或图表'],
  ['case', '案例', /案例|标杆|客户故事|样板|成功经验|(同类|某|其他|兄弟|国内外).{0,10}(上线|落地|建成|采用|部署)|case stud|reference/i, /实践|经验|借鉴/i, 'content', '同类案例', '写清挑战、做法、量化结果'],
  ['compare', '对比', /对比|比较|竞品|友商|选型|优劣势|竞争格局|\bvs\b|versus|comparison/i, /差异|优势|竞争/i, 'comparison', '方案对比', '用同一组维度逐项比较，写出结论'],
  ['roadmap', '路线图', /路线图|里程碑|实施计划|推进计划|工作计划|分.{0,3}(期|阶段|步)(建设|实施|推进|完成)?|[一二两三四五]个?阶段|排期|roadmap|timeline|milestone/i, /计划|阶段|规划|进度|推进|schedule/i, 'content', '实施路线图', '分阶段写交付内容与时间'],
  ['value', '价值收益', /价值|收益|效益|\broi\b|回报|降本|增效|(减少|节约|节省|降低).{0,10}(损失|成本|费用|万元|亿元)|benefit/i, /成效|带来|value/i, 'content', '价值与收益', '每个收益给出口径与数字，没有数字写“待补充”'],
  ['risk', '风险保障', /风险|保障措施|安全保障|应急|合规|risk|compliance/i, /安全|保障|应对|对策|security/i, 'content', '风险与保障', '每个风险对应一条措施和责任方'],
  ['budget', '投资预算', /投资估算|投资预算|预算|报价|费用|成本估算|budget|pricing/i, /投资|cost/i, 'content', '投资估算', '用表格列出分项、金额与依据'],
  ['team', '组织分工', /组织架构|组织.{0,2}分工|团队|职责|项目组|\braci\b|team/i, /组织|角色|organi[sz]ation/i, 'content', '组织与分工', '写清角色、职责和接口人'],
  ['next', '下一步', /下一步|后续(工作|计划|行动|安排)|行动(计划|项)|决策(事项|请求)|^(恳请|请|建议)(批准|审批|决策|确认|同意)|next steps?|call to action/i, /行动|建议|请求|批准|action|recommend/i, 'content', '下一步行动', '写清要谁在什么时候做什么决定'],
  ['other', '正文', null, null, 'content', '正文', '一页只讲一件事'],
  ['end', '结束页', null, null, 'end', '', '一句话收束，给出下一步'],
];
const ROLE = new Map(ROLES.map(([key, label, re, weak, layout, title, ask]) => [key, { key, label, re, weak, layout, title, ask }]));
const roleKey = (v) => { const s = String(v || '').trim(); if (ROLE.has(s)) return s; const r = ROLES.find((x) => x[1] === s); return r ? r[0] : ''; };
const CORE = ['pain', 'goal', 'solution', 'arch', 'data', 'case', 'compare', 'roadmap', 'value']; // 生成汇报时最常用的页型：缺哪种就提示多喂哪种
const END_RE = /^(感谢|谢谢|致谢|thank|q\s*&\s*a|问答|结束)/i;
const NOISE = /^(单击此处|点击此处|click to|标题\s*\d*$|第?\s*\d+\s*页?$|幻灯片|slide\s*\d+|powerpoint)/i;

const AGENDA = /^(目录|目次|提纲|议程|大纲|内容提要|contents?|tableofcontents|agenda|outline)$/i;
const PHASE_LINE = /^(第?[一二三四五六]期|[一二三四五六]阶段|第[一二三四五六]阶段|阶段[一二三四五六\d]|phase\s*\d|近期|中期|远期|20\d\d\s*(年|[Qq/.\-])|[Qq][1-4]\b|\d+\s*[-~–至]\s*\d+\s*(个月|月|周|天))/i;
/** 结论式标题里常顺带出现别的词（“行业前列”“协同”），所以标题、正文、结构、位置一起打分。pos = 全篇位置 0~1，未知为 -1 */
function scoreRole({ title = '', lines = [], chart = null, table = null, pos = -1 }) {
  const t = one(title, 160); const S = new Map(); const add = (k, v) => S.set(k, (S.get(k) || 0) + v);
  for (const [k, , re, weak] of ROLES) {
    if (!re) continue;
    const m = re.exec(t); if (m) add(k, 3 + (m.index <= 2 ? 1 : 0) + (t.length <= 10 ? 1 : 0)); // 越靠前、标题越短越像主题
    const w = weak.exec(t); if (w) add(k, 1 + (t.length <= 8 ? 0.8 : 0));
  }
  const cnt = (re) => lines.filter((x) => re.test(x)).length;
  if (cnt(PHASE_LINE) >= 2) add('roadmap', 3);
  if (cnt(/^.{0,14}层\s*([：:（(]|$)/) >= 2) add('arch', 3);
  const cs = [/^(客户)?(挑战|痛点|背景|问题)\s*[：:]/, /^(做法|方案|举措|措施)\s*[：:]/, /^(结果|成效|效果|收益)\s*[：:]/].filter((re) => cnt(re)).length; if (cs >= 2) add('case', 2.5);
  if (cnt(/→|->|⇒/) >= 1) add('flow', 2);
  if (cnt(/^(目标|指标|愿景|原则)\s*[：:]/) >= 1) add('goal', 1);
  if (cnt(/(滞后|割裂|分散|不清|不足|缺失|依赖人工|靠电话|孤岛|重复录入)/) >= 2) add('pain', 1.5);
  if (chart) add('data', 3);
  if (table) { const cells = (table.rows || []).slice(1).flatMap((r) => (Array.isArray(r) ? r.slice(1) : [])).map((c) => (typeof c === 'string' ? c : (c && c.text) || '')).filter(Boolean); const num = cells.filter((c) => /^[\s\-+]*[\d.,]+\s*[%％\w\u4e00-\u9fff]{0,3}$/.test(c)).length; if (cells.length && num / cells.length >= 0.5) add('data', 2.5); else if (cells.length) add('compare', 1.5); }
  if (pos >= 0) { if (pos <= 0.35) { add('background', 0.4); add('pain', 0.4); } if (pos >= 0.8) add('next', 0.6); if (pos >= 0.5) { add('roadmap', 0.3); add('value', 0.3); } }
  const best = [...S].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 1 ? best[0] : 'other';
}
function roleOf(s, i, n, lines) {
  const t = one(s.title || lines[0] || '', 120);
  if (i === 0) return 'cover';
  if (END_RE.test(t) && lines.join('').length < 80) return 'end';
  if (AGENDA.test(t.replace(/\s+/g, ''))) return 'agenda';
  if (lines.join('').length <= 12 && t && t.length <= 30 && !s.chart && !s.table && !s.pics) return i === n - 1 ? 'end' : 'section';
  return scoreRole({ title: t, lines, chart: s.chart, table: s.table, pos: n > 1 ? i / (n - 1) : -1 });
}

/** 标题句式：question 问句 / claim 结论 / topic 主题词 */
function formOf(t) {
  t = one(t, 120);
  if (!t) return '';
  if (/[?？]$|如何|为什么|怎么|哪些|是否/.test(t)) return 'question';
  if (/\d+(\.\d+)?\s*(%|％|倍|万|亿|天|个|年|项|家|分钟|小时|x\b)/i.test(t) && t.length >= 8) return 'claim';
  if (t.length >= 9 && /提升|提高|降低|下降|减少|缩短|实现|达到|成为|需要|必须|应当|超过|不足|仅|已经?|将|才能|无法|优先|领先|决定|来自|集中|翻倍|到期|成熟|落后|取决/.test(t)) return 'claim';
  return 'topic';
}
const FORM_LABEL = { question: '问句', claim: '结论', topic: '主题词' };

/** 版面：图表 / 表格看元素；几个并排的同样大小的文字块看成卡片；其余按文字写法判断 */
function visualOf(s, lines, role) {
  if (['cover', 'section', 'end'].includes(role)) return '';
  if (s.chart) return 'chart';
  if (s.table) return role === 'compare' ? 'compare' : 'table';
  const bullets = lines.map((text) => ({ text, level: 0 }));
  const boxes = (s.boxes || []).filter((b) => b.w < 0.48);
  const same = boxes.filter((b) => boxes.filter((o) => Math.abs(o.w - b.w) < 0.02 && Math.abs(o.h - b.h) < 0.03).length >= 3);
  const v = bullets.length ? pv.autoVisual({ title: s.title || '', bullets, visual: 'auto', layout: 'content' }) : 'bullets';
  if (role === 'arch' && same.length >= 3) return 'layers';
  if (role === 'roadmap' && same.length >= 3) return 'timeline';
  if (v === 'bullets' || v === 'statement') {
    if (role === 'case') return 'case';
    if (same.length >= 3) return boxes.filter((b) => /^\s*[\d.,]+\s*[%％万亿倍+x]?/.test(b.text) && b.text.length <= 24).length >= 2 ? 'kpi' : 'cards';
  }
  return v;
}

/** 隐去数字与对象名：范例只教写法，不能把别人的事实带进新 PPT */
function mask(text, names = []) {
  let t = String(text || '');
  for (const n of [...names].sort((a, b) => b.length - a.length)) if (n.length >= 2) t = t.split(n).join('〔对象〕');
  return t.replace(/\d[\d,]*(?:\.\d+)?/g, 'N').replace(/(?:N\s*[-~—–至到]\s*)+N/g, 'N~N');
}
const ORG = /^[一-鿿A-Za-z（）()]{2,14}(?:国际机场|机场|集团|公司|银行|医院|大学|航空|港口|铁路局|管理局|研究院)$/;
// 后面直接连着文字的机构名（“滨海机场数据分散”）；“同类机场 / 智慧机场”这类泛称不是名称
const ORG_HEAD = /^([一-鿿]{2,8}?(?:机场|集团|公司|银行|医院|大学|航空|港口|铁路局|管理局|研究院))/;
const GENERIC = /^(同类|某|其他|其它|兄弟|国内|国外|国际|全国|全球|智慧|数字|标杆|大型|中型|小型|中小|各|多个|多家|行业|目标|部分|周边|典型|枢纽|支线|商业|综合|三甲|公立|民营|分|子|母|本|该|我们|头部|领先|传统|现代|未来|新型|平安|绿色|人文|四型|建设|提升|支撑|服务|面向|覆盖|打造)/;
function namesOf(slides, doc) {
  const all = slides.map((s) => `${s.title || ''}\n${s.text || ''}`).join('\n');
  const c = new Map();
  for (const seg of `${doc}\n${all}`.split(/[\s，,。；;：:、（）()【】《》“”|｜/→\-—–·]+|的|与|和|及|为|在|对/)) {
    if (ORG.test(seg)) { if (!GENERIC.test(seg)) c.set(seg, (c.get(seg) || 0) + 1); continue; }
    const m = ORG_HEAD.exec(seg); if (m && !GENERIC.test(m[1])) c.set(m[1], (c.get(m[1]) || 0) + 1);
  }
  const out = [...c.keys()].filter((x) => all.split(x).length > 2 || flat(doc).includes(flat(x)));
  for (const x of [...out]) { const b = x.replace(/(国际)?(机场|集团|公司|银行|医院|大学|航空)$/, ''); if (b.length >= 2 && b.length < x.length && all.split(b).length > 3) out.push(b); }
  return [...new Set(out)].slice(0, 12);
}

function qualityOf(p, s) {
  let q = 45;
  const t = p.title;
  if (!t || NOISE.test(t)) q -= 30;
  if (p.form === 'claim') q += 18; else if (p.form === 'question') q += 6;
  const head = ['cover', 'section', 'end', 'agenda'].includes(p.role);
  if (!head) { if (p.chars >= 40 && p.chars <= 360) q += 14; else if (p.chars > 800) q -= 18; else if (p.chars < 15 && !s.chart && !s.table) q -= 25; }
  if (p.visual && !['bullets', 'statement'].includes(p.visual)) q += 12;
  if (/\d/.test(s.text || '')) q += 5;
  if ((s.notes || '').length >= 60) q += 6;
  if (p.role === 'other') q -= 5;
  if (s.hidden) q -= 20;
  return Math.max(0, Math.min(100, q));
}

/** 解析结果中的一页 → 提炼需要的结构 */
function pageOf(row) {
  const lay = J(row.layout, null);
  const items = (lay && lay.items) || [];
  const txt = (it) => (it.paras || []).map((p) => p.text || (p.runs || []).map((r) => r.text).join('')).join(' ').trim();
  return {
    idx: row.idx, title: one(row.title, 160), text: row.text || '', notes: row.notes || '', hidden: !!row.hidden,
    chart: items.find((x) => x.t === 'chart') || null, table: items.find((x) => x.t === 'table') || null, pics: items.filter((x) => x.t === 'pic' && x.w * x.h > 0.05).length,
    boxes: items.filter((x) => x.t === 'text' && !x.title && x.w && x.h).map((x) => ({ x: x.x, y: x.y, w: x.w, h: x.h, text: txt(x) })).filter((x) => x.text.length >= 2),
  };
}

/** 一份文档 → { story, pages }（纯函数，不读写数据） */
function distill(doc, slides) {
  const names = namesOf(slides, doc);
  const n = slides.length;
  const pages = slides.map((s, i) => {
    const seen = new Set([flat(s.title)]);
    const lines = String(s.text || '').split('\n').map((x) => x.trim()).filter((x) => { const k = flat(x); if (!k || seen.has(k) || NOISE.test(x)) return false; seen.add(k); return true; });
    const title = one(s.title || (i === 0 || lines.length <= 2 ? lines[0] : '') || '', 80);
    const role = roleOf(s, i, n, lines.filter((x) => x !== title));
    const p = { idx: s.idx, role, title, form: ['cover', 'section', 'end', 'agenda'].includes(role) ? '' : formOf(title), visual: '', chars: lines.join('').length, n: lines.length };
    p.visual = visualOf(s, lines, role);
    p.quality = qualityOf(p, s);
    // 内容骨架：最多 6 条，隐去数字与对象名；表格只留表头与行名
    const o = {};
    if (s.table && (s.table.rows || []).length) { const rows = s.table.rows.map((r) => (Array.isArray(r) ? r : []).map((c) => one(typeof c === 'string' ? c : (c && c.text) || '', 24))); o.header = (rows[0] || []).slice(0, 6).map((x) => mask(x, names)); o.rows = rows.slice(1, 6).map((r) => mask(r[0], names)).filter(Boolean); o.nrows = rows.length - 1; }
    const own = s.table ? lines.filter((x) => !x.includes(' | ')) : lines;
    o.lines = own.slice(0, 6).map((x) => mask(one(x, 70), names));
    if (s.chart) o.chart = one(`${s.chart.kind || ''} ${mask(s.chart.title || '', names)}`, 60);
    p.outline = o; p.mtitle = mask(title, names);
    p.terms = [...new Set(tokenize(`${doc}\n${title}\n${lines.join('\n').slice(0, 700)}`))].filter((x) => !/^\d+$/.test(x)).slice(0, 90);
    p.sig = flat(mask(`${title}|${lines.slice(0, 4).join('')}`, names)).slice(0, 80); // 只差数字或对象名的算同一种写法
    return p;
  });
  return { names, pages, story: pages.filter((p, i) => !slides[i].hidden).map((p) => p.role) };
}

const VN = (v) => pv.VISUAL_NAMES[v] || v;
const tally = (list) => { const m = new Map(); for (const x of list) if (x) m.set(x, (m.get(x) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };

class Craft {
  constructor(svc) { this.svc = svc; this.inited = false; this.dfc = null; }
  get db() { return this.svc.store.db; }
  init() {
    if (this.inited) return;
    this.svc.work.init(); // work_runs：手工改过的页面、使用记录都关联工作
    this.db.exec(`CREATE TABLE IF NOT EXISTS craft_docs (file_id INTEGER PRIMARY KEY, fp TEXT, rev INTEGER, doc TEXT, story TEXT, note TEXT, terms TEXT, category TEXT, n INTEGER, at INTEGER);
CREATE TABLE IF NOT EXISTS craft_pages (id INTEGER PRIMARY KEY AUTOINCREMENT, file_id INTEGER, run_id INTEGER, idx INTEGER, doc TEXT, role TEXT, visual TEXT, form TEXT, title TEXT, outline TEXT, learn TEXT, terms TEXT, chars INTEGER, lines INTEGER, quality INTEGER, weight REAL DEFAULT 0, uses INTEGER DEFAULT 0, kept INTEGER DEFAULT 0, redo INTEGER DEFAULT 0, off INTEGER DEFAULT 0, sig TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS idx_craft_file ON craft_pages(file_id);
CREATE INDEX IF NOT EXISTS idx_craft_role ON craft_pages(role, quality);
CREATE TABLE IF NOT EXISTS craft_use (run_id INTEGER, no INTEGER, craft_id INTEGER, at INTEGER, result TEXT DEFAULT '', PRIMARY KEY (run_id, no, craft_id));
CREATE TABLE IF NOT EXISTS craft_draft (run_id INTEGER, no INTEGER, hash TEXT, PRIMARY KEY (run_id, no));
CREATE VIRTUAL TABLE IF NOT EXISTS craft_fts USING fts5(terms, content='', contentless_delete=1, tokenize = 'unicode61 remove_diacritics 2')`);
    this.inited = true;
  }
  ver() { this.init(); const r = this.db.prepare('SELECT COUNT(*) n, MAX(id) m, SUM(off) o, SUM(uses) u FROM craft_pages').get(); return `${r.n}.${r.m || 0}.${r.o || 0}.${r.u || 0}`; }

  // ---------- 提炼 ----------
  /** 提炼一份文档（fp = 炼丹用的内容指纹）。ai = 炼丹时大模型给的 { story, pages:[{ no, role, learn }] } */
  put(fileId, fp, { meta = {}, ai = null } = {}) {
    this.init();
    const f = this.svc.store.getFile(fileId);
    if (!f || (f.kind && f.kind !== 'ppt')) return null;
    const slides = this.db.prepare('SELECT idx, title, text, notes, hidden, layout FROM slides WHERE file_id = ? ORDER BY idx').all(fileId).map(pageOf);
    if (!slides.length) return null;
    const doc = one(f.name.replace(/\.[^.]+$/, ''), 120);
    const d = distill(doc, slides);
    const by = new Map(((ai && Array.isArray(ai.pages) && ai.pages) || []).map((x) => [Number(x && x.no), x]));
    for (const p of d.pages) { const x = by.get(p.idx); if (!x) continue; const k = roleKey(x.role); if (k && !['cover', 'section', 'end'].includes(p.role)) p.role = k; if (x.learn) { p.learn = one(mask(x.learn, d.names), 80); p.quality = Math.min(100, p.quality + 8); } }
    // 重新提炼时保留用户的停用与使用反馈
    const old = new Map(this.db.prepare('SELECT idx, sig, weight, uses, kept, redo, off, learn FROM craft_pages WHERE file_id = ?').all(fileId).map((x) => [`${x.idx}|${x.sig}`, x]));
    const text = [doc, meta.title, meta.summary, ...(meta.points || []), ...(meta.tags || []), ...d.pages.map((p) => p.title)].filter(Boolean).join('\n');
    const dt = [...new Set(tokenize(text.slice(0, 3000)))].filter((x) => !/^\d+$/.test(x)).slice(0, 220);
    this.tx(() => {
      this.dropFile(fileId);
      this.db.prepare('INSERT OR REPLACE INTO craft_docs(file_id, fp, rev, doc, story, note, terms, category, n, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(fileId, String(fp || ''), REV, doc, JSON.stringify(d.pages.map((p) => p.role)), one((ai && ai.story) || '', 200), dt.join(' '), f.category || '', d.pages.length, Date.now());
      for (const p of d.pages) this.insert({ ...p, file_id: fileId, doc, ...(old.get(`${p.idx}|${p.sig}`) || {}), ...(p.learn ? { learn: p.learn } : {}) });
    });
    return { pages: d.pages.length, roles: d.story };
  }
  tx(fn) { this.db.exec('SAVEPOINT craft'); try { fn(); this.db.exec('RELEASE craft'); } catch (e) { this.db.exec('ROLLBACK TO craft'); this.db.exec('RELEASE craft'); throw e; } }
  insert(p) {
    const r = this.db.prepare('INSERT INTO craft_pages(file_id, run_id, idx, doc, role, visual, form, title, outline, learn, terms, chars, lines, quality, weight, uses, kept, redo, off, sig, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.file_id ?? null, p.run_id ?? null, p.idx, p.doc, p.role, p.visual || '', p.form || '', p.title, JSON.stringify({ ...p.outline, mtitle: p.mtitle }), p.learn || '', p.terms.join(' '), p.chars, p.n, p.quality, p.weight || 0, p.uses || 0, p.kept || 0, p.redo || 0, p.off || 0, p.sig, Date.now());
    this.db.prepare('INSERT INTO craft_fts(rowid, terms) VALUES (?, ?)').run(Number(r.lastInsertRowid), p.terms.join(' '));
    this.dfc = null;
    return Number(r.lastInsertRowid);
  }
  dropRows(where, ...a) {
    for (const { id } of this.db.prepare(`SELECT id FROM craft_pages WHERE ${where}`).all(...a)) this.db.prepare('DELETE FROM craft_fts WHERE rowid = ?').run(id);
    this.db.prepare(`DELETE FROM craft_pages WHERE ${where}`).run(...a);
    this.dfc = null;
  }
  dropFile(fileId) { this.init(); this.dropRows('file_id = ?', fileId); this.db.prepare('DELETE FROM craft_docs WHERE file_id = ?').run(fileId); }

  /** 已炼化但还没有（或规则已更新、内容已变化）写作经验的 PPT */
  pending(all = false) {
    this.init();
    try { return this.db.prepare(`SELECT s.file_id, s.fp, s.title, s.summary, s.points, s.tags FROM wiki_sources s JOIN files f ON f.id = s.file_id LEFT JOIN craft_docs d ON d.file_id = s.file_id WHERE (s.kind IS NULL OR s.kind = 'ppt') AND f.status != 'recycled'${all ? '' : ' AND (d.file_id IS NULL OR d.rev IS NOT ? OR d.fp IS NOT s.fp)'}`).all(...(all ? [] : [REV])); } catch { return []; }
  }
  /** 补提以前炼化过的资料（离线，很快）；onStep(done, total) 返回 false 时停止 */
  async backfill({ all = false, onStep = null, limitMs = 0 } = {}) {
    const list = this.pending(all); const tk = ticker(); const t0 = Date.now(); let n = 0;
    for (const r of list) {
      const p = tk(); if (p) await p;
      if (onStep && (await onStep(n, list.length)) === false) break;
      if (limitMs && Date.now() - t0 > limitMs) break;
      try { this.put(r.file_id, r.fp, { meta: { title: r.title, summary: r.summary, points: J(r.points, []), tags: J(r.tags, []) } }); } catch (e) { this.svc.log.warn(`[写作经验] 提炼 #${r.file_id} 失败：${e.message}`); }
      n++;
    }
    return { done: n, total: list.length };
  }
  /** 界面“重新提炼”：全部资料离线再提炼一遍（大模型写的“值得学”会保留） */
  async build() {
    if (this.job) throw new Error('正在提炼写作经验');
    this.svc.wikiFree();
    const total = this.pending(true).length;
    if (!total) throw new Error('还没有炼化过 PPT，请先炼丹');
    const h = this.job = track(this.svc, 'craft', { title: `重新提炼：${total} 份 PPT`, total, label: '提炼写作经验' });
    try {
      const r = await this.backfill({ all: true, onStep: async (d, n) => { h.update(d, n, '提炼写作经验'); return h.gate(); } });
      h.finish(r.done < r.total ? 'stopped' : 'done', { note: `${r.done} 份` });
      return r;
    } catch (e) { h.finish('failed', { error: e.message }); throw e; } finally { this.job = null; }
  }

  // ---------- 检索 ----------
  LIVE() { return `p.off = 0 AND ((p.file_id IS NOT NULL AND EXISTS (SELECT 1 FROM files f WHERE f.id = p.file_id AND f.status != 'recycled')) OR (p.run_id IS NOT NULL AND EXISTS (SELECT 1 FROM work_runs w WHERE w.id = p.run_id)))`; }
  /** 词的权重：越少见越重要（idf）；资料越多越准 */
  weights(tokens) {
    if (!this.dfc) this.dfc = { n: this.db.prepare('SELECT COUNT(*) n FROM craft_pages').get().n, m: new Map() };
    const c = this.dfc; const q = this.db.prepare('SELECT COUNT(*) n FROM craft_fts WHERE craft_fts MATCH ?');
    return new Map(tokens.map((t) => { if (!c.m.has(t)) c.m.set(t, q.get(`"${t.replace(/"/g, '')}"`).n); return [t, Math.log(1 + (c.n + 1) / (c.m.get(t) + 0.5)) * (/^c\d+$/.test(t) ? 1.6 : 1)]; }));
  }
  /** 找最像的范例页。o = { title, focus, topic, role, layout, skip:Set(flat 文件名), limit, maxFile } → [{…, rel, score}] */
  match(o = {}) {
    this.init();
    const role = o.role || this.roleFor(o);
    const main = [...new Set(tokenize(`${o.title || ''} ${o.focus || ''}`))].filter((x) => !/^\d+$/.test(x)).slice(0, 24);
    const topic = [...new Set(tokenize(o.topic || ''))].filter((x) => !main.includes(x) && !/^\d+$/.test(x)).slice(0, 16);
    const toks = [...main, ...topic];
    const w = this.weights(toks); for (const t of topic) w.set(t, w.get(t) * 0.7);
    const sum = [...w.values()].reduce((a, b) => a + b, 0) || 1;
    const COL = 'p.id, p.file_id, p.run_id, p.idx, p.doc, p.role, p.visual, p.form, p.title, p.outline, p.learn, p.terms, p.chars, p.lines, p.quality, p.weight, p.sig, p.uses';
    const cond = `${this.LIVE()}${o.maxFile ? ` AND (p.file_id IS NULL OR p.file_id <= ${Number(o.maxFile)})` : ''}`;
    const cand = new Map();
    if (toks.length) for (const r of this.db.prepare(`SELECT ${COL} FROM craft_fts JOIN craft_pages p ON p.id = craft_fts.rowid WHERE craft_fts MATCH ? AND ${cond} ORDER BY bm25(craft_fts) LIMIT 300`).all(toks.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR '))) cand.set(r.id, r);
    if (role && role !== 'other') for (const r of this.db.prepare(`SELECT ${COL} FROM craft_pages p WHERE p.role = ? AND ${cond} ORDER BY p.quality + p.weight * 100 DESC LIMIT 80`).all(role)) cand.set(r.id, r);
    const out = [];
    for (const r of cand.values()) {
      if (o.skip && o.skip.has(flat(r.doc))) continue;
      if (NOISE.test(r.title || '') || r.quality < 25) continue;
      const ts = new Set(r.terms.split(' ')); let hit = 0; for (const [t, v] of w) if (ts.has(t)) hit += v;
      const rel = Math.min(1, hit / sum);
      const same = role && r.role === role ? 1 : 0;
      if (!same && rel < 0.18) continue;
      const head = ['cover', 'section', 'end', 'agenda'].includes(r.role);
      if (head && !same) continue;
      out.push({ ...r, rel, same, score: (0.55 * rel + 0.3 * same + 0.1) * (0.4 + 0.6 * r.quality / 100) + (r.learn ? 0.03 : 0) + (r.run_id ? 0.05 : 0) + Math.max(-0.3, Math.min(0.2, r.weight)) });
    }
    return out.sort((a, b) => b.score - a.score);
  }
  /** 计划中的一页是什么页型 */
  roleFor(o) {
    const l = o.layout || 'content';
    if (l === 'title') return 'cover'; if (l === 'section') return 'section'; if (l === 'end') return 'end';
    if (AGENDA.test(String(o.title || '').replace(/\s+/g, ''))) return 'agenda';
    let k = scoreRole({ title: o.title, lines: [o.focus, ...(o.asks || [])].filter(Boolean) });
    if (k === 'other' && o.focus) k = scoreRole({ title: o.focus });
    return k === 'other' && l === 'comparison' ? 'compare' : k;
  }
  /** 从排好序的候选里挑几页：同一份 PPT、内容重复的只取一页，版面尽量不同 */
  pick(list, k = 2) {
    const out = []; const docs = new Set(), sigs = new Set();
    const dk = (x) => x.file_id || `r${x.run_id}`;
    for (const x of list) { if (docs.has(dk(x)) || sigs.has(x.sig)) continue; docs.add(dk(x)); sigs.add(x.sig); out.push(x); if (out.length >= k) break; }
    return out;
  }
  /** 写一页时给大模型的写法参考；没有合适的范例返回 null */
  brief(pg, { topic = '', skip = null, k = 2 } = {}) {
    const o = { title: pg.title, focus: pg.focus, asks: pg.asks, topic, layout: pg.layout, skip };
    const role = this.roleFor(o); const R = ROLE.get(role);
    const list = this.match({ ...o, role });
    const best = this.pick(list, k);
    if (!best.length) return null;
    const near = list.filter((x) => x.same).slice(0, 60);
    const L = ['# 同类页面的写法（来自已炼化的 PPT）', '只学标题句式、结构、版面与详略。对象名和数字已隐去（〔对象〕、N），范例里的内容不是事实，不得写进本页。'];
    const st = this.stat(near);
    if (near.length >= 3) L.push(`页型“${R.label}”，参考同类 ${near.length} 页：${st}`);
    best.forEach((x, i) => {
      const u = J(x.outline, {});
      L.push('', `## 范例 ${i + 1}：《${x.doc}》第 ${x.idx} 页（${ROLE.get(x.role) ? ROLE.get(x.role).label : ''}${x.visual ? `，版面 ${x.visual}` : ''}）`, `标题：${u.mtitle || x.title}`);
      if (u.header) L.push(`表头：${u.header.join(' | ')}${u.rows && u.rows.length ? `；行：${u.rows.join('、')}` : ''}`);
      if (u.chart) L.push(`图表：${u.chart}`);
      for (const t of u.lines || []) L.push(`- ${t}`);
      if (x.learn) L.push(`值得学：${x.learn}`);
    });
    return { text: L.join('\n'), role, label: R.label, ids: best.map((x) => x.id), list: best.map((x) => ({ id: x.id, file_id: x.file_id, idx: x.idx, doc: x.doc, title: x.title, visual: x.visual, score: x.score })), n: near.length };
  }
  stat(rows) {
    const vs = tally(rows.map((x) => x.visual)).slice(0, 3); const f = rows.filter((x) => x.form); const c = f.filter((x) => x.form === 'claim').length;
    const med = (k) => { const a = rows.map((x) => x[k]).filter((x) => x > 0).sort((p, q) => p - q); return a.length ? a[a.length >> 1] : 0; };
    return [vs.length ? `常用版面 ${vs.map(([v, n]) => `${v}×${n}`).join('、')}` : '', f.length ? `标题写成结论的占 ${Math.round((c / f.length) * 100)}%` : '', med('lines') ? `正文约 ${med('lines')} 行、${med('chars')} 字` : ''].filter(Boolean).join('；');
  }

  /** 同主题的 PPT：按整份 PPT 的用词判断（少见的词权重高），明显不如最像的那份的不算 */
  related(topic, { skip = null } = {}) {
    this.init();
    const q = [...new Set(tokenize(topic || ''))].filter((x) => !/^\d+$/.test(x)).slice(0, 40);
    if (!q.length) return [];
    const rows = this.db.prepare("SELECT d.file_id, d.doc, d.story, d.note, d.terms, d.n FROM craft_docs d JOIN files f ON f.id = d.file_id WHERE f.status != 'recycled' AND d.n >= 4").all().filter((d) => !(skip && skip.has(flat(d.doc))));
    const df = new Map(); const hits = rows.map((d) => { const x = new Set(d.terms.split(' ')); const h = q.filter((t) => x.has(t)); for (const t of h) df.set(t, (df.get(t) || 0) + 1); return h; });
    const w = (t) => Math.log(1 + (rows.length + 1) / ((df.get(t) || 0) + 0.5)); const sum = q.reduce((a, t) => a + w(t), 0) || 1;
    const all = rows.map((d, i) => ({ ...d, rel: hits[i].reduce((a, t) => a + w(t), 0) / sum })).sort((a, b) => b.rel - a.rel);
    const min = all.length ? Math.max(0.12, all[0].rel * 0.6) : 1;
    return all.filter((d) => d.rel >= min);
  }
  /** 与主题最像的 PPT 的常见故事线 → { n, docs, roles:[{ role, label, freq, pos, times, titles, visual }] } 或 null */
  storyline(topic, { skip = null, limit = 12 } = {}) {
    const seen = new Set();
    const top = this.related(topic, { skip }).filter((d) => { const k = d.story + d.n + flat(d.doc.replace(/[\s_\-（(]*(v\d[\d.]*|第?\d+版|副本|copy|final|终稿|[（(]\d+[)）])[)）\s\d]*$/i, '')); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, limit); // 同一份的不同版本只算一次
    if (!top.length) return null;
    const acc = new Map();
    for (const d of top) {
      const st = J(d.story, []); const cnt = new Map();
      st.forEach((k, i) => { const c = cnt.get(k) || { n: 0, pos: 0 }; c.n++; c.pos += st.length > 1 ? i / (st.length - 1) : 0; cnt.set(k, c); });
      for (const [k, c] of cnt) { const a = acc.get(k) || { docs: 0, times: 0, pos: 0 }; a.docs++; a.times += c.n; a.pos += c.pos / c.n; acc.set(k, a); }
    }
    const ids = top.map((d) => d.file_id);
    const pages = this.db.prepare(`SELECT role, title, visual, quality, form, file_id FROM craft_pages p WHERE file_id IN (${ids.map(() => '?').join(',')}) AND off = 0 ORDER BY quality DESC`).all(...ids);
    const roles = [...acc].map(([role, a]) => { const ps = pages.filter((p) => p.role === role); return { role, label: ROLE.get(role).label, freq: a.docs / top.length, docs: a.docs, times: Math.max(1, Math.round(a.times / a.docs)), pos: a.pos / a.docs, titles: [...new Set(ps.map((p) => p.title).filter(Boolean))].slice(0, 2), visual: (tally(ps.map((p) => p.visual))[0] || [''])[0], claims: ps.filter((p) => p.form === 'claim').length / (ps.filter((p) => p.form).length || 1) }; }).sort((a, b) => a.pos - b.pos);
    return { n: top.length, docs: top.map((d) => ({ file_id: d.file_id, doc: d.doc, n: d.n, rel: d.rel, note: d.note })), roles };
  }
  /** 有代表性的页型：多份资料时至少三分之一出现过；只有 1、2 份时照它们的结构 */
  common(st) { return st.roles.filter((x) => (st.n >= 3 ? x.freq >= 0.34 && x.docs >= 2 : true) && x.role !== 'other'); }
  storyText(st) {
    if (!st) return '';
    const L = ['# 同类 PPT 的常见故事线（从已炼化的 PPT 统计，供安排页面与章节时参考；与用户要求冲突时以用户要求为准）', `相关 PPT ${st.n} 份：${st.docs.slice(0, 5).map((d) => `《${d.doc}》${d.n} 页`).join('、')}`, ...this.common(st).map((x) => `- ${x.label}：${st.n >= 3 ? `${Math.round(x.freq * 100)}% 的 PPT 有，` : ''}位于全篇 ${Math.round(x.pos * 100)}% 处${x.visual ? `，常用版面 ${x.visual}` : ''}${x.titles.length ? `，标题如“${mask(x.titles[0])}”` : ''}`)];
    for (const d of st.docs.slice(0, 3)) if (d.note) L.push(`- 《${d.doc}》的讲法：${d.note}`);
    return L.join('\n');
  }
  /** 上传的是空模板时：用同类 PPT 的故事线安排页面（没有足够资料返回 null，用通用框架） */
  pagesFrom(st, topic) {
    if (!st) return null;
    const rs = this.common(st).filter((x) => !['cover', 'end', 'section', 'agenda'].includes(x.role));
    if (rs.length < 3) return null;
    const out = [{ role: 'cover', title: one(topic, 30) }];
    if (st.roles.some((x) => x.role === 'agenda' && x.freq >= 0.4)) out.push({ role: 'agenda', title: '目录' });
    for (const x of rs) for (let i = 0; i < Math.min(2, x.times) && out.length < 17; i++) out.push({ role: x.role, title: ROLE.get(x.role).title + (i ? `（续）` : ''), x });
    out.push({ role: 'end', title: '感谢聆听' });
    return out.map((p, i) => { const R = ROLE.get(p.role); const x = p.x;
      return { no: i + 1, title: p.title, section: '', layout: R.layout, ref: null, focus: p.title, cases: [], asks: [R.ask, ...(x ? [x.visual && x.visual !== 'bullets' ? `同类 PPT 这一页多用“${VN(x.visual)}”呈现，数据够时照此安排` : '', x.claims >= 0.4 ? '标题写成一句结论' : ''] : [])].filter(Boolean) }; });
  }

  // ---------- 使用反馈 ----------
  /** 写完一页：登记用过的范例与原稿指纹 */
  used(runId, no, ids, text) {
    this.init();
    for (const id of ids || []) { this.db.prepare("INSERT OR REPLACE INTO craft_use(run_id, no, craft_id, at, result) VALUES (?, ?, ?, ?, '')").run(runId, no, id, Date.now()); this.db.prepare('UPDATE craft_pages SET uses = uses + 1 WHERE id = ?').run(id); }
    this.db.prepare('INSERT OR REPLACE INTO craft_draft(run_id, no, hash) VALUES (?, ?, ?)').run(runId, no, flat(text));
  }
  mark(runId, no, result, col, dw) {
    for (const u of this.db.prepare("SELECT craft_id FROM craft_use WHERE run_id = ? AND no = ? AND result = ''").all(runId, no)) {
      this.db.prepare(`UPDATE craft_pages SET ${col} = ${col} + 1, weight = MAX(-0.3, MIN(0.2, weight + ?)) WHERE id = ?`).run(dw, u.craft_id);
      this.db.prepare('UPDATE craft_use SET result = ? WHERE run_id = ? AND no = ? AND craft_id = ?').run(result, runId, no, u.craft_id);
    }
  }
  /** 用户要求重写这些页：用过的范例减分 */
  redo(runId, nos) { this.init(); for (const no of nos) this.mark(runId, no, 'redo', 'redo', -0.08); }
  /** 生成 PPT：留下来的页 = 采用；用户手工改过的页存成新的范例。pages = [{ no, title, layout, visual, lines, table, text }] */
  settle(runId, pages, doc) {
    this.init(); let own = 0;
    this.dropRows('run_id = ?', runId);
    for (const p of pages) {
      this.mark(runId, p.no, 'kept', 'kept', 0.04);
      const d = this.db.prepare('SELECT hash FROM craft_draft WHERE run_id = ? AND no = ?').get(runId, p.no);
      if (!d || d.hash === flat(p.text) || ['title', 'section', 'end'].includes(p.layout) || p.lines.join('').length + (p.table ? 20 : 0) < 20) continue;
      const s = { idx: p.no, title: p.title, text: p.lines.join('\n'), notes: '', table: p.table ? { rows: [p.table.header, ...p.table.rows] } : null, chart: null, boxes: [] };
      const [, x] = distill(doc, [{ idx: 0, title: doc, text: '' }, s, { idx: 99, title: '', text: '' }]).pages;
      if (p.visual && p.visual !== 'auto' && p.visual !== 'fill') x.visual = p.visual;
      this.insert({ ...x, run_id: runId, doc, quality: Math.min(100, x.quality + 15) }); own++;
    }
    return { own };
  }

  // ---------- 界面 ----------
  overview() {
    this.init();
    const g = (q, ...a) => this.db.prepare(q).get(...a);
    const live = this.LIVE();
    const rows = this.db.prepare(`SELECT p.role, p.visual, p.form, COUNT(*) n, COUNT(DISTINCT COALESCE(p.file_id, -p.run_id)) docs FROM craft_pages p WHERE ${live} GROUP BY p.role, p.visual, p.form`).all();
    const dn = new Map(this.db.prepare(`SELECT p.role, COUNT(DISTINCT COALESCE(p.file_id, -p.run_id)) docs, ROUND(AVG(p.quality)) q FROM craft_pages p WHERE ${live} GROUP BY p.role`).all().map((x) => [x.role, x]));
    const roles = ROLES.map(([k, label]) => { const r = rows.filter((x) => x.role === k); const n = r.reduce((a, x) => a + x.n, 0); const vs = new Map(); for (const x of r) if (x.visual) vs.set(x.visual, (vs.get(x.visual) || 0) + x.n); const d = dn.get(k) || { docs: 0, q: 0 };
      return { role: k, label, n, docs: d.docs, quality: d.q || 0, claim: n ? Math.round((r.filter((x) => x.form === 'claim').reduce((a, x) => a + x.n, 0) / n) * 100) : 0, visuals: [...vs].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([v, c]) => `${VN(v)} ${c}`).join('、'), core: CORE.includes(k), lack: CORE.includes(k) && d.docs < 3 }; });
    const t = g(`SELECT COUNT(*) n, SUM(p.uses) uses, SUM(p.kept) kept, SUM(p.redo) redo, SUM(p.run_id IS NOT NULL) own FROM craft_pages p WHERE ${live}`);
    return { docs: g("SELECT COUNT(*) n FROM craft_docs d JOIN files f ON f.id = d.file_id WHERE f.status != 'recycled'").n, pages: t.n, uses: t.uses || 0, kept: t.kept || 0, redo: t.redo || 0, own: t.own || 0, off: g('SELECT COUNT(*) n FROM craft_pages WHERE off = 1').n, pending: this.pending().length, roles, building: !!this.job };
  }
  list() {
    this.init();
    return this.db.prepare(`SELECT p.id, p.file_id, p.run_id, p.idx, p.doc, p.role, p.visual, p.form, p.title, p.learn, p.quality, p.weight, p.uses, p.kept, p.redo, p.off FROM craft_pages p WHERE ${this.LIVE().replace('p.off = 0 AND ', '')} ORDER BY p.quality + p.weight * 100 DESC, p.id`).all()
      .map((x) => ({ ...x, roleLabel: (ROLE.get(x.role) || {}).label || x.role, visualLabel: x.visual ? VN(x.visual) : '', formLabel: FORM_LABEL[x.form] || '', on: !x.off }));
  }
  detail(id) {
    this.init();
    const r = this.db.prepare('SELECT * FROM craft_pages WHERE id = ?').get(Number(id)); if (!r) return null;
    const s = r.file_id ? this.db.prepare('SELECT id FROM slides WHERE file_id = ? AND idx = ?').get(r.file_id, r.idx) : null;
    return { ...r, terms: undefined, outline: J(r.outline, {}), slide_id: s ? s.id : null, roleLabel: (ROLE.get(r.role) || {}).label || r.role, visualLabel: r.visual ? VN(r.visual) : '', formLabel: FORM_LABEL[r.form] || '', runs: this.db.prepare('SELECT u.run_id, u.no, u.result, u.at, w.title FROM craft_use u JOIN work_runs w ON w.id = u.run_id WHERE u.craft_id = ? ORDER BY u.at DESC LIMIT 20').all(r.id) };
  }
  toggle({ ids = [], on = true } = {}) { this.init(); const q = this.db.prepare('UPDATE craft_pages SET off = ? WHERE id = ?'); for (const id of ids) q.run(on ? 0 : 1, Number(id)); return { n: ids.length }; }
  /** 试一个主题：能借到什么；资料量从少到多时匹配度怎样变化 */
  probe(topic) {
    this.init();
    topic = one(topic, 200); if (!topic) throw new Error('请输入主题');
    const st = this.storyline(topic);
    const rs = CORE.map((k) => ({ k, R: ROLE.get(k) })); const kin = new Set(this.related(topic).map((d) => d.file_id));
    const at = (maxFile) => { let sum = 0, have = 0; const items = rs.map(({ k, R }) => { const near = this.match({ title: `${topic} ${R.title}`, topic: '', role: k, maxFile }).filter((x) => x.same); const b = this.pick(near, 1)[0];
      // 匹配度 = 最像的一页有多像、多好（一半）+ 同主题同页型有多少份可比（一半，越多越稳，增量递减）
      const n = new Set(near.filter((x) => (x.file_id ? kin.has(x.file_id) : x.rel >= 0.35)).map((x) => x.file_id || `r${x.run_id}`)).size; const s = b ? 0.5 * Math.min(1, 0.6 * b.rel + 0.4 * b.quality / 100) + 0.5 * (1 - Math.exp(-n / 4)) : 0; sum += s; if (b) have++; return { role: k, label: R.label, best: b ? { id: b.id, doc: b.doc, idx: b.idx, title: b.title, visual: VN(b.visual), file_id: b.file_id } : null, near: n, fit: Math.round(s * 100) }; }); return { fit: Math.round((sum / rs.length) * 100), have, items }; };
    const files = this.db.prepare("SELECT d.file_id FROM craft_docs d JOIN files f ON f.id = d.file_id WHERE f.status != 'recycled' ORDER BY d.file_id").all().map((x) => x.file_id);
    const full = at(0);
    const steps = [...new Set([0.1, 0.25, 0.5, 1].map((x) => Math.max(1, Math.round(files.length * x))))].filter((n) => n <= files.length);
    const curve = [{ docs: 0, fit: 0, have: 0 }, ...steps.map((n) => { const r = n === files.length ? full : at(files[n - 1]); return { docs: n, fit: r.fit, have: r.have }; })];
    return { topic, story: st ? { n: st.n, docs: st.docs.slice(0, 8), roles: this.common(st).map((x) => ({ ...x, visual: x.visual ? VN(x.visual) : '' })) } : null, items: full.items, fit: full.fit, total: rs.length, curve };
  }
}

module.exports = { Craft, flat, distill, scoreRole, pageOf, mask, namesOf, roleOf, formOf, roleKey, ROLES, ROLE, CORE, REV };
