// 讲解词生成（v3.24）：页面 Markdown → 大模型写初稿并提炼关键词 → 用关键词检索 LLMWiki 炼化结果 → 按“讲解技能”二次加工整合
//
// 讲解技能（套路 / 思路）按 DeepSeek Harness 的技能约定保存为 SKILL.md（见 skillstore.js）：内置几种常用技能（不可改，可复制），
// 自定义技能按分类保存在 数据目录/notes-skills/<分类>/<name>/SKILL.md，界面可新建 / 编辑 / 复制 / 移动分类 / 导入 / 删除。
// 调用方式与 DSH 相同：自动选择时，第一步把技能目录（<available_skills>）交给大模型并提供 `skill` 工具，大模型按页面内容
// 用准确的名字加载技能（runAgent 循环，即 agent-model/agent-loop.cjs 中移植的 DSH ReAct 循环）；用户指定技能时直接放入
// <skill_content>，不经工具。第三步整合时把已加载技能的 <skill_content> 放进对话，按其中的步骤与要求写讲解词。
// 每次生成的过程（初稿、关键词、技能、引用的 Wiki 资料、各步骤的段落）记录在 notes_gen 表；结果写入 slides.notes_ai
// （“生成讲解词”），由用户决定是否采用为修正讲解词；不改动原 PPT。
const path = require('path');
const { ticker } = require('../base/yieldy');
const { track } = require('../base/jobs');
const sk = require('../ai/skillstore');
const agent = require('../agent-model/agent-loop.cjs');

const md = (name, description, whenToUse, meta, body) => sk.skillMd({ name, description, whenToUse, metadata: meta, body });
const BUILTIN_SKILLS = [
  { category: '售前讲解', text: md('case-narration', '讲解解决方案或客户案例：先讲客户的痛点，再讲我们的方案，最后讲效果', '方案介绍、客户案例、成功故事、项目实践、标杆客户', { title: '方案 / 案例讲解', minLen: 200, maxLen: 400, tone: '口语化、自信、面向客户' }, `# 方案 / 案例讲解

按下面三步组织讲解词，每一步一段，层层递进：

## 1. 客户痛点
客户遇到了什么问题：业务上的（效率、成本、体验、合规、增长）或技术上的（系统老旧、数据孤岛、性能、安全）。尽量具体，点出影响与紧迫性，让听众有共鸣。

## 2. 我们的方案
我们怎么解决：用了哪些产品、产品组合或整体解决方案，关键做法与亮点；说明方案为什么对准了上面的痛点。

## 3. 效果与价值
最后的效果：提升了哪些、优化了哪些、节省了哪些。页面或资料里有数据就用数据，没有数据就讲可感知的变化，不要编造数字。

## 要求
- 以页面内容为主，知识库资料只用来补充产品细节、案例与效果数据。
- 痛点要从客户视角讲，方案和效果要和痛点一一对应。` ) },
  { category: '售前讲解', text: md('product-intro', '介绍产品或能力：是什么、能做什么、优势与差异、适用场景', '产品介绍、功能介绍、能力清单、平台架构', { title: '产品介绍', minLen: 180, maxLen: 350, tone: '口语化、专业' }, `# 产品介绍

## 1. 是什么
一句话说清产品 / 能力的定位，解决哪类问题。

## 2. 能做什么
核心功能与关键能力，按页面上的顺序讲，挑最重要的三到五点。

## 3. 优势与差异
与常见做法或同类产品相比的优势，用事实说话。

## 4. 适用场景
典型客户与使用场景，最好举一个例子。` ) },
  { category: '通用讲解', text: md('data-insight', '图表、数据、分析结论类页面：结论先行，再用数据支撑', '图表页、数据分析、经营分析、对比分析、趋势', { title: '数据 / 结论页', minLen: 150, maxLen: 300, tone: '简洁、有条理' }, `# 数据 / 结论页

## 1. 核心结论
先说这页最重要的一个结论。

## 2. 数据支撑
引用页面上的关键数字与对比，说明数字的含义，不要逐个念数。

## 3. 原因分析
为什么会这样，主要的驱动因素。

## 4. 下一步
基于结论的建议或行动。` ) },
  { category: '通用讲解', text: md('general-narration', '一般内容页：点题、分点讲解、承上启下', '其他技能都不合适的一般内容页', { title: '通用讲解', minLen: 150, maxLen: 300, tone: '口语化、条理清楚' }, `# 通用讲解

## 1. 点题
一句话说明这一页讲什么。

## 2. 分点讲解
按页面内容的顺序逐点讲清楚，每点一两句话。

## 3. 承上启下
一句话总结并自然过渡到下一页。` ) },
  { category: '通用讲解', text: md('transition-page', '封面、目录、章节过渡页：简短的开场或过渡', '封面、目录、章节页、过渡页、致谢页', { title: '封面 / 目录 / 过渡页', minLen: 40, maxLen: 120, tone: '简短、自然' }, `# 封面 / 目录 / 过渡页

## 1. 开场或过渡
简短说明接下来要讲什么、为什么重要；封面页可以先问候和自我介绍，目录页概括几部分内容，致谢页简短收尾。` ) },
];

