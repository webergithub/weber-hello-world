// Polite fetching + HTML / feed / sitemap parsing. Public pages only; robots.txt respected by default.
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';

export const DOC_EXT = /\.(pdf|docx?|pptx?|xlsx?|csv|rtf|odt|odp)(\?|#|$)/i;
const SKIP_EXT = /\.(jpe?g|png|gif|webp|svg|ico|css|js|mjs|woff2?|ttf|eot|mp4|mp3|webm|avi|mov|zip|rar|7z|gz|exe|dmg|apk|json|xml)(\?|#|$)/i;
const NEWSY = /(news|press|media|blog|article|stories|story|announcement|newsroom|insights|updates|events|haber|duyuru|basin|investor|ir\b|report|publication|resources)/i;

export const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

export function normalizeUrl(href, base) {
  try {
    const u = new URL(href, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|share)/i.test(p)) u.searchParams.delete(p);
    return u.toString();
  } catch { return null; }
}

export const sameSite = (a, b) => {
  try { const ha = new URL(a).hostname.replace(/^www\./, ''); const hb = new URL(b).hostname.replace(/^www\./, ''); return ha === hb || ha.endsWith('.' + hb) || hb.endsWith('.' + ha); } catch { return false; }
};
export const isDocUrl = (u) => DOC_EXT.test(u);
export const isSkippable = (u) => SKIP_EXT.test(u) && !DOC_EXT.test(u);
export const looksNewsy = (u) => NEWSY.test(new URL(u).pathname);

// ---------- robots.txt ----------
function parseRobots(txt) {
  const groups = []; let cur = null; const sitemaps = [];
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
    const [k, ...rest] = line.split(':'); const v = rest.join(':').trim(); const key = k.toLowerCase();
    if (key === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); }
    else if ((key === 'disallow' || key === 'allow') && cur) cur.rules.push({ allow: key === 'allow', path: v });
    else if (key === 'sitemap') sitemaps.push(v);
  }
  const g = groups.find((x) => x.agents.some((a) => a.includes('newsmonitor'))) || groups.find((x) => x.agents.includes('*'));
  return { rules: g ? g.rules : [], sitemaps };
}
function robotsAllows(rules, pathname) {
  let best = null;
  for (const r of rules) {
    if (!r.path) continue;
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(pathname) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

export function createFetcher(cfg, signal) {
  const lastHit = new Map(); const robots = new Map();
  const sleep = (ms) => new Promise((r, j) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); j(new DOMException('aborted', 'AbortError')); }, { once: true }); });

  async function raw(url, { accept } = {}) {
    const host = new URL(url).host;
    const wait = (lastHit.get(host) || 0) + cfg.delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastHit.set(host, Date.now());
    const sig = AbortSignal.any([AbortSignal.timeout(cfg.timeoutSec * 1000), ...(signal ? [signal] : [])]);
    // desktop: Electron net.fetch (system proxy, Windows certificate store); otherwise Node fetch
    const doFetch = (globalThis.__nmDesktop && globalThis.__nmDesktop.fetch) || fetch;
    return doFetch(url, { signal: sig, redirect: 'follow', headers: { 'User-Agent': cfg.userAgent, Accept: accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en,zh-CN;q=0.9,tr;q=0.8' } });
  }

  async function robotsFor(url) {
    const origin = new URL(url).origin;
    if (!robots.has(origin)) {
      let parsed = { rules: [], sitemaps: [] };
      try { const r = await raw(origin + '/robots.txt', { accept: 'text/plain' }); if (r.ok) parsed = parseRobots(await r.text()); } catch (e) { if (e.name === 'AbortError' && signal?.aborted) throw e; }
      robots.set(origin, parsed);
    }
    return robots.get(origin);
  }

  return {
    robotsFor,
    async allowed(url) { if (!cfg.respectRobots) return true; const r = await robotsFor(url); const u = new URL(url); return robotsAllows(r.rules, u.pathname + u.search); },
    /** Returns {ok, status, url, contentType, text?, buffer?, size} */
    async get(url, { binary = false, maxBytes } = {}) {
      if (cfg.respectRobots && !(await this.allowed(url))) return { ok: false, status: 0, url, blocked: 'robots' };
      const res = await raw(url);
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const len = Number(res.headers.get('content-length') || 0);
      if (maxBytes && len > maxBytes) { res.body?.cancel(); return { ok: false, status: res.status, url: (res.url || url), contentType, size: len, tooLarge: true }; }
      if (binary || !/text|html|xml|json|rss|atom/.test(contentType)) {
        const buffer = Buffer.from(await res.arrayBuffer());
        if (maxBytes && buffer.length > maxBytes) return { ok: false, status: res.status, url: (res.url || url), contentType, size: buffer.length, tooLarge: true };
        return { ok: res.ok, status: res.status, url: (res.url || url), contentType, buffer, size: buffer.length };
      }
      const text = await res.text();
      return { ok: res.ok, status: res.status, url: (res.url || url), contentType, text, size: text.length };
    },
  };
}

// ---------- parsing ----------
const BLOCK = 'p,div,li,h1,h2,h3,h4,h5,h6,tr,br,section,article,blockquote,dd,dt,figcaption';

export function extractPage(html, baseUrl) {
  const $ = cheerio.load(html);
  const title = ($('meta[property="og:title"]').attr('content') || $('title').first().text() || $('h1').first().text() || '').replace(/\s+/g, ' ').trim();
  const description = ($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '').trim();
  const published = $('meta[property="article:published_time"]').attr('content') || $('meta[name="pubdate"]').attr('content') || $('meta[name="date"]').attr('content') || $('time[datetime]').first().attr('datetime') || null;
  const feeds = [];
  $('link[rel="alternate"]').each((_, el) => { const t = $(el).attr('type') || ''; if (/rss|atom/.test(t)) { const u = normalizeUrl($(el).attr('href'), baseUrl); if (u) feeds.push(u); } });
  const links = []; const seen = new Set();
  $('a[href]').each((_, el) => {
    const u = normalizeUrl($(el).attr('href'), baseUrl);
    if (!u || seen.has(u)) return; seen.add(u);
    links.push({ url: u, text: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 200) });
  });
  $('script,style,noscript,svg,iframe,form,template,[aria-hidden="true"]').remove();
  let root = $('article').first(); if (!root.length) root = $('main').first(); if (!root.length) { $('nav,header,footer,aside').remove(); root = $('body'); }
  root.find(BLOCK).each((_, el) => { $(el).prepend('\n'); });
  const text = root.text().split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 1).join('\n');
  return { title, description, published: toIso(published), feeds, links, text };
}

