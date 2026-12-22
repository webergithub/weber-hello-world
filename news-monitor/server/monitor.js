// Baseline building and incremental checks for one monitoring source.
import fs from 'node:fs';
import path from 'node:path';
import { all, get, run, now, parseJson } from './db.js';
import { DATA_DIR } from './paths.js';
import { saveDocument, screenshotPath, wsRef, touchWorkspace } from './workspace.js';
import { getSettings } from './settings.js';
import { log } from './log.js';
import { tryTask } from './ai.js';
import { notify } from './notify.js';
import { takeScreenshot } from './screenshot.js';
import { createCollector, recordStructure, scanSite } from './sitemap.js';
import {
  createFetcher, extractPage, parseFeed, parseSitemap, isFeed, normalizeUrl, sameSite, isDocUrl, isSkippable,
  looksNewsy, sha1, matchTerms, addedLines, pdfText, extractiveSummary,
} from './crawler.js';

export const SOCIAL = new Set(['linkedin', 'facebook', 'x', 'instagram', 'youtube', 'weibo', 'wechat']);
export const FEED_TYPES = new Set(['rss', 'news_search']);

// tracking terms used for matching (related vendors are context only and never matched)
export const termsOf = (topicId) => all("SELECT term FROM terms WHERE topic_id = ? AND enabled = 1 AND deleted_at IS NULL AND role != 'vendor' ORDER BY sort, id", topicId).map((t) => t.term);

