// panorama-core —— 可复用的“业务与技术全景图”核心（无框架依赖，Node ESM）。
// 来源：desktop-app-ui-conventions 技能 reference/panorama（业界动态监测 v0.5 抽取）。复制到项目中原样使用，不要就地修改；
// 领域差异（角色、业务 / 技术分层、模拟骨架、文案）一律通过 defineDomain() 传入。
//
// 数据契约（PanoramaData，保存为 JSON）：
// { overview: string,
//   business: Module[], ict: Module[],               // 上方业务模块（可有二级，parent 指向一级 id）；下方 ICT 模块（按 layer 分层）
//   comments: [{ level: 1|2|3, scope: string, text: string, refs: Ref[] }],   // 1 整体 / 2 领域 / 3 模块；scope 可为模块 id
//   gaps: string[] }                                 // 尚待确认的方面
// Module = { id, name, parent: string|null, layer?: string, desc: string, status: 'known'|'partial'|'unknown',
//            facts: [{ text, refs: Ref[] }], vendors: string[] }
// Ref = 资料 id（number 或 string）。规则：只写资料能证实的事实，每条事实带 refs；未知模块 status=unknown、desc 与 facts 为空（留白）。
//
// 用法（服务端）：
//   import { defineDomain, panoramaTask, normalize, exportPanorama } from './panorama-core.js';
//   const domain = defineDomain({ role: '航空业 ICT 咨询分析师', subject: '航空公司、机场或相关企业', skeleton: {...} });
//   tasks.panorama = panoramaTask(domain);           // 注册为 agent-model 任务（system / user / parse / mock）
//   const data = normalize((await runTask('panorama', input)).result, validIds);
//   const buf = await exportPanorama({ title, data, items, lang, engine, updatedAt }, 'pptx');
//   内容语言切换：tasks.panoramaTranslate = panoramaTranslateTask(); 按 chunkTexts(translationTexts(data)) 分块翻译，
//   applyTranslation(data, 合并后的译文) 得到该语言的版本（结构不变），按语言缓存；导出时 view.lang 用所显示的语言。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const STATUSES = ['known', 'partial', 'unknown'];
/** 支持的内容 / 界面语言（名称用本语言书写）。 */
export const LANGS = [{ id: 'zh', label: '中文' }, { id: 'en', label: 'English' }, { id: 'tr', label: 'Türkçe' }, { id: 'de', label: 'Deutsch' }, { id: 'fr', label: 'Français' }, { id: 'es', label: 'Español' }];
const OUT_LANG = { zh: '简体中文', en: 'English', tr: 'Türkçe (Turkish)', de: 'Deutsch (German)', fr: 'Français (French)', es: 'Español (Spanish)' };
export const langLine = (lang) => (lang && lang !== 'zh' ? `\n\n输出语言：所有文字（概述、模块名、技术层、描述、事实、评论、待确认）都使用 ${OUT_LANG[lang] || lang} 书写；JSON 键名保持英文。` : '');

/** 领域配置：只描述“这个领域长什么样”，其余逻辑共用。 */
export function defineDomain(o = {}) {
  return {
    role: o.role || '行业 ICT 咨询分析师',
    subject: o.subject || '企业或组织',
    businessCount: o.businessCount || '6~10',
    ictCount: o.ictCount || '8~14',
    layers: o.layers || ['基础设施', '平台与数据', '业务应用', '网络安全', '智能化'],
    extraRules: o.extraRules || [],
    // 模拟引擎（NM_AI_MOCK 之类）用的骨架：business [id, 中文名, 英文名, 匹配正则]；ict [id, 层, 层(英), 中文名, 英文名, 正则]
    skeleton: o.skeleton || {
      business: [['b1', '核心业务', 'Core business', /业务|business|operat/i], ['b2', '客户与销售', 'Customers & sales', /客户|customer|sales|销售/i], ['b3', '供应链', 'Supply chain', /supply|供应|logistic|物流/i]],
      ict: [['t1', '基础设施', 'Infrastructure', '云与数据中心', 'Cloud & data centre', /cloud|data cent|云|数据中心/i], ['t2', '平台与数据', 'Platform & data', '数据平台', 'Data platform', /platform|data|平台|数据/i], ['t3', '网络安全', 'Security', '网络安全', 'Cyber security', /security|cyber|安全/i], ['t4', '智能化', 'AI & automation', 'AI 应用', 'AI applications', /\bai\b|artificial intelligence|人工智能|智能/i]],
    },
  };
}

