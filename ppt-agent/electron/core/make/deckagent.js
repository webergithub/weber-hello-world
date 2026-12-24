'use strict';
// AI 智能生成 PPT（v3.18）：PPT_Agent 的大模型 + LLMWiki 炼丹库（资料概要 / 要点）+ 解析出的页面库（Markdown / 全文检索），
// 按“PPT Skill”（生成规则）规划出一份新 PPT 的大纲，并为每一页从资料库中挑选最合适的原始页面；
// 用户在界面上调整（换页 / 删除 / 排序）后用 generateDeck 生成新 PPT（只复用已有页面，原文件不改）。
// 流程（每一步都推送到界面的“生成过程”）：理解需求 → 查 Wiki 资料 → 检索页面 → 大模型规划 → 校验与补全。
// PPT Skill：SKILL.md 格式（YAML front matter：name / description，正文为规则），内置一个“通用汇报”自动装载；
// 用户的 Skill 保存在 数据目录/ppt-skills/<id>/SKILL.md，可新建、编辑、复制、导入（.md 或含 SKILL.md 的 .skill / .zip）、删除。
const fs = require('fs');
const path = require('path');
const { track } = require('../base/jobs');
const { ticker } = require('../base/yieldy');

const BUILTIN = [{
  id: 'builtin-report', builtin: true, name: '通用汇报 PPT（内置）',
  description: '工作汇报 / 方案介绍类 PPT：封面 → 目录 → 背景与目标 → 现状与问题 → 方案 / 做法 → 成效与数据 → 计划 → 总结',
  body: `# 通用汇报 PPT

## 结构
1. 封面：主题名称（优先选资料中的封面页 / 标题页）
2. 目录：列出 3~6 个章节（有目录页就用目录页）
3. 背景与目标：为什么做、要达到什么
4. 现状与问题：数据、痛点、对比
5. 方案 / 做法：架构、流程、关键措施（可多页）
6. 成效与数据：KPI、图表、案例
7. 下一步计划：时间线 / 路线图 / 里程碑
8. 总结：要点回顾（有“谢谢 / 总结”页可放最后）

## 规则
- 页数：按用户要求；未说明时 8~15 页
- 每页只放一个主题；同一内容有白底 / 黑底两个版本时只选一个，并与多数页面的底色保持一致
- 优先选标题清楚、内容完整、带讲解词的页面；不要选“PowerPoint 演示文稿”“单击此处添加标题”等空白模板页
- 同一份资料的连续几页能讲清一个章节时，可以连续选用
- 找不到合适页面的章节，在 purpose 中写明缺什么内容，slide 留空
`,
}];

// v3.26 业界流行的方法（PPT Master、金字塔原理、咨询报告、故事线、断言—证据、教学、简报、路演、发布展示）也作为内置 PPT Skill
{
  const sk = require('../ai/skillstore');
  for (const b of require('./pptmethods').BUILTIN_METHOD_SKILLS) {
    const p = sk.parseSkillMd(b.text);
    const title = (p.metadata && p.metadata.title) || p.fm.name;
    BUILTIN.push({ id: `builtin-${p.fm.name}`, builtin: true, name: `${title}（内置）`, description: p.fm.description, body: `${p.body}\n\n## 用于挑选页面时\n- 按上面的方法确定章节顺序与每页要讲的结论，再为每页挑选最合适的原始页面；找不到合适页面的，在 purpose 中写明缺什么内容，slide 留空。\n- 不要选“PowerPoint 演示文稿”“单击此处添加标题”等空白模板页；同一内容有白底 / 黑底两个版本时只选一个。\n`, source: p.metadata && p.metadata.source, license: p.metadata && p.metadata.license });
  }
}

