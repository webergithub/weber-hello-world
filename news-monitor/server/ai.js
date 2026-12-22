// The app's AI features. All model calls go through the agent-model module (skill agent-model-connection):
// DeepSeek Harness transport (provider-neutral: OpenAI-compatible or Anthropic-Messages-compatible endpoints,
// no default vendor) + ModelConnection + TaskGateway, plus host extras (per-feature switches, call log).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { getSettings, setSection, getSecret, setSecret } from './settings.js';
import { DATA_DIR, APP_ROOT } from './paths.js';
import { log } from './log.js';
import { emit } from './events.js';
import { defineDomain, panoramaTask, panoramaTranslateTask, mockPanorama as mockPanoramaKit } from './panorama-kit/panorama-core.js';

const require = createRequire(import.meta.url);
const am = require('./agent-model');
const { createAesBox } = require('./agent-model-host/aes-box.cjs');
const { createModelService } = require('./agent-model-host/service.cjs');
const VERSION = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version;

export const LANGS = [['zh', '中文'], ['en', '英语'], ['tr', '土耳其语'], ['fr', '法语'], ['es', '西班牙语'], ['de', '德语'], ['ar', '阿拉伯语'], ['ru', '俄语'], ['pt', '葡萄牙语'], ['it', '意大利语'], ['ja', '日语'], ['ko', '韩语'], ['nl', '荷兰语'], ['pl', '波兰语'], ['id', '印尼语'], ['ms', '马来语'], ['th', '泰语'], ['vi', '越南语'], ['hi', '印地语'], ['fa', '波斯语'], ['he', '希伯来语'], ['el', '希腊语'], ['sv', '瑞典语'], ['uk', '乌克兰语']];
export const LANG_NAMES = Object.fromEntries(LANGS);

/** First JSON object or array in a model reply (tolerates ```json fences and prose). */
export function extractJson(text) {
  const j = am.parseJson(text);
  if (j === null || j === undefined) throw new Error('模型未返回 JSON');
  return j;
}

/** output languages of AI-written text (follows the app's language setting) */
export const OUT_LANG = { zh: '简体中文', en: 'English', tr: 'Türkçe (Turkish)', de: 'Deutsch (German)', fr: 'Français (French)', es: 'Español (Spanish)' };
const langLine = (lang) => (lang && lang !== 'zh' ? `\n输出语言：所有文字（标题、总结、要点、描述、评论）都用 ${OUT_LANG[lang] || lang} 书写，专有名词保留原文。` : '');

// 业务与技术全景图：共用 panorama-kit（UI 规范技能 reference/panorama），这里只给出航空领域的配置
const PANO_DOMAIN = defineDomain({
  role: '航空业 ICT 咨询分析师', subject: '航空公司、机场或相关企业',
  skeleton: {
    business: [['b1', '航空运营', 'Flight operations', /flight|operat|航班|运营|lounge|贵宾/i], ['b2', '机队与维修', 'Fleet & MRO', /aircraft|fleet|wide-body|机队|飞机|technic|维修/i], ['b3', '旅客服务与销售', 'Passenger service & sales', /passenger|booking|reservation|订座|旅客|sales|销售/i], ['b4', '货运物流', 'Cargo & logistics', /cargo|货运|logistic/i], ['b5', '常旅客与忠诚度', 'Loyalty', /miles|loyalty|常旅客|会员/i]],
    ict: [['t1', '基础设施', 'Infrastructure', '云与数据中心', 'Cloud & data centre', /cloud|data cent|云|数据中心|hybrid/i], ['t2', '平台与数据', 'Platform & data', '数据与集成平台', 'Data & integration platform', /platform|data|平台|数据/i], ['t3', '业务应用', 'Applications', '订座与离港系统', 'Reservation & departure control', /reservation|booking|订座|离港|departure/i], ['t4', '网络安全', 'Security', '网络安全', 'Cyber security', /security|cyber|安全/i], ['t5', '智能化', 'AI & automation', 'AI 应用', 'AI applications', /\bai\b|artificial intelligence|machine learning|人工智能|智能/i]],
  },
});
export const mockPanorama = (input) => mockPanoramaKit(input, PANO_DOMAIN);

