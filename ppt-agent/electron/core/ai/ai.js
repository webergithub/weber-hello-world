'use strict';
// AI 调用模块（v3.9）：统一封装“调用 AI”的方式，供智能总结、智能搜索（查询扩展）、智能生成（需求理解）复用。
// 引擎（v3.11，设置 → PPT_Agent → 调用方式 config.pptAgent.engine：llm | script，未设置时有生效的脚本用脚本，否则用大模型接口）：
//   llm    —— PPT_Agent 大模型接口：DeepSeek Harness 的大模型接入层（ppt_agent/llm.js → dsh-llm.cjs），
//             需要填写 API Key 并打开“允许连接内网大模型”（默认关闭；其他功能仍不联网）；
//   script —— 设置中的 AI 调用脚本（config.plugins.summary：script / args / timeout / enabled），子进程中异步执行；
//   fake   —— 测试用本地替身（环境变量 PPTA_FAKE_LLM=1），上面两种都不可用时使用。
// 脚本约定：输入 JSON 含 task 字段（summarize / expandQuery / generate）与该任务的输入，脚本把结果写入 output
// （summarize 输出 Markdown；expandQuery / generate 输出 JSON），或写到标准输出；退出码 0 表示成功。
const fs = require('fs');
const os = require('os');
const path = require('path');
const runner = require('../refine/ppt_agent/scriptRunner');
const { PptAgentLlm } = require('../refine/ppt_agent/llm');

const TASKS = { pptFix: 'AI 校验字体和排版', pptTranslate: 'PPT 翻译', pptShorten: 'PPT 译文精简', summarize: '文档总结', expandQuery: '查询扩展（智能搜索）', generate: '需求理解（挑选现有页面）', wikiIngest: 'LLMWiki 炼丹', wikiQuery: 'LLMWiki 问答', speakerNotes: '生成讲解词', translate: '翻译讲解词', ragAnswer: '资料库问答', deckKeywords: '智能生成·理解需求', deckPlan: '智能生成·规划大纲', notesDraft: '生成讲解词·初稿与关键词', notesCompose: '生成讲解词·按套路整合', workDecompose: '工作模式·拆解上传的 PPT', workFramework: '工作模式·整理 PPT 框架', workInsight: '工作模式·分析提示词与案例', workGap: '工作模式·检查资料缺口', workOutline: '工作模式·规划 PPT 页面', panoKeywords: '全景图·理解主题', panoBuild: '全景图·整理', panoTranslate: '全景图·翻译', panoArch: '全景图·业务与技术架构' };
const isFake = () => process.env.PPTA_FAKE_LLM === '1';

// v3.20：引擎选择、按任务调用、require / 测试替身都在通用模块 agent-model 的 TaskGateway 中；这里只补充 PPT智能体 自己的
// “AI 调用脚本”引擎、提示词与便捷方法。
const am = require('../agent-model');