// Google News RSS search, one per monitored language (hl / gl / ceid as Google uses them)
export const NEWS_LOCALE = {
  zh: ['zh-CN', 'CN', 'CN:zh-Hans'], en: ['en-US', 'US', 'US:en'], tr: ['tr', 'TR', 'TR:tr'], fr: ['fr', 'FR', 'FR:fr'], es: ['es-419', 'MX', 'MX:es-419'],
  de: ['de', 'DE', 'DE:de'], ar: ['ar', 'AE', 'AE:ar'], ru: ['ru', 'RU', 'RU:ru'], pt: ['pt-BR', 'BR', 'BR:pt-419'], it: ['it', 'IT', 'IT:it'], ja: ['ja', 'JP', 'JP:ja'],
  ko: ['ko', 'KR', 'KR:ko'], nl: ['nl', 'NL', 'NL:nl'], pl: ['pl', 'PL', 'PL:pl'], id: ['id', 'ID', 'ID:id'], ms: ['ms', 'MY', 'MY:ms'], th: ['th', 'TH', 'TH:th'],
  vi: ['vi', 'VN', 'VN:vi'], hi: ['hi', 'IN', 'IN:hi'], he: ['he', 'IL', 'IL:he'], el: ['el', 'GR', 'GR:el'], sv: ['sv', 'SE', 'SE:sv'], uk: ['uk', 'UA', 'UA:uk'],
};
export const NEWS_WINDOW = '7d'; // news searches ask for the last 7 days, so the newest reports are not crowded out by older “relevant” ones
/** Google News RSS search: (term OR term …) [restricted to (site:a OR site:b …)] when:7d */
export function newsSearchUrl(terms, lang = 'en', { sites = [], when = NEWS_WINDOW } = {}) {
  const t = terms.slice(0, 8).map((x) => (/\s/.test(x) ? `"${x}"` : x));
  let q = t.length > 1 ? `(${t.join(' OR ')})` : t[0] || '';
  if (sites.length) q += ` (${sites.map((d) => `site:${d}`).join(' OR ')})`;
  if (when) q += ` when:${when}`;
  const [hl, gl, ceid] = NEWS_LOCALE[lang] || NEWS_LOCALE.en;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${hl}&gl=${gl}&ceid=${encodeURIComponent(ceid)}`;
}
const STALE_DAYS = 14;
/** A search result published more than 14 days ago is not news (dates the feed does not give are not judged). */
export const isStale = (published, now = Date.now()) => { const t = published ? +new Date(published) : NaN; return Number.isFinite(t) && now - t > STALE_DAYS * 86400000; };
/** Older Google News search sources (no time window) are read with the 7-day window too. */
export function freshNewsUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== 'news.google.com' || !u.pathname.startsWith('/rss/search')) return url;
    const q = u.searchParams.get('q') || '';
    if (/\bwhen:\d+[hdmy]\b/.test(q)) return url;
    u.searchParams.set('q', `${q} when:${NEWS_WINDOW}`);
    return u.toString();
  } catch { return url; }
}

// ---------------------------------------------------------------- 重点媒体检索 (media-catalog groups)
const CJK = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
/** The tracking terms to search a group of media in `lang`: that language's terms first, then Latin names / codes. */
export function termsForLang(topicId, lang) {
  const rows = all("SELECT term, lang FROM terms WHERE topic_id = ? AND enabled = 1 AND deleted_at IS NULL AND role != 'vendor' ORDER BY sort, id", topicId);
  const own = rows.filter((r) => r.lang === lang).map((r) => r.term);
  const latin = rows.filter((r) => !CJK.test(r.term) && r.term.length >= 3).map((r) => r.term);
  const cjk = rows.filter((r) => CJK.test(r.term)).map((r) => r.term);
  const pick = lang === 'zh' || lang === 'ja' || lang === 'ko' ? [...own, ...(own.length ? [] : cjk)] : [...own, ...latin];
  return [...new Set(pick)].slice(0, 8);
}
const SITES_PER_QUERY = 5;
/** Sources (news_search) for one media group: one search per ≤5 sites, built from the topic's current terms. */
export function mediaSources(topicId, group) {
  const terms = termsForLang(topicId, group.lang); if (!terms.length) return [];
  const chunks = [];
  for (let i = 0; i < group.sites.length; i += SITES_PER_QUERY) chunks.push(group.sites.slice(i, i + SITES_PER_QUERY));
  return chunks.map((sites, n) => ({
    name: `重点媒体 · ${group.label}${chunks.length > 1 ? `（${n + 1}/${chunks.length}）` : ''}`,
    url: newsSearchUrl(terms, group.lang, { sites: sites.map((x) => x.domain) }),
    type: 'news_search', category: group.category, lang: group.lang, media_key: `${group.key}#${n}`,
    reason: `在 ${sites.map((x) => x.name).join('、')} 中检索跟踪词的最新报道`, keyword_filter: false, origin: 'auto',
  }));
}
/** A media search is rebuilt from the current tracking terms each time it is read (terms added later are searched too). */
export async function mediaUrlOf(src) {
  if (!src.media_key) return null;
  const { groupByKey } = await import('./media-catalog.js');
  const [key, n] = src.media_key.split('#');
  const group = groupByKey(key); if (!group) return null;
  return mediaSources(src.topic_id, group)[Number(n) || 0]?.url || null;
}

const rel = (abs) => path.relative(DATA_DIR, abs).split(path.sep).join('/');

function insertItem(src, it, ctx) {
  const ts = now();
  const r = run(`INSERT INTO items(source_id, topic_id, url, kind, title, published_at, text, text_hash, summary, summary_engine, matched_terms,
      content_type, size, file_path, is_baseline, change_type, diff_excerpt, run_id, first_seen, last_seen)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id, url) DO NOTHING`,
  src.id, src.topic_id, it.url, it.kind || 'page', it.title || '', it.published || null, it.text || '', sha1(it.text || ''),
  it.summary || '', it.summaryEngine || '', JSON.stringify(it.matched || []), it.contentType || '', it.size || 0, it.filePath || '',
  it.isBaseline ? 1 : 0, it.changeType || '', it.diff || '', ctx.runId || null, ts, ts);
  return r.changes ? Number(r.lastInsertRowid) : null;
}

const knownUrls = (sourceId) => new Set(all('SELECT url FROM items WHERE source_id = ?', sourceId).map((r) => r.url));