// AI 识别新动态: offline judgement for the test engine, and normalising one model result
function mockClassify({ title, summary, text }) {
  const all = `${title} ${summary} ${text}`.toLowerCase();
  const has = (re) => re.test(all);
  const aviation = has(/airline|airport|airways|航空|机场|航司|\bthy\b|fleet|aircraft|flight|lounge|航线/) ? (has(/airline|airport|航空公司|机场|航司|\bthy\b/) ? 'strong' : 'weak') : 'none';
  const ict = has(/cloud|platform|system|software|network|digital|cyber|data|it\b|云|系统|平台|网络|数字化|数据/) ? 'strong' : 'none';
  const ai = has(/\bai\b|artificial intelligence|machine learning|generative|人工智能|大模型|智能/) ? 'strong' : 'none';
  const score = (aviation === 'strong' ? 50 : aviation === 'weak' ? 20 : 0) + (ict === 'strong' ? 30 : 0) + (ai === 'strong' ? 20 : 0);
  return { aviation, ict, ai, score, category: ict === 'strong' ? '数字化转型' : aviation !== 'none' ? '机队与航线' : '其他', reason: `【模拟】航空${aviation}/ICT ${ict}/AI ${ai}` };
}
function normClassify(j) {
  const lv = (v) => (['strong', 'weak', 'none'].includes(String(v).toLowerCase()) ? String(v).toLowerCase() : /强|high|yes|true/i.test(String(v)) ? 'strong' : /弱|low|partial/i.test(String(v)) ? 'weak' : 'none');
  return { aviation: lv(j.aviation), ict: lv(j.ict), ai: lv(j.ai), score: Math.max(0, Math.min(100, Math.round(Number(j.score) || 0))), category: String(j.category || '').slice(0, 20), reason: String(j.reason || '').slice(0, 200) };
}