export function extractJson(t) {
  if (t && typeof t === 'object') return t;
  const s = String(t || ''); const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

const refList = (v) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'number' || /^\d+$/.test(String(x)) ? Number(x) : String(x))).filter((x) => x !== '' && x !== 0);

/** 把模型输出整理成合法的 PanoramaData（缺字段补默认，状态取值合法，未知模块留白）。 */
export function parsePanorama(text) {
  const j = extractJson(text) || {};
  const st = (v) => (STATUSES.includes(v) ? v : 'unknown');
  const mod = (x, k) => {
    const m = { id: String(x.id || k), name: String(x.name || ''), parent: x.parent ? String(x.parent) : null, layer: x.layer ? String(x.layer) : undefined, desc: String(x.desc || ''), status: st(x.status),
      facts: (Array.isArray(x.facts) ? x.facts : []).map((f) => ({ text: String(typeof f === 'string' ? f : f?.text || ''), refs: refList(f?.refs) })).filter((f) => f.text), vendors: (Array.isArray(x.vendors) ? x.vendors : []).map(String) };
    return m;
  };
  return normalize({
    overview: String(j.overview || ''),
    business: (Array.isArray(j.business) ? j.business : []).map((x, i) => mod(x, `b${i + 1}`)).filter((x) => x.name),
    ict: (Array.isArray(j.ict) ? j.ict : []).map((x, i) => mod(x, `t${i + 1}`)).filter((x) => x.name),
    comments: (Array.isArray(j.comments) ? j.comments : []).map((c) => ({ level: [1, 2, 3].includes(Number(c.level)) ? Number(c.level) : 2, scope: String(c.scope || ''), text: String(c.text || ''), refs: refList(c.refs) })).filter((c) => c.text),
    gaps: (Array.isArray(j.gaps) ? j.gaps : []).map(String),
  });
}

/**
 * 强制规则：refs 只保留 validIds 中的资料（不传则不过滤）；没有事实也没有描述的模块降为 unknown；unknown 模块清空描述与事实；
 * 模块 id 去重。返回同一个对象。
 */
export function normalize(data, validIds) {
  const ok = validIds ? (x) => validIds.has(x) || validIds.has(Number(x)) || validIds.has(String(x)) : () => true;
  const seen = new Set();
  for (const key of ['business', 'ict']) {
    data[key] = (data[key] || []).filter((m) => { if (seen.has(m.id)) return false; seen.add(m.id); return true; });
    for (const m of data[key]) {
      m.facts = (m.facts || []).map((f) => ({ ...f, refs: (f.refs || []).filter(ok) }));
      m.vendors ||= []; m.desc ||= '';
      if (m.status !== 'unknown' && !m.facts.length && !m.desc) m.status = 'unknown';
      if (m.status === 'unknown') { m.desc = ''; m.facts = []; }
    }
  }
  data.comments = (data.comments || []).map((c) => ({ ...c, refs: (c.refs || []).filter(ok) }));
  data.gaps ||= []; data.overview ||= '';
  return data;
}

/** 全景图引用到的全部资料 id（用于取“数据源”面板的资料元数据）。 */
export function collectRefs(data) {
  const ids = new Set();
  for (const m of [...(data?.business || []), ...(data?.ict || [])]) for (const f of m.facts || []) for (const r of f.refs || []) ids.add(r);
  for (const c of data?.comments || []) for (const r of c.refs || []) ids.add(r);
  return ids;
}

