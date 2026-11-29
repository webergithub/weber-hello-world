// One AI gateway: every feature calls run(task, input). Vendor-neutral:
// OpenAI-compatible chat/completions, or Anthropic Messages (official SDK).
import Anthropic from '@anthropic-ai/sdk';
import { getSettings, getSecret } from './settings.js';
import { log } from './log.js';

export const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'qwen', name: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max', 'qwen-turbo'] },
  { id: 'kimi', name: 'Kimi（月之暗面）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: ['moonshot-v1-32k', 'kimi-k2-0905-preview'] },
  { id: 'zhipu', name: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4-plus', 'glm-4-flash'] },
  { id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4o'] },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
  { id: 'ollama', name: 'Ollama（本地）', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', models: ['qwen2.5:14b', 'llama3.1'], local: true },
  { id: 'custom', name: '自定义', protocol: 'openai', baseUrl: '', models: [] },
];

const isLocal = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(url || '');
const isMock = () => process.env.NM_AI_MOCK === '1';

export function aiStatus(cfg = getSettings().ai, key = getSecret('aiKey')) {
  if (isMock()) return { ready: true, engine: 'mock' };
  if (!cfg.enabled) return { ready: false, reason: 'AI 未启用' };
  if (!cfg.baseUrl || !cfg.model) return { ready: false, reason: '未填写接口地址或模型' };
  if (!key && !isLocal(cfg.baseUrl)) return { ready: false, reason: '未配置 API Key' };
  return { ready: true, engine: `${cfg.provider}/${cfg.model}` };
}

export class AiNotReady extends Error { constructor(reason) { super(reason); this.code = 'AI_NOT_READY'; } }

async function chat({ system, user, maxTokens = 4000, signal, cfg, key }) {
  cfg ||= getSettings().ai; key ??= getSecret('aiKey');
  const timeout = AbortSignal.timeout((cfg.timeoutSec || 90) * 1000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const started = Date.now();
  if (cfg.protocol === 'anthropic') {
    const client = new Anthropic({ apiKey: key || 'none', baseURL: cfg.baseUrl || undefined, maxRetries: 1 });
    const official = !cfg.baseUrl || /api\.anthropic\.com/.test(cfg.baseUrl);
    const body = { model: cfg.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] };
    // On the official API, opt into server-side refusal fallbacks.
    const resp = official
      ? await client.beta.messages.create({ ...body, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal: sig })
      : await client.messages.create(body, { signal: sig });
    if (resp.stop_reason === 'refusal') throw new Error('模型拒绝回答（refusal）');
    const text = resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { text, ms: Date.now() - started, tokens: (resp.usage?.input_tokens || 0) + (resp.usage?.output_tokens || 0) };
  }
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const res = await fetch(url, {
    method: 'POST', signal: sig,
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ model: cfg.model, temperature: 0.2, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return { text: data.choices?.[0]?.message?.content || '', ms: Date.now() - started, tokens: data.usage?.total_tokens || 0 };
}

export function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error('模型未返回 JSON');
  const open = body[start]; const close = open === '[' ? ']' : '}';
  const end = body.lastIndexOf(close);
  return JSON.parse(body.slice(start, end + 1));
}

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

/** Run an AI task. Throws AiNotReady when no model is configured (callers show "去设置"). */
export async function runTask(task, input, { signal, ctx = {} } = {}) {
  const def = TASKS[task];
  if (!def) throw new Error(`unknown AI task ${task}`);
  if (isMock()) return { result: def.mock(input), engine: 'mock', ms: 0, tokens: 0 };
  const st = aiStatus();
  if (!st.ready) throw new AiNotReady(st.reason);
  const user = def.user(input);
  log('debug', 'ai', `发送 ${task}（${user.length} 字）`, ctx);
  const r = await chat({ system: def.system, user, signal });
  log('info', 'ai', `${task} 返回：${r.ms} ms，${r.tokens} tokens`, ctx);
  return { result: def.parse(r.text), engine: st.engine, ms: r.ms, tokens: r.tokens };
}

/** Same as runTask but returns null on any failure so callers can fall back. */
export async function tryTask(task, input, opts) {
  try { return await runTask(task, input, opts); } catch (e) {
    if (e.code !== 'AI_NOT_READY' && e.name !== 'AbortError') log('warn', 'ai', `${task} 失败，改用离线方法：${e.message}`, opts?.ctx);
    return null;
  }
}

/** Test the (possibly unsaved) form values. Returns per-check results. */
export async function testConnection(cfg, keyOverride) {
  const key = keyOverride || getSecret('aiKey');
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  add('接口地址与协议', !!cfg.baseUrl, cfg.baseUrl ? `${cfg.protocol === 'anthropic' ? 'Anthropic Messages' : 'OpenAI 兼容'} · ${cfg.baseUrl}` : '请填写接口地址');
  add('API Key', !!key || isLocal(cfg.baseUrl), key ? '已填写' : isLocal(cfg.baseUrl) ? '本地接口无需 Key' : '未填写');
  add('模型', !!cfg.model, cfg.model || '请填写模型名');
  if (checks.some((c) => !c.ok)) return { ok: false, checks };
  try {
    const r = await chat({ system: '只回复 OK', user: 'ping', maxTokens: 50, cfg: { ...cfg, timeoutSec: 30 }, key });
    add('网络与模型回复', true, `“${r.text.trim().slice(0, 40)}”`);
    add('耗时', true, `${r.ms} ms`);
    return { ok: true, checks };
  } catch (e) {
    const msg = String(e.message || e);
    const hint = /401|403|auth/i.test(msg) ? 'Key 无效或无权限' : /404/.test(msg) ? '接口地址或模型名不正确' : /fetch failed|ENOTFOUND|ECONN|timeout/i.test(msg) ? '网络不通或被代理拦截' : '';
    add('网络与模型回复', false, `${msg.slice(0, 200)}${hint ? `（建议：${hint}）` : ''}`);
    return { ok: false, checks };
  }
}