// ---------------- tasks ----------------
export const TASKS = {
  expandTerms: {
    system: '你是业界情报分析助手。用户给出一个监测对象的简称或关键词（可能是公司、品牌、产品、技术或事件），你需要识别它指代的实体、它所属的国家 / 地区，并给出用于新闻与网站监测的多语言跟踪词清单，以及与它有业务往来、值得一并监测的相关厂商。只输出 JSON。',
    user: ({ input, hint, languages = [], only = false, existing = [], manual = [] }) => `关键词：${input}${hint ? `\n补充说明：${hint}` : ''}
${languages.length ? `需要的语言：${languages.map((c) => `${LANG_NAMES[c] || c}（${c}）`).join('、')}${only ? '（本次只补充这些语言的跟踪词）' : ''}` : '需要的语言：中文、英文，以及该对象所属国家的本地语言'}
${existing.length ? `已有跟踪词（不要重复）：${existing.slice(0, 80).join('、')}` : ''}
${manual.length ? `用户手工补充的词（请理解其含义，并给出这些词在所需语言中的对应写法）：${manual.join('、')}` : ''}
请输出 JSON：{"canonical":"标准中文全称","description":"一句话说明这是什么","country":"所属国家或地区（中文）","countryCode":"ISO 3166-1 两位代码","suggestedLanguages":["建议监测的语言代码（ISO 639-1，含本地官方语言及主要业务语言）"],"terms":[{"term":"跟踪词","lang":"语言代码","kind":"全称|简称|代码|别名|产品|子品牌|人物|相关","note":"简短说明"}],"vendors":[{"name":"厂商名称","category":"ICT|航空技术|咨询|金融|其他","relation":"与监测对象的关系（如：网络设备供应商、客户案例）","website":"https://厂商官网或新闻页"}]}
要求：
- terms 覆盖所需语言的全称、常用简称 / 缩写、行业代码（如航司 IATA/ICAO、股票代码）、主要子品牌；每个词的 lang 填对应语言代码；剔除过于通用、易误报的词；每种语言 2~8 个。
- vendors 列出与其有合作或采购关系、值得监测的厂商（如 ICT 厂商 Cisco、Huawei、IBM、Microsoft、Red Hat、SAP、Amadeus、SITA 等，按实际关系选择，不确定的不要编造），5~15 个。${only ? '本次可以不返回 vendors。' : ''}`,
    mock: ({ input, languages = [], only = false }) => {
      const thy = input.includes('土航') || /turkish/i.test(input);
      const all = thy ? [
        { term: '土耳其航空', lang: 'zh', kind: '全称' }, { term: 'Turkish Airlines', lang: 'en', kind: '全称' },
        { term: 'Türk Hava Yolları', lang: 'tr', kind: '全称' }, { term: 'THY', lang: 'en', kind: '简称' },
        { term: 'TK', lang: 'en', kind: '代码', note: 'IATA 代码' }, { term: 'Turkish Technic', lang: 'en', kind: '子品牌' },
        { term: 'Turkish Airlines (compagnie)', lang: 'fr', kind: '全称' }, { term: 'Aerolíneas Turcas', lang: 'es', kind: '全称' }, { term: 'Türkische Fluggesellschaft', lang: 'de', kind: '全称' },
      ] : [{ term: input, lang: 'zh', kind: '全称' }, { term: input.toUpperCase(), lang: 'en', kind: '别名' }];
      return {
        canonical: thy ? '土耳其航空' : input, description: thy ? '土耳其国家航空公司（Türk Hava Yolları），星空联盟成员' : `${input}（模拟引擎）`,
        country: thy ? '土耳其' : '中国', countryCode: thy ? 'TR' : 'CN', suggestedLanguages: thy ? ['zh', 'en', 'tr'] : ['zh', 'en'],
        terms: only ? all.filter((x) => languages.includes(x.lang)) : all.filter((x) => ['zh', 'en', 'tr'].includes(x.lang)),
        vendors: only ? [] : thy ? [
          { name: 'Cisco', category: 'ICT', relation: '网络设备供应商', website: 'https://newsroom.cisco.com/' },
          { name: 'Red Hat', category: 'ICT', relation: '混合云平台', website: 'https://www.redhat.com/en/about/newsroom' },
          { name: 'SITA', category: '航空技术', relation: '机场与航司 IT 服务', website: 'https://www.sita.aero/pressroom/' },
        ] : [],
      };
    },
    parse: (t) => extractJson(t),
  },
  proposeSources: {
    system: '你是业界情报分析助手，帮助用户为一个监测对象确定需要持续跟踪的公开信息来源。只输出 JSON，URL 必须真实存在且可公开访问，不确定的不要编造。',
    user: ({ canonical, description, country, languages = [], terms = [], manual = [], vendors = [] }) => `监测对象：${canonical}（${description || ''}）${country ? `\n所属国家 / 地区：${country}` : ''}
监测语言：${(languages.length ? languages : ['zh', 'en']).map((c) => `${LANG_NAMES[c] || c}（${c}）`).join('、')}
跟踪词：${terms.join('、')}
${manual.length ? `其中用户手工补充的跟踪词（务必覆盖，为它们找到对应的官方或权威来源）：${manual.join('、')}` : ''}
${vendors.length ? `相关厂商（为每个厂商给出其新闻室 / 新闻稿页面）：${vendors.map((v) => `${v.term}${v.note ? `（${v.note}）` : ''}${v.website ? ` ${v.website}` : ''}`).join('；')}` : ''}
请列出监测范围（20~40 个来源），输出 JSON：{"sources":[{"name":"来源名称","url":"https://...","type":"official|newsroom|linkedin|facebook|x|youtube|news|vendor|regulator|rss|other","category":"官方|官方社媒|国家主流媒体|行业媒体|ICT 供应商|合作伙伴|监管机构|其他","lang":"该来源的主要语言代码","reason":"为什么要跟踪","keyword_filter":true|false}]}
要求：包含官网与官网新闻 / 投资者关系页、官方 LinkedIn/Facebook/X 账号、上面每个相关厂商的新闻页；并且必须包含：①所属国家的全国性主流新闻媒体与通讯社（至少 5 个，以本地语言为主，给出其新闻 / 经济 / 交通栏目页）；②该行业的国际与本地专业媒体（航空公司 / 机场、旅游、ICT，至少 5 个）；③主管部门 / 监管机构的新闻页。type 用 news，category 分别写“国家主流媒体”“行业媒体”“监管机构”。官方来源 keyword_filter=false；厂商、媒体等非官方来源 keyword_filter=true（只在内容提到跟踪词时才通知）。`,
    mock: ({ vendors = [] }) => ({ sources: [
      { name: '土耳其航空官网', url: 'https://www.turkishairlines.com/', type: 'official', category: '官方', lang: 'en', reason: '官方公告', keyword_filter: false },
      { name: 'Turkish Airlines 投资者关系', url: 'https://investor.turkishairlines.com/', type: 'newsroom', category: '官方', lang: 'en', reason: '财报与公告', keyword_filter: false },
      { name: 'Turkish Airlines LinkedIn', url: 'https://www.linkedin.com/company/turkish-airlines/', type: 'linkedin', category: '官方社媒', lang: 'en', reason: '官方动态', keyword_filter: false },
      { name: 'Turkish Airlines Facebook', url: 'https://www.facebook.com/turkishairlines', type: 'facebook', category: '官方社媒', lang: 'en', reason: '官方动态', keyword_filter: false },
      ...vendors.filter((v) => v.website).map((v) => ({ name: `${v.term} 新闻室`, url: v.website, type: 'vendor', category: 'ICT 供应商', lang: 'en', reason: v.note || '相关厂商', keyword_filter: true })),
    ] }),
    parse: (t) => { const j = extractJson(t); return Array.isArray(j) ? j : j.sources || []; },
  },
  summarize: {
    system: '你是业界情报分析助手。请用简体中文为给定的网页或文档写摘要：先一句话概括，再列出 2~4 个要点（事实、数字、日期、涉及方）。不要编造原文没有的信息。',
    user: ({ title, text, terms }) => `标题：${title}\n${terms?.length ? `关注的跟踪词：${terms.join('、')}\n` : ''}正文：\n${text.slice(0, 12000)}`,
    mock: ({ title }) => `【模拟摘要】${title}`,
    parse: (t) => t.trim(),
  },
  // one request judges up to 8 items (results keyed by id); a single item is a batch of one
  classifyUpdate: {
    system: `你是航空业 ICT 情报分析员。逐条判断给出的每条“新动态”与以下三个方面的相关程度，只输出 JSON：
{"results":[{"id":数字,"aviation":"strong|weak|none","ict":"strong|weak|none","ai":"strong|weak|none","score":0-100,"category":"…","reason":"…"}]}
- 每条动态输出一个结果，id 必须与输入的 id 一致，不要遗漏。
- aviation：与机场或航空公司（含其集团、子公司、联盟、地服、空管、机场运营方）本身的业务、运营、技术、投资、合作是否强相关。strong＝内容主体就是机场或航司；weak＝只是顺带提及；none＝无关。
- ict：是否与机场 / 航司的 ICT 强相关：IT 系统、网络与通信、云与数据中心、旅客处理（值机、离港、行李、安检、自助设备）、运营与收益系统、数据平台、网络安全、数字化转型、ICT 供应商合同与合作等。
- ai：是否涉及人工智能（机器学习、大模型、生成式 AI、计算机视觉、智能客服、预测与优化算法等）。
- score：这条动态对“机场 / 航司 ICT 与 AI 情报”的价值，0~100。
- category：一个简短的中文类别，如“数字化转型”“旅客处理系统”“网络安全”“云与数据中心”“机队与航线”“财务与运营”“合作与采购”“其他”。
- reason：一句中文理由（40 字以内），说明判断依据。
只依据给出的内容，不要编造。`,
    user: ({ topic, terms, items }) => `监测主题：${topic}${terms?.length ? `（跟踪词：${terms.slice(0, 12).join('、')}）` : ''}\n共 ${items.length} 条动态：\n\n${items.map((i) => `### id=${i.id}\n来源：${i.source}　类型：${i.kind}\n标题：${i.title}\n摘要：${(i.summary || '').slice(0, 400)}\n正文：${(i.text || '').slice(0, items.length > 1 ? 1200 : 4000)}`).join('\n\n')}`,
    mock: ({ items }) => ({ results: items.map((i) => ({ id: i.id, ...mockClassify(i) })) }),
    parse: (t) => {
      const j = extractJson(t) || {};
      const list = Array.isArray(j.results) ? j.results : Array.isArray(j) ? j : j.id != null ? [j] : [];
      return list.map((x) => ({ id: Number(x.id), ...normClassify(x) })).filter((x) => x.id);
    },
  },

  panorama: panoramaTask(PANO_DOMAIN),
  panoramaTranslate: panoramaTranslateTask(),
  weeklyDigest: {
    system: `你是航空业 ICT 情报编辑。根据一段时间内多个监测主题的“每日要闻”，编写要闻汇编（如每周要闻），只输出 JSON：
{"headline":"标题（25 字以内）","summary":"这段时间的要闻精髓与趋势","items":[{"ref":"日期#序号","brief":"一句话要点（60 字以内）"}]}
- summary 不超过规定字数，提炼最重要的事实、趋势与跨主题关联，机场 / 航司 ICT 与 AI 优先。
- items 从各日要闻中选出最重要的不超过规定条数，按重要性排序；ref 只能使用清单中方括号里给出的编号（如 2026-12-08~1#3）。只依据给出的内容。`,
    user: ({ range, topics, maxItems, maxChars, digests, lang }) => `时间范围：${range}\n主题：${topics.join('、')}\n要闻条数上限：${maxItems}\n总结字数上限：${maxChars}\n各日要闻：\n${digests.map((d) => `## ${d.day}（${d.scope}）${d.headline}\n${d.summary}\n${d.items.map((x, n) => `- [${d.key}#${n + 1}] ${x.title}｜${x.source}${x.brief ? `｜${x.brief}` : ''}`).join('\n')}`).join('\n\n').slice(0, 24000)}${langLine(lang)}`,
    mock: ({ range, digests, maxItems }) => ({ headline: `【模拟】${range} 要闻汇编`, summary: `【模拟汇编】${digests.map((d) => d.headline || d.day).join('；')}`, items: digests.flatMap((d) => d.items.map((x, n) => ({ ref: `${d.key}#${n + 1}`, brief: `【模拟要点】${x.title}` }))).slice(0, maxItems) }),
    parse: (t) => { const j = extractJson(t) || {}; return { headline: String(j.headline || '').slice(0, 60), summary: String(j.summary || ''), items: (j.items || []).map((x) => ({ ref: String(x.ref || ''), brief: String(x.brief || '').slice(0, 200) })).filter((x) => x.ref) }; },
  },
  dailyDigest: {
    system: `你是航空业 ICT 情报编辑。根据某一天发现的新动态清单，编写“每日要闻”，只输出 JSON：
{"headline":"一句话标题（20 字以内）","summary":"当日要闻精髓","items":[{"id":数字,"brief":"一句话要点（60 字以内）"}]}
- summary：提炼当天最重要的事实与趋势，机场 / 航司的 ICT、数字化与 AI 相关内容优先；不超过规定字数；不要逐条罗列。
- items：从清单中选出最重要的不超过规定条数的动态，按重要性排序；id 只能使用清单中给出的 id；brief 说明“发生了什么、为什么值得关注”。
只依据给出的内容，不要编造。`,
    user: ({ day, topic, maxItems, maxChars, items, lang }) => `日期：${day}\n范围：${topic}\n要闻条数上限：${maxItems}\n总结字数上限：${maxChars}\n新动态清单（${items.length} 条）：\n${items.map((i) => `[${i.id}] ${i.title}｜${i.source}${i.category ? `｜${i.category}` : ''}${i.score != null ? `｜评分 ${i.score}` : ''}${i.summary ? `｜${i.summary.slice(0, 150)}` : ''}`).join('\n').slice(0, 16000)}${langLine(lang)}`,
    mock: ({ day, items, maxItems }) => ({ headline: `【模拟】${day} 要闻`, summary: `【模拟总结】${items.slice(0, 3).map((i) => i.title).join('；')}。`, items: items.slice(0, maxItems).map((i) => ({ id: i.id, brief: `【模拟要点】${i.title}` })) }),
    parse: (t) => { const j = extractJson(t) || {}; return { headline: String(j.headline || '').slice(0, 40), summary: String(j.summary || ''), items: (Array.isArray(j.items) ? j.items : []).map((x) => ({ id: Number(x.id), brief: String(x.brief || '').slice(0, 200) })).filter((x) => x.id) }; },
  },
  summarizeSource: {
    system: '你是业界情报分析助手。请根据一个网站上抓取到的页面和文档清单，用简体中文写出该来源的基线小结：它发布什么类型的信息、近期重点、与监测对象的关系、值得关注的文档。300 字以内。',
    user: ({ name, url, items }) => `来源：${name}（${url}）\n已采集内容：\n${items.map((i, n) => `${n + 1}. [${i.kind}] ${i.title}${i.published_at ? ` (${i.published_at.slice(0, 10)})` : ''}${i.summary ? ` —— ${i.summary.slice(0, 120)}` : ''}`).join('\n').slice(0, 14000)}`,
    mock: ({ name, items }) => `【模拟小结】${name} 共采集 ${items.length} 项内容。`,
    parse: (t) => t.trim(),
  },
};