/** 模拟引擎：固定骨架；资料提到某模块时才填入事实，否则留白。 */
export function mockPanorama({ topic, items = [], lang }, domain = defineDomain()) {
  const en = lang && lang !== 'zh';
  const hit = (re) => items.filter((i) => re.test(`${i.title} ${i.summary || ''}`)).slice(0, 4);
  const node = (id, name, re, extra = {}) => { const h = hit(re); return { id, name, parent: null, ...extra, status: h.length ? (h.length > 1 ? 'known' : 'partial') : 'unknown', desc: h.length ? `${en ? '[mock] Confirmed by' : '【模拟】已确认，依据'} ${h.length} ${en ? 'items' : '条资料'}` : '', facts: h.map((i) => ({ text: i.title, refs: [i.id] })), vendors: [] }; };
  const business = domain.skeleton.business.map(([id, zh, enName, re]) => node(id, en ? enName : zh, re));
  const ict = domain.skeleton.ict.map(([id, lz, le, nz, ne, re]) => node(id, en ? ne : nz, re, { layer: en ? le : lz }));
  const known = [...business, ...ict].filter((n) => n.status !== 'unknown');
  return { overview: `${en ? '[mock] Panorama of ' : '【模拟】全景概述：'}${topic}${en ? `, ${known.length} modules confirmed.` : `，已确认 ${known.length} 个模块。`}`, business, ict,
    comments: [{ level: 1, scope: en ? 'Overall' : '整体', text: en ? '[mock] Only confirmed facts are filled in.' : '【模拟】只填写已确认的信息，其余留白。', refs: [] }, ...known.slice(0, 3).map((n) => ({ level: 2, scope: n.id, text: `${n.name}: ${n.facts[0].text}`, refs: n.facts[0].refs }))],
    gaps: [...business, ...ict].filter((n) => n.status === 'unknown').map((n) => n.name) };
}

/**
 * agent-model 任务定义。input = { topic, description?, terms?, vendors?, sources?: [{name, summary}],
 *   items: [{ id, kind?, title, summary?, source?, date? }], previous?: PanoramaData, lang? }
 */
export function panoramaTask(domain = defineDomain()) {
  return {
    system: `你是${domain.role}。根据一个监测主题（${domain.subject}）的基线资料与历次新动态，为它建立“业务领域与 ICT 技术领域全景图”。只输出 JSON：
{"overview":"一段概述（只写已确认的事实）",
 "business":[{"id":"b1","name":"业务模块名","parent":null,"desc":"已确认的描述，未知则留空","status":"known|partial|unknown","facts":[{"text":"一条确认的事实","refs":[资料id]}],"vendors":["相关厂商"]}],
 "ict":[{"id":"t1","layer":"技术层（如 ${domain.layers.join(' / ')}）","name":"技术模块名","parent":null,"desc":"…","status":"…","facts":[…],"vendors":[…]}],
 "comments":[{"level":1,"scope":"整体 | 业务 | 技术 | 某个模块 id","text":"分析评论","refs":[资料id]}],
 "gaps":["尚待确认的方面"]}
规则：
- 先给出这类组织通常具备的业务模块（${domain.businessCount} 个，可有二级模块）和 ICT 技术支撑模块（按技术层分组，${domain.ictCount} 个），作为骨架。
- 只在资料能证实时填写 desc / facts / vendors，每条事实必须给出 refs（只能用清单中的资料 id）；资料没有提到的模块 status 为 unknown，desc 留空、facts 为空——不要推测、不要编造。
- partial 表示只有零星信息；known 表示有多条资料支撑。
- comments 分层分级：level 1 为整体判断，level 2 为业务 / 技术层面，level 3 为具体模块；每条尽量附 refs。
- 如果给出了“上一版全景图”，在它的基础上补充和修正（保留已确认的内容与模块 id），把新资料中的事实加进去。${domain.extraRules.map((r) => `\n- ${r}`).join('')}`,
    user: ({ topic, description, terms, vendors, sources, items, previous, lang }) => `监测主题：${topic}${description ? `（${description}）` : ''}\n跟踪词：${(terms || []).slice(0, 20).join('、')}\n相关厂商：${(vendors || []).join('、') || '无'}\n来源小结：\n${(sources || []).map((s) => `- ${s.name}：${(s.summary || '').slice(0, 200)}`).join('\n').slice(0, 3000)}\n资料清单（${items.length} 条，[id] 类型｜来源｜日期｜标题｜摘要）：\n${items.map((i) => `[${i.id}] ${i.kind || ''}｜${i.source || ''}｜${(i.date || '').slice(0, 10)}｜${i.title}｜${(i.summary || '').slice(0, 160)}`).join('\n').slice(0, 20000)}${previous ? `\n\n上一版全景图（JSON）：\n${JSON.stringify(previous).slice(0, 12000)}` : ''}${langLine(lang)}`,
    mock: (input) => mockPanorama(input, domain),
    parse: (t) => parsePanorama(t),
  };
}

