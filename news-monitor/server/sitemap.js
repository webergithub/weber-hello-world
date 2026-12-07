// Website structure map (网站结构图) for sources with site_map = 1.
//   baseline: every page the crawler fetched, every same-site link it saw, documents and sitemap URLs become nodes
//   check:    the entry page, the main section pages and the sitemap are read again; new URLs, pages whose text
//             changed (≥ changeMinLines new lines, or a newer sitemap lastmod) and pages that now return 404 / 410
//             are recorded as changes of that scan — the UI shows them as red badges on the tree.
import { all, get, run, now, tx } from './db.js';
import { normalizeUrl, sameSite, isDocUrl, isSkippable, extractPage, createFetcher, parseSitemap, sha1 } from './crawler.js';
import { getSettings } from './settings.js';
import { log } from './log.js';

const MAX_NODES = 3000;        // per source
const RECHECK_PAGES = 30;      // pages re-read per check (entry + main sections)

/** Hashes of the meaningful text lines of a page — enough to count "new lines" later without keeping the text. */
export const lineSig = (text) => [...new Set(String(text || '').split('\n').map((l) => l.trim()).filter((l) => l.length > 12).map((l) => sha1(l).slice(0, 10)))].slice(0, 3000).join(' ');
const addedCount = (oldSig, newSig) => { const o = new Set(String(oldSig || '').split(' ')); return String(newSig || '').split(' ').filter((h) => h && !o.has(h)).length; };

/** Collects structure entries while a crawl runs. */
export function createCollector(src) {
  const m = new Map();
  const ok = (u) => u && sameSite(u, src.url) && !isSkippable(u);
  return {
    page(url, title, depth, text) { if (!ok(url)) return; const e = m.get(url) || {}; m.set(url, { ...e, url, title: title || e.title || '', depth: Math.min(depth, e.depth ?? depth), kind: 'page', sig: lineSig(text), fetched: true }); },
    link(url, title, depth, lastmod) {
      if (!ok(url)) return; const e = m.get(url);
      if (e) { if (!e.title && title) e.title = title; if (lastmod) e.lastmod = lastmod; return; }
      m.set(url, { url, title: title || '', depth, kind: isDocUrl(url) ? 'doc' : 'page', lastmod: lastmod || '' });
    },
    gone(url) { const e = m.get(url) || { url, depth: 1, kind: 'page' }; m.set(url, { ...e, gone: true }); },
    entries: () => [...m.values()],
    size: () => m.size,
  };
}

/** Write a scan into the map. The first scan of a source is its baseline: nodes only, no changes. */
export function recordStructure(src, entries, { runId = null, kind = 'check' } = {}) {
  const cfg = getSettings().crawl;
  const rows = new Map(all('SELECT * FROM site_pages WHERE source_id = ?', src.id).map((r) => [r.url, r]));
  const first = rows.size === 0; const ts = now();
  const changes = []; let count = rows.size;
  tx(() => {
    for (const e of entries) {
      const r = rows.get(e.url);
      if (!r) {
        if (e.gone || count >= MAX_NODES) continue;
        run('INSERT INTO site_pages(source_id, url, title, kind, depth, sig, lastmod, first_seen, last_seen, last_changed) VALUES(?,?,?,?,?,?,?,?,?,?)', src.id, e.url, e.title || '', e.kind || 'page', e.depth ?? 1, e.sig || '', e.lastmod || '', ts, ts, first ? null : ts);
        count++;
        if (!first) changes.push({ url: e.url, change: 'new', title: e.title || '', detail: e.kind === 'doc' ? '新文档' : '新页面' });
        continue;
      }
      if (e.gone) {
        if (r.status !== 'gone') { run("UPDATE site_pages SET status = 'gone', last_changed = ? WHERE id = ?", ts, r.id); changes.push({ url: e.url, change: 'removed', title: r.title, detail: '页面已无法访问（404 / 410）' }); }
        continue;
      }
      let changed = '';
      if (r.status === 'gone') changed = '页面恢复访问';
      else if (e.sig && r.sig) { const n = addedCount(r.sig, e.sig); if (n >= (cfg.changeMinLines || 3)) changed = `新增 ${n} 行内容`; }
      if (!changed && e.lastmod && r.lastmod && e.lastmod > r.lastmod) changed = `站点地图更新时间 ${e.lastmod.slice(0, 10)}`;
      run('UPDATE site_pages SET title = ?, status = ?, sig = ?, lastmod = ?, depth = ?, last_seen = ?, last_changed = ? WHERE id = ?',
        r.title || e.title || '', 'ok', e.sig || r.sig, e.lastmod || r.lastmod, Math.min(r.depth, e.depth ?? r.depth), ts, changed ? ts : r.last_changed, r.id);
      if (changed) changes.push({ url: e.url, change: r.status === 'gone' ? 'new' : 'changed', title: r.title || e.title || '', detail: changed });
    }
  });
  const c = { added: changes.filter((x) => x.change === 'new').length, changed: changes.filter((x) => x.change === 'changed').length, removed: changes.filter((x) => x.change === 'removed').length };
  const scanId = Number(run('INSERT INTO site_scans(source_id, run_id, kind, at, pages, added, changed, removed) VALUES(?,?,?,?,?,?,?,?)', src.id, runId, first ? 'baseline' : kind, ts, count, c.added, c.changed, c.removed).lastInsertRowid);
  tx(() => { for (const x of changes) run('INSERT INTO site_changes(scan_id, source_id, url, change, title, detail, at) VALUES(?,?,?,?,?,?,?)', scanId, src.id, x.url, x.change, x.title, x.detail, ts); });
  log('info', 'sitemap', `${src.name} 网站结构${first ? '（首次）' : ''}：${count} 个节点${first ? '' : `，新增 ${c.added} · 更新 ${c.changed} · 移除 ${c.removed}`}`, { topicId: src.topic_id, sourceId: src.id });
  return { scanId, first, pages: count, ...c, total: c.added + c.changed + c.removed };
}