const LABELS = { expandTerms: '跟踪词解析', proposeSources: '监测范围生成', summarize: '新内容摘要', classifyUpdate: 'AI 识别新动态', dailyDigest: '每日要闻', weeklyDigest: '要闻汇编', panorama: '业务与技术全景图', panoramaTranslate: '全景图翻译', summarizeSource: '来源基线小结' };
const DESCS = { expandTerms: '新建主题 / 跟踪词页的“AI 解析补全”', proposeSources: '监测范围页的“AI 生成/补充”', summarize: '每日检查发现的新内容', classifyUpdate: '逐条判断新动态是否与机场 / 航司、其 ICT、AI 强相关（检查后自动进行）', dailyDigest: '按天总结当天的新动态，生成每日要闻卡片（检查后自动更新当天）', weeklyDigest: '把所选主题、所选日期的每日要闻汇编成周要闻等', panorama: '根据基线资料与历次动态，为主题建档并勾勒业务领域与 ICT 技术领域全景图', panoramaTranslate: '全景图切换内容语言时，把全景图翻译成所选语言（只译文字，结构与来源不变）', summarizeSource: '建立基线后为每个来源生成小结' };

// model failures are errors in the single log (with the provider's reason), other notices warnings
// routine per-request lines (“请求 …”, “…：完成”) go to the detail level: batch jobs make hundreds of them; failures stay visible
const ROUTINE = /^\[模型连接\] 请求 |^\[AI\] [^：]*：完成（/;
const amLog = { info: (m) => log(ROUTINE.test(m) ? 'debug' : 'info', 'model', m), warn: (m) => log(/失败/.test(m) ? 'error' : 'warn', 'model', m) };
const getConfig = () => getSettings().ai || {};
const saveConfig = (next) => setSection('ai', next);

