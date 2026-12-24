'use strict';
// 业务架构 / 技术架构（v3.30，全景图的一部分）：按固定的分层框架，把资料中出现的组件（参与方、渠道、业务能力、流程、指标 /
// 终端、应用、平台、数据与 AI、基础设施、安全与标准）整理成分层架构图，并给出“架构解读”。
// 规则与全景图相同（UI 规范“知识构建类 AI 输出”）：每个组件 / 解读都必须注明来源编号（S…），没有的丢弃；没有资料的层留空
// （界面显示“待补充（留白）”）；增量补充的组件带 unread（红色角标）；文字节点都是 { zh, en }，层名内置双语。
// 数据：p.arch = { biz: { layers: [{ key, name, items: [{ name, desc, refs, unread? }] }], notes: [{ text, refs, unread? }] }, tech: {...} }

const BIZ = [
  { key: 'actors', zh: '参与方与客户', en: 'Stakeholders & Customers', re: /客户|用户|旅客|乘客|参与方|角色|部门|组织|伙伴|机构|航司|航空公司|customer|user|passenger|stakeholder|role|partner|organi[sz]ation|airline/i },
  { key: 'channels', zh: '渠道与触点', en: 'Channels & Touchpoints', re: /渠道|触点|入口|门户|小程序|自助|柜台|窗口|大屏|channel|touchpoint|portal|kiosk|self.?service|counter|display/i },
  { key: 'capabilities', zh: '业务能力', en: 'Business Capabilities', re: /能力|管理|运营|服务|调度|保障|决策|监控|协同|capabilit|management|operation|service|dispatch|decision|monitor|collaborat/i },
  { key: 'processes', zh: '业务流程', en: 'Business Processes', re: /流程|环节|步骤|阶段|里程碑|过站|节点|甘特|process|workflow|step|stage|milestone|turnaround|gantt/i },
  { key: 'objects', zh: '业务对象与指标', en: 'Business Objects & KPIs', re: /指标|KPI|准点|效率|对象|报表|统计|目标|时间|kpi|metric|indicator|otp|target|report|object|time/i },
];
const TECH = [
  { key: 'access', zh: '终端与接入', en: 'Devices & Access', re: /终端|设备|传感|物联|IoT|摄像|移动|接入|网关|device|terminal|sensor|iot|camera|mobile|gateway|access/i },
  { key: 'apps', zh: '应用与服务', en: 'Applications & Services', re: /应用|系统|软件|模块|服务|功能|app|system|application|software|module|service|feature/i },
  { key: 'platform', zh: '平台与中间件', en: 'Platform & Middleware', re: /平台|中台|中间件|总线|集成|接口|API|微服务|云|共享|platform|middleware|bus|integration|interface|api|microservice|cloud|sharing/i },
  { key: 'data', zh: '数据与智能', en: 'Data & AI', re: /数据|AI|人工智能|算法|模型|分析|预测|机器学习|大模型|优化|data|\bai\b|algorithm|model|analytic|predict|machine learning|llm|optimi[sz]/i },
  { key: 'infra', zh: '基础设施', en: 'Infrastructure', re: /网络|服务器|机房|数据中心|基础设施|存储|5G|算力|network|server|data ?cent|infrastructure|storage|compute/i },
  { key: 'security', zh: '安全与标准', en: 'Security & Standards', re: /安全|标准|规范|合规|认证|隐私|协议|security|standard|complian|certif|privacy|protocol/i },
];
// 离线归类时先看更具体的层，最宽泛的层放最后
const KINDS = {
  biz: { zh: '业务架构', en: 'Business Architecture', pre: 'b', layers: BIZ, order: ['objects', 'processes', 'channels', 'actors', 'capabilities'] },
  tech: { zh: '技术架构', en: 'Technical Architecture', pre: 't', layers: TECH, order: ['security', 'infra', 'data', 'platform', 'access', 'apps'] },
};
const KIND_KEYS = ['biz', 'tech'];
const MAX_ARCH_ITEMS = 8;
const MAX_NOTES = 8;

const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const hasCjk = (s) => /[一-鿿]/.test(String(s || ''));
const tx = (v, lang) => (v == null ? '' : typeof v === 'string' ? v : v[lang] || v[lang === 'en' ? 'zh' : 'en'] || '');
const fixRef = (r) => `S${String(r).replace(/^\[?S/i, '').replace(/\]$/, '')}`;