// v3.33 HW PPT 风格：智能生成只挑选原有页面（不重画版面），这里用它的结构与写法要求；按这个风格重新绘制版面用“LLMWiki 问答与工作 → 工作”
{
  const sk = require('../ai/skillstore');
  const p = sk.parseSkillMd(require('./pptstyle').BUILTIN_STYLE_SKILLS[0].text);
  const cut = (n) => (p.body.match(new RegExp(`## ${n}\\. [\\s\\S]*?(?=\\n## |$)`)) || [''])[0].trim();
  BUILTIN.push({ id: 'builtin-hwppt', builtin: true, name: `${p.metadata.title}（内置）`, description: '标题写结论、每页一句摘要、数据优先用图表、来源写备注；智能生成按它挑选原有页面，不改页面外观', body: `# ${p.metadata.title}\n\n${[1, 2, 3, 4].map(cut).join('\n\n')}\n\n## 用于挑选页面时\n- 每页只选一个结论；优先选有图表、关键数字、分层图、时间轴、对比表的页面，少选整页文字的页面。\n- 整份尽量选同一底色（白底优先）、配色接近的页面；同一内容有白底 / 黑底两个版本时选白底。\n- 找不到合适页面的章节，在 purpose 中写明缺什么内容，slide 留空。\n` });
}

const SKILL_TEMPLATE = `---
name: 我的 PPT Skill
description: 一句话说明这个 Skill 适合生成什么样的 PPT
---
# 我的 PPT Skill

## 结构
1. 封面
2. ……

## 规则
- 页数：
- 风格 / 底色：
- 其他要求：
`;

