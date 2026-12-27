// 相同内容的任务默认显示上次的结果（v3.39）：
// 任务内容 = 类型 + 全部输入（文字、选项、源文件的路径 / 大小 / 修改时间、页面内容）。界面执行前先 find()，有上次的结果就直接显示，
// 并给出“↻ 重新执行”；没有、或结果已经不在（文件被删、记录进了回收站）才真正执行。执行完由各模块 save()。
// 这里只查找与登记，不拦截执行：从“异步任务”页重新启动、点“重新执行”都会真正再做一遍。
const fs = require('fs');
const crypto = require('crypto');
const { J, tidy } = require('./util');

const KEEP = 5000;
const ask = (s) => tidy(s).toLowerCase().replace(/[?？!！。.\s]+$/, '');
const nums = (a) => (a || []).map(Number).sort((x, y) => x - y);
/** 键顺序固定、去掉空值的 JSON，保证同样的内容得到同样的结果 */
const stable = (v) => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined && v[k] !== null && v[k] !== '').map((k) => `${k}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
};
/** 文件的“内容”用大小 + 修改时间代表；不存在时为空，存在后自然算不同内容 */
const fp = (p) => { try { const s = fs.statSync(p); return `${p}|${s.size}|${Math.round(s.mtimeMs)}`; } catch { return `${p}|-`; } };

// 以前没有大模型时的离线结果，配置好大模型后算不同内容
const aiOn = (s) => !!s.ai.engine().ok;
const OFFLINE = /离线|offline/i;
const skillKey = (s, name) => { if (name === 'auto') return name; const x = s.notesGen.skills.load(name); return [name, (x && x.body) || '']; };

// 每种任务：key(输入, svc) = 判断是否相同的内容；ok(ref, svc) = 上次的结果还能不能用（返回要给界面的内容，null = 不能用）；
// ver = 结果依据的数据（lib 资料库 | wiki），之后有变化时标“资料已更新”；strict = 数据变了就算不同内容，不再显示旧结果
const KINDS = {
  ask: { ver: 'wiki', key: (o, s) => ({ q: ask(o.q), p: Number(o.projectId) || 1, a: aiOn(s), x: s.work.selKey('ask') }),
    ok: (ref, s) => s.store.db.prepare('SELECT thread_id FROM wiki_queries WHERE thread_id = ? LIMIT 1').get(Number(ref)) && { threadId: Number(ref) },
    // 3.39 以前的问答没有登记：按问题文字在历史里找
    old: (o, s) => { if (s.work.selKey('ask')) return null; const q = ask(o.q); const r = s.store.db.prepare('SELECT thread_id, q, at, engine FROM wiki_queries WHERE id = thread_id AND COALESCE(project_id, 1) = ? ORDER BY id DESC LIMIT 2000').all(Number(o.projectId) || 1).find((x) => ask(x.q) === q && !(aiOn(s) && OFFLINE.test(x.engine || ''))); return r && { ref: r.thread_id, at: r.at }; } },
  pano: { ver: 'lib', key: (o, s) => ({ t: ask(o.topic), a: aiOn(s) }),
    ok: (ref, s) => { const r = s.pano.row(Number(ref)); return r && { id: r.id, at: r.updated_at }; },
    old: (o, s) => { const t = ask(o.topic); const r = s.pano.list()
      .find((x) => ask(x.topic) === t && !(aiOn(s) && OFFLINE.test(x.engine || ''))); return r && { ref: r.id, at: r.updated_at }; } },
  deck: { ver: 'lib', key: (o, s) => { let k = null; try { k = s.deck.skill(o.skillId || s.deck.cfg().skill); } catch { /* 技能已删除 */ } return { d: tidy(o.desc), k: k && [k.id, k.body], n: Number(o.pages) || 0, t: o.theme || 'any' }; },
    ok: (ref, s) => s.deck.history().find((x) => x.id === Number(ref)) || null },
  notes: { key: (o, s) => { const i = s.notesGen.slideInput(o.slideId), c = s.notesGen.cfg(); return { s: Number(o.slideId), c: [i.md, i.notes, i.s.title], k: skillKey(s, o.skill || c.defaultSkill || 'auto'), w: o.useWiki == null ? c.useWiki !== false : !!o.useWiki, x: tidy(o.extra) }; },
    ok: (ref, s) => { const r = s.notesGen.record(Number(ref)); return r && { id: r.id }; } },
  proc: { key: (o) => ({ f: (o.items || []).map((x) => ({ ...x, path: fp(x.path) })), q: o.seq, t: o.translate, c: o.convert, n: o.font, o: { ...(o.out || {}), file: '' } }),
    ok: (ref) => (((ref || {}).rows || []).some((x) => x.path) && ref.rows.every((x) => !x.path || fs.existsSync(x.path)) ? ref : null) },
  fix: { key: (o) => ({ f: (o.items || []).map((x) => [fp(x.path), x.pages && nums(x.pages)]), a: o.font !== false, l: o.layout !== false, n: tidy(o.note) }),
    ok: (ref, s) => (s.store.db.prepare('SELECT 1 FROM fix_runs WHERE id = ?').get(Number((ref || {}).id)) ? ref : null) },
  work: { ver: 'wiki', key: (o, s) => ({ p: tidy(o.prompt), t: o.template ? fp(o.template) : '', r: (o.refs || []).map((x) => [fp(typeof x === 'string' ? x : x.path), (x && x.use) || '']), m: o.mode === 'agent' ? 'agent' : 'pipeline', x: s.work.selKey('work'), e: o.method || '', s: o.style || '', g: o.pages, j: Number(o.projectId) || 1 }),
    ok: (ref, s) => { const r = s.work.row(Number(ref)); return r && !['failed', 'stopped', 'error', 'cancelled'].includes(r.status) ? { runId: r.id } : null; } },
  mdexport: { key: (o, s) => ({ f: (o.items || []).map((x) => { const f = s.store.getFile(Number(x.fileId)) || {}; const t = f.dup_of ? s.store.getFile(f.dup_of) || f : f; return [f.id, t.fingerprint, t.parsed_at, x.slideIds ? nums(x.slideIds) : 0]; }), m: o.mode, n: !!o.notes, s: !!o.source, t: tidy(o.title) }),
    ok: (ref) => (ref && ref.path && fs.existsSync(ref.path) ? ref : null) },
  search: { ver: 'lib', strict: true, key: (o) => ({ q: ask(o.q), t: nums(o.taskIds), l: !!o.useLlm }),
    ok: (ref, s) => (fs.existsSync(require('path').join(s.searchDir(), `${Number(ref)}.json`)) ? { historyId: Number(ref) } : null) },
  answer: { ver: 'lib', strict: true, key: (o) => ({ q: ask(o.q), i: o.ids }), ok: (ref) => (ref && ref.text ? ref : null) },
};

class LastRun {
  constructor(svc) {
    this.svc = svc;
    this.db.exec('CREATE TABLE IF NOT EXISTS last_runs (key TEXT PRIMARY KEY, kind TEXT, ref TEXT, ver TEXT, at INTEGER)');
    this.db.prepare('DELETE FROM last_runs WHERE rowid NOT IN (SELECT rowid FROM last_runs ORDER BY at DESC LIMIT ?)').run(KEEP);
  }
  get db() { return this.svc.store.db; }
  key(kind, o) { return crypto.createHash('sha1').update(`${kind}|${stable(KINDS[kind].key(o || {}, this.svc))}`).digest('hex'); }
  ver(kind) { const v = KINDS[kind].ver; return v ? this.svc.dataRev()[v] : ''; }
  /** key 可在执行前先算好（执行过程会改变输入的，如输出写回同一目录） */
  save(kind, o, ref, key = null) {
    try { this.db.prepare('INSERT OR REPLACE INTO last_runs(key, kind, ref, ver, at) VALUES (?, ?, ?, ?, ?)').run(key || this.key(kind, o), kind, JSON.stringify(ref), this.ver(kind), Date.now()); } catch (e) { this.svc.log.warn(`[上次结果] 登记失败（${kind}）：${e.message}`); }
  }
  /** → { at, changed, data } 或 null */
  find(kind, o = {}) {
    const d = KINDS[kind];
    if (!d) return null;
    try {
      const r = this.db.prepare('SELECT ref, ver, at FROM last_runs WHERE key = ?').get(this.key(kind, o));
      let ref = r ? J(r.ref) : null, at = r ? r.at : 0, changed = !!(r && d.ver && r.ver !== this.ver(kind));
      let data = r ? d.ok(ref, this.svc) : null;
      if (!data && d.old) { const x = d.old(o || {}, this.svc); if (x) { ref = x.ref; at = x.at; changed = false; data = d.ok(ref, this.svc); } }
      if (!data || (d.strict && changed)) return null;
      if (kind === 'pano') at = data.at; // 全景图会被增量更新，以图自己的时间为准
      return { at, changed, data };
    } catch (e) { this.svc.log.warn(`[上次结果] 查找失败（${kind}）：${e.message}`); return null; }
  }
}

module.exports = { LastRun, KINDS };