function empty(kind) { return { layers: KINDS[kind].layers.map((f) => ({ key: f.key, name: { zh: f.zh, en: f.en }, items: [] })), notes: [] }; }
function emptyArch() { return { biz: empty('biz'), tech: empty('tech') }; }

/** 大模型结果 → 架构（层按框架对齐；组件 / 解读没有有效来源编号的丢弃）。返回 { arch, dropped } */
function fromAi(j, refSet, lang) {
  const arch = emptyArch();
  let dropped = 0;
  for (const kind of KIND_KEYS) {
    const src = (j && j[kind]) || {};
    const out = arch[kind];
    const byName = new Map(KINDS[kind].layers.map((f, i) => [norm(f[lang]), i]));
    (Array.isArray(src.layers) ? src.layers : []).forEach((l, k) => {
      let i = byName.get(norm(l && l.name));
      if (i == null) { const jx = KINDS[kind].layers.findIndex((f) => norm(l && l.name) && (norm(l.name).includes(norm(f[lang])) || norm(f[lang]).includes(norm(l.name)))); if (jx >= 0) i = jx; }
      if (i == null && k < out.layers.length && !norm(l && l.name)) i = k;
      if (i == null) { dropped += (Array.isArray(l && l.items) ? l.items.length : 0); return; }
      for (const it of Array.isArray(l.items) ? l.items : []) {
        const name = clip(typeof it === 'string' ? it : it && it.name, 24);
        const refs = [...new Set((it && Array.isArray(it.refs) ? it.refs : []).map(fixRef).filter((r) => refSet.has(r)))];
        if (!name || !refs.length) { dropped++; continue; }
        const desc = clip(it.desc, 80);
        out.layers[i].items.push({ name: { [lang]: name }, desc: desc ? { [lang]: desc } : {}, refs: refs.slice(0, 6) });
      }
    });
    for (const n of Array.isArray(src.notes) ? src.notes : []) {
      const text = clip(typeof n === 'string' ? n : n && n.text, 120);
      const refs = [...new Set((n && Array.isArray(n.refs) ? n.refs : []).map(fixRef).filter((r) => refSet.has(r)))];
      if (!text || !refs.length) { dropped++; continue; }
      out.notes.push({ text: { [lang]: text }, refs: refs.slice(0, 6) });
    }
  }
  return { arch, dropped };
}

/** 离线：按层的关键词归类页面（页标题 = 组件名，正文第一行 = 说明）；没有解读 */
function offline(fresh) {
  const arch = emptyArch();
  for (const kind of KIND_KEYS) {
    const K = KINDS[kind];
    const layerOf = (text) => { for (const key of K.order) { const f = K.layers.find((x) => x.key === key); if (f.re.test(text)) return K.layers.indexOf(f); } return -1; };
    for (const s of fresh) {
      let i = layerOf(s.title || '');
      if (i < 0) i = layerOf(`${s.title || ''} ${clip(s.text, 160)}`);
      if (i < 0) continue;
      const name = clip(s.title || String(s.text || '').split(/\n/)[0], 24);
      if (!name) continue;
      const first = clip(String(s.text || '').split(/\n/).map((x) => x.trim()).filter((x) => x && x !== s.title)[0] || '', 80);
      const L = hasCjk(name) ? 'zh' : 'en';
      arch[kind].layers[i].items.push({ name: { [L]: name }, desc: first ? { [hasCjk(first) ? 'zh' : 'en']: first } : {}, refs: [s.ref] });
    }
  }
  return arch;
}

function dedupe(list, lang, field, max) {
  const seen = new Map(); const out = [];
  for (const it of list) {
    const k = norm(tx(it[field], lang));
    if (!k) continue;
    if (seen.has(k)) {
      const o = seen.get(k); const before = o.refs.length;
      o.refs = [...new Set([...o.refs, ...it.refs])].slice(0, 6);
      if (it.unread && o.refs.length > before && !o.unread) o.unread = it.unread;
      if (!tx(o.desc, lang) && tx(it.desc, lang)) o.desc = it.desc;
      continue;
    }
    seen.set(k, it); out.push(it);
  }
  return out.slice(0, max);
}

