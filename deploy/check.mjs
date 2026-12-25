// 核对：页面与适配层引用的本地文件都存在，且都在部署清单里
import fs from 'fs';
const root = new URL('..', import.meta.url).pathname, L = fs.readFileSync(root + 'deploy/manifest.txt', 'utf8').split('\n').filter(Boolean), html = fs.readFileSync(root + 'index.html', 'utf8');
const need = [...html.matchAll(/(?:src|href)="(?!https?:|#|data:|\/)([^"$]+)"/g)].map((m) => m[1]).concat(['assets/maps/manifest.js', 'assets/models/manifest.js']);
globalThis.window = globalThis; for (const [d, k] of [['assets/maps/', 'CITY_MAP_MANIFEST'], ['assets/models/', 'CT_ASSET_MANIFEST']]) { (0, eval)(fs.readFileSync(root + d + 'manifest.js', 'utf8')); for (const m of Object.values(window[k])) need.push(d + m.file); }
const bad = need.filter((f) => !fs.existsSync(root + f) || !L.some((e) => f === e || f.startsWith(e + '/'))).concat(L.filter((f) => !fs.existsSync(root + f)));
if (bad.length) { console.error('部署清单缺失：', bad); process.exit(1); } console.log('清单完整：', need.length, '项');