export const connection = new am.ModelConnection({ getConfig, log: amLog, userAgent: `NewsMonitor/${VERSION}`, text: { name: '大模型', where: '工具 → 模型连接', network: '允许连接大模型' } });
// Desktop (service runs inside Electron's main process): exactly as in the PPT agent — keys sealed with safeStorage
// (Windows DPAPI) and requests through net.fetch (system proxy + Windows certificate store).
// Browser / portable mode: AES-256-GCM box with an owner-only key file.
const desktop = globalThis.__nmDesktop || null;
const aesBox = createAesBox({ masterKey: (desktop && desktop.masterKey) || process.env.MC_MASTER_KEY, keyFile: path.join(DATA_DIR, '.mc-master.key') });
const osBox = desktop && desktop.box && desktop.box.isEncryptionAvailable() ? desktop.box : null;
connection.box = osBox || aesBox;
if (desktop && desktop.fetch) connection.fetchImpl = desktop.fetch;

export const gateway = new am.TaskGateway({
  connection, log: amLog, fake: () => process.env.NM_AI_MOCK === '1',
  fakeRun: (task, input) => { const r = TASKS[task].mock(input); return typeof r === 'string' ? r : JSON.stringify(r); },
}).register(Object.fromEntries(Object.entries(TASKS).map(([k, t]) => [k, { label: LABELS[k], system: t.system, user: t.user }])));