/** 合并：prev 为空 = 新建 / 重建；否则新组件与解读标为未读（runAt），加到原有层后面（同名去重、来源合并） */
function merge(prev, next, lang, runAt = Date.now()) {
  const out = {};
  for (const kind of KIND_KEYS) {
    const p = prev && prev[kind] ? prev[kind] : null;
    const n = next[kind] || empty(kind);
    if (!p) {
      out[kind] = { layers: n.layers.map((l) => ({ ...l, items: dedupe(l.items, lang, 'name', MAX_ARCH_ITEMS) })), notes: dedupe(n.notes, lang, 'text', MAX_NOTES) };
      continue;
    }
    const layers = (p.layers || empty(kind).layers).map((l) => ({ ...l, items: (l.items || []).map((it) => ({ ...it, refs: [...(it.refs || [])] })) }));
    for (const l of n.layers) {
      const t = layers.find((x) => x.key === l.key);
      if (!t) continue;
      for (const it of l.items) it.unread = runAt;
      t.items = dedupe([...t.items, ...l.items], lang, 'name', MAX_ARCH_ITEMS + 4);
    }
    for (const x of n.notes) x.unread = runAt;
    out[kind] = { layers, notes: dedupe([...(p.notes || []).map((x) => ({ ...x, refs: [...(x.refs || [])] })), ...n.notes], lang, 'text', MAX_NOTES + 4) };
  }
  return out;
}

/** 层名改为内置的双语名称（翻译前调用） */
function fixNames(arch) {
  if (!arch) return;
  for (const kind of KIND_KEYS) for (const l of (arch[kind] && arch[kind].layers) || []) { const f = KINDS[kind].layers.find((x) => x.key === l.key); if (f) l.name = { zh: f.zh, en: f.en }; }
}
/** 翻译用的文字节点：组件名 b{层}i{序号}、说明 b{层}i{序号}d、解读 bn{序号}（技术架构前缀 t） */
function nodes(arch) {
  const out = [];
  if (!arch) return out;
  for (const kind of KIND_KEYS) {
    const a = arch[kind]; if (!a) continue;
    const pre = KINDS[kind].pre;
    (a.layers || []).forEach((l, i) => (l.items || []).forEach((it, j) => { out.push({ id: `${pre}${i}i${j}`, v: it.name }); if (it.desc && (it.desc.zh || it.desc.en)) out.push({ id: `${pre}${i}i${j}d`, v: it.desc }); }));
    (a.notes || []).forEach((n, k) => out.push({ id: `${pre}n${k}`, v: n.text }));
  }
  return out;
}
function refsOf(arch) {
  const s = new Set();
  if (!arch) return s;
  for (const kind of KIND_KEYS) { const a = arch[kind]; if (!a) continue; for (const l of a.layers || []) for (const it of l.items || []) for (const r of it.refs || []) s.add(r); for (const n of a.notes || []) for (const r of n.refs || []) s.add(r); }
  return s;
}
/** 标为已读：want = Set(['b0i1', 'tn2', …])，空 = 全部 */
function markRead(arch, want) {
  let n = 0;
  if (!arch) return n;
  for (const kind of KIND_KEYS) {
    const a = arch[kind]; if (!a) continue;
    const pre = KINDS[kind].pre;
    (a.layers || []).forEach((l, i) => (l.items || []).forEach((it, j) => { if (it.unread && (!want || want.has(`${pre}${i}i${j}`))) { delete it.unread; n++; } }));
    (a.notes || []).forEach((x, k) => { if (x.unread && (!want || want.has(`${pre}n${k}`))) { delete x.unread; n++; } });
  }
  return n;
}
function countUnread(a, runAt) {
  if (!a) return 0;
  const hit = (x) => (runAt ? x.unread === runAt : !!x.unread);
  return (a.layers || []).reduce((n, l) => n + (l.items || []).filter(hit).length, 0) + (a.notes || []).filter(hit).length;
}
/** 给大模型的“已有架构”（增量补充时只要新组件） */
function toText(arch, lang) {
  if (!arch) return '';
  return KIND_KEYS.map((kind) => `## ${KINDS[kind][lang]}\n${((arch[kind] && arch[kind].layers) || []).map((l) => `### ${tx(l.name, lang)}\n${(l.items || []).map((it) => `- ${tx(it.name, lang)}`).join('\n') || '（空）'}`).join('\n')}`).join('\n\n');
}

module.exports = { BIZ, TECH, KINDS, KIND_KEYS, emptyArch, fromAi, offline, merge, fixNames, nodes, refsOf, markRead, countUnread, toText };