export function isFeed(text, contentType = '') {
  return /rss|atom/.test(contentType) || /^\s*(<\?xml[^>]*>\s*)?<(rss|feed|rdf:RDF)[\s>]/i.test(text.slice(0, 500));
}

export function parseFeed(xml, baseUrl) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = [];
  $('item, entry').each((_, el) => {
    const e = $(el);
    const link = e.find('link[href]').attr('href') || e.find('link').first().text() || e.find('guid').text();
    const url = normalizeUrl(link?.trim(), baseUrl); if (!url) return;
    const html = e.find('content\\:encoded').text() || e.find('description').text() || e.find('summary').text() || e.find('content').text();
    items.push({ url, title: e.find('title').first().text().trim(), published: toIso(e.find('pubDate').text() || e.find('published').text() || e.find('updated').text() || e.find('dc\\:date').text()), summary: cheerio.load(html || '').text().replace(/\s+/g, ' ').trim().slice(0, 2000), source: e.find('source').text().trim() });
  });
  return items;
}

export function parseSitemap(xml) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const urls = []; const sitemaps = [];
  $('sitemap > loc').each((_, el) => sitemaps.push($(el).text().trim()));
  $('url').each((_, el) => urls.push({ loc: $(el).find('loc').text().trim(), lastmod: toIso($(el).find('lastmod').text().trim()) }));
  return { urls, sitemaps };
}

export function toIso(s) {
  if (!s) return null; const d = new Date(s.trim());
  return isNaN(d) ? null : d.toISOString();
}

// ---------- matching / diff ----------
export function matchTerms(text, terms) {
  const hay = text || ''; const lower = hay.toLowerCase(); const out = [];
  for (const t of terms) {
    if (!t) continue;
    if (/^[A-Za-z0-9]{1,4}$/.test(t)) { // short codes such as THY / TK: whole word, case-sensitive
      if (new RegExp(`(^|[^A-Za-z0-9])${t}([^A-Za-z0-9]|$)`).test(hay)) out.push(t);
    } else if (lower.includes(t.toLowerCase())) out.push(t);
  }
  return out;
}

export function addedLines(oldText, newText) {
  const old = new Set((oldText || '').split('\n').map((l) => l.trim()));
  return (newText || '').split('\n').map((l) => l.trim()).filter((l) => l.length > 12 && !old.has(l));
}

export async function pdfText(buffer) {
  try {
    const { default: pdf } = await import('pdf-parse/lib/pdf-parse.js');
    const r = await pdf(buffer, { max: 30 });
    return r.text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  } catch { return ''; }
}

export function extractiveSummary(title, text, max = 220) {
  const sentences = (text || '').replace(/\n+/g, '。').split(/(?<=[。！？.!?])\s*/).map((s) => s.trim()).filter((s) => s.length > 20 && s !== title);
  let out = '';
  for (const s of sentences) { if ((out + s).length > max) break; out += s + ' '; }
  return (out || (text || '').slice(0, max)).trim();
}