async function readSitemapUrls(fetcher, src, ctx, limit = 2000) {
  const robots = await fetcher.robotsFor(src.url);
  const todo = robots.sitemaps.length ? [...robots.sitemaps] : [new URL('/sitemap.xml', src.url).toString()];
  const out = []; let n = 0;
  while (todo.length && n < 8 && out.length < limit) {
    const u = todo.shift(); n++;
    try {
      const r = await fetcher.get(u);
      if (!r.ok || !r.text || !/<(urlset|sitemapindex)/.test(r.text.slice(0, 2000))) continue;
      const sm = parseSitemap(r.text); out.push(...sm.urls); todo.push(...sm.sitemaps.slice(0, 6));
    } catch (e) { if (ctx.signal?.aborted) throw e; }
  }
  return out.slice(0, limit);
}

/** Re-read the site's main pages and sitemap and record what changed (daily check, or "build now"). */
export async function scanSite(src, ctx) {
  const cfg = { ...getSettings().crawl };
  const fetcher = createFetcher(cfg, ctx.signal);
  const col = createCollector(src);
  const known = all("SELECT url, depth, sig FROM site_pages WHERE source_id = ? AND kind = 'page' AND status = 'ok' ORDER BY depth, id", src.id);
  const root = normalizeUrl(src.url, src.url);
  const firstBuild = known.length === 0;
  // what to re-read: the entry page + the main section pages (or, on the first build, the entry page and its links)
  let targets = [{ url: root, depth: 0 }, ...known.filter((k) => k.sig && k.url !== root).slice(0, RECHECK_PAGES - 1)];
  const seen = new Set();
  for (let i = 0; i < targets.length && i < (firstBuild ? Math.max(RECHECK_PAGES, cfg.maxPages || 40) : RECHECK_PAGES); i++) {
    const t = targets[i]; if (seen.has(t.url)) continue; seen.add(t.url);
    ctx.checkPause?.();
    ctx.progress?.({ stage: '网站结构', current: t.url });
    let r;
    try { r = await fetcher.get(t.url); } catch (e) { if (ctx.signal?.aborted) throw e; continue; }
    if (r.blocked || r.buffer) continue;
    if (r.status === 404 || r.status === 410) { col.gone(t.url); continue; }
    if (!r.ok || !r.text) continue;
    const pg = extractPage(r.text, r.url);
    col.page(t.url, pg.title, t.depth ?? 0, pg.text);
    for (const l of pg.links) {
      if (sameSite(l.url, src.url) && !isSkippable(l.url) && await fetcher.allowed(l.url).catch(() => true)) {
        col.link(l.url, l.text, (t.depth ?? 0) + 1);
        if (firstBuild && (t.depth ?? 0) < 1 && !isDocUrl(l.url) && sameSite(l.url, src.url)) targets.push({ url: l.url, depth: (t.depth ?? 0) + 1 });
      }
    }
  }
  try { for (const u of await readSitemapUrls(fetcher, src, ctx)) { const n = normalizeUrl(u.loc, src.url); if (n) col.link(n, '', 2, u.lastmod || ''); } } catch (e) { if (ctx.signal?.aborted) throw e; }
  return recordStructure(src, col.entries(), { runId: ctx.runId || null, kind: firstBuild ? 'baseline' : 'check' });
}

// ---------------------------------------------------------------- read side (UI)
const segOf = (url) => {
  const u = new URL(url);
  const segs = decodeURIComponent(u.pathname).replace(/\/index\.(html?|php|aspx?)$/i, '/').split('/').filter(Boolean);
  if (u.search) { if (segs.length) segs[segs.length - 1] += u.search; else segs.push(u.search); }
  return { host: u.hostname.replace(/^www\./, ''), segs };
};

