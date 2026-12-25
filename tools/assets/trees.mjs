// node trees.mjs <资产缓存目录> → 写出 <目录>/out/trees.json
import { createRequire } from 'module'; import http from 'http'; import fs from 'fs';
const root = process.argv[2], { chromium } = createRequire('/opt/node-tools/')('playwright');
const s = http.createServer((q, r) => { const p = root + decodeURIComponent(q.url.split('?')[0]); if (!fs.existsSync(p)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': /js$/.test(p) ? 'text/javascript' : 'text/html' }); fs.createReadStream(p).pipe(r); }).listen(0);
const b = await chromium.launch(), p = await b.newPage(); p.on('pageerror', (e) => console.log(String(e).slice(0, 400)));
await p.goto(`http://localhost:${s.address().port}/trees.html`); await p.waitForFunction('window.done', null, { timeout: 60000 });
const o = await p.evaluate('window.out'); fs.writeFileSync(root + '/out/trees.json', JSON.stringify(o)); for (const k in o) console.log(k, 'bark', o[k].bark.tris, 'leaf', o[k].leaf.tris, 'w', o[k].w.toFixed(1)); await b.close(); s.close();