async function saveDoc(src, url, fetcher, cfg, ctx) {
  const r = await fetcher.get(url, { binary: true, maxBytes: cfg.maxDocMB * 1024 * 1024 });
  if (r.blocked) return { skipped: 'robots' };
  if (r.tooLarge) { ctx.feed('warn', `文档过大已跳过（${(r.size / 1048576).toFixed(1)} MB）`, url); return { skipped: 'size' }; }
  if (!r.ok || !r.buffer) return { error: `HTTP ${r.status}` };
  const ext = (url.match(/\.([a-z0-9]{2,5})(\?|#|$)/i)?.[1] || 'bin').toLowerCase();
  // saved into the task workspace: 文档/<来源>/<original file name>
  const ref = saveDocument(src.topic_id, src.name, url, r.buffer);
  const text = ext === 'pdf' ? await pdfText(r.buffer) : '';
  return { file: ref, size: r.buffer.length, contentType: r.contentType, text };
}

function docTitle(url, linkText) {
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || url);
  return linkText && linkText.length > 3 ? `${linkText}（${name}）` : name;
}

// ---------------------------------------------------------------- baseline
export async function baselineSource(src, ctx) {
  const cfg = { ...getSettings().crawl };
  const maxPages = src.max_pages || cfg.maxPages; const maxDepth = src.max_depth ?? cfg.maxDepth;
  const terms = termsOf(src.topic_id);
  const lctx = { topicId: src.topic_id, sourceId: src.id };
  const stats = { pages: 0, docs: 0, articles: 0, errors: 0, skipped: 0 };
  run("UPDATE sources SET status = 'baselining', last_error = '' WHERE id = ?", src.id);

  if (SOCIAL.has(src.type) && !src.feed_url) {
    run("UPDATE sources SET status = 'restricted', status_note = ? WHERE id = ?", '社交平台需登录，无法公开抓取；可填写 RSS 订阅地址（如 RSSHub 桥接）后重建基线', src.id);
    ctx.feed('warn', '社交平台未配置订阅地址，已标记为“受限”', src.url);
    log('warn', 'baseline', `${src.name}：社交平台受限，跳过`, lctx);
    return { ...stats, restricted: true };
  }

  const fetcher = createFetcher(cfg, ctx.signal);
  const feedUrl = (await mediaUrlOf(src)) || freshNewsUrl(src.feed_url || (FEED_TYPES.has(src.type) ? src.url : ''));
  const watch = [];

  if (feedUrl) {
    const items = await readFeed(feedUrl, fetcher, ctx);
    for (const it of items) {
      const matched = matchTerms(`${it.title}\n${it.summary}`, terms);
      if (insertItem(src, { url: it.url, kind: 'article', title: it.title, published: it.published, text: it.summary, summary: extractiveSummary(it.title, it.summary), summaryEngine: 'extract', matched, isBaseline: true }, ctx)) stats.articles++;
    }
    watch.push({ url: feedUrl, kind: 'feed' });
    ctx.feed('ok', `订阅源基线：${items.length} 条`, feedUrl);
  } else {
    const known = knownUrls(src.id);
    const col = src.site_map ? createCollector(src) : null;   // 网站结构图
    const queue = [{ url: normalizeUrl(src.url, src.url), depth: 0, text: src.name }];
    const queued = new Set([queue[0].url]);
    const docs = new Map();
    // History from sitemaps: newest news-like URLs first.
    try {
      const robots = await fetcher.robotsFor(src.url);
      const sm = await readSitemaps(robots.sitemaps.length ? robots.sitemaps : [new URL('/sitemap.xml', src.url).toString()], fetcher, ctx, col ? 2000 : 400);
      if (col) for (const u of sm) { const n = normalizeUrl(u.loc, src.url); if (n) col.link(n, '', 2, u.lastmod || ''); }
      const picks = sm.filter((u) => sameSite(u.loc, src.url) && (looksNewsy(u.loc) || isDocUrl(u.loc)))
        .sort((a, b) => (b.lastmod || '').localeCompare(a.lastmod || '')).slice(0, Math.ceil(maxPages / 2));
      for (const p of picks) { const u = normalizeUrl(p.loc, src.url); if (u && !queued.has(u)) { queued.add(u); (isDocUrl(u) ? docs.set(u, '') : queue.push({ url: u, depth: maxDepth, text: '' })); } }
      if (picks.length) ctx.feed('info', `站点地图发现 ${picks.length} 个历史内容地址`, src.url);
      if (sm.length) watch.push(...(robots.sitemaps.length ? robots.sitemaps : [new URL('/sitemap.xml', src.url).toString()]).slice(0, 3).map((u) => ({ url: u, kind: 'sitemap' })));
    } catch (e) { if (ctx.signal?.aborted) throw e; }

    while (queue.length && stats.pages < maxPages) {
      ctx.checkPause?.();
      // breadth-first, but news-like pages first
      queue.sort((a, b) => a.depth - b.depth || Number(looksNewsy(b.url)) - Number(looksNewsy(a.url)));
      const { url, depth } = queue.shift();
      ctx.progress({ stage: '下载页面', current: url, pages: stats.pages, docs: stats.docs });
      let r;
      try { r = await fetcher.get(url); } catch (e) { if (ctx.signal?.aborted) throw e; stats.errors++; ctx.feed('error', `下载失败：${e.message}`, url, e); continue; }
      if (r.blocked) { stats.skipped++; ctx.feed('info', 'robots.txt 不允许，已跳过', url); continue; }
      if (!r.ok) { stats.errors++; ctx.feed('warn', `HTTP ${r.status}`, url); if (depth === 0) throw new Error(`入口页面无法访问（HTTP ${r.status}）`); continue; }
      if (r.buffer) { if (isDocUrl(url) || /pdf|word|officedocument|powerpoint|excel/.test(r.contentType)) docs.set(url, ''); continue; }
      if (isFeed(r.text, r.contentType)) { watch.push({ url, kind: 'feed' }); continue; }
      const pg = extractPage(r.text, r.url);
      const newsy = looksNewsy(url) && depth > 0;
      const kind = depth === 0 ? 'page' : (pg.published || newsy) ? 'article' : 'page';
      const matched = matchTerms(`${pg.title}\n${pg.text}`, terms);
      if (col) {
        col.page(url, pg.title, depth, pg.text);
        for (const l of pg.links) if (sameSite(l.url, src.url) && !isSkippable(l.url) && await fetcher.allowed(l.url).catch(() => true)) col.link(l.url, l.text, depth + 1);
      }
      if (!known.has(url)) {
        insertItem(src, { url, kind, title: pg.title || url, published: pg.published, text: pg.text, summary: pg.description || extractiveSummary(pg.title, pg.text), summaryEngine: 'extract', matched, contentType: r.contentType, size: r.size, isBaseline: true }, ctx);
      }
      stats.pages++; if (kind === 'article') stats.articles++;
      ctx.feed('ok', `${kind === 'article' ? '文章' : '页面'}：${pg.title || url}`, url);
      for (const f of pg.feeds) if (!watch.some((w) => w.url === f)) watch.push({ url: f, kind: 'feed' });
      // listing pages (entry + news sections) are what the daily check re-reads
      if (depth === 0 || (depth === 1 && looksNewsy(url) && pg.links.length > 15)) watch.push({ url, kind: 'page' });
      for (const l of pg.links) {
        if (queued.has(l.url) || isSkippable(l.url)) continue;
        if (isDocUrl(l.url)) { if (!docs.has(l.url)) docs.set(l.url, l.text); continue; }
        if (depth + 1 <= maxDepth && sameSite(l.url, src.url)) { queued.add(l.url); queue.push({ url: l.url, depth: depth + 1 }); }
      }
    }

    let n = 0;
    for (const [url, linkText] of docs) {
      if (n >= cfg.maxDocs) break;
      ctx.checkPause?.();
      if (knownUrls(src.id).has(url)) continue;
      ctx.progress({ stage: '下载文档', current: url, pages: stats.pages, docs: stats.docs });
      try {
        const d = await saveDoc(src, url, fetcher, cfg, ctx);
        if (d.file) {
          insertItem(src, { url, kind: 'doc', title: docTitle(url, linkText), text: d.text, summary: extractiveSummary('', d.text), summaryEngine: 'extract', matched: matchTerms(d.text + linkText, terms), contentType: d.contentType, size: d.size, filePath: d.file, isBaseline: true }, ctx);
          stats.docs++; n++; ctx.feed('ok', `文档：${docTitle(url, linkText)}（${(d.size / 1024).toFixed(0)} KB）`, url);
        }
      } catch (e) { if (ctx.signal?.aborted) throw e; stats.errors++; ctx.feed('error', `文档下载失败：${e.message}`, url, e); }
    }
    if (col && col.size()) {
      const sm = recordStructure(src, col.entries(), { runId: ctx.runId || null, kind: 'baseline' });
      stats.sitePages = sm.pages; ctx.feed('ok', `网站结构图：${sm.pages} 个节点`, src.url);
    }
  }

  ctx.progress({ stage: '生成小结', current: src.name, pages: stats.pages, docs: stats.docs });
  const summary = await sourceSummary(src, ctx);
  const uniq = [...new Map(watch.map((w) => [w.url, w])).values()].slice(0, 12);
  run("UPDATE sources SET status = 'ready', status_note = '', watch_urls = ?, summary = ?, baseline_at = ?, last_checked = ? WHERE id = ?", JSON.stringify(uniq), summary, now(), now(), src.id);
  log('info', 'baseline', `${src.name} 基线完成：页面 ${stats.pages}，文章 ${stats.articles}，文档 ${stats.docs}，错误 ${stats.errors}`, lctx);
  return stats;
}

async function readFeed(url, fetcher, ctx) {
  const r = await fetcher.get(url);
  if (r.blocked) throw new Error('robots.txt 不允许读取该订阅源');
  if (!r.ok) throw new Error(`订阅源无法访问（HTTP ${r.status}）`);
  if (!r.text || !isFeed(r.text, r.contentType)) throw new Error('地址不是 RSS/Atom 订阅源');
  return parseFeed(r.text, url);
}

async function readSitemaps(urls, fetcher, ctx, limit) {
  const out = []; const todo = [...urls]; let fetched = 0;
  while (todo.length && fetched < 6 && out.length < limit) {
    const u = todo.shift(); fetched++;
    try {
      const r = await fetcher.get(u);
      if (!r.ok || !r.text || !/<(urlset|sitemapindex)/.test(r.text.slice(0, 2000))) continue;
      const sm = parseSitemap(r.text);
      out.push(...sm.urls);
      // prefer news / post sitemaps in an index
      todo.push(...sm.sitemaps.sort((a, b) => Number(looksNewsy(b)) - Number(looksNewsy(a))).slice(0, 4));
    } catch (e) { if (ctx.signal?.aborted) throw e; }
  }
  return out.slice(0, limit);
}

export async function sourceSummary(src, ctx) {
  const items = all('SELECT kind, title, published_at, summary FROM items WHERE source_id = ? ORDER BY COALESCE(published_at, first_seen) DESC LIMIT 60', src.id);
  if (!items.length) return '';
  const ai = await tryTask('summarizeSource', { name: src.name, url: src.url, items }, { signal: ctx.signal, ctx: { topicId: src.topic_id, sourceId: src.id } });
  if (ai) { ctx.feed('ai', `AI 小结完成（${ai.engine}，${ai.ms} ms）`); return ai.result; }
  const c = { page: 0, article: 0, doc: 0 }; for (const i of items) c[i.kind] = (c[i.kind] || 0) + 1;
  return `【离线小结】已采集页面 ${c.page} 个、文章 ${c.article} 篇、文档 ${c.doc} 份。近期内容：\n` + items.filter((i) => i.kind !== 'page').slice(0, 8).map((i) => `· ${i.title}${i.published_at ? `（${i.published_at.slice(0, 10)}）` : ''}`).join('\n');
}

// ---------------------------------------------------------------- daily check
export async function checkSource(src, ctx) {
  const cfg = { ...getSettings().crawl };
  const terms = termsOf(src.topic_id);
  const lctx = { topicId: src.topic_id, sourceId: src.id };
  const stats = { checked: 0, newItems: 0, changed: 0, filtered: 0, errors: 0 };
  if (src.status !== 'ready') { ctx.feed('info', `尚未建立基线（${src.status}），跳过`, src.url); return { ...stats, skipped: true }; }
  const fetcher = createFetcher(cfg, ctx.signal);
  let watch = parseJson(src.watch_urls, []);
  if (!watch.length) watch.push({ url: src.feed_url || src.url, kind: src.feed_url || FEED_TYPES.has(src.type) ? 'feed' : 'page' });
  // media searches follow the current tracking terms; every Google News search reads the last 7 days
  const media = await mediaUrlOf(src);
  if (media) watch = [{ url: media, kind: 'feed' }];
  watch = watch.map((w) => (w.kind === 'feed' ? { ...w, url: freshNewsUrl(w.url) } : w));
  // anything already collected by any source of this topic is not news again
  const known = new Set([...knownUrls(src.id), ...all('SELECT url FROM items WHERE topic_id = ?', src.topic_id).map((r) => r.url)]);
  const candidates = new Map(); // url -> {kind, title, published, summary, linkText}

  for (const w of watch) {
    ctx.checkPause?.();
    ctx.progress({ stage: '检查更新', current: w.url, newItems: stats.newItems });
    try {
      if (w.kind === 'feed') {
        for (const it of await readFeed(w.url, fetcher, ctx)) if (!known.has(it.url)) candidates.set(it.url, { fromFeed: true, ...it });
      } else if (w.kind === 'sitemap') {
        const sm = await readSitemaps([w.url], fetcher, ctx, 2000);
        for (const u of sm) { const n = normalizeUrl(u.loc, src.url); if (n && !known.has(n) && sameSite(n, src.url) && (looksNewsy(n) || isDocUrl(n))) candidates.set(n, { published: u.lastmod }); }
      } else {
        const r = await fetcher.get(w.url);
        if (!r.ok || !r.text) { stats.errors++; ctx.feed('warn', `HTTP ${r.status}`, w.url); continue; }
        const pg = extractPage(r.text, r.url);
        for (const l of pg.links) {
          if (known.has(l.url) || candidates.has(l.url) || isSkippable(l.url)) continue;
          if (isDocUrl(l.url) || (sameSite(l.url, src.url) && looksNewsy(l.url) && l.url !== w.url)) candidates.set(l.url, { linkText: l.text });
        }
        // page content change
        const prev = get('SELECT id, text FROM items WHERE source_id = ? AND url = ?', src.id, w.url);
        if (prev && cfg.notifyPageChange) {
          const added = addedLines(prev.text, pg.text);
          if (added.length >= cfg.changeMinLines) {
            const matched = matchTerms(added.join('\n'), terms);
            if (!src.keyword_filter || matched.length) {
              const id = insertItem(src, { url: `${w.url}#changed-${Date.now()}`, kind: 'change', title: `页面内容更新：${pg.title || w.url}`, text: pg.text, diff: added.slice(0, 40).join('\n'), summary: added.slice(0, 5).join('；').slice(0, 300), summaryEngine: 'diff', matched, isBaseline: false, changeType: 'changed' }, ctx);
              if (id) { await finishUpdate(src, id, w.url, cfg, ctx); stats.changed++; ctx.feed('new', `页面有 ${added.length} 行新增内容`, w.url); }
            }
          }
          run('UPDATE items SET text = ?, text_hash = ?, last_seen = ? WHERE id = ?', pg.text, sha1(pg.text), now(), prev.id);
        }
      }
      stats.checked++;
    } catch (e) {
      if (ctx.signal?.aborted) throw e;
      stats.errors++; ctx.feed('error', e.message, w.url, e);
    }
  }

  // what to read first: links whose text already names a tracking term, then the newest; search results need no page
  // download, so all of them are taken; filtered media sites get a larger budget than ordinary sites
  const cap = src.type === 'news_search' ? 150 : src.keyword_filter ? 60 : 30;
  const score = ([, m]) => (matchTerms(`${m.title || ''} ${m.linkText || ''}`, terms).length ? 2 : 0) + (m.published ? 1 : 0);
  const list = [...candidates.entries()]
    .map((e, i) => [e, i]).sort((a, b) => score(b[0]) - score(a[0]) || String(b[0][1].published || '').localeCompare(String(a[0][1].published || '')) || a[1] - b[1])
    .map(([e]) => e).slice(0, cap);
  if (list.length) ctx.feed('info', `发现 ${candidates.size} 个新地址${candidates.size > cap ? `（本次处理前 ${cap} 个，命中跟踪词的优先）` : ''}`, src.url);
  const fresh = [];
  for (const [url, meta] of list) {
    ctx.checkPause?.();
    ctx.progress({ stage: '读取新内容', current: url, newItems: stats.newItems });
    try {
      let item;
      if (isDocUrl(url)) {
        const d = await saveDoc(src, url, fetcher, cfg, ctx); if (!d.file) continue;
        item = { url, kind: 'doc', title: docTitle(url, meta.linkText), text: d.text, filePath: d.file, size: d.size, contentType: d.contentType };
      } else if (meta.fromFeed && src.type === 'news_search') {
        item = { url, kind: 'article', title: meta.title, published: meta.published, text: [meta.summary, meta.source && `来源：${meta.source}`].filter(Boolean).join('\n') };
        // Google sometimes ignores when:7d in site-restricted searches: an old report seen for the first time is kept as
        // background material (library, panorama), never announced as news
        if (isStale(meta.published)) {
          insertItem(src, { ...item, matched: matchTerms(`${item.title}\n${item.text}`, terms), summary: extractiveSummary(item.title, item.text), summaryEngine: 'extract', isBaseline: true }, ctx);
          stats.old = (stats.old || 0) + 1; continue;
        }
      } else {
        const r = await fetcher.get(url);
        if (!r.ok || !r.text) { if (meta.fromFeed) item = { url, kind: 'article', title: meta.title, published: meta.published, text: meta.summary }; else continue; }
        else { const pg = extractPage(r.text, r.url); item = { url, kind: 'article', title: pg.title || meta.title || url, published: pg.published || meta.published, text: pg.text || meta.summary, contentType: r.contentType, size: r.size }; }
      }
      item.matched = matchTerms(`${item.title}\n${item.text}\n${meta.linkText || ''}`, terms);
      if (src.keyword_filter && !item.matched.length) {
        insertItem(src, { ...item, summary: extractiveSummary(item.title, item.text), summaryEngine: 'extract', isBaseline: true, changeType: 'filtered' }, ctx);
        stats.filtered++; ctx.feed('info', `未命中跟踪词，仅记录：${item.title}`, url); continue;
      }
      const id = insertItem(src, { ...item, isBaseline: false, changeType: 'new' }, ctx);
      if (!id) continue;
      // a search result is a title and a one-line snippet: nothing for the model to summarise (saves one call per result)
      const ai = src.type === 'news_search' ? null : await tryTask('summarize', { title: item.title, text: item.text || item.title, terms: item.matched }, { signal: ctx.signal, ctx: lctx });
      run('UPDATE items SET summary = ?, summary_engine = ? WHERE id = ?', ai ? ai.result : extractiveSummary(item.title, item.text), ai ? ai.engine : 'extract', id);
      if (ai) ctx.feed('ai', `AI 摘要（${ai.ms} ms，${ai.tokens} tokens）`, url);
      await finishUpdate(src, id, url, cfg, ctx);
      fresh.push({ id, title: item.title, matched: item.matched });
      stats.newItems++; ctx.feed('new', `新${item.kind === 'doc' ? '文档' : '内容'}：${item.title}`, url);
    } catch (e) { if (ctx.signal?.aborted) throw e; stats.errors++; ctx.feed('error', e.message, url, e); }
  }

  const topic = get('SELECT name FROM topics WHERE id = ?', src.topic_id);
  if (src.site_map && !(src.feed_url || FEED_TYPES.has(src.type) || SOCIAL.has(src.type))) {
    try {
      const sm = await scanSite(src, ctx);
      stats.siteChanges = sm.total;
      ctx.feed(sm.total ? 'new' : 'info', sm.first ? `网站结构图已建立：${sm.pages} 个节点` : `网站结构：新增 ${sm.added} · 更新 ${sm.changed} · 移除 ${sm.removed}`, src.url);
      if (sm.total) notify({ category: '网站结构', level: 'info', topicId: src.topic_id, message: `【${topic?.name}】${src.name} 网站结构有 ${sm.total} 处变化（新增 ${sm.added} · 更新 ${sm.changed} · 移除 ${sm.removed}）`, target: { view: 'sitemap', topicId: src.topic_id, sourceId: src.id } });
    } catch (e) { if (ctx.signal?.aborted) throw e; stats.errors++; ctx.feed('error', `网站结构扫描失败：${e.message}`, src.url, e); }
  }
  if (fresh.length && fresh.length <= 5) {
    for (const f of fresh) notify({ category: '新动态', level: 'success', topicId: src.topic_id, message: `【${topic?.name}】${src.name} 发布：${f.title}${f.matched.length ? `（命中：${f.matched.slice(0, 3).join('、')}）` : ''}`, target: { view: 'item', topicId: src.topic_id, itemId: f.id } });
  } else if (fresh.length) {
    notify({ category: '新动态', level: 'success', topicId: src.topic_id, message: `【${topic?.name}】${src.name} 发现 ${fresh.length} 条新内容`, target: { view: 'updates', topicId: src.topic_id, sourceId: src.id } });
  }
  if (stats.changed && !fresh.length) notify({ category: '页面更新', level: 'info', topicId: src.topic_id, message: `【${topic?.name}】${src.name} 页面内容有更新`, target: { view: 'updates', topicId: src.topic_id, sourceId: src.id } });
  run("UPDATE sources SET last_checked = ?, last_error = ? WHERE id = ?", now(), stats.errors && !stats.checked ? '所有监测地址均检查失败' : '', src.id);
  log('info', 'check', `${src.name} 检查完成：新内容 ${stats.newItems}，页面更新 ${stats.changed}，过滤 ${stats.filtered}，错误 ${stats.errors}`, lctx);
  if (stats.old) ctx.feed('info', `${stats.old} 条较早的检索结果（超过 14 天）已存入资料库，不作为新动态`, src.url);
  return stats;
}

async function finishUpdate(src, itemId, url, cfg, ctx) {
  if (!cfg.screenshots || isDocUrl(url)) return;
  ctx.progress({ stage: '截图', current: url });
  const title = get('SELECT title FROM items WHERE id = ?', itemId)?.title || '';
  const out = screenshotPath(src.topic_id, src.name, itemId, title);
  const ok = await takeScreenshot(url.replace(/#changed-\d+$/, ''), out, { userAgent: cfg.userAgent, timeoutSec: cfg.timeoutSec + 10 });
  if (ok) { run('UPDATE items SET screenshot_path = ? WHERE id = ?', wsRef(src.topic_id, out), itemId); ctx.feed('ok', '已截图', url); }
}
