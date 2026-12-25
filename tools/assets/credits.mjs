// node credits.mjs <缓存目录>：按模型清单与许可元数据生成 assets/models/credits.html（页面菜单里可打开）
import fs from 'fs'; import list from './models.config.mjs';
const meta = JSON.parse(fs.readFileSync(process.argv[2] + '/veh/meta.json')), L = { by: ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'], cc0: ['CC0', 'https://creativecommons.org/publicdomain/zero/1.0/'] }, esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])), rows = [], miss = [];
for (const m of list) { const k = /^veh\/([0-9a-f]+)/.exec(m.src); if (!k) continue; const e = meta.find((q) => q[0].startsWith(k[1])); if (!e) { miss.push(m.id); continue; } const l = L[e[1]]; if (!l) miss.push(m.id + ':' + e[1]); else rows.push(`<tr><td>${m.id}</td><td><a href="https://sketchfab.com/3d-models/${e[0]}">${esc(e[5].trim())}</a></td><td>${esc(e[6])}</td><td><a href="${l[1]}">${l[0]}</a></td></tr>`); }
const ph = list.filter((m) => m.src.startsWith('ph/')).map((m) => m.src.split('/')[1]).concat(['white_plaster_rough_01', 'sandstone_blocks_05', 'clay_roof_tiles_02', 'asphalt_04', 'granite_tile_04', 'leafy_grass', 'concrete_pavers_02', 'brick_wall_10']);
fs.writeFileSync(new URL('../../assets/models/credits.html', import.meta.url), `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>CityTwin · Credits / 素材署名</title><style>body{font:15px/1.6 system-ui,sans-serif;max-width:820px;margin:32px auto;padding:0 16px;background:#101820;color:#dfe7ee}a{color:#7cc7ff}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #2b3947;padding:6px 8px;text-align:left}h2{margin-top:32px}</style>
<h1>Credits / 素材署名</h1>
<h2>Map data / 地图数据</h2><p>© OpenStreetMap contributors (ODbL) · Overture Maps Foundation · Copernicus DEM &amp; Sentinel-2 © ESA</p>
<h2>People / 人物</h2><p><a href="https://github.com/microsoft/Microsoft-Rocketbox">Microsoft Rocketbox Avatar Library</a> — MIT License, © Microsoft Corporation</p>
<h2>Trees / 树木</h2><p><a href="https://github.com/dgreenheck/ez-tree">ez-tree</a> — MIT License, © Daniel Greenheck</p>
<h2>Vehicles &amp; street models / 车辆与街具</h2><p>From Sketchfab via Objaverse. Changes made: mesh simplification, texture atlasing, repainting, rescaling. / 已做减面、贴图合并、重新上色与缩放。</p><table><tr><th>In game</th><th>Model</th><th>Author</th><th>License</th></tr>${rows.join('')}</table>
<h2>Props &amp; surfaces / 道具与材质</h2><p><a href="https://polyhaven.com">Poly Haven</a> — CC0: ${[...new Set(ph)].map((k) => `<a href="https://polyhaven.com/a/${k}">${k}</a>`).join(', ')}</p>
<h2>Engine / 引擎</h2><p>three.js (MIT) · N8AO (CC0) · meshoptimizer (MIT)</p></html>`);
console.log(rows.length, 'missing', miss);
