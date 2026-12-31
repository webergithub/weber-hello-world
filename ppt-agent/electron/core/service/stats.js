'use strict';
// 统计：概览、总览分析、上次结果快照（先显示上次的，点刷新才重算）（AgentService 的一部分，见 index.js）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ticker } = require('../base/yieldy');

const SNAP_NAME = { groups: '相似分组', tagCatalog: '标签目录', wikiExplore: 'LLMWiki 探索', searchSuggestions: '搜索推荐词' };

class Stats {
  stats() { return { ...this.store.stats(), dataDir: this.dataDir, running: this.running, queued: this.queue.length }; }

  /** 资料库总览：tasksOnly 时只返回任务与其文件 id（界面复用已加载的文件列表） */
  async overview({ tasksOnly = false } = {}) {
    const files = tasksOnly ? [] : await this.store.listLibraryAsync();
    const tasks = this.store.listTasksLite().filter((t) => !t.parent_id).map((t) => ({ id: t.id, name: t.name, dir: t.dir, status: t.status, fileIds: this.store.taskFileIdList(t.id) }));
    return { tasks, files: files.filter((f) => f.status !== 'recycled') };
  }

  /**
   * 总览分析：实时读取文件的修改 / 访问时间（stat 不会改变访问时间），
   * 扣除本工具解析时产生的读取（解析时刻前后 1 小时内的访问时间视为解析造成，回退到解析前记录的访问时间），
   * 再与“在本工具中查看 / 打开”的记录合并，得到“最近一次被打开”。
   */
  /** 总览分析（带缓存）：按设置的刷新频率复用上次的统计结果；force 立即重新统计 */
  // v3.23：统计改为异步——分页读取（只取统计用的列）、分批读取文件时间（每批 64 个，批之间让出主进程），
  // 每日处理 / 查看次数在主进程按天汇总后再发给界面（不再把每一条记录发过去）；并发调用共用同一次计算。
  async analytics({ force = false } = {}) {
    const mode = this.config.analyticsRefresh || 'open';
    const period = { daily: 86400000, weekly: 7 * 86400000 }[mode];
    if (!this.analyticsCache) { try { this.analyticsCache = JSON.parse(await fs.promises.readFile(path.join(this.dataDir, 'analytics-cache.json'), 'utf8')); } catch { this.analyticsCache = null; } }
    const c = this.analyticsCache;
    // v3.24：打开时一律先给上次保存的统计（快照，带 fresh = 数据是否有变化），只有点“刷新”（force）或定期刷新才重算
    const has = c && c.v === 2;
    const due = has && period && Date.now() - c.computedAt >= period;
    if (!force && has && !(mode === 'open' && !c.openedOnce) && !due) return { ...c, mode, nextAt: period ? c.computedAt + period : null, cached: true, fresh: c.ver === this.dataVer() };
    const ver = this.dataVer();
    if (!this.analyticsJob) this.analyticsJob = this.computeAnalytics().finally(() => { this.analyticsJob = null; });
    const data = await this.analyticsJob;
    this.analyticsCache = { ...data, v: 2, ver, computedAt: Date.now(), openedOnce: true };
    fs.promises.writeFile(path.join(this.dataDir, 'analytics-cache.json'), JSON.stringify({ ...this.analyticsCache, openedOnce: false })).catch((e) => this.log.warn('保存统计缓存失败', e));
    return { ...this.analyticsCache, mode, nextAt: period ? this.analyticsCache.computedAt + period : null, cached: false, fresh: true };
  }