/** Flat node list (parent keys) of a source's map plus the changes of one scan (default: the latest). */
export function siteMap(sourceId, scanId) {
  const src = get('SELECT id, topic_id, name, url, site_map FROM sources WHERE id = ?', sourceId);
  if (!src) throw Object.assign(new Error('监测源不存在'), { status: 404 });
  const scans = all('SELECT * FROM site_scans WHERE source_id = ? ORDER BY id DESC LIMIT 200', sourceId);
  const scan = scanId === 'all' ? null : scans.find((s) => s.id === Number(scanId)) || scans[0] || null;
  const changes = scanId === 'all' ? all("SELECT * FROM site_changes WHERE source_id = ?", sourceId) : scan ? all('SELECT * FROM site_changes WHERE scan_id = ?', scan.id) : [];
  const chg = new Map(); for (const c of changes) chg.set(c.url, c);
  const rows = all('SELECT url, title, kind, status, depth, first_seen, last_changed FROM site_pages WHERE source_id = ?', sourceId);
  const hosts = new Set(rows.map((r) => { try { return segOf(r.url).host; } catch { return ''; } }));
  const multiHost = hosts.size > 1;
  const nodes = new Map();
  const rootKey = '/';
  nodes.set(rootKey, { key: rootKey, parent: null, name: multiHost ? src.name : [...hosts][0] || src.name, title: src.name, url: '', kind: 'section', status: 'ok' });
  const ensure = (key, parent, name) => { if (!nodes.has(key)) nodes.set(key, { key, parent, name, title: '', url: '', kind: 'section', status: 'ok' }); return nodes.get(key); };
  for (const r of rows) {
    let s; try { s = segOf(r.url); } catch { continue; }
    let parent = rootKey;
    if (multiHost) { const hk = `/${s.host}`; ensure(hk, rootKey, s.host); parent = hk; }
    let key = parent === rootKey ? '' : parent;
    for (const seg of s.segs) { key = `${key}/${seg}`; ensure(key, parent, seg); parent = key; }
    const n = nodes.get(parent);
    const c = chg.get(r.url);
    Object.assign(n, { url: r.url, title: r.title, kind: r.kind, status: r.status, firstSeen: r.first_seen, lastChanged: r.last_changed, change: c?.change || '', detail: c?.detail || '' });
  }
  // nodes for removed pages are kept (status gone) so their badge is visible
  return {
    source: src,
    scans: scans.map((s) => ({ id: s.id, runId: s.run_id, kind: s.kind, at: s.at, pages: s.pages, added: s.added, changed: s.changed, removed: s.removed })),
    scanId: scanId === 'all' ? 'all' : scan?.id || null,
    nodes: [...nodes.values()],
    changes: changes.map((c) => ({ url: c.url, change: c.change, title: c.title, detail: c.detail, at: c.at })),
  };
}

export const nodeHistory = (sourceId, url) => ({
  page: get('SELECT * FROM site_pages WHERE source_id = ? AND url = ?', sourceId, url) || null,
  changes: all('SELECT c.change, c.detail, c.at, s.run_id runId FROM site_changes c JOIN site_scans s ON s.id = c.scan_id WHERE c.source_id = ? AND c.url = ? ORDER BY c.id DESC', sourceId, url),
  item: get("SELECT id, title FROM items WHERE source_id = ? AND url = ? ORDER BY id DESC LIMIT 1", sourceId, url) || null,
});

/** Markdown outline of a map (for the task folder). Changed nodes of the latest scan are marked 🔴. */
export function siteMapOutline(sourceId) {
  const m = siteMap(sourceId);
  const kids = new Map(); for (const n of m.nodes) { if (n.parent !== null) { if (!kids.has(n.parent)) kids.set(n.parent, []); kids.get(n.parent).push(n); } }
  const mark = { new: '🔴 新增', changed: '🔴 更新', removed: '🔴 移除' };
  const lines = [`# ${m.source.name} · 网站结构`, '', `${m.source.url}`, '', m.scans[0] ? `最近一次扫描：${m.scans[0].at.slice(0, 16).replace('T', ' ')}，${m.scans[0].pages} 个页面；新增 ${m.scans[0].added} · 更新 ${m.scans[0].changed} · 移除 ${m.scans[0].removed}` : '', ''];
  const walk = (key, depth) => {
    for (const n of (kids.get(key) || []).sort((a, b) => a.name.localeCompare(b.name))) {
      if (depth > 6) continue;
      lines.push(`${'  '.repeat(depth)}- ${n.url ? `[${n.name}](${n.url})` : n.name}${n.title && n.title !== n.name ? ` — ${n.title}` : ''}${n.change ? ` ${mark[n.change]}` : ''}`);
      walk(n.key, depth + 1);
    }
  };
  lines.push(`- ${m.nodes[0].name}`); walk('/', 1);
  return lines.join('\n');
}