// ---------------------------------------------------------------- translation (content language switch)
// 只翻译文字，不动结构：模块 id、refs、状态、层级、厂商名都保持不变。先取出全部文字（键 → 文本），让模型逐键翻译，
// 再按键写回原结构的副本——模型漏掉或多出的键都不会破坏数据，漏掉的保留原文。
export function translationTexts(data) {
  const t = {}; const put = (k, v) => { if (v && String(v).trim()) t[k] = String(v); };
  put('overview', data.overview);
  for (const key of ['business', 'ict']) (data[key] || []).forEach((m, i) => {
    const p = `${key[0]}${i}`; put(`${p}.name`, m.name); put(`${p}.desc`, m.desc); put(`${p}.layer`, m.layer);
    (m.facts || []).forEach((f, j) => put(`${p}.f${j}`, f.text));
  });
  const ids = new Set([...(data.business || []), ...(data.ict || [])].map((m) => m.id));
  (data.comments || []).forEach((c, i) => { put(`c${i}.text`, c.text); if (!ids.has(c.scope)) put(`c${i}.scope`, c.scope); });
  (data.gaps || []).forEach((g, i) => put(`g${i}`, g));
  return t;
}
export function applyTranslation(data, texts) {
  const d = JSON.parse(JSON.stringify(data)); const v = (k, old) => (typeof texts?.[k] === 'string' && texts[k].trim() ? texts[k] : old);
  d.overview = v('overview', d.overview);
  for (const key of ['business', 'ict']) (d[key] || []).forEach((m, i) => {
    const p = `${key[0]}${i}`; m.name = v(`${p}.name`, m.name); m.desc = v(`${p}.desc`, m.desc); if (m.layer) m.layer = v(`${p}.layer`, m.layer);
    (m.facts || []).forEach((f, j) => { f.text = v(`${p}.f${j}`, f.text); });
  });
  (d.comments || []).forEach((c, i) => { c.text = v(`c${i}.text`, c.text); c.scope = v(`c${i}.scope`, c.scope); });
  d.gaps = (d.gaps || []).map((g, i) => v(`g${i}`, g));
  return d;
}
/** 把文字表切成若干块（每块约 maxChars 字），长全景图分几次翻译。 */
export function chunkTexts(texts, maxChars = 6000) {
  const out = []; let cur = {}; let n = 0;
  for (const [k, s] of Object.entries(texts)) { if (n + s.length > maxChars && n) { out.push(cur); cur = {}; n = 0; } cur[k] = s; n += s.length; }
  if (n) out.push(cur);
  return out;
}
/** agent-model 任务：input = { texts: {键: 文本}, lang: 目标语言, from?: 原语言 }，输出 { texts: {键: 译文} }。 */
export function panoramaTranslateTask() {
  return {
    system: '你是专业的行业翻译。把给出的 JSON 对象中每个值翻译成目标语言，保持键不变、不增删键，只输出 JSON：{"texts":{"键":"译文"}}。专有名词（公司、产品、系统、机场 / 航司名称、缩写）保留常用写法；不要添加原文没有的内容。',
    user: ({ texts, lang, from }) => `目标语言：${OUT_LANG[lang] || lang}${from ? `\n原文语言：${OUT_LANG[from] || from}` : ''}\n待翻译（JSON）：\n${JSON.stringify(texts)}`,
    mock: ({ texts, lang }) => ({ texts: Object.fromEntries(Object.entries(texts).map(([k, s]) => [k, `[${lang}] ${s}`])) }),
    parse: (t) => { const j = extractJson(t) || {}; const x = j.texts && typeof j.texts === 'object' ? j.texts : j; return { texts: Object.fromEntries(Object.entries(x).filter(([, s]) => typeof s === 'string')) }; },
  };
}