  async computeAnalytics() {
    const now = Date.now();
    const views = new Map(this.store.viewStats().map((v) => [v.file_id, v]));
    const rows = await this.store.paged("SELECT id, name, path, dir, kind, size, slide_count, author, category, mtime, ctime, atime_pre, parsed_at FROM files WHERE status IN ('parsed', 'duplicate')", [], (r) => r);
    const files = [];
    const tick = ticker(15);
    for (let i = 0; i < rows.length; i += 64) {
      const batch = rows.slice(i, i + 64);
      const sts = await Promise.all(batch.map((f) => fs.promises.stat(f.path).catch(() => null)));
      batch.forEach((f, k) => {
        const st = sts[k];
        const v = views.get(f.id) || { views: 0, opens: 0, last: null };
        let atime = st ? Math.round(st.atimeMs) : null;
        if (atime && f.parsed_at && atime >= f.parsed_at - 5000 && atime <= f.parsed_at + 3600 * 1000) atime = f.atime_pre && f.atime_pre < f.parsed_at - 5000 ? f.atime_pre : null;
        const mtimeNow = st ? Math.round(st.mtimeMs) : f.mtime;
        const candidates = [atime, mtimeNow, v.last].filter(Boolean);
        files.push({
          id: f.id, name: f.name, path: f.path, dir: f.dir, kind: f.kind || 'ppt', size: f.size, slide_count: f.slide_count, author: f.author, category: f.category,
          mtime: mtimeNow, modifiedSinceParse: st ? Math.abs(st.mtimeMs - f.mtime) > 2000 : false, ctime: f.ctime || (st ? Math.round(st.birthtimeMs || st.ctimeMs) : null),
          atime, views: v.views || 0, opens: v.opens || 0, lastView: v.last, lastOpen: candidates.length ? Math.max(...candidates) : null, exists: !!st, parsed_at: f.parsed_at,
        });
      });
      await tick();
    }
    // 近 30 天每日的处理 / 查看：按天汇总（次数 + 涉及的文件 id）
    const since = now - 31 * 86400000;
    const byDay = (list) => {
      const m = new Map();
      for (const r of list) { const d = new Date(r.at); d.setHours(0, 0, 0, 0); const k = d.getTime(); let e = m.get(k); if (!e) m.set(k, (e = { d: k, n: 0, ids: new Set() })); e.n++; if (r.file_id) e.ids.add(r.file_id); }
      return [...m.values()].map((e) => ({ d: e.d, n: e.n, ids: [...e.ids] }));
    };
    const viewDays = byDay(this.store.viewDaily(since));
    await tick();
    const historyDays = byDay(this.store.historyDaily(since));
    return { now, files, viewDays, historyDays };
  }

  // 统计类页面打开时先显示上次保存的结果（快照），再用很便宜的数据版本号判断是否有变化（界面显示“有更新”），
  // 用户点“↻ 刷新”才重新计算并保存。快照存 数据目录/cache/snapshots/<名称>-<参数摘要>.json。
  /** 资料库数据版本：文件数 / 最大 id / 最近解析 / 回收数 + 标签修改，供判断快照是否过期（一次轻量查询） */
  dataVer() {
    const f = this.store.db.prepare("SELECT COUNT(*) n, MAX(id) i, MAX(parsed_at) m, SUM(status = 'recycled') r, SUM(status = 'parsed') p, SUM(status = 'duplicate') d FROM files").get();
    let t = '';
    try { const o = this.store.db.prepare('SELECT COUNT(*) n, MAX(id) i FROM tag_ops').get(); const d = this.store.db.prepare('SELECT COUNT(*) n, MAX(updated_at) u FROM tag_defs').get(); t = `${o.n}.${o.i}.${d.n}.${d.u}`; } catch { /* 标签表尚未创建 */ }
    return [f.n, f.i, f.m, f.r, f.p, f.d, t].join('|');
  }

  /** 使用故事线（首页）：每一步做到哪里了，只数个数 */
  storyline() {
    const n = (sql) => { try { return this.store.db.prepare(`SELECT ${sql}`).get().n || 0; } catch { return 0; } }; // 还没用过的功能，表还没有建
    return {
      tasks: n('COUNT(*) n FROM tasks WHERE parent_id IS NULL'), files: n("COUNT(*) n FROM files WHERE status = 'parsed'"),
      wiki: n('COUNT(*) n FROM wiki_sources'), panos: n('COUNT(*) n FROM panoramas'),
      asks: n('COUNT(DISTINCT thread_id) n FROM wiki_queries'), works: n('COUNT(*) n FROM work_runs') + n('COUNT(*) n FROM gen_history'), procs: n('COUNT(*) n FROM convert_history'),
    };
  }

