// The app's AI features, all routed through the shared agent-model-connection module.
import { createModelConnection, extractJson } from './model-connection/index.js';
import { getSettings, getSecret } from './settings.js';
import { DATA_DIR } from './paths.js';
import { log } from './log.js';
import { emit } from './events.js';

export { extractJson };

// ---------------- tasks ----------------
const TASKS = {
  expandTerms: {
    system: '你是业界情报分析助手。用户给出一个监测对象的简称或关键词（可能是公司、品牌、产品、技术或事件），你需要识别它指代的实体，并给出用于新闻与网站监测的完整跟踪词清单。只输出 JSON。',
    user: ({ input, hint }) => `关键词：${input}${hint ? `\n补充说明：${hint}` : ''}
请输出 JSON：{"canonical":"标准中文全称","description":"一句话说明这是什么","terms":[{"term":"跟踪词","lang":"zh|en|tr|...","kind":"全称|简称|代码|别名|产品|子品牌|人物|相关","note":"简短说明"}]}
要求：覆盖中英文及本地语言全称、常用简称/缩写、行业代码（如航司 IATA/ICAO 代码、股票代码）、主要子品牌；剔除过于通用、易误报的词；10~25 个。`,
    mock: ({ input }) => input.includes('土航') || /turkish/i.test(input)
      ? { canonical: '土耳其航空', description: '土耳其国家航空公司（Türk Hava Yolları），星空联盟成员', terms: [
          { term: '土耳其航空', lang: 'zh', kind: '全称' }, { term: 'Turkish Airlines', lang: 'en', kind: '全称' },
          { term: 'Türk Hava Yolları', lang: 'tr', kind: '全称' }, { term: 'THY', lang: 'en', kind: '简称' },
          { term: 'TK', lang: 'en', kind: '代码', note: 'IATA 代码' }, { term: 'Turkish Technic', lang: 'en', kind: '子品牌' }] }
      : { canonical: input, description: `${input}（模拟引擎）`, terms: [{ term: input, lang: 'zh', kind: '全称' }, { term: input.toUpperCase(), lang: 'en', kind: '别名' }] },
    parse: (t) => extractJson(t),
  },
  proposeSources: {
    system: '你是业界情报分析助手，帮助用户为一个监测对象确定需要持续跟踪的公开信息来源。只输出 JSON，URL 必须真实存在且可公开访问，不确定的不要编造。',
    user: ({ canonical, description, terms }) => `监测对象：${canonical}（${description || ''}）
跟踪词：${terms.join('、')}
请列出监测范围（12~25 个来源），输出 JSON 数组：[{"name":"来源名称","url":"https://...","type":"official|newsroom|linkedin|facebook|x|youtube|news|vendor|regulator|rss|other","category":"官方|官方社媒|行业媒体|ICT 供应商|合作伙伴|监管机构|其他","reason":"为什么要跟踪","keyword_filter":true|false}]
要求：包含官网与官网新闻/投资者关系页、官方 LinkedIn/Facebook/X 账号、主要行业媒体，以及与其有合作的 ICT/技术供应商官网新闻页（如 Red Hat、IBM、Microsoft、Amadeus、SITA 等，按实际合作选择）。官方来源 keyword_filter=false；供应商、媒体等非官方来源 keyword_filter=true（只在内容提到跟踪词时才通知）。`,
    mock: () => [
      { name: '土耳其航空官网', url: 'https://www.turkishairlines.com/', type: 'official', category: '官方', reason: '官方公告', keyword_filter: false },
      { name: 'Turkish Airlines 投资者关系', url: 'https://investor.turkishairlines.com/', type: 'newsroom', category: '官方', reason: '财报与公告', keyword_filter: false },
      { name: 'Turkish Airlines LinkedIn', url: 'https://www.linkedin.com/company/turkish-airlines/', type: 'linkedin', category: '官方社媒', reason: '官方动态', keyword_filter: false },
      { name: 'Turkish Airlines Facebook', url: 'https://www.facebook.com/turkishairlines', type: 'facebook', category: '官方社媒', reason: '官方动态', keyword_filter: false },
      { name: 'Red Hat 新闻室', url: 'https://www.redhat.com/en/about/newsroom', type: 'vendor', category: 'ICT 供应商', reason: '客户案例与合作', keyword_filter: true },
    ],
    parse: (t) => { const j = extractJson(t); return Array.isArray(j) ? j : j.sources || []; },
  },
  summarize: {
    system: '你是业界情报分析助手。请用简体中文为给定的网页或文档写摘要：先一句话概括，再列出 2~4 个要点（事实、数字、日期、涉及方）。不要编造原文没有的信息。',
    user: ({ title, text, terms }) => `标题：${title}\n${terms?.length ? `关注的跟踪词：${terms.join('、')}\n` : ''}正文：\n${text.slice(0, 12000)}`,
    mock: ({ title }) => `【模拟摘要】${title}`,
    parse: (t) => t.trim(),
  },
  summarizeSource: {
    system: '你是业界情报分析助手。请根据一个网站上抓取到的页面和文档清单，用简体中文写出该来源的基线小结：它发布什么类型的信息、近期重点、与监测对象的关系、值得关注的文档。300 字以内。',
    user: ({ name, url, items }) => `来源：${name}（${url}）\n已采集内容：\n${items.map((i, n) => `${n + 1}. [${i.kind}] ${i.title}${i.published_at ? ` (${i.published_at.slice(0, 10)})` : ''}${i.summary ? ` —— ${i.summary.slice(0, 120)}` : ''}`).join('\n').slice(0, 14000)}`,
    mock: ({ name, items }) => `【模拟小结】${name} 共采集 ${items.length} 项内容。`,
    parse: (t) => t.trim(),
  },
};


const LABELS = { expandTerms: '跟踪词解析', proposeSources: '监测范围生成', summarize: '新内容摘要', summarizeSource: '来源基线小结' };
const DESCS = { expandTerms: '新建主题 / 跟踪词页的“AI 解析补全”', proposeSources: '监测范围页的“AI 生成/补充”', summarize: '每日检查发现的新内容', summarizeSource: '建立基线后为每个来源生成小结' };

export const mc = createModelConnection({ dataDir: DATA_DIR, log, mock: () => process.env.NM_AI_MOCK === '1' });
for (const [name, def] of Object.entries(TASKS)) mc.defineTask(name, { ...def, label: LABELS[name], description: DESCS[name] });
mc.onCall((entry) => emit('model.call', entry));

// v0.1 kept one model in settings.ai + .secrets.json → import it once as the first connection profile
{
  const legacy = getSettings().ai; const key = getSecret('aiKey');
  if (legacy && (key || legacy.enabled) && mc.importLegacy({ ...legacy, name: legacy.provider }, key)) log('info', 'model', '已将旧版 AI 设置导入为模型连接');
}

export const aiStatus = (task) => mc.status(task);
export const runTask = (task, input, opts) => mc.run(task, input, opts);
export const tryTask = (task, input, opts) => mc.tryRun(task, input, opts);