class AiGateway extends am.TaskGateway {
  constructor(service) {
    const llm = new PptAgentLlm(service); // PPT_Agent 大模型接入层（agent-model 的 ModelConnection）
    super({
      connection: llm,
      log: { info: (...a) => service.log.info(...a), warn: (...a) => service.log.warn(...a) },
      fake: isFake,
      fakeRun,
      // 额外引擎：AI 调用脚本（设置 → PPT_Agent → 调用方式 = AI 调用脚本）
      extra: { active: () => this.mode() === 'script', engine: () => this.scriptEngine(), run: (task, input, opts) => this.runScript(task, input, opts) },
      // 文档总结的系统提示词可在设置中自定义
      systemOverride: (task) => (task === 'summarize' ? String((service.config.pptAgent || {}).prompt || '').trim() || null : null),
    });
    this.svc = service;
    this.llm = llm;
    // 测试用：PPTA_FAKE_DELAY=毫秒 让测试替身翻译得像真实大模型一样慢，检查界面不等它
    const slow = isFake() && Number(process.env.PPTA_FAKE_DELAY);
    const wait = (signal) => new Promise((r) => { const t = setTimeout(r, slow); if (signal) signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
    if (slow) for (const k of ['run', 'agentStep']) { const f = this[k].bind(this); this[k] = async (a, b, o) => { const sg = (k === 'run' ? o : a || {}) || {}; if (k === 'agentStep' || /^(wikiQuery|work)/.test(a)) await wait(sg.signal); return sg.signal && sg.signal.aborted ? { ok: false, error: '已中止', aborted: true } : f(a, b, o); }; }
    if (slow) { const req = this.require.bind(this); this.require = async (task, ...a) => { if (task === 'panoTranslate' || /^ppt(Translate|Shorten|Fix)$/.test(task)) await new Promise((r) => setTimeout(r, slow)); return req(task, ...a); }; }
    this.register(Object.fromEntries(Object.entries(PROMPTS).map(([k, v]) => [k, { label: TASKS[k] || k, ...v }])));
  }

  /** 调用方式：llm | script */
  mode() {
    const m = (this.svc.config.pptAgent || {}).engine;
    if (m === 'llm' || m === 'script') return m;
    const c = this.cfg();
    return c.enabled && c.script ? 'script' : 'llm';
  }

  cfg() { return ((this.svc.config.plugins || {}).summary) || {}; }
  /** 一次请求最多等多久：至少 sec 秒；设置里的“超时”更长时按设置（推理模型、内网小机器回复慢） */
  waitMs(sec) { return Math.max(sec, Number(((this.svc.config.pptAgent || {}).llm || {}).timeoutSec) || 0) * 1000; }

  scriptEngine() {
    const c = this.cfg();
    if (c.enabled && c.script) {
      const err = runner.validate(c);
      return err ? { ok: false, engine: 'script', reason: `AI 调用脚本不可用：${err}` } : { ok: true, engine: 'script', model: `脚本：${path.basename(c.script)}` };
    }
    return { ok: false, engine: 'script', reason: c.script ? 'AI 调用脚本已设置但未生效：请在“设置 → PPT_Agent → AI 调用脚本”中点“生效”' : '还没有设置 AI 调用脚本：请在“设置 → PPT_Agent → AI 调用脚本”中选择脚本并点“生效”' };
  }

  /** 某项任务能否使用 AI：summarize 只要引擎可用；expandQuery / generate 还要在设置中勾选“用于智能搜索 / 智能生成” */
  can(task) {
    const e = this.engine();
    if (!e.ok) return false;
    const c = this.cfg();
    if (task === 'expandQuery') return e.engine === 'fake' ? true : !!c.useForSearch;
    if (task === 'generate') return e.engine === 'fake' ? true : !!c.useForGenerate;
    return true;
  }

  async runScript(task, input, { timeoutMs, onSpawn, signal } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-ai-'));
    try {
      const inPath = path.join(dir, 'input.json'), outPath = path.join(dir, task === 'summarize' ? 'output.md' : 'output.json');
      fs.writeFileSync(inPath, JSON.stringify({ version: 1, task, ...input, output: outPath }), 'utf8');
      const vars = { input: inPath, output: outPath, file: (input.file && input.file.path) || '', md: (input.file && input.file.markdown) || '' };
      const spawned = (child) => {
        if (signal) signal.addEventListener('abort', () => { try { child.kill(); } catch { /* 已结束 */ } }, { once: true });
        if (onSpawn) onSpawn(child);
      };
      const r = await runner.run(this.cfg(), vars, { timeoutMs, onSpawn: spawned });
      if (!r.ok) return { ok: false, error: r.error, aborted: r.code === null };
      const text = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : r.stdout;
      return text.trim() ? { ok: true, text } : { ok: false, error: '脚本没有输出结果' };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // ---------- 各功能使用的便捷方法（失败时返回 null，不影响调用方的正常流程） ----------
  async summarize(doc, opts) { const r = await this.run('summarize', doc, opts); return r; }

  async expandQuery(query) {
    if (!this.can('expandQuery')) return null;
    const r = await this.run('expandQuery', { query }, { timeoutMs: 30000 });
    return r.ok ? parseJson(r.text) : null;
  }

  async generateKeywords(description) {
    if (!this.can('generate')) return null;
    const r = await this.run('generate', { description }, { timeoutMs: 60000 });
    const j = r.ok ? parseJson(r.text) : null;
    return j && Array.isArray(j.keywords) ? j : null;
  }

  state() { const e = this.engine(); const c = this.cfg(); return { ...e, mode: this.mode(), useForSearch: !!c.useForSearch, useForGenerate: !!c.useForGenerate, can: { summarize: this.can('summarize'), expandQuery: this.can('expandQuery'), generate: this.can('generate') }, calls: this.calls, llm: this.llm.state() }; }
}

/** 大模型提示词（summarize 可在设置中自定义系统提示词） */
const SUMMARY_SYSTEM = '你是企业资料库的文档分析助手。根据 PPT / 文档的逐页内容（标题、正文、讲解词），输出中文 Markdown 总结，结构为：# 文档标题；## 一句话概要；## 核心要点（5~10 条）；## 各部分摘要（按页或章节）；## 关键词（10~20 个，逗号分隔）。只依据给定内容，不要编造；只输出 Markdown。';
const PROMPTS = {
  summarize: { system: SUMMARY_SYSTEM, maxTokens: 4096, user: (input) => pagesText(input).slice(0, 60000) },
  expandQuery: { system: '你是检索查询分析助手。把用户的检索输入解析为中英文检索关键词与同义词，只输出 JSON：{"zh":[...],"en":[...],"synonyms":[...]}', maxTokens: 600, user: (input) => String(input.query || '') },
  generate: { system: '把用户对新 PPT 的描述整理为检索用的 JSON：{"keywords":[中英文关键词],"topic":"主题"}，只输出 JSON。', maxTokens: 800, user: (input) => String(input.description || '') },
  // LLMWiki（v3.13）：炼丹 = 把一份原始资料提炼为资料页；问答 = 只基于选出的 Wiki 页面作答并引用页面
  // v3.16：原“其他大模型功能”（讲解词生成 / 翻译 / RAG 回答 / 转换规则）改为复用 PPT_Agent 的大模型
  speakerNotes: { system: '你是资深演讲教练。根据幻灯片内容写一段中文讲解词（150~300 字），口语化、条理清楚，先点题再分点讲解，最后一句承上启下。只输出讲解词正文。', maxTokens: 1200, user: (i) => `文件：${i.fileName}\n标题：${i.title}\n页面内容：\n${String(i.text || '').slice(0, 2500)}\n${i.notes ? '原讲解词（可参考）：' + String(i.notes).slice(0, 800) : ''}` },
  translate: { system: '你是专业的演讲稿翻译。把用户给出的 PPT 讲解词翻译成目标语言，保持口语化与原有分段，专业术语准确，不要增删内容，不要解释。只输出译文。', maxTokens: 4000, user: (i) => `目标语言：${i.langName}\n\n${String(i.text || '').slice(0, 8000)}` },
  ragAnswer: { system: '你是 PPT 资料库问答助手。只依据给定的检索片段回答，用中文，条理清晰，并在句末用 [编号] 标注出处；资料不足时直接说明。', maxTokens: 2000, user: (i) => `问题：${i.q}\n\n检索片段：\n${(i.contexts || []).map((c, k) => `[${k + 1}] ${c.file} 第 ${c.idx} 页 ${c.title}\n${c.text}${c.notes ? `\n讲解词：${c.notes}` : ''}`).join('\n\n')}` },
  // v3.18 智能生成：理解需求 → 规划大纲并从候选页面中选页（候选页编号 [S数字]）
  deckKeywords: { system: '你是 PPT 资料检索助手。把用户对新 PPT 的需求整理为检索用的 JSON：{"topic":"主题（10 字以内）","keywords":["中英文检索关键词，8~16 个，含同义词与英文术语"]}。只输出 JSON。', maxTokens: 800, user: (i) => `需求：${i.description}\n\n参考的 PPT 结构（Skill）：\n${String(i.skill || '').slice(0, 1500)}` },
  deckPlan: { system: '你是资深 PPT 策划。按给定的 PPT Skill（结构与规则），根据用户需求与 Wiki 资料，规划一份新 PPT 的大纲，并为每一页从“候选页面”中选出最合适的一页（用它的编号，例如 S123），可再给出最多 3 个备选。只能使用候选页面中的编号，不要编造；每页只用一次；没有合适页面时 slide 留空并在 purpose 中说明缺什么。只输出 JSON：{"title":"PPT 标题","summary":"一句话说明这份 PPT","sections":[{"name":"章节名","pages":[{"title":"本页标题","purpose":"本页要讲什么 / 为什么选这页","slide":"S123","alternatives":["S45"]}]}]}', maxTokens: 6000, user: (i) => `# 需求\n${i.description}\n${i.pages ? `\n目标页数：约 ${i.pages} 页\n` : ''}${i.theme === 'light' ? '\n底色：优先白底页面\n' : i.theme === 'dark' ? '\n底色：优先黑底页面\n' : ''}\n# PPT Skill\n${String(i.skill || '').slice(0, 6000)}${i.craft ? `\n\n${String(i.craft).slice(0, 3000)}` : ''}\n\n# Wiki 资料（概要与要点）\n${String(i.knowledge || '（无）').slice(0, 12000)}\n\n# 候选页面（编号｜来源｜标题｜底色｜内容摘要）\n${String(i.candidates || '').slice(0, 40000)}` },
  // v3.24 讲解词生成：① 初稿 + 检索关键词（+ 选择讲解技能；大模型接口走 skill 工具，这里是脚本引擎的回退）② 按技能整合页面内容、初稿与 LLMWiki 资料
  notesDraft: {
    system: '你是资深售前讲解教练。阅读一页幻灯片的 Markdown 内容：先写一段讲解初稿（100~250 字，口语化，只依据页面内容，不要编造）；再提炼用于检索企业知识库的关键词 5~10 个（产品 / 方案名、客户或行业、业务问题、技术术语、指标，中英文都可以，不要“概述”“介绍”这类空词）；如果给出了“可用的讲解技能”，再从中选出最适合这一页的一个，用它的准确名字。只输出 JSON：{"draft":"初稿","keywords":["关键词"],"skill":"技能名"}',
    maxTokens: 1500,
    user: (i) => `${i.catalog ? `${i.catalog}\n\n` : ''}${i.skillContent ? `${i.skillContent}\n\n` : ''}文件：${i.fileName}（第 ${i.idx} / ${i.total} 页）\n标题：${i.title || ''}\n\n# 页面内容（Markdown）\n${String(i.md || '').slice(0, 6000)}\n${i.notes ? `\n# 原讲解词（可参考）\n${String(i.notes).slice(0, 1500)}\n` : ''}${i.extra ? `\n# 补充要求\n${i.extra}\n` : ''}`,
  },
  notesCompose: {
    system: '你是资深售前讲解教练。按对话中 <skill_content> 给出的讲解技能（其中编号的步骤与要求），把幻灯片内容、讲解初稿和知识库（LLMWiki）资料二次加工、整合成一段可以直接照着讲的讲解词。要求：严格按技能步骤的顺序组织，每个步骤一段；以页面内容为主，知识库资料只用来补充背景、产品与方案细节、案例与效果数据；不要编造页面和资料中都没有的数字、客户名或产品名；某个步骤在页面与资料中都没有内容时，用一两句话自然带过，不要硬凑；口语化，像在台上讲，不要出现“步骤”“技能”“初稿”“资料显示”等字眼；总字数控制在要求的范围内。只输出 JSON：{"sections":[{"step":"步骤标题","text":"这一段讲解词"}],"notes":"完整讲解词（各段按顺序连成，段与段之间换行）","sources":["实际用到的知识库资料页路径"]}',
    maxTokens: 3000,
    user: (i) => {
      const sk = i.skill || {};
      const src = (i.sources || []).map((x) => `- [[${x.slug}|${x.title}]] ${x.summary || ''}${(x.points || []).length ? `\n  要点：${x.points.join('；')}` : ''}`).join('\n');
      return `${i.skillContent || ''}\n\n# 本次要求\n步骤：${(sk.steps || []).join(' → ') || '（按技能正文）'}\n字数：${sk.minLen || 150}~${sk.maxLen || 300} 字${sk.tone ? `\n语气：${sk.tone}` : ''}${i.extra ? `\n补充要求：${i.extra}` : ''}\n\n# 页面（${i.fileName} 第 ${i.idx} / ${i.total} 页）\n标题：${i.title || ''}\n${String(i.md || '').slice(0, 6000)}\n\n# 讲解初稿\n${i.draft || '（无）'}\n\n# 关键词\n${(i.keywords || []).join('、') || '（无）'}\n\n# 知识库资料（LLMWiki）\n${src || '（没有找到相关资料）'}`;
    },
  },
  // v3.25 工作模式分步生成：① 逐页拆解上传的 PPT（重心 / 要求 / 案例，分批发送）② 整理整体框架 → plan.md
  workDecompose: {
    system: '你是资深 PPT 策划。用户上传了一份 PPT 作为参考，要围绕新的主题重新做一份 PPT，借鉴这份 PPT 的框架与写法。下面是参考 PPT 的若干页（标题、正文、讲解词、版式）。请逐页拆解，每一页给出：新 PPT 中这一页的标题建议（≤ 20 字，围绕新主题）；所属章节；版式类别（title 封面 / section 章节页 / content 标题和内容 / twoContent 两栏 / comparison 对比 / titleOnly 仅标题 / end 结束页）；重心（这一页要讲清楚的一件事，≤ 60 字，用新主题的语言）；撰写要求（2~5 条，具体可执行：要回答什么问题、需要哪些论据 / 数据 / 对比，要点几条，语气与对象）；案例（原页中出现的案例名称，以及在新 PPT 中的用法：沿用 / 换成与新主题相关的同类案例 / 删除；没有案例给空数组）；节奏 rhythm（结构页 = 封面 / 目录 / 章节 / 结尾，信息页 = 主体，留白页 = 一句话或一个数字的停顿）。如果给出了“整体方法”（如 PPT Master 方法、金字塔原理、路演融资），标题建议、重心与撰写要求都要按整体方法写（例如金字塔原理的标题写结论、简报写主题、封面要有钩子、结尾要有收束而不是只有“谢谢”）。每一页都要输出，no 用每页标题行开头的页码（“第 N 页”或“原第 N 页”中的 N）。只输出 JSON：{"pages":[{"no":1,"title":"","section":"","layout":"content","rhythm":"信息页","focus":"","asks":[""],"cases":[{"name":"","use":""}]}]}',
    maxTokens: 6000,
    user: (i) => `# 新 PPT 的主题\n${i.topic}\n\n# 用户要求\n${String(i.requirement || '').slice(0, 3000)}${i.method ? `\n\n# 整体方法\n${String(i.method).slice(0, 8000)}` : ''}${i.craft ? `\n\n${String(i.craft).slice(0, 4000)}` : ''}\n\n# 参考 PPT《${i.fileName}》第 ${i.from}~${i.to} 页（共 ${i.total} 页）\n${String(i.slides || '').slice(0, 30000)}`,
  },
  // v3.40 上传的是空模板：按同类 PPT 的故事线规划页面
  workOutline: {
    system: '你是资深 PPT 策划。没有可参考的原稿，要围绕主题从头规划一份 PPT。下面给出用户要求、企业里同类 PPT 的常见故事线（统计得来，可能没有）、参考附件的标题清单（可能没有）和一份初步页面安排；初步安排是通用的，不合适就换掉。请按用户要求取舍、增删、合并、重排页面，规划出最终的页面清单：一页只讲一件事，前后页有因果或递进关系，封面在前、结束页在最后；用户要求了页数时以用户的为准，否则 8~16 页。每一页给出：no（从 1 连续编号）；title（≤ 25 字，围绕主题写具体，不要只写“背景”“方案”这类通用词；还不知道结论时写要回答的问题）；section（所属章节）；layout（title 封面 / section 章节页 / content 标题和内容 / twoContent 两栏 / comparison 对比 / end 结束页）；focus（这一页要讲清楚的一件事，≤ 60 字）；asks（2~5 条具体可执行的撰写要求：回答什么问题、用什么论据或数据、怎么呈现）；cases（适合放案例时写 [{"name":"要找的案例类型","use":"用法"}]，否则空数组）。不要编造数字与客户名。只输出 JSON：{"pages":[{"no":1,"title":"","section":"","layout":"","focus":"","asks":[""],"cases":[]}]}',
    maxTokens: 6000,
    user: (i) => `# 主题\n${i.topic}\n\n# 用户要求\n${String(i.requirement || '').slice(0, 3000)}${i.method ? `\n\n# 整体方法\n${String(i.method).slice(0, 8000)}` : ''}${i.craft ? `\n\n${String(i.craft).slice(0, 4000)}` : ''}\n\n${i.refs ? `# 参考附件\n${String(i.refs).slice(0, 8000)}\n\n` : ''}# 初步页面安排（页码｜版式｜标题｜要求）\n${(i.hint || []).map((p) => `${p.no}｜${p.layout}｜${p.title}｜${(p.asks || []).join('；')}`).join('\n').slice(0, 8000)}`,
  },
  workFramework: {
    system: '你是资深 PPT 策划。根据参考 PPT 的逐页拆解结果，按给出的整体方法（如 PPT Master 方法：先回答沟通契约六问、定阅读模式、整体只用一种叙事模式、检查页面节奏、封面要有钩子、结尾要有收束）整理新 PPT 的整体框架：标题（≤ 30 字）；一段故事线（3~5 句话：先讲什么、再讲什么、最后落到什么结论或行动）；章节划分（每章的名称、起止页码、这一章要达成的目的，必须覆盖全部页面、按页码顺序、不重叠）；沟通契约（受众 audience、目的 purpose、期望结果 outcome、核心信息 message、使用场合 context、会后用途 afterlife，资料与要求中看不出来的留空字符串，不要编造）；阅读模式 reading（演讲型 / 平衡型 / 阅读型）；需要调整的页面节奏 rhythm（结构页 / 信息页 / 留白页，只列要改的页）；封面钩子 coverHook（一句短语，来自资料中最有力的主张 / 数字 / 冲突）；结尾收束 closing（要带走的结论或行动号召）。如果给出了“可选的叙事方法”，从中选一个最合适的写进 method（只写名称）并用一句话说明理由 methodWhy。只输出 JSON：{"title":"","storyline":"","sections":[{"name":"","from":1,"to":3,"goal":""}],"contract":{"audience":"","purpose":"","outcome":"","message":"","context":"","afterlife":""},"reading":"平衡型","rhythm":[{"no":1,"rhythm":"结构页"}],"coverHook":"","closing":"","method":"","methodWhy":""}',
    maxTokens: 3500,
    user: (i) => `# 新 PPT 的主题\n${i.topic}\n\n# 用户要求\n${String(i.requirement || '').slice(0, 3000)}${i.method ? `\n\n# 整体方法\n${String(i.method).slice(0, 8000)}` : ''}${(i.modes || []).length ? `\n\n# 可选的叙事方法（选一个写进 method）\n${i.modes.map((m) => `- ${m.name}（${m.title}）：${m.description}${m.whenToUse ? `；适用：${m.whenToUse}` : ''}`).join('\n')}` : ''}${i.craft ? `\n\n${String(i.craft).slice(0, 4000)}` : ''}\n\n# 逐页拆解（页码｜章节｜版式｜标题｜重心）\n${(i.pages || []).map((p) => `${p.no}｜${p.section || ''}｜${p.layout || ''}｜${p.title || ''}｜${p.focus || ''}`).join('\n').slice(0, 20000)}`,
  },
  // v3.35 按模板提示词写洞察报告：① 读懂蓝色提示词与案例 → 洞察对象、检索词、仿写要点 ② 看资料够不够，给出补充检索词
  workInsight: {
    system: '你是行业洞察分析师。用户上传了一份洞察报告的 PPT 模板：带 🔵 的文字是提示词（作者用蓝色写的“这里要查什么、写什么”），其余文字是固定的栏目名，或者以某个对象为例写好的案例内容。要用同一套模板为新的洞察对象写一份报告。请先读懂，再为每一页安排检索与写法。\n要求：\n1. subject = 新的洞察对象（从用户要求中取，写全称）；caseSubjects = 模板案例写的是哪个对象（全称与文中出现的简称 / 英文名；没有案例给空数组）。\n2. 每一页给出：title（为新对象写的标题建议，保留原标题的编号与句式，还不知道结论时写要回答的问题，不要沿用案例的结论或数字）；section；layout（title / section / content / twoContent / comparison / titleOnly / end）；focus（这一页要得出什么判断，≤ 60 字）。\n3. queries：把这一页的提示词变成检索词，每条是可以直接拿去搜索的短语（对象名 + 指标 / 系统 / 事件 + 年份，不要整句提示词，不要“请说明”之类的词）。internal 给企业知识库与资料库（2~5 条，含同义词、系统缩写）；external 给互联网搜索引擎（2~5 条，写官方名称；对象在国外时至少一半用英文，指向年报、官网、新闻稿、招标公告）。只要求归纳前后文的提示词（如“概括各页结论”）不需要检索，给空数组。\n4. pattern：案例内容的写法拆成可照做的规则（≤ 100 字：标题怎么下判断、先写什么后写什么、每段几句、用了哪些量化口径、表格每列填到什么粒度），不要写案例里的事实。没有案例写空字符串。\n每页都要输出，no 用“第 N 页”中的 N。只输出 JSON：{"subject":"","caseSubjects":[""],"pages":[{"no":1,"title":"","section":"","layout":"content","focus":"","queries":{"internal":[""],"external":[""]},"pattern":""}]}',
    maxTokens: 7000,
    user: (i) => `# 用户要求\n${String(i.requirement || i.topic || '').slice(0, 3000)}\n\n# 今天的日期\n${i.today}\n${i.subject ? `\n# 已确定的洞察对象\n${i.subject}\n` : ''}${i.craft ? `\n${String(i.craft).slice(0, 3000)}\n` : ''}\n# 模板《${i.fileName}》第 ${i.from}~${i.to} 页（共 ${i.total} 页）\n${String(i.slides || '').slice(0, 30000)}`,
  },
  workGap: {
    system: '你是行业洞察分析师，正在为一页洞察报告核对资料是否够用。逐条看提示词：已有资料能不能回答（要有具体的事实或数字，并且说的是同一个对象）。不能回答的写进 missing（提示词编号 + 缺什么，≤ 40 字），并给出换一种问法的检索词（和用过的不同：换同义词、上位词、英文、官方文件名、年份、系统缩写）。资料已经够用时 missing 给空数组、queries 给空数组。最多 3 条 internal、3 条 external。只输出 JSON：{"missing":[""],"queries":{"internal":[""],"external":[""]}}',
    maxTokens: 1200,
    user: (i) => `# 洞察对象\n${i.subject}\n\n# 这一页\n${i.title}\n\n# 提示词\n${(i.prompts || []).map((p, k) => `${k + 1}. ${p.label ? `〔${p.label}〕` : ''}${p.text}`).join('\n')}\n\n# 用过的检索词\n${(i.used || []).join('\n')}\n\n# 已有资料\n${String(i.evidence || '（没有）').slice(0, 16000)}`,
  },
  // v3.29 全景图：① 主题的中英文名与检索关键词 ② 只依据带编号的资料整理成按维度的全景图（每条注明来源，没有资料的维度留空）③ 翻译（只译缺的节点）
  panoKeywords: { system: '你是资料检索助手。用户给出一个主题词（中文或英文），给出它的中文名、英文名，以及用于检索企业资料库的中英文关键词与同义词（8~16 个：子领域、关键技术、产品类别、常见缩写）。只输出 JSON：{"zh":"中文名","en":"English name","keywords":["关键词"]}', maxTokens: 800, user: (i) => `主题：${i.topic}` },
  panoBuild: {
    system: '你是行业研究分析师。根据给定的资料片段（每段以 [S数字] 编号）为一个主题整理“全景图”。全景图由维度组成：使用给定的框架维度（名称与顺序不变），资料中有明显的其他重要维度时可再加最多 2 个。规则：只写资料片段中能确认的内容，每一条都必须在 refs 中给出依据的编号（如 ["S3","S7"]）；不要编造，不要凭常识补充；资料中没有内容的维度 items 留空数组（界面会显示“待补充（留白）”）；每条是全景图上的一个方块：名词短语或短句（技术、产品 / 系统、厂商 / 机构、场景、案例、标准、指标），不超过 30 字；同一维度内不重复，每个维度最多 10 条。如果给出了“已有的全景图”，只输出新资料带来的新条目（不要重复已有条目）。按要求的语言输出。只输出 JSON：{"title":"全景图标题","summary":"一两句话概括（只依据资料）","dims":[{"name":"维度名","items":[{"text":"","refs":["S1"]}]}]}',
    maxTokens: 6000,
    user: (i) => `# 主题\n${i.topic}\n\n# 输出语言\n${i.lang}\n\n# 框架维度（按顺序）\n${(i.framework || []).map((x, k) => `${k + 1}. ${x}`).join('\n')}${i.existing ? `\n\n# 已有的全景图（只补充新条目）\n${String(i.existing).slice(0, 8000)}` : ''}\n\n# 资料片段\n${String(i.sources || '').slice(0, 40000)}`,
  },
  // v3.30 业务 / 技术架构：同一批带编号的资料，按固定的层整理组件与解读（每个组件 / 每条解读都要有来源编号，没有资料的层留空）
  panoArch: {
    system: '你是企业架构师。根据给定的资料片段（每段以 [S数字] 编号）为一个主题整理“业务架构”和“技术架构”。两种架构都使用给定的层（名称与顺序不变）。规则：只写资料片段中能确认的组件，每个组件都必须在 refs 中给出依据的编号（如 ["S3","S7"]）；不要编造，不要凭常识补充；资料中没有内容的层 items 留空数组（界面会显示“待补充（留白）”）；组件名称是架构图上的一个方块（名词短语：角色、渠道、业务能力、流程、对象 / 指标、系统、平台、数据、基础设施、标准），不超过 16 字；desc 用一句话说明它在资料中的作用，不超过 50 字；同一层内不重复，每层最多 8 个；notes 是 2~6 条架构解读（层与层之间的关系、关键依赖、资料中提到的痛点或演进方向），每条不超过 80 字，同样必须带 refs。如果给出了“已有的架构”，只输出新资料带来的新组件和新解读。按要求的语言输出。只输出 JSON：{"biz":{"layers":[{"name":"层名","items":[{"name":"","desc":"","refs":["S1"]}]}],"notes":[{"text":"","refs":["S1"]}]},"tech":{"layers":[…],"notes":[…]}}',
    maxTokens: 7000,
    user: (i) => `# 主题\n${i.topic}\n\n# 输出语言\n${i.lang}\n\n# 业务架构的层（按顺序）\n${(i.biz || []).map((x, k) => `${k + 1}. ${x}`).join('\n')}\n\n# 技术架构的层（按顺序）\n${(i.tech || []).map((x, k) => `${k + 1}. ${x}`).join('\n')}${i.existing ? `\n\n# 已有的架构（只补充新组件）\n${String(i.existing).slice(0, 6000)}` : ''}\n\n# 资料片段\n${String(i.sources || '').slice(0, 40000)}`,
  },
  pptFix: require('../deliver/aifix').PROMPT, // v4.4 逐页校验字体和排版
  pptTranslate: { system: '你是专业的商务与技术文档翻译。把 JSON 中每一项 PPT 文字翻译成目标语言。要求：意思准确、术语前后一致；像 PPT 上的文字一样简洁，尽量不比原文占更多版面，标题和标签用短语而不是完整句子；数字、单位、日期、编号、产品名、公司名、缩写、网址保持原样（有通用译名的公司 / 机构名用通用译名）；给出的术语对照必须照用；<r1>…</r1> 是格式标记，译文中对应的词要放在同样编号的标记里，<f1/> 原样保留，换行数量不变；不要增删内容，不要解释。每一项都要给出译文。只输出 JSON：{"t":{"编号":"译文"}}', maxTokens: 12000, user: (i) => `目标语言：${i.to}\n文件：${i.topic || ''}${(i.terms || []).length ? `\n\n术语对照（必须照用）：\n${i.terms.map(([a, b]) => `${a} = ${b}`).join('\n')}` : ''}\n\n上下文（编号 → 页码与类型）：${(i.items || []).map((x) => `${x.id}:${x.page || '版式'}/${x.kind}`).join(' ')}\n\n${JSON.stringify(Object.fromEntries((i.items || []).map((x) => [x.id, x.text])))}` },
  pptShorten: { system: '你是 PPT 文案编辑。下面每一项是 PPT 上放不下的文字（text，语言为目标语言）。在不改变意思的前提下改写得更短，长度不超过 max 个字符（含空格，不计格式标记）：去掉冗词、用短语代替句子、使用通用缩写；数字、产品名、公司名必须保留；保留 <r1>…</r1> 格式标记和 <f1/>；不要换成别的语言，不要省略号，不要解释。只输出 JSON：{"t":{"编号":"改写后的文字"}}', maxTokens: 8000, user: (i) => `目标语言：${i.to}\n\n${JSON.stringify((i.items || []).map(({ id, max, text }) => ({ id, max, text })))}` },
  panoTranslate: { system: '你是专业翻译。把 JSON 中每一项的文字翻译成目标语言：全景图上的短语要简洁、专业术语准确，产品名 / 公司名 / 缩写保持原样，不要增删内容，不要解释。只输出 JSON：{"t":{"编号":"译文"}}', maxTokens: 6000, user: (i) => `目标语言：${i.to}\n主题：${i.topic || ''}\n\n${JSON.stringify(Object.fromEntries((i.items || []).map((x) => [x.id, x.text])))}` },
  wikiIngest: { system: '你是 LLM Wiki 的维护者，按下面的 Wiki 规则把一份原始资料提炼为资料页。只依据给定内容，不要编造。只输出 JSON：{"summary":"一句话概要（不超过 60 字）","points":["要点（3~10 条，每条不超过 40 字）"],"entities":["资料中的关键实体 / 概念名称（人名、系统、项目、产品、术语，最多 10 个）"],"craft":{"story":"这份 PPT 的讲法：先讲什么、再讲什么、怎样收束（不超过 80 字，不写具体数字和客户名；不是 PPT 或没有明显讲法时留空）","pages":[{"no":页码,"role":"页型：核心结论 / 背景趋势 / 现状痛点 / 目标思路 / 方案举措 / 架构 / 流程场景 / 数据分析 / 案例 / 对比 / 路线图 / 价值收益 / 风险保障 / 投资预算 / 组织分工 / 下一步","learn":"这一页的写法哪里值得学（标题句式、论证结构、图表用法，不超过 40 字，不写具体数字和客户名）"}]}}。craft.pages 只选写得最好的 3~8 页，没有就给空数组', maxTokens: 3000, user: (input) => `# Wiki 规则\n${String(input.schema || '').slice(0, 4000)}\n\n# 原始资料\n${pagesText(input).slice(0, 40000)}` },
  wikiQuery: { system: '你是 LLM Wiki 的问答助手。只根据给定的 Wiki 页面回答问题，用中文 Markdown；引用页面时用 [[页面路径|标题]] 的格式写出来源；页面中没有的信息要明确说明“Wiki 中没有相关内容”，不要编造；不同页面说法冲突时并列列出。', maxTokens: 3000, user: (input) => `${(input.history || []).length ? `# 之前的问答（追问的上下文）\n${input.history.map((h) => `问：${h.q}\n答：${h.a}`).join('\n\n')}\n\n` : ''}# 问题\n${input.question}\n\n# Wiki 页面\n${(input.pages || []).map((p) => `## [[${p.slug}|${p.title}]]\n${p.content}`).join('\n\n').slice(0, 60000)}` },
};

const parseJson = am.parseJson;

function pagesText(input) {
  return `文件：${(input.file && input.file.name) || ''}\n\n${(input.pages || []).map((p) => `## 第 ${p.idx} 页 ${p.title || ''}\n${p.text || ''}${p.notes ? `\n讲解词：${p.notes}` : ''}`).join('\n\n')}`;
}

/** 讲解词初稿的测试替身（脚本引擎回退与 skill 工具循环共用）：技能按页面内容猜 */
function fakeNotesDraft(input) {
  const words = `${input.title || ''} ${String(input.md || '').replace(/[#*`>|-]/g, ' ')}`.split(/[\s，,、。；;：:（）()]+/).filter((x) => x.length >= 2 && x.length <= 12);
  return { draft: `这一页讲的是“${input.title || ''}”。`, keywords: [...new Set(words)].slice(0, 6), skill: input.skillName || (/方案|案例|客户/.test(input.md || '') ? 'case-narration' : 'general-narration') };
}

/** 测试替身：按任务给出固定格式的结果 */
function fakeRun(task, input) {
  if (task === 'pptFix') return require('../deliver/aifix').fakeFix(input);
  if (task === 'expandQuery') return JSON.stringify({ zh: [String(input.query || '')], en: [], synonyms: [] });
  if (task === 'generate') return JSON.stringify({ keywords: String(input.description || '').split(/[\s，,、]+/).filter(Boolean), topic: input.description || '' });
  if (task === 'wikiIngest') { const ps = input.pages || []; return JSON.stringify({ summary: `${(input.file && input.file.name) || ''}：共 ${ps.length} 页`, points: ps.slice(0, 5).map((p) => p.title).filter(Boolean), entities: ['测试实体'], craft: { story: ps.length > 2 ? '测试替身：先讲背景，再讲方案' : '', pages: ps.slice(1, 3).map((p) => ({ no: p.idx, role: '', learn: '测试：先给结论再给依据' })) } }); }
  if (task === 'deckKeywords') return JSON.stringify({ topic: String(input.description || '').slice(0, 10), keywords: String(input.description || '').split(/[\s，,、。；;]+/).filter((x) => x.length >= 2).slice(0, 8) });
  if (task === 'deckPlan') {
    const ids = String(input.candidates || '').match(/\[S(\d+)\]/g) || [];
    const pick = ids.slice(0, Math.max(3, Math.min(Number(input.pages) || 6, ids.length))).map((x) => x.slice(1, -1));
    return JSON.stringify({ title: `${String(input.description || '').slice(0, 12)}（测试）`, summary: '本地测试替身生成的大纲', sections: [{ name: '开篇', pages: pick.slice(0, 1).map((s) => ({ title: '封面', purpose: '点题', slide: s })) }, { name: '主体', pages: pick.slice(1).map((s, k) => ({ title: `要点 ${k + 1}`, purpose: '展开说明', slide: s, alternatives: ids.slice(-2).map((x) => x.slice(1, -1)) })) }, { name: '缺页示例', pages: [{ title: '不存在的页', purpose: '资料库中没有', slide: '' }] }] });
  }
  if (task === 'notesDraft') return JSON.stringify(fakeNotesDraft(input));
  if (task === 'notesCompose') {
    const steps = (input.skill && input.skill.steps && input.skill.steps.length) ? input.skill.steps : ['讲解'];
    const sections = steps.map((x, k) => ({ step: x, text: `${x}：${k === 0 ? `关于“${input.title || ''}”，` : ''}${(input.sources || [])[k] ? `参考${input.sources[k].title}。` : '结合页面内容讲解。'}` }));
    return JSON.stringify({ sections, notes: sections.map((x) => x.text).join('\n'), sources: (input.sources || []).slice(0, 1).map((x) => x.slug) });
  }
  if (task === 'workDecompose' || task === 'workOutline') return JSON.stringify({ pages: input.hint || [] });
  if (task === 'workInsight') return JSON.stringify({ subject: input.subject || input.guess || '', caseSubjects: input.caseSubjects || [], pages: (input.hint || []).map((p) => ({ ...p, pattern: '先下判断，再用一个数字证明（测试）' })) });
  if (task === 'workGap') return JSON.stringify({ missing: (input.prompts || []).length > 3 && !input.evidence ? ['1 缺少数据'] : [], queries: { internal: [], external: [] } });
  if (task === 'workFramework') {
    const pages = input.pages || [];
    const modes = input.modes || [];
    return JSON.stringify({ title: `${String(input.topic || '').slice(0, 20)}（测试）`, storyline: '测试替身给出的故事线：先讲背景，再讲方案，最后讲价值。', sections: require('../make/workplan').frameworkOf(pages),
      contract: { audience: '测试受众', purpose: '', outcome: '听众同意试点', message: String(input.topic || '').slice(0, 40), context: '现场演讲', afterlife: '' }, reading: '平衡型',
      rhythm: pages.length > 2 ? [{ no: pages[Math.floor(pages.length / 2)].no, rhythm: '留白页' }] : [], coverHook: '测试钩子：一个数字讲清价值', closing: '测试收束：请批准试点',
      ...(modes.some((m) => m.name === 'storytelling-arc') && /故事/.test(input.topic || '') ? { method: 'storytelling-arc', methodWhy: '主题是故事' } : {}) });
  }
  if (task === 'panoKeywords') { const t = String(input.topic || ''); const zh = /[\u4e00-\u9fff]/.test(t); return JSON.stringify({ zh: zh ? t : `${t}（中文）`, en: zh ? `${t} (EN)` : t, keywords: t.split(/[\s，,、]+/).filter(Boolean) }); }
  if (task === 'panoBuild') {
    // 测试替身：资料依次放进前 6 个维度（后面的维度留空），另加一条没有有效编号的条目（应被丢弃）
    const refs = String(input.sources || '').match(/^\[S\d+\][^\n]*/gm) || [];
    const fw = input.framework || [];
    const dims = fw.map((name) => ({ name, items: [] }));
    refs.forEach((line, k) => { const m = /^\[(S\d+)\][^｜]*｜([^｜]*)/.exec(line); if (m && dims.length) dims[k % Math.min(6, dims.length)].items.push({ text: m[2].trim() || m[1], refs: [m[1]] }); });
    if (dims[0]) dims[0].items.push({ text: '没有依据的条目', refs: ['S99999'] });
    return JSON.stringify({ title: `${input.topic}全景图（测试）`, summary: `测试替身：${refs.length} 段资料`, dims });
  }
  if (task === 'panoArch') {
    // 测试替身：资料轮流放进业务架构前 3 层、技术架构前 4 层（其余层留空），各 2 条解读，另加一条没有有效编号的解读（应被丢弃）
    const refs = (String(input.sources || '').match(/^\[S\d+\][^\n]*/gm) || []).map((line) => /^\[(S\d+)\][^｜]*｜([^｜]*)/.exec(line)).filter(Boolean);
    const mk = (names, use) => {
      const layers = (names || []).map((name) => ({ name, items: [] }));
      refs.forEach((m, k) => { if (layers.length) layers[k % Math.min(use, layers.length)].items.push({ name: (m[2].trim() || m[1]).slice(0, 16), desc: `测试说明 ${m[1]}`, refs: [m[1]] }); });
      const notes = refs.slice(0, 2).map((m) => ({ text: `测试解读：${m[2].trim().slice(0, 20)} 支撑上层`, refs: [m[1]] }));
      notes.push({ text: '没有依据的解读', refs: ['S99999'] });
      return { layers, notes };
    };
    return JSON.stringify({ biz: mk(input.biz, 3), tech: mk(input.tech, 4) });
  }
  if (task === 'pptTranslate') {
    // 测试替身：每两个汉字换成一个英文单词（比原文长，用来触发排版检查），标记与其他字符保留
    const W = ['airport', 'operation', 'data', 'service', 'system', 'platform', 'process', 'quality'];
    const conv = (x) => (/^英文|English/.test(input.to) ? x.replace(/[\u3400-\u9fff]{1,2}/g, (m) => ` ${W[(m.charCodeAt(0) + (m.charCodeAt(1) || 0)) % W.length]} `).replace(/[，、]/g, ', ').replace(/。/g, '. ').replace(/ {2,}/g, ' ').replace(/> /g, '>').trim() : `[${input.to}] ${x}`);
    return JSON.stringify({ t: Object.fromEntries((input.items || []).map((x) => [x.id, (input.terms || []).reduce((t, [a, b]) => t.split(a).join(b), x.text)]).map(([k, v]) => [k, conv(v)])) });
  }
  if (task === 'pptShorten') return JSON.stringify({ t: Object.fromEntries((input.items || []).map((x) => { const words = x.text.replace(/<[^>]*>/g, '').split(' '); let t = ''; for (const w of words) { if ((`${t} ${w}`).trim().length > x.max) break; t = `${t} ${w}`.trim(); } return [x.id, t || words[0].slice(0, x.max)]; })) });
  if (task === 'panoTranslate') return JSON.stringify({ t: Object.fromEntries((input.items || []).map((x) => [x.id, `[${input.to}] ${x.text}`])) });
  if (task === 'speakerNotes') return `这一页讲的是“${input.title || ''}”。`;
  if (task === 'translate') return `[${input.langName}] ${input.text}`;
  if (task === 'ragAnswer') return `根据资料：${(input.contexts || []).map((c, k) => `${c.title} [${k + 1}]`).join('；')}`;
  if (task === 'wikiQuery') return `关于“${input.question}”：\n\n${(input.pages || []).map((p) => `- 见 [[${p.slug}|${p.title}]]`).join('\n')}`;
  const pages = input.pages || [];
  return `# ${(input.file && input.file.name) || ''} · 总结\n\n## 一句话概要\n共 ${pages.length} 页。\n\n## 核心要点\n${pages.slice(0, 8).map((p) => `- ${p.title}`).join('\n')}\n`;
}

module.exports = { AiGateway, TASKS, parseJson, PROMPTS, fakeNotesDraft };