  wikiVer() {
    const f = this.store.db.prepare("SELECT COUNT(*) n, MAX(parsed_at) m, MAX(id) i FROM files WHERE status = 'parsed'").get();
    let w = { n: 0, m: 0 }; try { w = this.store.db.prepare('SELECT COUNT(*) n, MAX(at) m FROM wiki_sources').get(); } catch { /* ignore */ }
    return [f.n, f.m, f.i, w.n, w.m, this.wiki.rulesKey()].join('|');
  }

  /** 只检查快照是否过期（不计算） */
  /** 数据版本（v3.34）：页面显示保存的清单时，用它判断“有更新” */
  dataRev() { let wiki = ''; try { wiki = String(this.wikiVer()); } catch { /* 还没有 Wiki */ } return { lib: String(this.dataVer()), wiki }; }

  snapDefs() {
    return {
      groups: { ver: () => this.dataVer(), run: (a) => this.groups(a) }, // 分组在资料库变化后由 afterLibraryChange 重算（groupsCache），刷新时直接取
      tagCatalog: { ver: () => this.dataVer(), run: () => this.utags.catalog() },
      wikiExplore: { ver: () => this.wikiVer(), run: () => this.wiki.explore() },
      searchSuggestions: { ver: () => this.dataVer(), run: (a) => this.searchSuggestions(a) },
    };
  }

  snapFile(key) { return path.join(this.dataDir, 'cache', 'snapshots', `${key.split(':')[0]}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}.json`); }
  snapKey(name, args) { const a = { ...(args || {}) }; for (const k of ['token', 'offset', 'limit', 'snap']) delete a[k]; return `${name}:${JSON.stringify(Object.keys(a).sort().map((k) => [k, a[k]]))}`; }

  async snapLoad(key) {
    this.snapMem = this.snapMem || new Map();
    if (this.snapMem.has(key)) return this.snapMem.get(key);
    try { const s = JSON.parse(await fs.promises.readFile(this.snapFile(key), 'utf8')); if (s && s.key === key) { this.snapMem.set(key, s); return s; } } catch { /* 还没有快照 */ }
    return null;
  }

  /**
   * 取统计：mode = 'get' 有快照就直接返回（不论是否过期），没有才计算；'refresh' 重新计算并保存。
   * 返回 { data, at, ms, fresh }；同一份统计的并发调用共用一次计算。
   */
  async snap(name, args = {}, mode = 'get') {
    const def = this.snapDefs()[name];
    if (!def) throw new Error(`未知的统计：${name}`);
    const key = this.snapKey(name, args);
    if (mode !== 'refresh') { const s = await this.snapLoad(key); if (s) return { data: s.data, at: s.at, ms: s.ms, fresh: s.ver === def.ver(), cached: true }; }
    this.snapJobs = this.snapJobs || new Map();
    if (!this.snapJobs.has(key)) {
      this.snapJobs.set(key, (async () => {
        const t0 = Date.now(); const ver = def.ver();
        const data = await this.jobs.run('snap', { title: SNAP_NAME[name] || name, args: { name, args }, quiet: true }, () => def.run(args, mode === 'refresh'));
        const s = { key, ver, at: Date.now(), ms: Date.now() - t0, data };
        this.snapMem.set(key, s);
        fs.promises.mkdir(path.dirname(this.snapFile(key)), { recursive: true }).then(() => fs.promises.writeFile(this.snapFile(key), JSON.stringify(s))).catch((e) => this.log.warn('保存统计快照失败', e));
        if (mode === 'refresh') this.log.info(`[统计] 刷新 ${name}（${s.ms}ms）`);
        return s;
      })().finally(() => this.snapJobs.delete(key)));
    }
    const s = await this.snapJobs.get(key);
    return { data: s.data, at: s.at, ms: s.ms, fresh: true, cached: false };
  }

  async snapInfo(name, args = {}) {
    if (name === 'analytics') { const c = this.analyticsCache; return c ? { at: c.computedAt, fresh: c.ver === this.dataVer(), has: true } : { has: false }; }
    const def = this.snapDefs()[name];
    if (!def) return { has: false };
    const s = await this.snapLoad(this.snapKey(name, args));
    return s ? { at: s.at, ms: s.ms, fresh: s.ver === def.ver(), has: true } : { has: false };
  }
}

module.exports = Stats;