const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const safeId = (s) => String(s || '').replace(/[^\w一-龥-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || `skill-${Date.now()}`;

/** 解析 SKILL.md：front matter（name / description）+ 正文 */
function parseSkill(text) {
  const m = String(text || '').match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  const fm = m ? m[1] : '';
  const field = (k) => ((fm.match(new RegExp(`^${k}\\s*:\\s*(.*)$`, 'm')) || [])[1] || '').trim().replace(/^["']|["']$/g, '');
  return { name: field('name'), description: field('description'), body: (m ? m[2] : String(text || '')).trim() };
}
const skillText = (s) => `---\nname: ${s.name}\ndescription: ${s.description || ''}\n---\n${s.body}\n`;

class DeckAgent {
  constructor(service) { this.svc = service; this.job = null; this.feed = []; this.seq = 0; }
  get dir() { return path.join(this.svc.dataDir, 'ppt-skills'); }
  cfg() { return { skill: 'builtin-report', ...(this.svc.config.deck || {}) }; }

  // ---------- PPT Skill ----------
  skills() {
    const out = BUILTIN.map((s) => ({ ...s, path: null, modified: false }));
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { /* 还没有自定义 Skill */ }
    for (const id of names.sort()) {
      const f = path.join(this.dir, id, 'SKILL.md');
      if (!fs.existsSync(f)) continue;
      try { const p = parseSkill(fs.readFileSync(f, 'utf8')); const st = fs.statSync(f); const mtime = Math.round(st.mtimeMs);
        // v3.33 与内置 id 相同的文件 = 用户修改过的内置 Skill（正文为空时仍用内置）
        const bi = out.findIndex((x) => x.id === id && x.builtin);
        if (bi >= 0) { if (p.body) out[bi] = { ...out[bi], modified: true, name: p.name || out[bi].name, description: p.description, body: p.body, path: f, mtime }; continue; }
        out.push({ id, builtin: false, name: p.name || id, description: p.description, body: p.body, path: f, mtime }); } catch { /* ignore */ }
    }
    const cur = this.cfg().skill;
    return out.map((s) => ({ ...s, active: s.id === cur }));
  }
  skill(id) { const all = this.skills(); return all.find((s) => s.id === id) || all.find((s) => s.active) || all[0]; }
  setActive(id) { if (!this.skills().some((s) => s.id === id)) throw new Error('Skill 不存在'); this.svc.setConfig({ deck: { ...this.cfg(), skill: id } }); return this.skills(); }
  /** 新建 / 保存：{ id?, name, description, body } 或 { id?, text }（完整 SKILL.md） */
  saveSkill(s = {}) {
    let p = s.text ? parseSkill(s.text) : { name: s.name, description: s.description, body: s.body };
    if (!String(p.name || '').trim()) throw new Error('请填写 Skill 名称');
    if (!String(p.body || '').trim()) throw new Error('Skill 内容不能为空');
    if (s.id && !this.skills().some((x) => x.id === s.id)) throw new Error('Skill 不存在');
    let id = s.id || safeId(p.name);
    if (!s.id && BUILTIN.some((b) => b.id === id)) id = `${id}-2`;
    if (!s.id) { let k = 2; const base = id; while (fs.existsSync(path.join(this.dir, id))) id = `${base}-${k++}`; }
    fs.mkdirSync(path.join(this.dir, id), { recursive: true });
    fs.writeFileSync(path.join(this.dir, id, 'SKILL.md'), skillText({ name: p.name.trim(), description: String(p.description || '').trim(), body: p.body.trim() }), 'utf8');
    this.svc.log.info(`[智能生成] 保存 PPT Skill：${p.name}（${id}）`);
    return this.skills().find((x) => x.id === id);
  }
  copySkill(id) { const s = this.skill(id); return this.saveSkill({ name: `${s.name.replace(/（内置）$/, '')} 副本`, description: s.description, body: s.body }); }
  deleteSkill(id) {
    if (BUILTIN.some((b) => b.id === id)) throw new Error('内置 Skill 不能删除');
    const s = this.skills().find((x) => x.id === id);
    if (!s) throw new Error('Skill 不存在');
    this.svc.trash.put({ kind: 'deckSkill', title: s.name, detail: s.description || '', files: [path.join(this.dir, id)] });
    if (this.cfg().skill === id) this.svc.setConfig({ deck: { ...this.cfg(), skill: BUILTIN[0].id } });
    return this.skills();
  }
  /** 恢复内置：把修改过的内容移到回收站，重新使用程序自带的版本 */
  restoreSkill(id) {
    const s = this.skills().find((x) => x.id === id);
    if (!s || !s.builtin) throw new Error('只有内置 Skill 可以恢复');
    if (s.modified) {
      this.svc.trash.put({ kind: 'deckSkill', title: `${s.name}（修改过的内置 Skill）`, detail: s.description || '', files: [path.join(this.dir, id)] });
      this.svc.log.info(`[智能生成] 恢复内置 PPT Skill：${id}`);
    }
    return this.skills().find((x) => x.id === id);
  }
  /** 导入：.md（SKILL.md）或 .skill / .zip（其中的 SKILL.md） */
  async importSkill(file) {
    let text = '';
    if (/\.(skill|zip)$/i.test(file)) {
      const zip = await require('../base/zip').openZip(file);
      try { const n = zip.names().find((x) => /(^|\/)SKILL\.md$/i.test(x)); if (!n) throw new Error('压缩包中没有 SKILL.md'); text = await zip.text(n); } finally { zip.close(); }
    } else text = fs.readFileSync(file, 'utf8');
    const p = parseSkill(text);
    if (!p.name) p.name = path.basename(file).replace(/\.(md|skill|zip)$/i, '');
    return this.saveSkill(p);
  }
  template() { return SKILL_TEMPLATE; }

  // ---------- 生成过程 ----------
  step(level, kind, text, extra = {}) {
    this.feed.push({ seq: ++this.seq, at: Date.now(), level, kind, text, detail: extra.detail || '', ms: extra.ms || null });
    if (this.feed.length > 200) this.feed.splice(0, this.feed.length - 200);
    this.svc.log[level === 'error' ? 'warn' : 'info'](`[智能生成] ${text}`);
    this.emit();
  }
  emit() { this.svc.emit('deck', this.state()); }
  state() { return { job: this.job ? { started: this.job.started, label: this.job.h && this.job.h.status === 'paused' ? `已暂停：${this.job.label}` : this.job.label, paused: !!(this.job.h && this.job.h.paused), cancelling: !!this.job.cancel } : null, feed: this.feed.slice(-200) }; }
  cancel() { if (this.job && this.job.h.stop) this.job.h.stop(); else this.cancelNow(); return this.state(); }
  cancelNow() { if (this.job && !this.job.cancel) { this.job.cancel = true; this.job.label = '正在中止…'; try { this.job.abort.abort(); } catch { /* ignore */ } this.step('warn', 'cancel', '收到中止请求'); } return this.state(); }

  /** 候选页面的界面行（与 smartCandidates 相同的字段） */
  view(s, f, score = 0) {
    return { id: s.id, file_id: s.file_id, fileName: f.name, filePath: f.path, idx: s.idx, title: s.title, theme: s.theme, thumb: s.thumb, bg: s.bg, text: clip(s.text, 300), notes: s.notes ? clip(s.notes, 200) : '', has_video: s.has_video, score: Math.round(score * 1000) / 1000, sim: 1, kind: f.kind || 'ppt' };
  }

  /**
   * 规划：desc = 用户需求；opts = { skillId, pages（目标页数，0 = 按 Skill）, theme（any / light / dark） }
   * 返回 { title, rows（每行一页：section / title / purpose / items[0] 为选中页，其余为可替换的页）, sources（引用的 Wiki 资料）, ... }
   */
/** v3.40 同类 PPT 的常见故事线（写作经验） */
  story(need) { try { return this.svc.craft.storyText(this.svc.craft.storyline(need)); } catch (e) { this.svc.log.warn(`[写作经验] 读取故事线失败：${e.message}`); return ''; } }
  async plan(desc, opts = {}) {
    if (this.job) throw new Error('正在生成中');
    const need = String(desc || '').trim();
    if (!need) throw new Error('请描述要生成的 PPT');
    const e = this.svc.ai.engine();
    if (!e.ok) throw new Error(`智能生成需要大模型：${e.reason || '请在“设置 → PPT_Agent”中配置并允许连接内网大模型'}`);
    const t0 = Date.now();
    const skill = this.skill(opts.skillId || this.cfg().skill);
    this.job = { started: t0, label: '理解需求', abort: new AbortController() };
    this.feed = [];
    const signal = this.job.abort.signal;
    const h = this.job.h = track(this.svc, 'deckPlan', { title: clip(need, 80), total: 5, onStop: () => this.cancelNow(), onPause: () => this.emit() }); // 结果直接回到“智能生成”页面，不能在任务页重新启动
    let step = 0, fail = '';
    const stopped = async () => { h.update(++step, null, this.job.label); return !(await h.gate()) || this.job.cancel; };
    try {
      this.step('info', 'start', `开始规划：「${clip(need, 60)}」，Skill：${skill.name}，大模型：${e.model}`);
      // 1. 理解需求：大模型整理检索关键词
      this.job.label = '理解需求';
      const k0 = Date.now();
      const kr = await this.svc.ai.run('deckKeywords', { description: need, skill: skill.body.slice(0, 2000) }, { timeoutMs: 60000, signal });
      if (await stopped()) return this.stop(t0);
      const kj = kr.ok ? require('../ai/ai').parseJson(kr.text) : null;
      const keywords = kj && Array.isArray(kj.keywords) ? kj.keywords.map(String).filter(Boolean).slice(0, 16) : [];
      const topic = (kj && kj.topic) || need;
      this.step(kr.ok ? 'info' : 'warn', 'understand', kr.ok ? `理解需求（${((Date.now() - k0) / 1000).toFixed(1)} 秒）：主题「${clip(topic, 40)}」，关键词 ${keywords.join('、') || '（无）'}` : `大模型没有给出关键词（${kr.error || '格式不对'}），直接用需求原文检索`, { detail: kr.ok ? kr.text.slice(0, 1500) : '' });
      const query = [topic, ...keywords].join(' ');
      // 2. 查 Wiki 资料（炼丹库）：资料概要与要点
      this.job.label = '查 Wiki 资料';
      let sources = [];
      try { sources = await this.svc.wiki.retrieve(`${need} ${query}`, 12); } catch (err) { this.step('warn', 'wiki', `查 Wiki 失败：${err.message}`); }
      this.step('info', 'wiki', sources.length ? `从 Wiki 找到 ${sources.length} 份相关资料：${sources.slice(0, 5).map((x) => `《${x.title}》`).join('、')}${sources.length > 5 ? ' 等' : ''}` : 'Wiki 中没有相关资料（可先到“LLMWiki 炼丹”炼化资料），只用页面检索', { detail: sources.map((x) => `《${x.title}》：${x.summary}`).join('\n') });
      if (await stopped()) return this.stop(t0);
      // 3. 检索页面（解析出的 Markdown / 全文库）+ Wiki 资料所在文件的页面
      this.job.label = '检索页面';
      const s0 = Date.now();
      const r = await this.svc.searchQuery(query || need, { slideLimit: 300, record: false });
      const score = new Map();
      for (const x of [...(r.slides.light || []), ...(r.slides.dark || [])]) score.set(x.id, x.score || 0.5);
      const fromWiki = new Set(sources.map((x) => x.file_id));
      const tk = ticker();
      for (const fid of fromWiki) {
        const p = tk(); if (p) await p;
        for (const s of this.svc.store.db.prepare('SELECT id FROM slides WHERE file_id = ? ORDER BY idx LIMIT 20').all(fid)) if (!score.has(s.id)) score.set(s.id, 0.3);
      }
      const ids = [...score.keys()].sort((a, b) => score.get(b) - score.get(a)).slice(0, 400);
      const files = new Map();
      const fileOf = (id) => { if (!files.has(id)) files.set(id, this.svc.store.getFile(id) || {}); return files.get(id); };
      const flt = this.svc.wiki.filterFor ? this.svc.wiki.filterFor() : null;
      const slides = this.svc.store.getSlides(ids, true).filter((s) => (fileOf(s.file_id).kind || 'ppt') === 'ppt' && fileOf(s.file_id).status !== 'recycled' && !(flt && flt.isNoise(s.title) && String(s.text || '').trim().length < 20));
      const cands = slides.slice(0, 150);
      const byId = new Map(cands.map((s) => [s.id, s]));
      this.step('info', 'search', `检索页面（${((Date.now() - s0) / 1000).toFixed(1)} 秒）：命中 ${score.size} 页，选出 ${cands.length} 页候选（来自 ${new Set(cands.map((s) => s.file_id)).size} 份 PPT）`);
      if (!cands.length) throw new Error('资料库中没有找到相关的 PPT 页面：换个描述，或先解析更多 PPT');
      if (await stopped()) return this.stop(t0);
      // 4. 大模型规划大纲并选页
      this.job.label = '大模型规划';
      const p0 = Date.now();
      const list = cands.map((s) => `[S${s.id}] 《${clip(fileOf(s.file_id).name, 30)}》第${s.idx}页｜${clip(s.title, 40) || '（无标题）'}｜${s.theme === 'dark' ? '黑底' : '白底'}${s.notes ? '｜有讲解词' : ''}｜${clip(s.text, 90)}`).join('\n');
      const know = sources.map((x) => `《${x.title}》：${x.summary}${x.points.length ? `；要点：${x.points.slice(0, 5).join('；')}` : ''}`).join('\n');
      this.step('debug', 'send', `发送给大模型：Skill「${skill.name}」、${sources.length} 份 Wiki 资料、${cands.length} 页候选，约 ${Math.round((list.length + know.length + skill.body.length) / 100) / 10} 千字`);
      const pr = await this.svc.ai.run('deckPlan', { description: need, pages: Number(opts.pages) || 0, theme: opts.theme || 'any', skill: skill.body, craft: this.story(need), knowledge: know, candidates: list }, { timeoutMs: 300000, signal });
      if (await stopped()) return this.stop(t0);
      if (!pr.ok) throw new Error(`大模型规划失败：${pr.error}`);
      const plan = require('../ai/ai').parseJson(pr.text);
      if (!plan || !Array.isArray(plan.sections)) throw new Error('大模型返回的大纲不是要求的 JSON 格式');
      this.step('info', 'reply', `收到大纲（${((Date.now() - p0) / 1000).toFixed(1)} 秒${pr.usage ? `，输入 ${pr.usage.inputTokens || 0} / 输出 ${pr.usage.outputTokens || 0} tokens` : ''}）：「${clip(plan.title || topic, 40)}」，${plan.sections.length} 个章节、${plan.sections.reduce((a, x) => a + ((x.pages || []).length), 0)} 页`, { detail: pr.text.slice(0, 4000) });
      // 5. 校验与补全：大模型选的页必须在候选中；没选到的按页标题在候选中找；每页给出可替换的页面
      this.job.label = '校验与补全';
      const used = new Set();
      const words = (t) => new Set(String(t || '').toLowerCase().match(/[a-z0-9]{2,}|[一-龥]{2}/g) || []);
      const match = (t, exclude) => { const w = words(t); let best = null, bs = 0; for (const s of cands) { if (exclude.has(s.id)) continue; const sw = words(`${s.title} ${clip(s.text, 200)}`); let n = 0; for (const x of w) if (sw.has(x)) n++; const sc = n + (score.get(s.id) || 0); if (n && sc > bs) { bs = sc; best = s; } } return best; };
      const sid = (v) => { const n = Number(String(v || '').replace(/^S/i, '')); return byId.has(n) ? n : null; };
      const rows = [];
      let fixed = 0, missing = 0;
      for (const sec of plan.sections) {
        for (const pg of sec.pages || []) {
          let id = sid(pg.slide);
          if (id && used.has(id)) id = null;
          if (!id) { const m = match(`${pg.title} ${pg.purpose || ''} ${sec.name || ''}`, used); if (m) { id = m.id; fixed++; } }
          if (!id) { missing++; this.step('warn', 'missing', `「${pg.title || sec.name}」没有合适的页面${pg.purpose ? `：${pg.purpose}` : ''}`); continue; }
          used.add(id);
          const alts = [...new Set([...(pg.alternatives || []).map(sid), ...cands.filter((s) => s.id !== id && words(s.title).size && [...words(s.title)].some((x) => words(`${pg.title} ${byId.get(id).title}`).has(x))).map((s) => s.id)])].filter((x) => x && x !== id).slice(0, 6);
          const items = [id, ...alts].map((x) => { const s = byId.get(x); return this.view(s, fileOf(s.file_id), score.get(x) || 0); });
          const pick = (opts.theme === 'light' || opts.theme === 'dark') ? (items.find((x) => x.theme === opts.theme) || items[0]) : items[0];
          rows.push({ row: rows.length + 1, section: clip(sec.name, 30), title: clip(pg.title || byId.get(id).title, 60), purpose: clip(pg.purpose, 120), formats: [], items, pick: pick.id, total: items.length });
        }
      }
      if (!rows.length) throw new Error('大模型没有选出可用的页面');
      const ms = Date.now() - t0;
      this.step('info', 'done', `规划完成：${rows.length} 页${fixed ? `（${fixed} 页由程序按标题补选）` : ''}${missing ? `，${missing} 页没有合适的页面` : ''}，用时 ${(ms / 1000).toFixed(1)} 秒`);
      return { title: clip(plan.title || topic, 60), summary: clip(plan.summary, 300), rows, sources: sources.map((x) => ({ slug: x.slug, title: x.title, file_id: x.file_id })), candidates: cands.length, keywords, skill: { id: skill.id, name: skill.name }, engine: e.model, ms };
    } catch (err) {
      if (await stopped()) return this.stop(t0);
      fail = err.message;
      this.step('error', 'fail', `规划失败：${err.message}`);
      throw err;
    } finally { const c = this.job.cancel; this.job = null; h.finish(c ? 'stopped' : fail ? 'failed' : 'done', { error: c ? '' : fail }); this.emit(); }
  }
  stop(t0) { this.step('warn', 'done', `已中止（用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）`); return { cancelled: true, rows: [] }; }

  // ---------- 生成历史（v3.19）：每次大纲规划 / 按页匹配的结果与生成的 PPT ----------
  hdb() {
    const db = this.svc.store.db;
    if (!this.hready) {
      db.exec('CREATE TABLE IF NOT EXISTS gen_history (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, mode TEXT, desc TEXT, title TEXT, skill TEXT, engine TEXT, rows INTEGER, data TEXT, out_path TEXT, report TEXT, slides INTEGER, sections INTEGER, made_at INTEGER, outputs TEXT)');
      this.hready = true;
    }
    return db;
  }
  /** 保存：新记录返回 id；带 id 时更新（生成 PPT 后写入文件信息） */
  historySave(h = {}) {
    const db = this.hdb();
    if (h.id) {
      const sets = [], vals = [];
      for (const k of ['out_path', 'report', 'slides', 'sections', 'made_at', 'title']) if (h[k] !== undefined) { sets.push(`${k} = ?`); vals.push(h[k]); }
      if (h.outputs !== undefined) { sets.push('outputs = ?'); vals.push(JSON.stringify(h.outputs)); }
      if (h.data !== undefined) { sets.push('data = ?, rows = ?'); vals.push(JSON.stringify(h.data), (h.data.rows || []).length); }
      if (sets.length) db.prepare(`UPDATE gen_history SET ${sets.join(', ')} WHERE id = ?`).run(...vals, h.id);
      return h.id;
    }
    const info = db.prepare('INSERT INTO gen_history(at, mode, desc, title, skill, engine, rows, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(Date.now(), h.mode || 'ai', h.desc || '', h.title || '', h.skill || '', h.engine || '', (h.data && h.data.rows || []).length, JSON.stringify(h.data || {}));
    const id = Number(info.lastInsertRowid);
    db.prepare('DELETE FROM gen_history WHERE id <= ?').run(id - 300); // 保留最近 300 条
    return id;
  }
  history() {
    return this.hdb().prepare('SELECT id, at, mode, desc, title, skill, engine, rows, out_path, report, slides, sections, made_at, outputs FROM gen_history ORDER BY id DESC').all()
      .map((r) => ({ ...r, outputs: J(r.outputs, {}), exists: !!(r.out_path && fs.existsSync(r.out_path)) }));
  }
  historyGet(id) { const r = this.hdb().prepare('SELECT * FROM gen_history WHERE id = ?').get(id); return r ? { ...r, data: J(r.data, {}), outputs: J(r.outputs, {}) } : null; }
  historyDelete(ids = []) {
    const db = this.hdb();
    ids = ids.map(Number).filter(Boolean);
    if (!ids.length) return { deleted: 0 };
    const ph = ids.map(() => '?').join(',');
    const snap = this.svc.trash.snap('gen_history', `id IN (${ph})`, ids);
    if (snap.rows.length) this.svc.trash.put({ kind: 'genHistory', title: snap.rows.length === 1 ? snap.rows[0].desc || snap.rows[0].title || '生成记录' : `${snap.rows.length} 条生成记录`, detail: '生成的 PPT 文件不在其中（不会删除）', rows: [snap] });
    db.prepare(`DELETE FROM gen_history WHERE id IN (${ph})`).run(...ids);
    return { deleted: snap.rows.length };
  }

  /** 生成说明：在生成的 PPT 旁写一份 Markdown（需求、Skill、大纲、每页来源） */
  writeReport(pptPath, info = {}) {
    const out = pptPath.replace(/\.pptx$/i, '') + '_生成说明.md';
    const lines = [`# ${info.title || path.basename(pptPath)}`, '', `- 需求：${info.desc || ''}`, `- PPT Skill：${info.skill || ''}`, `- 大模型：${info.engine || ''}`, `- 生成时间：${new Date().toLocaleString()}`, ''];
    if (info.summary) lines.push(`> ${info.summary}`, '');
    let sec = '';
    (info.rows || []).forEach((r, k) => {
      if (r.section && r.section !== sec) { sec = r.section; lines.push(`## ${sec}`, ''); }
      lines.push(`${k + 1}. **${r.title}**${r.purpose ? `：${r.purpose}` : ''}`, `   - 来自《${r.fileName}》第 ${r.idx} 页（${r.filePath}）`);
    });
    if ((info.sources || []).length) lines.push('', '## 参考的 Wiki 资料', '', ...info.sources.map((x) => `- ${x.title}`));
    fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
    return out;
  }
}

module.exports = { DeckAgent, parseSkill, BUILTIN };