const DEFAULT_NOTES_GEN = { defaultSkill: 'auto', useWiki: true, wikiTop: 6 };
const FALLBACK_SKILL = 'general-narration';

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
/** 技能正文中的讲解步骤：编号的二级标题（## 1. 客户痛点） */
const stepsOf = (body) => [...String(body || '').matchAll(/^##\s*\d+\s*[.、．)）]\s*(.+?)\s*$/gm)].map((m) => m[1]).slice(0, 10);
/** 界面用的技能摘要 */
const view = (s) => ({ name: s.name, title: (s.metadata && s.metadata.title) || s.name, description: s.description, whenToUse: s.whenToUse, category: s.category, builtin: !!s.builtin, modified: !!s.modified, modelInvocable: s.modelInvocable, userInvocable: s.userInvocable, steps: stepsOf(s.body), minLen: Number(s.metadata && s.metadata.minLen) || null, maxLen: Number(s.metadata && s.metadata.maxLen) || null, tone: (s.metadata && s.metadata.tone) || '', path: s.path || null, mtime: s.mtime || null });

const DRAFT_SYSTEM = '你是资深售前讲解教练，正在为一页幻灯片准备讲解词。第一步：判断这一页适合哪个讲解技能，用 skill 工具按准确的名字加载它（对话里已经有 <skill_content> 时直接用它，不要再加载）。第二步：只依据页面内容写一段讲解初稿（100~250 字，口语化，不要编造），并提炼用于检索企业知识库的关键词 5~10 个（产品 / 方案名、客户或行业、业务问题、技术术语、指标；中英文都可以；不要“概述”“介绍”这类空词）。最后只输出 JSON：{"draft":"初稿","keywords":["关键词"],"skill":"采用的技能名"}';

class NotesGen {
  constructor(svc) {
    this.svc = svc; this.job = null;
    this.skills = new sk.SkillStore({ root: path.join(svc.dataDir, 'notes-skills'), builtin: BUILTIN_SKILLS, log: svc.log });
  }

  cfg() { return { ...DEFAULT_NOTES_GEN, ...(this.svc.config.notesGen || {}) }; }
  db() {
    const db = this.svc.store.db;
    if (!this.ready) {
      db.exec('CREATE TABLE IF NOT EXISTS notes_gen (id INTEGER PRIMARY KEY AUTOINCREMENT, slide_id INTEGER, file_id INTEGER, idx INTEGER, skill TEXT, skill_title TEXT, pick TEXT, keywords TEXT, sources TEXT, draft TEXT, sections TEXT, result TEXT, extra TEXT, model TEXT, ms INTEGER, at INTEGER)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_notes_gen_slide ON notes_gen(slide_id, id)');
      this.ready = true;
    }
    return db;
  }

  // ---------- 讲解技能 ----------
  state() {
    const c = this.cfg();
    const { skills, bad } = this.skills.scan();
    return { skills: skills.map(view), bad, categories: this.skills.categories(), root: this.skills.root, defaultSkill: c.defaultSkill, useWiki: c.useWiki !== false, wikiTop: c.wikiTop, job: this.jobState() };
  }
  skillGet(name) { const s = this.skills.load(name); if (!s) throw new Error('技能不存在'); return { ...view(s), text: sk.skillMd(s), body: s.body, metadata: s.metadata }; }
  setConfig(patch = {}) {
    const c = this.cfg();
    const next = { ...c };
    if ('defaultSkill' in patch) { const n = String(patch.defaultSkill || 'auto'); const s = n !== 'auto' && this.skills.load(n); next.defaultSkill = s && s.userInvocable ? n : 'auto'; }
    if ('useWiki' in patch) next.useWiki = !!patch.useWiki;
    if ('wikiTop' in patch) next.wikiTop = Math.max(1, Math.min(20, Math.round(Number(patch.wikiTop) || 6)));
    delete next.styles; // v3.24 开发中的旧字段
    this.svc.setConfig({ notesGen: next });
    return this.state();
  }
  /** 新技能的模板（名字不重复） */
  skillTemplate(category = '我的技能') {
    const names = new Set(this.skills.list().map((x) => x.name));
    let n = 'my-narration'; let k = 2;
    while (names.has(n)) n = `my-narration-${k++}`;
    return { category, text: md(n, '一句话说明这个讲解技能做什么', '适用的页面类型或场景', { title: '我的讲解技能', minLen: 150, maxLen: 300, tone: '口语化' }, '# 我的讲解技能\n\n## 1. 第一步\n说明这一步讲什么。\n\n## 2. 第二步\n说明这一步讲什么。\n\n## 要求\n- 以页面内容为主，不要编造。') };
  }
  /** 保存：text = 完整 SKILL.md（源码编辑），或 fields = { name, description, whenToUse, metadata, body, modelInvocable, userInvocable }（表单编辑） */
  skillSave({ text, fields, category, orig = null }) {
    const s = this.skills.save({ text: text != null ? text : sk.skillMd(fields || {}), category, orig });
    const c = this.cfg();
    if (orig && orig !== s.name && c.defaultSkill === orig) this.svc.setConfig({ notesGen: { ...c, defaultSkill: s.name } });
    this.svc.log.info(`[讲解词] 保存技能 ${s.category}/${s.name}「${view(s).title}」（${stepsOf(s.body).join(' → ') || '无编号步骤'}）`);
    return this.skillGet(s.name);
  }
  skillCopy(name, category) { const s = this.skills.copy(name, category); this.svc.log.info(`[讲解词] 复制技能 ${name} → ${s.category}/${s.name}`); return this.skillGet(s.name); }
  skillDelete(name) {
    const s = this.skills.load(name);
    if (!s) throw new Error('技能不存在');
    if (s.builtin) throw new Error('内置技能不能删除');
    this.svc.trash.put({ kind: 'notesSkill', title: `${view(s).title}（${s.name}）`, detail: `分类：${s.category}`, files: [s.dir] });
    this.skills.removeDir(s.dir); // 只清理空的分类文件夹（技能文件夹已移到回收站）
    const c = this.cfg();
    if (c.defaultSkill === name) this.svc.setConfig({ notesGen: { ...c, defaultSkill: 'auto' } });
    this.svc.log.info(`[讲解词] 删除技能 ${name}`);
    return this.state();
  }
  /** 恢复内置：把修改过的内容移到回收站，重新使用程序自带的版本 */
  skillRestore(name) {
    const s = this.skills.load(name);
    if (!s || !s.builtin) throw new Error('只有内置技能可以恢复');
    if (s.modified) {
      this.svc.trash.put({ kind: 'notesSkill', title: `${view(s).title}（${s.name}，修改过的内置技能）`, detail: `分类：${s.category}`, files: [s.dir] });
      this.skills.removeDir(s.dir);
      this.svc.log.info(`[讲解词] 恢复内置技能 ${name}`);
    }
    return this.skillGet(name);
  }
  async skillImport(file, category) { const s = await this.skills.importFile(file, category); this.svc.log.info(`[讲解词] 导入技能 ${file} → ${s.category}/${s.name}`); return this.skillGet(s.name); }

  // ---------- 生成 ----------
  /** 一页的输入：Markdown（解析文件中该页的内容）为主，没有时用标题 + 正文 */
  slideInput(slideId) {
    const s = this.svc.store.getSlide(slideId, false);
    if (!s) throw new Error('页面不存在');
    const f = this.svc.store.getFile(s.file_id);
    // 解析 Markdown 中的 HTML 标注（如 <sub>白底</sub>）去掉标签只留文字
    const mdText = (String(s.md || '').trim() || `# ${s.title || ''}\n${s.text || ''}`).replace(/<\/?[a-z][^>]*>/gi, '');
    const total = this.svc.store.db.prepare('SELECT COUNT(*) n FROM slides WHERE file_id = ?').get(s.file_id).n;
    return { s, f, md: mdText.slice(0, 6000), notes: String(s.notes_orig || s.notes || '').slice(0, 1500), total };
  }
  pageText({ f, s, total, md: mdText, notes }, extra) {
    return `文件：${f.name}（第 ${s.idx} / ${total} 页）\n标题：${s.title || ''}\n\n# 页面内容（Markdown）\n${mdText}\n${notes ? `\n# 原讲解词（可参考）\n${notes}\n` : ''}${extra ? `\n# 补充要求\n${extra}\n` : ''}`;
  }

  /**
   * 第一步：初稿 + 关键词 + 选择技能。大模型接口（及测试替身）按 DSH 的方式走 runAgent + skill 工具：
   * 自动时把 <available_skills> 目录放进对话，由大模型调用 skill 工具加载；用户指定时直接放入 <skill_content>。
   * 脚本引擎不支持工具调用：把目录 / 技能内容写进 notesDraft 提示词，由脚本选择。
   */
  async draft(inp, { chosen, extra, signal, step }) {
    const ai = this.svc.ai;
    const e = ai.engine();
    if (!e.ok) throw new Error(`生成讲解词需要大模型：${e.reason}`);
    const catalog = chosen ? null : this.skills.modelCatalog();
    if (catalog && !catalog.length) throw new Error('没有可供大模型选择的讲解技能，请在技能管理中启用或指定一个技能');
    let loaded = chosen || null; let text = ''; let model = e.model;
    if (e.engine === 'script') {
      const r = await ai.require('notesDraft', { fileName: inp.f.name, idx: inp.s.idx, total: inp.total, title: inp.s.title, md: inp.md, notes: inp.notes, extra, catalog: catalog ? sk.renderCatalog(catalog) : '', skillContent: chosen ? sk.renderSkillContent(chosen) : '', skillName: chosen ? chosen.name : '' }, { signal });
      text = r.text; model = r.model;
    } else {
      const tool = agent.defineTool({
        ...sk.SKILL_TOOL,
        execute: async (args) => {
          const n = String((args && args.name) || '').trim();
          const s = this.skills.load(n, { forModel: true });
          if (!s) return { content: `没有名为「${n}」的技能。可用的技能：${this.skills.modelCatalog().map((x) => x.name).join('、')}`, isError: true };
          loaded = s;
          step('skill', `大模型加载了技能「${view(s).title}」（${s.name}）`, { skill: s.name });
          return { content: sk.renderSkillContent(s), meta: { name: s.name } };
        },
      });
      const user = `${catalog ? sk.renderCatalog(catalog) : sk.renderSkillContent(chosen)}\n\n${this.pageText(inp, extra)}`;
      const fakeStep = async ({ messages }) => {
        const asked = messages.some((m) => m.toolCalls && m.toolCalls.some((x) => x.name === 'skill'));
        const d = require('../ai/ai').fakeNotesDraft({ title: inp.s.title, md: inp.md, skillName: chosen ? chosen.name : '' });
        if (catalog && !asked) return { text: '', toolCalls: [{ id: `fake-skill-${Date.now()}`, name: 'skill', arguments: JSON.stringify({ name: d.skill }) }] };
        return { text: JSON.stringify(d), toolCalls: [] };
      };
      const res = await agent.runAgent({
        system: DRAFT_SYSTEM, messages: [{ role: 'user', text: user }], tools: [tool], maxSteps: 4, signal,
        step: async ({ system, messages, tools, signal: sg, onDelta }) => {
          const r = await ai.agentStep({ system, messages, tools, signal: sg, onDelta, timeoutMs: 120000, label: '生成讲解词·初稿与关键词', fakeStep });
          if (!r.ok) throw Object.assign(new Error(r.error || '大模型请求失败'), { code: r.code });
          if (r.model) model = r.model;
          return { text: r.text || '', toolCalls: r.toolCalls || [], usage: r.usage, ms: r.ms, model: r.model };
        },
      });
      if (res.reason === 'cancelled') throw new Error('已中止');
      if (res.reason === 'error') throw new Error(`生成讲解词·初稿与关键词失败：${res.error}`);
      text = res.text || '';
    }
    const dj = ai.parseJson(text) || {};
    const draft = String(dj.draft || (dj.keywords ? '' : text) || '').trim();
    const keywords = [...new Set((Array.isArray(dj.keywords) ? dj.keywords : []).map((x) => String(x).trim()).filter((x) => x.length >= 2))].slice(0, 12);
    let pick = chosen ? 'user' : loaded ? 'tool' : 'reply';
    if (!loaded) loaded = this.skills.load(String(dj.skill || dj.style || ''), { forModel: true });
    if (!loaded) { loaded = this.skills.load(FALLBACK_SKILL); pick = 'fallback'; }
    return { draft, keywords, skill: loaded, pick, model };
  }

  /**
   * 生成一页的讲解词：
   * ① 初稿 + 关键词 + 讲解技能（见 draft）；
   * ② 用关键词检索 LLMWiki 炼化结果（资料页的概要与要点）；
   * ③ notesCompose：把技能的 <skill_content> 放进对话，按其中的步骤整合页面内容、初稿与 Wiki 资料（每步一段）。
   */
  async generate(slideId, { skill = null, useWiki = null, extra = '', signal = null, onStep = null } = {}) {
    const t0 = Date.now();
    const c = this.cfg();
    const step = (k, text, data) => { if (onStep) onStep({ k, text, ...(data || {}) }); };
    const inp = this.slideInput(slideId);
    const { s, f } = inp;
    const want = skill || c.defaultSkill || 'auto';
    const chosen = want === 'auto' ? null : this.skills.load(want);
    if (want !== 'auto' && !chosen) throw new Error(`讲解技能「${want}」不存在`);
    const wantWiki = useWiki == null ? c.useWiki !== false : !!useWiki;
    // ①
    step('draft', chosen ? `按技能「${view(chosen).title}」把页面内容发给大模型，生成初稿与关键词…` : '把页面内容与技能目录发给大模型，选择讲解技能并生成初稿与关键词…');
    const d = await this.draft(inp, { chosen, extra, signal, step });
    const sv = view(d.skill);
    step('draft-done', `初稿 ${d.draft.length} 字，关键词 ${d.keywords.length} 个，技能「${sv.title}」${{ user: '', tool: '（大模型选择）', reply: '（大模型选择）', fallback: '（未选出，用通用讲解）' }[d.pick]}`, { draft: d.draft, keywords: d.keywords, skill: sv.name });
    if (signal && signal.aborted) throw new Error('已中止');
    // ②
    let sources = [];
    if (wantWiki && d.keywords.length && this.svc.wiki) {
      step('wiki', `用关键词检索 LLMWiki：${d.keywords.slice(0, 6).join('、')}…`);
      try {
        const hits = await this.svc.wiki.retrieve([s.title, ...d.keywords].join(' '), Math.max(c.wikiTop || 6, 1) + 2);
        sources = hits.filter((h) => h.file_id !== s.file_id || hits.length <= 2).slice(0, c.wikiTop || 6)
          .map((h) => ({ slug: h.slug, title: h.title, file_id: h.file_id, summary: clip(h.summary, 160), points: (h.points || []).slice(0, 6).map((p) => clip(p, 80)) }));
      } catch (e) { this.svc.log.warn('[讲解词] 检索 LLMWiki 失败', e); }
      step('wiki-done', sources.length ? `找到 ${sources.length} 份相关 Wiki 资料` : 'LLMWiki 中没有找到相关资料（只按页面内容整合）', { sources });
    } else step('wiki-done', wantWiki ? '没有关键词，跳过 LLMWiki 检索' : '未使用 LLMWiki 资料', { sources });
    if (signal && signal.aborted) throw new Error('已中止');
    // ③
    step('compose', `按技能「${sv.title}」整合${sv.steps.length ? '：' + sv.steps.join(' → ') : ''}…`);
    const r = await this.svc.ai.require('notesCompose', { fileName: f.name, idx: s.idx, total: inp.total, title: s.title, md: inp.md, draft: d.draft, keywords: d.keywords, sources, skillContent: sk.renderSkillContent(d.skill), skill: { name: sv.name, title: sv.title, steps: sv.steps, minLen: sv.minLen, maxLen: sv.maxLen, tone: sv.tone }, extra }, { signal });
    const rj = this.svc.ai.parseJson(r.text);
    let sections = rj && Array.isArray(rj.sections) ? rj.sections.map((x) => ({ step: clip(x.step || x.title, 30), text: String(x.text || '').trim() })).filter((x) => x.text) : [];
    let result = String((rj && (rj.notes || rj.text)) || '').trim();
    if (!result && sections.length) result = sections.map((x) => x.text).join('\n');
    if (!result) result = String(r.text || '').trim();
    if (!sections.length) sections = [{ step: sv.steps[0] || sv.title, text: result }];
    const used = rj && Array.isArray(rj.sources) ? rj.sources.map(String) : [];
    const ms = Date.now() - t0;
    this.svc.store.setSlideUser(slideId, { notes_ai: result });
    const id = Number(this.db().prepare('INSERT INTO notes_gen (slide_id, file_id, idx, skill, skill_title, pick, keywords, sources, draft, sections, result, extra, model, ms, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(slideId, s.file_id, s.idx, sv.name, sv.title, d.pick, JSON.stringify(d.keywords), JSON.stringify(sources.map((x) => ({ ...x, used: used.includes(x.slug) }))), d.draft, JSON.stringify(sections), result, String(extra || ''), r.model, ms, Date.now()).lastInsertRowid);
    this.svc.log.info(`[讲解词] 生成：${f.name} 第 ${s.idx} 页，技能「${sv.title}」（${sv.name}，${d.pick}），关键词 ${d.keywords.length} 个，Wiki 资料 ${sources.length} 份，${result.length} 字（${r.model}，${ms}ms）`);
    if (this.svc.last) this.svc.last.save('notes', { slideId, skill, useWiki, extra }, id);
    step('done', `完成：${result.length} 字`);
    return this.record(id);
  }

  record(id) {
    const r = this.db().prepare('SELECT * FROM notes_gen WHERE id = ?').get(id);
    if (!r) return null;
    return { id: r.id, slideId: r.slide_id, fileId: r.file_id, idx: r.idx, skill: r.skill, skillTitle: r.skill_title, pick: r.pick, keywords: J(r.keywords, []), sources: J(r.sources, []), draft: r.draft, sections: J(r.sections, []), text: r.result, extra: r.extra, model: r.model, ms: r.ms, at: r.at };
  }
  /** 某页最近几次生成的记录（最新在前） */
  history(slideId, limit = 10) { return this.db().prepare('SELECT id FROM notes_gen WHERE slide_id = ? ORDER BY id DESC LIMIT ?').all(slideId, limit).map((r) => this.record(r.id)); }

  // ---------- 整份文件批量生成（逐页依次进行，可中止） ----------
  jobState() { const j = this.job; return j ? { fileId: j.fileId, fileName: j.fileName, done: j.done, total: j.total, failed: j.failed, current: j.current, started: j.started, paused: !!(j.h && j.h.paused), cancelling: !!j.cancel, eta: { elapsed: Date.now() - j.started, remainingMs: j.done ? Math.round(((Date.now() - j.started) / j.done) * (j.total - j.done)) : null } } : null; }
  emit(extra = {}) { this.svc.emit('notesGen', { job: this.jobState(), ...extra }); }
  /** 同步检查并登记任务（重复启动、没有页面等错误直接抛出），返回整份生成的 Promise */
  generateFile(fileId, { skill = null, useWiki = null, extra = '', skipExisting = false, ids = null, reuse = false } = {}) {
    if (this.job) throw new Error('正在为「' + this.job.fileName + '」生成讲解词，请等待完成或中止');
    const f = this.svc.store.getFile(fileId);
    if (!f) throw new Error('文件不存在');
    let slides = this.svc.store.db.prepare('SELECT id, idx, title, notes_ai FROM slides WHERE file_id = ? ORDER BY idx').all(fileId);
    if (Array.isArray(ids) && ids.length) { const want = new Set(ids.map(Number)); slides = slides.filter((x) => want.has(x.id)); }
    if (skipExisting) slides = slides.filter((x) => !String(x.notes_ai || '').trim());
    // v3.39 内容、技能与要求都没变的页面沿用上次的结果；全部都没变时不启动任务
    let kept = 0, keptAt = 0;
    if (reuse && this.svc.last) slides = slides.filter((x) => { const l = String(x.notes_ai || '').trim() && this.svc.last.find('notes', { slideId: x.id, skill, useWiki, extra }); if (l) { kept++; keptAt = Math.max(keptAt, l.at); } return !l; });
    if (!slides.length && kept) return { reused: kept, at: keptAt };
    if (!slides.length) throw new Error('没有需要生成讲解词的页面');
    const abort = new AbortController();
    this.job = { fileId, fileName: f.name, done: 0, total: slides.length, failed: 0, current: null, started: Date.now(), cancel: false, abort };
    if (skill && skill !== 'auto' && !this.skills.load(skill)) { this.job = null; throw new Error(`讲解技能「${skill}」不存在`); }
    const j = this.job;
    j.h = track(this.svc, 'notesGen', { title: f.name, total: slides.length, args: { fileId, opts: { skill, useWiki, extra, ids: slides.map((x) => x.id) } }, onStop: () => { j.cancel = true; try { abort.abort(); } catch { /* ignore */ } this.emit(); }, onPause: () => this.emit() });
    this.svc.log.info(`[讲解词] 整份生成开始：${f.name}，${slides.length} 页`);
    this.emit();
    return this.runFile(f, slides, { skill, useWiki, extra });
  }
  async runFile(f, slides, { skill, useWiki, extra }) {
    const fileId = f.id; const abort = this.job.abort;
    const results = [];
    const tk = ticker();
    try {
      for (const sl of slides) {
        if (!(await this.job.h.gate()) || this.job.cancel) break;
        this.job.current = { slideId: sl.id, idx: sl.idx, title: sl.title };
        this.emit();
        try {
          const r = await this.generate(sl.id, { skill, useWiki, extra, signal: abort.signal, onStep: (x) => this.emit({ step: { slideId: sl.id, idx: sl.idx, ...x } }) });
          results.push({ slideId: sl.id, idx: sl.idx, ok: true, id: r.id, skill: r.skillTitle, chars: r.text.length });
        } catch (e) {
          if (this.job.cancel) break;
          this.job.failed++;
          results.push({ slideId: sl.id, idx: sl.idx, ok: false, error: e.message });
          this.svc.log.warn(`[讲解词] ${f.name} 第 ${sl.idx} 页生成失败：${e.message}`);
          if (/需要大模型|未配置|API Key/.test(e.message)) break; // 大模型不可用：后面的页也不会成功
        }
        this.job.done++;
        this.job.h.update(this.job.done, this.job.total, `第 ${sl.idx} 页`);
        this.emit();
        const p = tk(); if (p) await p;
      }
    } finally {
      const j = this.job;
      this.job = null;
      const summary = { fileId, fileName: f.name, total: j.total, done: results.filter((x) => x.ok).length, failed: j.failed, cancelled: !!j.cancel, ms: Date.now() - j.started };
      this.svc.log.info(`[讲解词] 整份生成${summary.cancelled ? '已中止' : '结束'}：${f.name}，成功 ${summary.done} / ${summary.total} 页，失败 ${summary.failed}`);
      j.h.finish(j.cancel ? 'stopped' : summary.done || !j.failed ? 'done' : 'failed', { error: summary.done || j.cancel ? '' : (results.find((x) => x.error) || {}).error || '', note: `成功 ${summary.done} 页${j.failed ? `，失败 ${j.failed} 页` : ''}` });
      this.emit({ finished: summary, results });
    }
    return results;
  }
  cancel() { if (this.job) { if (this.job.h.stop) this.job.h.stop(); else { this.job.cancel = true; this.job.abort.abort(); this.emit(); } } return this.jobState(); }
}

module.exports = { NotesGen, BUILTIN_SKILLS, DEFAULT_NOTES_GEN, stepsOf };
