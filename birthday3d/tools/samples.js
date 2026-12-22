/* 生成示例相册用的"照片"：全是我们自己的毛绒角色，没有真人。 用法: node tools/samples.js [--missing 只补缺的] → docs/samples/0.jpg … 10.jpg，以及一段示例视频 */
const { chromium } = require('playwright'), { start } = require('./serve.js'), path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const out = path.join(__dirname, '../docs/samples'), PORT = 8077; fs.mkdirSync(out, { recursive: true });
async function some(b, list) {
  const p = await b.newPage({ viewport: { width: 720, height: 540 } }); await p.goto(`http://127.0.0.1:${PORT}/birthday3d/?q=mid`); await p.waitForFunction('window.WORLD&&WORLD.ready', null, { timeout: 40000 }); await p.addStyleTag({ content: '#ui,#veil{display:none!important}' });
  const wait = async s => { const t = await p.evaluate('WORLD.t'); await p.waitForFunction(`WORLD.t>${t + s}`, null, { timeout: 60000 }); };
  for (const [i, hits, name, dx] of list) {
    await p.evaluate(`(()=>{const c=WORLD.ch;if(!WORLD.mode)WORLD.startGame('interactive',{});if(WORLD.at!==2)WORLD.go(2);const k=WORLD.ch;k.i=k.s=${i};k.make(${i});k.make(${i + 1});k.land(true);k.pose=()=>{const o=k.is[${i}].g.position;const V=WORLD.THREE.Vector3;return [new V(o.x+1.9+${dx || 0},o.y+2.0,o.z+7.0),new V(o.x+1.95+${dx || 0},o.y+1.35,o.z)]};k.is[${i}].fr.root.visible=false;if(k.is[${i + 1}])k.is[${i + 1}].g.scale.setScalar(.001)})()`); await wait(3.4);
    for (let h = 0; h < hits; h++) { await p.keyboard.press('Enter'); await wait(0.5); } await wait(name && /b/.test(name) ? 0.15 : 0.35); await p.evaluate('WORLD.arrow.position.y=-99;1');
    await p.screenshot({ path: path.join(out, (name || i) + '.jpg'), type: 'jpeg', quality: 84 });
    if (i === 8 && !name) { fs.mkdirSync('/tmp/clip', { recursive: true }); for (let f = 0; f < 36; f++) await p.screenshot({ path: `/tmp/clip/${String(f).padStart(3, '0')}.jpg`, type: 'jpeg', quality: 85 }); }
    await p.evaluate(`WORLD.ch.is[${i}].fr.root.visible=true;if(WORLD.ch.is[${i + 1}])WORLD.ch.is[${i + 1}].g.scale.setScalar(1)`);
  } await p.close();
}
(async () => {
  const s = await start(PORT), b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const jobs = [[0, 1], [1, 2], [1, 3, '1-b', 0.6], [2, 1], [3, 2], [3, 3, '3-b', 0.3], [4, 2], [5, 1], [6, 2], [7, 1], [7, 3, '7-b'], [9, 3], [8, 2], [10, 2, null, 0.6]].filter(j => !process.argv.includes('--missing') || !fs.existsSync(path.join(out, (j[2] || j[0]) + '.jpg')) || (j[0] === 8 && !fs.existsSync(path.join(out, 'fly.mp4'))));
  await Promise.all([0, 1, 2, 3].map(k => jobs.filter((_, i) => i % 4 === k)).filter(l => l.length).map(l => some(b, l)));
  if (fs.existsSync('/tmp/clip/035.jpg')) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', '9', '-i', '/tmp/clip/%03d.jpg', '-f', 'lavfi', '-i', 'sine=frequency=523:duration=4', '-filter:a', 'volume=0.15', '-shortest', '-c:v', 'libvpx', '-b:v', '700k', '-c:a', 'libvorbis', path.join(out, 'fly.webm')]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', '9', '-i', '/tmp/clip/%03d.jpg', '-f', 'lavfi', '-i', 'sine=frequency=523:duration=4', '-filter:a', 'volume=0.15', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(out, 'fly.mp4')]); }
  await b.close(); s.close(); console.log(fs.readdirSync(out).join(' ')); process.exit();
})().catch(e => { console.error(e); process.exit(1); });
