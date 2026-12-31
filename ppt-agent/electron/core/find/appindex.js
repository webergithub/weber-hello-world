'use strict';
/**
 * 全局搜索（v3.39）：在整个应用中按关键词查找并定位。数据库分三部分，互不影响、各自更新：
 *   gs_ui   应用菜单、页签、设置项的多语言词库（lexicon.js：每条 × 每种语言一行，含别名）
 *   gs_list 列表清单数据：任务、文件、标签、词条、技能、项目、回收站、异步任务、通知……
 *   gs_gen  动态生成的数据：Wiki 页面、问答、总结、讲解词、生成的 PPT、全景图、工作记录、处理记录
 * 数据来源仍是各模块自己的表；这里只存用于查找的文字和定位方式。打开搜索框时增量更新：来源的特征值没变就跳过，
 * 变了只写有变化的行（分批，不卡界面）。PPT 页面用已有的全文索引 slides_fts，不重复存。
 */
const fs = require('fs');
const path = require('path');
const { ticker } = require('../base/yieldy');
const { tokenize } = require('../base/textproc');
const lexicon = require('./lexicon');
const { tidy } = require('../base/util');

const PARTS = ['ui', 'list', 'gen'];
const TEXT_MAX = 20000; // 每条最多收录的正文长度
const words = (s) => tidy(String(s || '').replace(/["[\]{}]/g, ' ').replace(/,/g, ' '));
const base = (p) => String(p || '').split(/[\\/]/).pop();
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return `${s.length}.${h.toString(36)}`; };
const like = (t) => `%${t.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

/** 数据来源。sig(svc) 特征值；rows(svc) 逐条给出 { ref, title, sub, text, at, h? }；to(ref, row, svc) 定位方式，记录已不存在时返回 null */
const has = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const sigOf = (t, cols = 'MAX(id)') => (s) => { const db = s.store.db; if (!has(db, t)) return '0'; return Object.values(db.prepare(`SELECT COUNT(*) a, ${cols} b FROM ${t}`).get()).join('.'); };
const all = (s, t, sql, ...a) => (has(s.store.db, t) ? s.store.db.prepare(sql).all(...a) : []);
const one = (s, t, sql, ...a) => (has(s.store.db, t) ? s.store.db.prepare(sql).get(...a) : null);
/** 大表按 id 分页读取 */
function* pages(s, t, cols, where = '1') {
  if (!has(s.store.db, t)) return;
  const st = s.store.db.prepare(`SELECT ${cols} FROM ${t} WHERE id > ? AND ${where} ORDER BY id LIMIT 1000`);
  for (let last = 0; ;) { const l = st.all(last); if (!l.length) return; yield* l; last = l[l.length - 1].id; }
}
const row = (view, table, key) => ({ view, row: { table, key: String(key) } });
const fileOk = (s, id) => one(s, 'files', "SELECT id FROM files WHERE id = ? AND status != 'recycled'", id);

const SOURCES = [
  // ---------- 列表清单数据 ----------
  { part: 'list', kind: 'task', icon: '📂', label: '任务', sig: sigOf('tasks', "MAX(id) || '.' || TOTAL(LENGTH(COALESCE(name, '')))"),
    *rows(s) { for (const t of all(s, 'tasks', 'SELECT id, name, dir, created_at FROM tasks')) yield { ref: t.id, title: t.name || base(t.dir), sub: t.dir, at: t.created_at }; },
    to: (ref, r, s) => one(s, 'tasks', 'SELECT id FROM tasks WHERE id = ?', ref) && { view: { type: 'task', id: Number(ref), back: true } } },
  { part: 'list', kind: 'file', icon: '📄', label: '文件', sig: (s) => s.dataVer(),
    *rows(s) { for (const f of pages(s, 'files', 'id, name, path, title, author, tags, category, mtime', "status != 'recycled'")) yield { ref: f.id, title: f.name, sub: f.path, text: words(`${f.title || ''} ${f.author || ''} ${f.category || ''} ${f.tags || ''}`), at: f.mtime }; },
    to: (ref, r, s) => fileOk(s, ref) && { view: { type: 'file', id: Number(ref), back: true } } },
  { part: 'list', kind: 'tag', icon: '🏷', label: '标签', sig: (s) => `${s.dataVer()}.${sigOf('tag_defs', 'MAX(updated_at)')(s)}`,
    *rows(s) {
      const m = new Map();
      for (const f of pages(s, 'files', 'id, tags', "status != 'recycled' AND tags IS NOT NULL AND tags != '[]'")) { let l; try { l = JSON.parse(f.tags); } catch { l = []; } for (const t of Array.isArray(l) ? l : []) m.set(t, (m.get(t) || 0) + 1); yield null; }
      for (const d of all(s, 'tag_defs', 'SELECT name, note, alias_of, blocked FROM tag_defs')) { if (d.blocked || d.alias_of) m.delete(d.name); else m.set(d.name, m.get(d.name) || 0); }
      const note = new Map(all(s, 'tag_defs', 'SELECT name, note FROM tag_defs').map((d) => [d.name, d.note]));
      for (const [t, n] of m) yield { ref: t, title: t, sub: `${n} 个文件`, text: note.get(t) || '' };
    }, to: (ref) => row({ type: 'tags', tab: 'tags' }, 'tagCatalog', ref) },
  { part: 'list', kind: 'term', icon: '📖', label: '词条', sig: (s) => { const g = s.glossaryList(); return `${g.rev}.${g.rows.length}`; },
    *rows(s) { for (const g of s.glossaryList().rows) yield { ref: g.id, title: [].concat(g.zh || []).concat(g.en || []).slice(0, 3).join(' / '), sub: g.cat, text: [].concat(g.zh || [], g.en || []).join(' ') }; },
    to: (ref) => row({ type: 'settings', focus: 'glossary', find: '词条' }, 'glossary', ref) },
  { part: 'list', kind: 'skill', icon: '🧩', label: '技能', always: true, sig: () => '',
    *rows(s) {
      for (const x of s.deck.skills()) yield { ref: `deck:${x.id}`, title: x.name, sub: '挑选现有页面 · PPT Skill', text: x.desc || x.description || '' };
      for (const x of s.notesGen.skills.list()) yield { ref: `notes:${x.name}`, title: x.title || (x.metadata && x.metadata.title) || x.name, sub: '讲解技能', text: `${x.name} ${x.description || ''}` };
      for (const x of s.work.workSkills().list()) yield { ref: `work:${x.name}`, title: (x.metadata && x.metadata.title) || x.name, sub: '工作模式技能', text: `${x.name} ${x.description || ''}` };
    },
    to: (ref) => { const [k, ...n] = ref.split(':'); const id = n.join(':'); return k === 'deck' ? { ...row({ type: 'work', way: 'pick' }, 'deckSkills', id), click: ['🤖 大模型生成', '管理 Skill'] } : k === 'notes' ? { ...row({ type: 'settings', focus: 'notesgen', find: '讲解词生成' }, 'notesSkills', id), click: ['管理讲解技能'] } : { ...row({ type: 'settings', focus: 'wikiwork', find: 'LLMWiki 工作模式' }, 'workSkills', id), click: ['编辑技能'] }; } },
  { part: 'list', kind: 'mcp', icon: '🔌', label: 'MCP 服务', always: true, sig: () => '',
    *rows(s) { for (const x of s.mcp.list()) yield { ref: x.id, title: x.name, sub: 'LLMWiki 问答 / 工作 · MCP', text: `${x.target} ${x.tools.map((t) => `${t.name} ${t.title} ${t.description.slice(0, 200)}`).join(' ')}`.slice(0, TEXT_MAX) }; },
    to: (ref, r, s) => one(s, 'mcp_servers', 'SELECT id FROM mcp_servers WHERE id = ?', ref) && { ...row({ type: 'ask' }, 'mcpServers', ref), click: ['🔌 MCP'] } },
  { part: 'list', kind: 'project', icon: '🗂', label: '项目', sig: sigOf('wiki_projects', 'MAX(updated)'),
    *rows(s) { for (const p of all(s, 'wiki_projects', 'SELECT * FROM wiki_projects')) yield { ref: p.id, title: p.name, sub: 'LLMWiki 问答 / 工作', text: p.note || '', at: p.updated }; },
    to: (ref, r, s) => one(s, 'wiki_projects', 'SELECT id FROM wiki_projects WHERE id = ?', ref) && { view: { type: 'ask', projectId: Number(ref) }, find: r.title } },
  { part: 'list', kind: 'job', icon: '⏱', label: '异步任务', sig: sigOf('bg_jobs'),
    *rows(s) { for (const j of all(s, 'bg_jobs', 'SELECT id, title, error, created_at FROM bg_jobs ORDER BY id DESC LIMIT 500')) yield { ref: j.id, title: j.title || `任务 ${j.id}`, sub: '运行日志 · 异步任务', text: j.error || '', at: j.created_at }; },
    to: (ref, r, s) => one(s, 'bg_jobs', 'SELECT id FROM bg_jobs WHERE id = ?', ref) && row({ type: 'logs', tab: 'jobs' }, 'bgJobs', ref) },
  { part: 'list', kind: 'trash', icon: '🗑', label: '回收站', sig: (s) => `${sigOf('trash_items')(s)}|${sigOf('recycle')(s)}`,
    *rows(s) {
      for (const t of all(s, 'recycle', 'SELECT id, name, orig_path, at FROM recycle')) yield { ref: `recycle:${t.id}`, title: t.name, sub: t.orig_path, at: t.at };
      for (const t of all(s, 'trash_items', 'SELECT id, title, detail, at FROM trash_items')) yield { ref: `trash:${t.id}`, title: t.title, sub: '其他内容', text: t.detail || '', at: t.at };
    },
    to: (ref) => { const [k, id] = ref.split(':'); return { ...row({ type: 'recycle' }, k, id), click: [k === 'recycle' ? '📄 文档' : '🗂 其他内容'] }; } },
  // 界面自己保存的清单（通知、导出篮归类）：打开搜索框时由界面送来（push）
  { part: 'list', kind: 'notice', icon: '🔔', label: '通知', push: true, to: (ref) => row({ type: 'notices' }, 'notices', ref) },
  { part: 'list', kind: 'folder', icon: '🧺', label: '导出篮归类', push: true, to: (ref, r) => ({ view: { type: 'basket' }, find: r.title }) },

  // ---------- 动态生成的数据 ----------
  { part: 'gen', kind: 'wiki', icon: '📖', label: 'Wiki 页面', always: true, sig: () => '',
    async *rows(s) {
      if (!fs.existsSync(s.wiki.dir)) return;
      const NAME = { source: '资料页', concept: '概念页', tag: '标签页', topic: '分类页', query: '问答页' };
      for (const p of (await s.wiki.scan()).list) yield { ref: p.slug, h: `${p.mtime}.${p.size}`, title: p.title, sub: `Wiki · ${NAME[p.type] || p.type}`, at: p.mtime, text: () => { try { return fs.readFileSync(path.join(s.wiki.dir, `${p.slug}.md`), 'utf8').replace(/^---\n[\s\S]*?\n---/, ''); } catch { return ''; } } };
    },
    to: (ref, r, s) => fs.existsSync(path.join(s.wiki.dir, `${ref}.md`)) && { view: { type: 'llmwiki', slug: ref }, hit: true } },
  { part: 'gen', kind: 'craft', icon: '✍', label: '写作经验', sig: sigOf('craft_docs', 'MAX(at)'),
    *rows(s) { for (const p of all(s, 'craft_pages', "SELECT p.id, p.title, p.doc, p.idx, p.role, p.learn, p.at FROM craft_pages p WHERE p.title != '' AND p.quality >= 60 ORDER BY p.quality DESC LIMIT 5000")) yield { ref: p.id, title: p.title, sub: `写作经验 · ${p.doc} · 第 ${p.idx} 页`, text: p.learn || '', at: p.at }; },
    to: (ref, r, s) => { const p = one(s, 'craft_pages', 'SELECT id, title FROM craft_pages WHERE id = ?', ref); return p && { view: { type: 'llmwiki', tab: 'craft', craftId: p.id }, find: p.title }; } },
  { part: 'gen', kind: 'qa', icon: '💬', label: '问答', sig: sigOf('wiki_queries', "MAX(id) || '.' || TOTAL(project_id)"),
    *rows(s) { for (const q of all(s, 'wiki_queries', 'SELECT id, q, answer, at FROM wiki_queries')) yield { ref: q.id, title: q.q, sub: 'LLMWiki 问答', text: q.answer || '', at: q.at }; },
    to: (ref, r, s) => { const q = one(s, 'wiki_queries', 'SELECT thread_id, project_id FROM wiki_queries WHERE id = ?', ref); return q && { view: { type: 'ask', threadId: q.thread_id, projectId: q.project_id || 1 }, hit: true }; } },
  { part: 'gen', kind: 'work', icon: '🛠', label: '工作记录', sig: sigOf('work_runs', 'MAX(updated)'),
    *rows(s) { for (const r of all(s, 'work_runs', 'SELECT id, title, prompt, answer, template_name, updated FROM work_runs')) yield { ref: r.id, title: r.title || tidy(r.prompt).slice(0, 60), sub: `LLMWiki 工作${r.template_name ? ` · ${r.template_name}` : ''}`, text: `${r.prompt || ''}\n${r.answer || ''}`, at: r.updated }; },
    to: (ref, r, s) => { const w = one(s, 'work_runs', 'SELECT id, project_id FROM work_runs WHERE id = ?', ref); return w && { view: { type: 'work', runId: w.id, projectId: w.project_id || 1 }, hit: true }; } },
  { part: 'gen', kind: 'pano', icon: '🗺', label: '全景图', sig: sigOf('panoramas', 'MAX(updated_at)'),
    *rows(s) {
      for (const p of all(s, 'panoramas', 'SELECT id, topic, updated_at FROM panoramas')) {
        yield { ref: p.id, h: String(p.updated_at), title: p.topic, sub: '全景图', at: p.updated_at, text: () => { try { return s.pano.nodes(s.pano.load(p.id)).map((n) => (n.v ? `${n.v.zh || ''} ${n.v.en || ''}` : '')).join('\n'); } catch { return ''; } } };
      }
    },
    to: (ref, r, s) => one(s, 'panoramas', 'SELECT id FROM panoramas WHERE id = ?', ref) && { view: { type: 'panorama', id: Number(ref) }, hit: true } },
  { part: 'gen', kind: 'deck', icon: '✨', label: '生成的 PPT', sig: sigOf('gen_history', "MAX(id) || '.' || TOTAL(made_at)"),
    *rows(s) { for (const g of all(s, 'gen_history', 'SELECT id, title, desc, out_path, at FROM gen_history')) yield { ref: g.id, title: g.title || tidy(g.desc).slice(0, 60), sub: g.out_path || 'LLMWiki 工作 · 挑选现有页面', text: g.desc || '', at: g.at }; },
    to: (ref, r, s) => { const g = (s.deck.hdb(), one(s, 'gen_history', 'SELECT id, project_id FROM gen_history WHERE id = ?', ref)); return g && { view: { type: 'work', genId: g.id, projectId: g.project_id || 1 }, hit: true }; } },
  { part: 'gen', kind: 'proc', icon: '🎛', label: 'PPT 处理结果', sig: sigOf('convert_history'),
    *rows(s) { for (const h of all(s, 'convert_history', 'SELECT id, out_path, sources, at FROM convert_history')) yield { ref: h.id, title: base(h.out_path), sub: h.out_path, text: words(h.sources), at: h.at }; },
    to: (ref, r, s) => { const h = one(s, 'convert_history', 'SELECT id, archived FROM convert_history WHERE id = ?', ref); return h && { ...row({ type: 'pptproc' }, 'procHistory', ref), click: ['处理历史', h.archived ? '已归档' : '未归档'] }; } },
  { part: 'gen', kind: 'summary', icon: '🧠', label: '文档总结', sig: sigOf('doc_summaries', 'MAX(at)'),
    *rows(s) { for (const d of all(s, 'doc_summaries', "SELECT d.file_id id, d.summary, d.at, f.name FROM doc_summaries d JOIN files f ON f.id = d.file_id WHERE f.status != 'recycled'")) yield { ref: d.id, title: d.name, sub: 'PPT_Agent · 文档总结', text: d.summary || '', at: d.at }; },
    to: (ref, r, s) => fileOk(s, ref) && { ...row({ type: 'plugins' }, 'summaryList', ref), click: ['已生成的总结'] } },
  { part: 'gen', kind: 'notes', icon: '✍', label: '生成的讲解词', sig: sigOf('notes_gen'),
    *rows(s) { for (const n of all(s, 'notes_gen', "SELECT n.id, n.idx, n.result, n.keywords, n.at, f.name FROM notes_gen n JOIN files f ON f.id = n.file_id WHERE f.status != 'recycled'")) yield { ref: n.id, title: `${n.name} · 第 ${n.idx} 页`, sub: '讲解词生成', text: `${n.result || ''} ${words(n.keywords)}`, at: n.at }; },
    to: (ref, r, s) => { const n = one(s, 'notes_gen', 'SELECT file_id, slide_id FROM notes_gen WHERE id = ?', ref); return n && fileOk(s, n.file_id) && { view: { type: 'file', id: n.file_id, slideId: n.slide_id, back: true } }; } },
];
const BY = new Map(SOURCES.map((x) => [x.kind, x]));
const SLIDE = { kind: 'slide', icon: '🖼', label: 'PPT 页面' };
const SLIDE_MAX = 200;

class AppIndex {
  constructor(svc) { this.svc = svc; this.syncing = null; this.state = null; this.inited = false; }
  get db() { return this.svc.store.db; }
  init() {
    if (this.inited) return;
    this.db.exec(`CREATE TABLE IF NOT EXISTS gs_ui (id TEXT, lang TEXT, name TEXT, alias TEXT, path TEXT, icon TEXT, PRIMARY KEY (id, lang));
      CREATE TABLE IF NOT EXISTS gs_list (kind TEXT, ref TEXT, title TEXT, sub TEXT, text TEXT, at INTEGER, h TEXT, PRIMARY KEY (kind, ref));
      CREATE TABLE IF NOT EXISTS gs_gen (kind TEXT, ref TEXT, title TEXT, sub TEXT, text TEXT, at INTEGER, h TEXT, PRIMARY KEY (kind, ref));
      CREATE TABLE IF NOT EXISTS gs_meta (k TEXT PRIMARY KEY, v TEXT)`);
    // 词库随程序更新：内容变了整体重写（几百行）
    const v = hash(JSON.stringify(lexicon.ENTRIES));
    if (this.meta('ui') !== v) {
      this.tx(() => {
        this.db.exec('DELETE FROM gs_ui');
        const ins = this.db.prepare('INSERT INTO gs_ui(id, lang, name, alias, path, icon) VALUES (?, ?, ?, ?, ?, ?)');
        for (const e of lexicon.ENTRIES) for (const [lang, name] of Object.entries(e.names)) ins.run(e.id, lang, name, e.alias, e.path, e.icon);
        this.meta('ui', v);
      });
    }
    this.entry = new Map(lexicon.ENTRIES.map((e) => [e.id, e]));
    this.inited = true;
  }
  tx(fn) { this.db.exec('BEGIN'); try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; } }
  meta(k, v) { if (v === undefined) return (this.db.prepare('SELECT v FROM gs_meta WHERE k = ?').get(k) || {}).v; this.db.prepare('INSERT OR REPLACE INTO gs_meta(k, v) VALUES (?, ?)').run(k, v); return v; }

  /** 更新清单与生成数据的索引（增量）；同时只有一次在进行。完成或有变化时发 'appIndex' 事件，界面据此刷新结果 */
  sync(push = null) {
    this.init();
    if (push) for (const [kind, rows] of Object.entries(push)) if (BY.get(kind) && BY.get(kind).push && Array.isArray(rows)) this.pushed = { ...(this.pushed || {}), [kind]: rows.slice(0, 2000) };
    if (!this.syncing) this.syncing = this.run().finally(() => { this.syncing = null; this.state = null; this.svc.emit('appIndex', { busy: false, changed: this.changed }); });
    return this.syncing;
  }
  async run() {
    this.changed = 0;
    for (const [i, src] of SOURCES.entries()) {
      this.state = { busy: true, label: src.label, done: i, total: SOURCES.length };
      let sig;
      try {
        if (src.push && !(this.pushed && this.pushed[src.kind])) continue;
        sig = src.push ? hash(JSON.stringify(this.pushed[src.kind])) : String(src.sig(this.svc));
        if (!src.always && this.meta(`sig.${src.kind}`) === sig) continue;
        await this.load(src);
        this.meta(`sig.${src.kind}`, sig);
      } catch (e) { this.svc.log.warn(`[全局搜索] 更新“${src.label}”失败：${e.message}`); }
    }
  }
  async load(src) {
    const T = `gs_${src.part}`;
    const old = new Map();
    for (const r of this.db.prepare(`SELECT ref, h FROM ${T} WHERE kind = ?`).iterate(src.kind)) old.set(r.ref, r.h);
    const put = this.db.prepare(`INSERT OR REPLACE INTO ${T}(kind, ref, title, sub, text, at, h) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const tk = ticker(15);
    let buf = [];
    const flush = () => { if (!buf.length) return; const b = buf; buf = []; this.changed += b.length; this.tx(() => { for (const x of b) put.run(...x); }); };
    let n = 0;
    for await (const r of src.push ? this.pushed[src.kind] : src.rows(this.svc)) {
      if (r && r.ref != null) {
        const ref = String(r.ref), title = tidy(r.title), sub = tidy(r.sub);
        const text = typeof r.text === 'function' ? null : tidy(r.text).slice(0, TEXT_MAX);
        const h = hash(`${title}|${sub}|${r.h || text}`);
        if (old.get(ref) !== h) buf.push([src.kind, ref, title, sub, text === null ? tidy(r.text()).slice(0, TEXT_MAX) : text, Number(r.at) || 0, h]);
        old.delete(ref);
      }
      if (buf.length >= 300) flush();
      if ((++n & 511) === 0) this.svc.emit('appIndex', { busy: true, label: src.label, n });
      const p = tk(); if (p) await p;
    }
    flush();
    const gone = [...old.keys()];
    this.changed += gone.length;
    const del = this.db.prepare(`DELETE FROM ${T} WHERE kind = ? AND ref = ?`);
    for (let i = 0; i < gone.length; i += 300) { this.tx(() => { for (const ref of gone.slice(i, i + 300)) del.run(src.kind, ref); }); const p = tk(); if (p) await p; }
  }

  /**
   * 搜索：多个词用空格分开，全部命中才算；名称命中 > 位置 / 路径 > 正文。
   * 返回 { q, busy, parts: { ui | list | gen: { total, kinds: [{ kind, label, icon, n }], rows } } }；part / kind 指定时只查该部分并可取更多
   */
  async search(q, { part = null, kind = null, limit = 8 } = {}) {
    this.init();
    const terms = tidy(q).toLowerCase().split(' ').filter(Boolean).slice(0, 6);
    const out = { q, busy: !!this.syncing, parts: {} };
    if (!terms.length) return out;
    for (const p of PARTS) {
      if (part && p !== part) { continue; }
      out.parts[p] = p === 'ui' ? this.searchUi(terms, limit) : this.searchData(p, terms, kind, limit);
      if (p === 'list' && (!kind || kind === 'slide')) this.addSlides(out.parts[p], terms, kind, limit);
      await new Promise((r) => setImmediate(r));
    }
    return out;
  }
  searchUi(terms, limit) {
    const cond = terms.map(() => "(name LIKE ? ESCAPE '\\' OR alias LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\')").join(' AND ');
    const best = new Map();
    for (const r of this.db.prepare(`SELECT * FROM gs_ui WHERE ${cond}`).all(...terms.flatMap((t) => [like(t), like(t), like(t)]))) {
      const s = this.score(terms, r.name, r.alias, r.path) + (r.id.startsWith('menu.') ? 6 : r.id.startsWith('help.') ? -40 : 0);
      if (!best.has(r.id) || best.get(r.id).s < s) best.set(r.id, { s, lang: r.lang, name: r.name });
    }
    const list = [...best].sort((a, b) => b[1].s - a[1].s);
    const rows = list.slice(0, limit).map(([id, b]) => { const e = this.entry.get(id); return { part: 'ui', kind: 'ui', ref: id, icon: e.icon, title: e.names.zh, sub: e.path, note: b.lang === 'zh' ? '' : b.name }; });
    return { total: list.length, kinds: [], rows };
  }
  score(terms, title, ...rest) {
    const t = String(title || '').toLowerCase().replace(/^[^\p{L}\p{N}]+/u, ''); let s = 0;
    for (const k of terms) s += t === k ? 100 : t.startsWith(k) ? 70 : t.includes(k) ? 55 : String(rest[0] || '').toLowerCase().includes(k) ? 25 : 10;
    return s / terms.length;
  }
  searchData(p, terms, kind, limit) {
    const T = `gs_${p}`;
    const cond = terms.map(() => "(title LIKE ? ESCAPE '\\' OR sub LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')").join(' AND ');
    const args = terms.flatMap((t) => [like(t), like(t), like(t)]);
    const kinds = this.db.prepare(`SELECT kind, COUNT(*) n FROM ${T} WHERE ${cond} GROUP BY kind`).all(...args)
      .map((k) => ({ ...k, label: BY.get(k.kind).label, icon: BY.get(k.kind).icon })).sort((a, b) => b.n - a.n);
    const sc = terms.map(() => "CASE WHEN LOWER(title) = ? THEN 100 WHEN title LIKE ? ESCAPE '\\' THEN 55 WHEN sub LIKE ? ESCAPE '\\' THEN 25 ELSE 10 END").join(' + ');
    const rows = kind === 'slide' ? [] : this.db.prepare(`SELECT kind, ref, title, sub, at, ${sc} AS s, SUBSTR(text, MAX(1, INSTR(LOWER(text), ?) - 24), 140) AS snip, INSTR(LOWER(text), ?) AS pos
      FROM ${T} WHERE ${cond}${kind ? ' AND kind = ?' : ''} ORDER BY s DESC, at DESC LIMIT ?`)
      .all(...terms.flatMap((t) => [t, like(t), like(t)]), terms[0], terms[0], ...args, ...(kind ? [kind] : []), limit)
      .map((r) => ({ part: p, kind: r.kind, ref: r.ref, icon: BY.get(r.kind).icon, title: r.title, sub: r.sub, note: r.pos && r.s < 55 * terms.length ? `${r.pos > 24 ? '…' : ''}${r.snip}` : '', at: r.at, s: r.s }));
    return { total: kinds.reduce((a, k) => a + k.n, 0), kinds, rows };
  }
  /** PPT 页面：用资料库的全文索引（标题、正文、讲解词） */
  addSlides(res, terms, kind, limit) {
    const tk = [...new Set(terms.flatMap((t) => tokenize(t)))].slice(0, 20);
    if (!tk.length) return;
    let hits = [];
    try { hits = this.db.prepare('SELECT rowid AS id FROM slides_fts WHERE slides_fts MATCH ? ORDER BY bm25(slides_fts, 4.0, 1.0, 0.8, 2.0) LIMIT ?').all(tk.map((t) => `"${t.replace(/"/g, '')}"`).join(' AND '), SLIDE_MAX); } catch { return; }
    if (!hits.length) return;
    res.kinds.push({ kind: 'slide', n: hits.length, more: hits.length >= SLIDE_MAX, label: SLIDE.label, icon: SLIDE.icon });
    res.total += hits.length;
    const room = kind === 'slide' ? limit : Math.max(limit - res.rows.length, Math.min(3, limit));
    const get = this.db.prepare("SELECT s.id, s.idx, s.title, f.name, SUBSTR(s.text, MAX(1, INSTR(LOWER(s.text), ?) - 24), 140) snip FROM slides s JOIN files f ON f.id = s.file_id WHERE s.id = ? AND f.status != 'recycled'");
    const rows = hits.slice(0, room).map((h) => get.get(terms[0], h.id)).filter(Boolean).map((r) => ({ part: 'list', kind: 'slide', ref: String(r.id), icon: SLIDE.icon, title: r.title || `第 ${r.idx} 页`, sub: `${r.name} · 第 ${r.idx} 页`, note: tidy(r.snip) }));
    res.rows = [...res.rows.slice(0, limit - rows.length), ...rows];
  }

  /** 点击结果：返回定位方式 { view, click?, find?, row?, hit? }；内容已删除时移出索引并返回 null */
  open({ part, kind, ref } = {}) {
    this.init();
    if (part === 'ui') { const e = this.entry.get(ref); return e ? { view: e.view, click: e.click, find: e.find || '', flash: e.flash, act: e.act } : null; }
    if (kind === 'slide') { const r = one(this.svc, 'slides', "SELECT s.id, s.file_id FROM slides s JOIN files f ON f.id = s.file_id WHERE s.id = ? AND f.status != 'recycled'", ref); return r ? { view: { type: 'file', id: r.file_id, slideId: r.id, back: true } } : null; }
    const src = BY.get(kind);
    if (!src) return null;
    const T = `gs_${src.part}`;
    const r = this.db.prepare(`SELECT * FROM ${T} WHERE kind = ? AND ref = ?`).get(kind, String(ref));
    const to = r && src.to(String(ref), r, this.svc);
    if (r && !to) this.db.prepare(`DELETE FROM ${T} WHERE kind = ? AND ref = ?`).run(kind, String(ref));
    return to || null;
  }
}

module.exports = { AppIndex, SOURCES, PARTS };