// ---------------------------------------------------------------- export (md / html / docx / pptx)
export const LABELS = {
  zh: { title: '业务与技术全景图', overview: '概述', business: '业务领域', ict: 'ICT 技术领域', comments: '分析评论', gaps: '待确认', sources: '数据源', status: { known: '已确认', partial: '部分确认', unknown: '待补充' }, vendors: '相关厂商', layer: '技术层', none: '（暂无确认信息）', level: ['', '整体', '领域', '模块'] },
  en: { title: 'Business & ICT Panorama', overview: 'Overview', business: 'Business domains', ict: 'ICT domains', comments: 'Comments', gaps: 'To be confirmed', sources: 'Sources', status: { known: 'Confirmed', partial: 'Partly confirmed', unknown: 'Unknown' }, vendors: 'Vendors', layer: 'Layer', none: '(no confirmed information yet)', level: ['', 'Overall', 'Domain', 'Module'] },
  tr: { title: 'İş ve BİT Panoraması', overview: 'Genel bakış', business: 'İş alanları', ict: 'BİT alanları', comments: 'Yorumlar', gaps: 'Doğrulanacaklar', sources: 'Kaynaklar', status: { known: 'Doğrulandı', partial: 'Kısmen doğrulandı', unknown: 'Bilinmiyor' }, vendors: 'Tedarikçiler', layer: 'Katman', none: '(henüz doğrulanmış bilgi yok)', level: ['', 'Genel', 'Alan', 'Modül'] },
  de: { title: 'Geschäfts- & IKT-Panorama', overview: 'Überblick', business: 'Geschäftsbereiche', ict: 'IKT-Bereiche', comments: 'Kommentare', gaps: 'Zu bestätigen', sources: 'Quellen', status: { known: 'Bestätigt', partial: 'Teilweise bestätigt', unknown: 'Unbekannt' }, vendors: 'Anbieter', layer: 'Ebene', none: '(noch keine bestätigten Informationen)', level: ['', 'Gesamt', 'Bereich', 'Modul'] },
  fr: { title: 'Panorama métier & TIC', overview: 'Aperçu', business: 'Domaines métier', ict: 'Domaines TIC', comments: 'Commentaires', gaps: 'À confirmer', sources: 'Sources', status: { known: 'Confirmé', partial: 'Partiellement confirmé', unknown: 'Inconnu' }, vendors: 'Fournisseurs', layer: 'Couche', none: '(pas encore d’information confirmée)', level: ['', 'Global', 'Domaine', 'Module'] },
  es: { title: 'Panorama de negocio y TIC', overview: 'Resumen', business: 'Áreas de negocio', ict: 'Áreas TIC', comments: 'Comentarios', gaps: 'Por confirmar', sources: 'Fuentes', status: { known: 'Confirmado', partial: 'Parcialmente confirmado', unknown: 'Desconocido' }, vendors: 'Proveedores', layer: 'Capa', none: '(aún sin información confirmada)', level: ['', 'General', 'Área', 'Módulo'] },
};
const lab = (view) => ({ ...(LABELS[view.lang] || (!view.lang ? LABELS.zh : LABELS.en)), ...(view.labels || {}) });
const groupBy = (arr, k) => arr.reduce((m, x) => { (m[x[k] || ''] ||= []).push(x); return m; }, {});
const stamp = (view) => `${String(view.updatedAt || '').slice(0, 16).replace('T', ' ')}${view.engine ? ` · ${view.engine}` : ''}`;

/** view = { title, data: PanoramaData, items: { [ref]: { title, url, source } }, lang, engine, updatedAt, labels?, author? } */
export function toMarkdown(view) {
  const d = view.data; if (!d) return '';
  const l = lab(view); const it = view.items || {};
  const src = (refs) => refs.filter((x) => it[x]).map((x) => `[${it[x].source || it[x].title}](${it[x].url || ''})`).join(' · ');
  const mod = (m) => [`### ${m.name}  （${l.status[m.status]}）`, '', m.desc || l.none, '', ...m.facts.map((f) => `- ${f.text}${src(f.refs) ? `　— ${l.sources}：${src(f.refs)}` : ''}`), m.vendors.length ? `\n${l.vendors}：${m.vendors.join('、')}` : '', ''];
  return [`# ${view.title} · ${l.title}`, '', stamp(view), '', `## ${l.overview}`, '', d.overview, '',
    `## ${l.business}`, '', ...d.business.flatMap(mod),
    `## ${l.ict}`, '', ...Object.entries(groupBy(d.ict, 'layer')).flatMap(([layer, ms]) => [`#### ${l.layer}：${layer}`, '', ...ms.flatMap(mod)]),
    `## ${l.comments}`, '', ...d.comments.map((c) => `${'  '.repeat(c.level - 1)}- **${l.level[c.level]} · ${c.scope}**：${c.text}`), '',
    d.gaps.length ? `## ${l.gaps}\n\n${d.gaps.map((g) => `- ${g}`).join('\n')}\n` : ''].join('\n');
}

