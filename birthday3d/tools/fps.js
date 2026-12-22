/* 每一章画一秒能画几张。 用法: node tools/fps.js [low|mid|high] [宽] [高]   在哪台机器上跑，量的就是哪台机器 */
const { chromium } = require('playwright'), { start } = require('./serve.js'), demo = require('./demo-album.js');
(async () => {
  const [q = 'low', w = 960, h = 540] = process.argv.slice(2), s = await start(8990), b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), p = await b.newPage({ viewport: { width: +w, height: +h } });
  await p.route('**/album/album.js', r => r.fulfill({ contentType: 'text/javascript', body: 'window.TENUP_ALBUM=' + JSON.stringify(demo('../birthday3d/docs/samples/', 'fly.webm')) })); await p.goto(`http://127.0.0.1:8990/birthday3d/?q=${q}`); await p.waitForFunction('window.WORLD&&WORLD.ready', null, { timeout: 60000 });
  console.log(await p.evaluate(() => { const g = WORLD.R.getContext(), e = g.getExtension('WEBGL_debug_renderer_info'); return '显卡: ' + (e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?'); })); await p.waitForTimeout(5200); await p.evaluate("WORLD.startGame('interactive',{})");
  for (let i = 1; i < 8; i++) { await p.evaluate(`WORLD.at!==${i}&&WORLD.go(${i});${i === 3 ? "for(let k=0;k<10;k++)WORLD.act('ok');" : ''}1`); await p.waitForTimeout(3200); const r = await p.evaluate(() => new Promise(r => { let n = 0; const t = performance.now(), f = () => { n++; performance.now() - t > 2000 ? r([(n / 2).toFixed(1), WORLD.R.info.render.triangles, WORLD.R.info.render.calls, WORLD.R.info.memory.textures]) : requestAnimationFrame(f); }; requestAnimationFrame(f); })); console.log(q, `${w}×${h}`, '第', i + 1, '章', r[0], '帧/秒', '三角形', r[1], '绘制', r[2], '贴图', r[3]); }
  await b.close(); process.exit();
})();
