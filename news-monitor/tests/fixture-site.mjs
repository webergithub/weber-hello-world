import http from 'node:http';

/** A small fake company website: robots.txt, sitemap, newsroom, PDF, RSS and a vendor section. */
export function createFixture() {
const site = { extraNews: [], homeExtra: '', vendorExtra: [], gone: new Set() };
const PDF = Buffer.from('%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const page = (title, body, links = []) => `<!doctype html><html><head><title>${title}</title><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body><nav>menu</nav><main><h1>${title}</h1>${body}<ul>${links.map(([h, t]) => `<li><a href="${h}">${t}</a></li>`).join('')}</ul></main></body></html>`;
const fixture = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
  if (site.gone.has(p)) return send(404, 'text/plain', 'gone');
  if (p === '/robots.txt') return send(200, 'text/plain', 'User-agent: *\nDisallow: /private\nSitemap: ' + `http://127.0.0.1:${fixture.address().port}/sitemap.xml`);
  if (p === '/sitemap.xml') return send(200, 'application/xml', `<?xml version="1.0"?><urlset><url><loc>http://127.0.0.1:${fixture.address().port}/news/old-2019</loc><lastmod>2019-05-01</lastmod></url></urlset>`);
  if (p === '/') return send(200, 'text/html', page('Turkish Airlines Home', `<p>Welcome to the official site of Turkish Airlines, flag carrier of Türkiye.</p>${site.homeExtra}`,
    [['/news/', 'News'], ['/about', 'About'], ['/private/secret', 'Secret'], ['/docs/annual-report.pdf', 'Annual report 2025'], ['https://elsewhere.example/', 'Ext']]));
  if (p === '/news/') return send(200, 'text/html', page('Newsroom', '<p>Latest press releases from THY.</p>',
    [['/news/a1', 'Fleet update'], ['/news/a2', 'New route'], ...site.extraNews.map((n) => [`/news/${n.slug}`, n.title])]));
  if (p.startsWith('/news/')) {
    const slug = p.slice(6); const extra = site.extraNews.find((n) => n.slug === slug);
    return send(200, 'text/html', `<html><head><title>${extra ? extra.title : 'Article ' + slug}</title><meta property="article:published_time" content="2026-11-0${slug.length % 9 + 1}T10:00:00Z"></head><body><article><h1>${extra ? extra.title : slug}</h1><p>${extra ? extra.body : 'Turkish Airlines announced something about ' + slug + ' with more details in this sentence.'}</p></article></body></html>`);
  }
  if (p === '/about') return send(200, 'text/html', page('About', '<p>About the company and its long history in aviation.</p>'));
  if (p === '/docs/annual-report.pdf') return send(200, 'application/pdf', PDF);
  if (p === '/feed.xml') return send(200, 'application/rss+xml', `<?xml version="1.0"?><rss><channel><title>f</title>${[{ slug: 'a1', title: 'Fleet update' }, ...site.extraNews].map((n) => `<item><title>${n.title}</title><link>http://127.0.0.1:${fixture.address().port}/news/${n.slug}</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item>`).join('')}</channel></rss>`);
  if (p === '/vendor/') return send(200, 'text/html', page('Vendor newsroom', '<p>Vendor news.</p>', [['/vendor/news/v1', 'Vendor launches product'], ...site.vendorExtra.map((v) => [`/vendor/news/${v.slug}`, v.title])]));
  if (p.startsWith('/vendor/news/')) { const v = site.vendorExtra.find((x) => p.endsWith(x.slug)); return send(200, 'text/html', `<html><head><title>${v?.title || 'Vendor launches product'}</title></head><body><article><p>${v?.body || 'A generic product launch with no customer named in this text.'}</p></article></body></html>`); }
  if (p.startsWith('/private')) return send(200, 'text/html', page('Secret', 'should never be fetched'));
  send(404, 'text/plain', 'nf');
});

  return { fixture, site };
}