export const models = createModelService({ connection, gateway, getConfig, saveConfig, log: amLog, tasks: Object.fromEntries(Object.keys(TASKS).map((k) => [k, { label: LABELS[k], description: DESCS[k] }])) });
models.onCall((entry) => emit('model.call', entry));
models.onTrace((e) => emit('ai.trace', e));

// ---------------- one-time migration of v0.1 / v0.2 settings into ai = { allowNetwork, llm, features } ----------------
function migrate() {
  const cur = getConfig();
  if (cur.llm) {
    // v0.3.0 desktop sealed keys with the AES box; now the OS keychain is used → re-seal once
    const enc = cur.llm.apiKeyEnc || '';
    if (osBox && enc && !am.unseal(osBox, enc)) {
      const plain = am.unseal(aesBox, enc);
      if (plain) { setSection('ai', { ...cur, llm: { ...cur.llm, apiKeyEnc: am.seal(osBox, plain) } }); log('info', 'model', 'API Key 已改为由系统钥匙串加密保存'); }
    }
    // limits written by v0.3.0 (timeout / max tokens) are no longer applied
    if (cur.llm.timeoutSec || cur.llm.maxTokens) { const { timeoutSec, maxTokens, ...llm } = getConfig().llm; setSection('ai', { ...getConfig(), llm }); }
    return;
  }
  const isLocal = (u) => am.isLocal(u || '');
  const mapProvider = (id) => (['anthropic', 'deepseek', 'qwen', 'zhipu', 'kimi', 'doubao', 'openai', 'ollama'].includes(id) ? id : 'custom');
  let llm = {}; let allowNetwork = false; let features = {}; let from = '';
  const mcFile = path.join(DATA_DIR, 'model-connection.json'); const mcSecrets = path.join(DATA_DIR, 'model-connection.secrets.json');
  if (fs.existsSync(mcFile)) {
    try {
      const c = JSON.parse(fs.readFileSync(mcFile, 'utf8'));
      for (const [k, v] of Object.entries(c.features || {})) if (v && v.enabled === false) features[k] = false;
      const p = (c.profiles || []).find((x) => x.id === c.defaultProfile) || (c.profiles || [])[0];
      const key = p ? v02Secret(mcSecrets, p.id) : '';
      if (p && p.protocol !== 'command' && (key || isLocal(p.baseUrl))) {
        llm = { provider: mapProvider(p.provider), protocol: p.protocol === 'anthropic' ? 'messages' : 'openai', baseURL: p.baseUrl, model: p.model, apiKeyEnc: key ? connection.seal(key) : '' };
        allowNetwork = !!c.networkAllowed; from = 'v0.2 模型连接';
      }
    } catch (e) { log('warn', 'model', `读取旧版模型连接失败：${e.message}`); }
  } else if (getSecret('aiKey') && cur.baseUrl) {
    llm = { provider: mapProvider(cur.provider), protocol: cur.protocol === 'anthropic' ? 'messages' : 'openai', baseURL: cur.baseUrl, model: cur.model, apiKeyEnc: connection.seal(getSecret('aiKey')) };
    allowNetwork = !!cur.enabled; from = 'v0.1 AI 设置';
  }
  // old defaults (a DeepSeek address without any saved key) are dropped: no vendor is preselected
  setSection('ai', { allowNetwork, llm, features });
  setSecret('aiKey', '');
  for (const f of [mcSecrets, mcFile]) if (fs.existsSync(f)) fs.renameSync(f, `${f}.migrated`);
  if (from) log('info', 'model', `已从${from}导入大模型连接（${llm.baseURL}，${llm.model}）`);
}
function v02Secret(file, id) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))[id]; if (!raw) return '';
    const mk = process.env.MC_MASTER_KEY && /^[0-9a-f]{64}$/i.test(process.env.MC_MASTER_KEY) ? process.env.MC_MASTER_KEY : fs.readFileSync(path.join(DATA_DIR, '.mc-master.key'), 'utf8').trim();
    const [, iv, tag, data] = String(raw).split(':');
    const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(mk, 'hex'), Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch { return ''; }
}
migrate();