/** format: 'md' | 'html' | 'docx' | 'pptx' → Buffer. html 需要 marked，docx 需要 docx，pptx 需要 pptxgenjs（项目依赖）。 */
export async function exportPanorama(view, format) {
  if (!view.data) throw Object.assign(new Error('还没有全景图'), { status: 400 });
  if (format === 'md') return Buffer.from('﻿' + toMarkdown(view), 'utf8');
  if (format === 'html') {
    const { marked } = await import('marked');
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(view.title)}</title><style>body{font:14px/1.7 -apple-system,"Microsoft YaHei",sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#1f2633}h1{border-bottom:3px solid #2f6bff}a{color:#2f6bff}</style></head><body>${marked.parse(toMarkdown(view))}</body></html>`, 'utf8');
  }
  if (format === 'docx') return toDocx(view);
  if (format === 'pptx') return toPptx(view);
  throw Object.assign(new Error('不支持的格式'), { status: 400 });
}

async function toDocx(view) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, ExternalHyperlink } = require('docx');
  const d = view.data; const l = lab(view); const it = view.items || {}; const kids = [];
  const P = (text, o = {}) => new Paragraph({ children: [new TextRun({ text, ...o })] });
  kids.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(`${view.title} · ${l.title}`)] }));
  kids.push(P(stamp(view), { color: '888888', size: 18 }));
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.overview)] }), P(d.overview));
  const mod = (m) => {
    kids.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(`${m.name}`), new TextRun({ text: `  ${l.status[m.status]}`, color: m.status === 'unknown' ? '999999' : '2F6BFF', size: 18 })] }));
    kids.push(P(m.desc || l.none, m.desc ? {} : { color: '999999', italics: true }));
    for (const f of m.facts) kids.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(f.text), ...f.refs.filter((x) => it[x]).flatMap((x) => [new TextRun('  '), new ExternalHyperlink({ link: it[x].url || 'about:blank', children: [new TextRun({ text: `[${it[x].source || it[x].title}]`, style: 'Hyperlink', size: 18 })] })])] }));
    if (m.vendors.length) kids.push(P(`${l.vendors}：${m.vendors.join('、')}`, { size: 18, color: '666666' }));
  };
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.business)] })); d.business.forEach(mod);
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.ict)] }));
  for (const [layer, ms] of Object.entries(groupBy(d.ict, 'layer'))) { kids.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${l.layer}：${layer}`)] })); ms.forEach(mod); }
  kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.comments)] }));
  for (const c of d.comments) kids.push(new Paragraph({ bullet: { level: Math.max(0, c.level - 1) }, children: [new TextRun({ text: `${l.level[c.level]} · ${c.scope}：`, bold: true }), new TextRun(c.text)] }));
  if (d.gaps.length) { kids.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(l.gaps)] })); for (const g of d.gaps) kids.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(g)] })); }
  return Packer.toBuffer(new Document({ creator: view.author || 'panorama', title: `${view.title} · ${l.title}`, styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 21 } } } }, sections: [{ children: kids }] }));
}

async function toPptx(view) {
  const PptxGenJS = require('pptxgenjs');
  const d = view.data; const l = lab(view); const it = view.items || {};
  const p = new PptxGenJS(); p.layout = 'LAYOUT_WIDE'; const font = 'Microsoft YaHei';
  const head = (s, text) => { s.addShape(p.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.75, fill: { color: '2F6BFF' } }); s.addText(text, { x: 0.4, y: 0.08, w: 12.5, h: 0.6, fontFace: font, fontSize: 20, bold: true, color: 'FFFFFF' }); };
  const COLOR = { known: { fill: 'E8F0FF', line: '2F6BFF' }, partial: { fill: 'FFF6E0', line: 'E0A800' }, unknown: { fill: 'FFFFFF', line: 'BBBBBB' } };
  // 1) title + overview
  let s = p.addSlide(); head(s, `${view.title} · ${l.title}`);
  s.addText(d.overview || '', { x: 0.6, y: 1.1, w: 12.1, h: 2.4, fontFace: font, fontSize: 16, color: '333333', valign: 'top' });
  s.addText(Object.entries(l.status).map(([k, v]) => ({ text: `■ ${v}   `, options: { color: COLOR[k].line } })), { x: 0.6, y: 6.6, w: 12, h: 0.4, fontFace: font, fontSize: 12 });
  // 2) architecture: business modules on top, ICT layers below
  s = p.addSlide(); head(s, `${l.business} / ${l.ict}`);
  const box = (m, x, y, w, h) => { const c = COLOR[m.status]; s.addText(m.name, { x, y, w, h, fontFace: font, fontSize: 11, align: 'center', valign: 'middle', color: m.status === 'unknown' ? '999999' : '1F2633', fill: { color: c.fill }, line: { color: c.line, width: 1, dashType: m.status === 'unknown' ? 'dash' : 'solid' } }); };
  s.addText(l.business, { x: 0.3, y: 0.95, w: 1.6, h: 1.6, fontFace: font, fontSize: 12, bold: true, color: 'FFFFFF', fill: { color: '5B8CFF' }, align: 'center', valign: 'middle' });
  const bw = 11.0 / Math.max(1, d.business.length);
  d.business.forEach((m, i) => box(m, 2.1 + i * bw, 1.0, bw - 0.12, 1.5));
  const layers = Object.entries(groupBy(d.ict, 'layer')); const lh = 4.2 / Math.max(1, layers.length);
  layers.forEach(([layer, ms], k) => {
    const y = 2.8 + k * lh;
    s.addText(layer, { x: 0.3, y, w: 1.6, h: lh - 0.1, fontFace: font, fontSize: 11, bold: true, color: 'FFFFFF', fill: { color: '2F6BFF' }, align: 'center', valign: 'middle' });
    const w = 11.0 / Math.max(1, ms.length); ms.forEach((m, i) => box(m, 2.1 + i * w, y, w - 0.12, lh - 0.1));
  });
  // 3) one slide per confirmed module (unknown ones are listed on the comments slide as gaps)
  for (const m of [...d.business, ...d.ict].filter((x) => x.status !== 'unknown')) {
    s = p.addSlide(); head(s, `${m.layer ? `${m.layer} · ` : ''}${m.name}  ·  ${l.status[m.status]}`);
    s.addText(m.desc || l.none, { x: 0.6, y: 1.0, w: 12.1, h: 1.3, fontFace: font, fontSize: 15, color: '333333', valign: 'top' });
    s.addText(m.facts.map((f) => ({ text: f.text + (f.refs.length ? `  [${f.refs.filter((x) => it[x]).map((x) => it[x].source || it[x].title).join(', ')}]` : ''), options: { bullet: true, breakLine: true } })), { x: 0.6, y: 2.4, w: 12.1, h: 3.8, fontFace: font, fontSize: 13, color: '333333', valign: 'top' });
    if (m.vendors.length) s.addText(`${l.vendors}：${m.vendors.join('、')}`, { x: 0.6, y: 6.4, w: 12.1, h: 0.5, fontFace: font, fontSize: 12, color: '666666' });
  }
  // 4) comments + gaps
  s = p.addSlide(); head(s, l.comments);
  s.addText(d.comments.map((c) => ({ text: `${l.level[c.level]} · ${c.scope}：${c.text}`, options: { bullet: { indent: 18 * c.level }, breakLine: true, fontSize: c.level === 1 ? 15 : 13, bold: c.level === 1 } })), { x: 0.6, y: 1.0, w: 12.1, h: 4.6, fontFace: font, color: '333333', valign: 'top' });
  if (d.gaps.length) s.addText(`${l.gaps}：${d.gaps.join('、')}`, { x: 0.6, y: 5.8, w: 12.1, h: 1.2, fontFace: font, fontSize: 12, color: '999999', valign: 'top' });
  return p.write({ outputType: 'nodebuffer' });
}