// ---------------- what the rest of the app calls ----------------
export class ModelNotReady extends Error { constructor(reason) { super(reason); this.code = 'MODEL_NOT_READY'; } }
export const aiStatus = (task) => models.status(task);

/** Features that need the model (AI buttons): throws ModelNotReady (UI shows “去设置”) or a described failure. */
export async function runTask(task, input, { signal, traceId } = {}) {
  try {
    const r = await models.require(task, input, { signal, traceId });
    models.trace(traceId, { phase: 'parse' });
    const result = TASKS[task].parse(r.text);
    models.trace(traceId, { phase: 'done', ok: true, ms: r.ms, summary: describeResult(result) });
    return { result, engine: r.engine, ms: r.ms, tokens: r.tokens };
  } catch (e) {
    models.trace(traceId, { phase: 'done', ok: false, error: e.message });
    throw e;
  }
}
const describeResult = (r) => (Array.isArray(r) ? `${r.length} 条` : r && typeof r === 'object' ? Object.entries(r).map(([k, v]) => (Array.isArray(v) ? `${k} ${v.length} 条` : null)).filter(Boolean).join('，') : '');

/** Optional enhancement: null on any failure so callers fall back to the offline method. */
export async function tryTask(task, input, { signal, ctx } = {}) {
  const r = await models.run(task, input, { signal });
  if (!r.ok) { if (!r.aborted && r.error && !/关闭大模型|还没有配置|未允许联网/.test(r.error)) log('warn', 'model', `${LABELS[task]}失败，改用离线方法：${r.error}`, ctx); return null; }
  try { return { result: TASKS[task].parse(r.text), engine: models.status(task).engine || r.engine, ms: r.ms, tokens: r.usage ? (r.usage.inputTokens || 0) + (r.usage.outputTokens || 0) : 0 }; }
  catch (e) { log('warn', 'model', `${LABELS[task]}返回无法解析：${e.message}`, ctx); return null; }
}
