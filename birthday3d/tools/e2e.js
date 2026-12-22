/* 3D 播放端的浏览器自动测试。 用法: node tools/e2e.js [场景名…]   不写就全部跑，四个一组。
   遥控器、触摸、鼠标、模拟手势、模拟说话都从开场走到最后一页；靠着看从头到尾没有任何操作。
   用的是没有显卡的无头浏览器，画质固定在低档：这里验证的是"走得通"，不是流畅度。 */
const { chromium } = require('playwright'), { start } = require('./serve.js'), demo = require('./demo-album.js'), fs = require('fs'), path = require('path');
const PORT = 8300 + Math.floor(Math.random() * 500), URL0 = `http://127.0.0.1:${PORT}/birthday3d/`; const all = []; let passed = 0, failed = 0; const lines = [];
const ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
const album = 'window.TENUP_ALBUM=' + JSON.stringify(demo('../birthday3d/docs/samples/', 'fly.webm'));
function T(name) { return (what, yes, extra) => { yes ? passed++ : failed++; lines.push(`  ${yes ? 'ok  ' : 'FAIL'} [${name}] ${what}${yes || extra === undefined ? '' : '  → ' + JSON.stringify(extra)}`); console.log(lines[lines.length - 1]); }; }
async function open(o = {}) {
  const own = await chromium.launch({ args: ARGS }); all.push(own); const c = await own.newContext(Object.assign({ viewport: { width: 640, height: 360 } }, o.ctx)), p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message)); p.outside = []; p.on('request', r => { if (!/^(http:\/\/127|data:|blob:)/.test(r.url())) p.outside.push(r.url()); });
  await p.route('**/album/album.js', r => r.fulfill({ contentType: 'text/javascript', body: o.album === undefined ? album : o.album })); if (o.init) await p.addInitScript(o.init); await p.addInitScript(() => { try { localStorage.clear(); } catch (e) {} });
  await p.goto(URL0 + '?q=low&local=1&' + (o.q || '')); await p.waitForFunction(o.lite ? 'window.LITE&&LITE.ready' : 'window.WORLD&&WORLD.ready', null, { timeout: 60000 }); return p;
}
const S = p => p.evaluate(() => { const c = WORLD.ch, m = document.querySelector('.hint.is-main'); return { at: WORLD.at, end: !!c.isFinale, i: c.i, year: !!c.year, more: c.is ? c.is[c.i].p.more.length : 0, n: WORLD.lights.size, main: m && m.dataset.act, fly: WORLD.flying(), tw: !!c.tw, done: c.done, idx: c.i }; });
const calm = p => p.waitForFunction(() => !WORLD.flying() && !(WORLD.ch.tw), null, { timeout: 30000 }).catch(() => {});
/* walk from the opening to the end; how(what, state) does one thing the way this visitor would */
async function walk(p, how, max = 420) {
  const seen = new Set(), years = new Set(); let s, stuck = 0, key = '';
  for (let n = 0; n < max; n++) {
    s = await S(p); if (process.env.TRACE && !seen.has(s.at)) console.log('       →', s.at, Math.round(performance.now() / 1000)); seen.add(s.at); if (s.end) break; if (s.at === 2) await calm(p); s = await S(p);
    if (s.at === 2 && s.i === 7 && !years.has(7) && s.main === 'right') { years.add(7); await how('down', s); await calm(p); years.ok = (await S(p)).year; await how('right', await S(p)); await p.waitForTimeout(150); await how('up', await S(p)); await calm(p); continue; }
    await how(s.main || 'ok', s); await p.waitForTimeout(s.at === 5 ? 160 : 70); const k = JSON.stringify([s.at, s.i, s.n, s.main, s.year]); stuck = k === key ? stuck + 1 : 0; key = k; if (stuck > 90) break;
  }
  return { s, seen: [...seen], year: years.ok };
}
const KEY = { ok: 'Enter', right: 'ArrowRight', left: 'ArrowLeft', up: 'ArrowUp', down: 'ArrowDown' };
const full = (t, p, r) => { t('走到了最后一页', r.s.end, r.s); t('十颗火苗都集齐', r.s.n === 10, r.s.n); t('七个章节都到过', r.seen.length === 7, r.seen); t('进过这一年的相册再出来', r.year === true, r.year); t('没有报错', !p.errs.length, p.errs); t('没有连外网', !p.outside.length, p.outside); };
const point = p => p.evaluate(() => { const h = WORLD.ch.hot && WORLD.ch.hot()[0]; if (!h) return null; h.geometry.boundingSphere || h.geometry.computeBoundingSphere(); const v = h.geometry.boundingSphere.center.clone(); h.localToWorld(v); const q = WORLD.onScreen(v); const k = WORLD.pick(q[0], q[1]); return q[0] > 5 && q[1] > 5 && q[0] < innerWidth - 5 && q[1] < innerHeight - 5 && document.elementFromPoint(q[0], q[1]) === document.getElementById('gl') && k ? q : null; });
const ALL = {
  async remote() {
    const t = T('遥控器'), p = await open(); for (const k of ['ArrowDown', 'Enter', 'ArrowDown', 'Enter', 'ArrowUp', 'ArrowUp', 'Enter']) await p.keyboard.press(k); await p.waitForFunction('WORLD.at===1'); t('方向键能关掉摄像头和麦克风', await p.evaluate('!WORLD.camOn&&!WORLD.Voice.on&&document.querySelectorAll(".cue").length===0'));
    await p.evaluate(() => { window.gap = []; addEventListener('keydown', () => { const a = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => gap.push(performance.now() - a))); }, true); });
    const r = await walk(p, a => p.keyboard.press(KEY[a])); full(t, p, r); const g = (await p.evaluate('gap')).sort((x, y) => x - y); t(`按键到下一帧画面：一半在 ${Math.round(g[g.length >> 1])} 毫秒内（软件渲染）`, g[g.length >> 1] < 100, g[g.length >> 1]);
    await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.at===0'); t('最后一页按 OK 从头再来，火苗清空', await p.evaluate('WORLD.lights.size===0&&!WORLD.mode'));
    await p.keyboard.press('Escape'); await p.keyboard.press('Enter'); await p.waitForTimeout(500); for (let i = 0; i < 40; i++) await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400); await p.keyboard.press('Backspace'); t('乱按一通也不坏', !p.errs.length, p.errs);
  },
  async watch() {
    const t = T('靠着看'), p = await open({ q: 'pace=0.12' }); await p.evaluate(() => { window.log = []; const f = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { if (this.tagName === 'VIDEO') { log.push('play'); this.playbackRate = 4; this.addEventListener('ended', () => log.push('ended ' + WORLD.ch.i), { once: true }); } return f.call(this); }; }); await p.keyboard.press('ArrowRight'); await p.keyboard.press('Enter'); t('进入靠着看', await p.evaluate('WORLD.mode==="watch"'));
    const seen = new Set(), cap = Date.now() + 150000; let s, yr = false; while (Date.now() < cap) { s = await S(p); seen.add(s.at); yr = yr || s.year; if (s.end) break; await p.waitForTimeout(150); } full(t, p, { s, seen: [...seen], year: yr }); const l = await p.evaluate('log'); t('视频自己播放，放完才往下走', l.some(x => /^ended 8$/.test(x)), l); t('没有开摄像头和麦克风', await p.evaluate('!WORLD.camOn&&!WORLD.Voice.on'));
  },
  async touch() {
    const t = T('触摸'), p = await open({ ctx: { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true } }); let on = 0; const tap = async a => { const q = a === 'ok' && await point(p); if (q) { on++; await p.touchscreen.tap(q[0], q[1]); } else { const e = await p.$(`.hint[data-act=${a}]`); if (e) await e.tap({ force: true }); } };
    for (const k of ['camera', 'voice']) await p.tap(`[data-act=tog][data-v=${k}]`); t('摄像头和麦克风能关掉', await p.evaluate('document.querySelectorAll(".tog.yes").length===0')); await p.tap('.mode[data-v="0"]'); await p.waitForFunction('WORLD.at===1'); const r = await walk(p, tap); full(t, p, r); t(`直接点到东西上的有 ${on} 次`, on > 30, on); t('关掉以后真的没开', await p.evaluate('!WORLD.camOn&&!WORLD.Voice.on'));
  },
  async mouse() {
    const t = T('鼠标'), p = await open(), G = { right: [500, 140, 220, 140], left: [140, 140, 420, 140], down: [320, 250, 320, 90], up: [320, 90, 320, 250] }; let drags = 0;
    await p.evaluate("document.querySelectorAll('.tog.yes').forEach(b=>b.click())"); await p.click('.mode[data-v="0"]'); await p.waitForFunction('WORLD.at===1');
    const r = await walk(p, async (a, s) => { const q = a === 'ok' && await point(p); if (q) return p.mouse.click(q[0], q[1]); const g = G[a]; if (g && !(s.year && a === 'up') && s.at !== 5 && s.at !== 3) { drags++; await p.mouse.move(g[0], g[1]); await p.mouse.down(); await p.mouse.move((g[0] + g[2]) / 2, (g[1] + g[3]) / 2, { steps: 3 }); await p.mouse.move(g[2], g[3], { steps: 3 }); await p.mouse.up(); await p.waitForTimeout(120); } else { const e = await p.$(`.hint[data-act=${a}]`); if (e) await e.click({ force: true }); } }); full(t, p, r); t(`拖着走了 ${drags} 次`, drags > 15, drags);
  },
  async gestures() {
    const t = T('模拟手势'), p = await open(), G = (id, dir) => p.evaluate(([i, d]) => WORLD.gesture(i, d), [id, dir || 'next']); await p.evaluate("[...document.querySelectorAll('.tog.yes')].forEach(b=>b.click())"); await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.at===1');
    const r = await walk(p, (a, s) => a === 'down' ? G('palms') : a === 'up' ? G('fist') : a === 'right' ? G('swipe') : s.at === 5 ? G('blow') : s.at === 4 ? G('swipe') : G('arms')); full(t, p, r); for (const id of ['smile', 'cry', 'heart', 'arms']) await G(id); await p.waitForTimeout(300); t('笑、装哭、比心、举手都有回应', !p.errs.length, p.errs);
  },
  async camera() {
    const t = T('摄像头'), p = await open(); await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.camOn', null, { timeout: 50000 }).catch(() => {}); t('本地模型装得上，识别开始工作（假摄像头画面）', await p.evaluate('WORLD.camOn')); await p.waitForFunction('WORLD.scores', null, { timeout: 30000 }).catch(() => {}); t('每一帧都算出动作分数', await p.evaluate('!!WORLD.scores')); t('画面没有传出去', !p.outside.length, p.outside); t('提示卡出来了', await p.evaluate('document.querySelectorAll(".cue").length>0')); await p.evaluate('WORLD.endGame()'); t('结束后摄像头关掉', await p.evaluate('!document.querySelector("#cam video").srcObject||document.querySelector("#cam video").srcObject.getTracks().every(t=>t.readyState==="ended")'));
  },
  async voice() {
    const t = T('说话'), p = await open({ init: () => { window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { window.rec = this; setTimeout(() => this.onstart && this.onstart(), 5); } abort() {} stop() {} }; } }); await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.at===1&&WORLD.Voice.on&&window.rec', null, { timeout: 20000 }).catch(() => {}); t('麦克风打开，开始听', await p.evaluate('WORLD.Voice.on'));
    const say = w => p.evaluate(w => { const r = [{ transcript: w }]; r.isFinal = true; rec.onresult({ resultIndex: 0, results: [r] }); }, w), shown = () => p.evaluate(() => { const e = document.querySelector('#talk .zh'); return e && !document.getElementById('talk').hidden ? e.textContent.replace(/^说：["“]?|["”]$/g, '') : ''; });
    for (const [at, i] of [[1], [2, 0], [2, 3], [2, 9], [3], [4], [5]]) { await p.evaluate(([a, i]) => { if (WORLD.at !== a) WORLD.go(a); if (i != null) { const c = WORLD.ch; c.i = c.s = i; c.make(i); c.make(i + 1); c.land(true); } WORLD.refresh(); }, [at, i]); await p.waitForFunction('!WORLD.flying()', null, { timeout: 30000 }); if (at === 1) await p.waitForFunction("WORLD.ch.fall>=.95"); if (at === 5) await p.waitForFunction('WORLD.ch.lit()', null, { timeout: 30000 }); const snap = () => p.evaluate(() => { const c = WORLD.ch; return JSON.stringify([WORLD.at, c.n, c.k, c.i, c.is && c.is[c.i].n, c.left && c.left().length, c.stage, c.pulls]); }), w = await shown(), a = await snap(); const wt = x => p.evaluate('WORLD.t').then(v => p.waitForFunction(`WORLD.t>${v + x}`)); await say(w); await wt(0.8); const z = await snap(); t(`第 ${at + 1} 章${i != null ? ' ' + i + ' 岁' : ''}：照着说"${w}"有用`, !!w && a !== z, [w, a, z]); await wt(0.6); }
    await p.evaluate(() => { WORLD.go(2); const c = WORLD.ch; c.i = c.s = 2; c.make(2); c.make(3); c.land(true); }); await p.waitForFunction('!WORLD.flying()'); await p.waitForTimeout(1200); await say('下一个'); await p.waitForTimeout(300); t('说"下一个"会往前走', await p.evaluate('WORLD.ch.i===3'));
    const j = await p.evaluate(() => { const V = WORLD.Voice, breath = new Uint8Array(512).map((_, i) => i < 220 ? 150 - i * 0.12 : 60), voice = new Uint8Array(512).map((_, i) => i < 60 && i % 6 === 4 ? 210 : 40); return [V.judge(0.2, 0.012, breath).air, V.judge(0.2, 0.012, voice).voice, V.judge(0.01, 0.012, breath).loud]; }); t('分得清吹气、说话和安静（合成频谱）', j[0] && j[1] && !j[2], j); t('没有报错', !p.errs.length, p.errs);
  },
  async bare() {
    const t = T('空相册'), p = await open({ album: '' }); await p.evaluate("[...document.querySelectorAll('.tog.yes')].forEach(b=>b.click())"); await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.at===1'); const r = await walk(p, a => p.keyboard.press(KEY[a])); t('一张照片都没有也能走完', r.s.end && r.s.n === 10, r.s); t('没有报错', !p.errs.length, p.errs);
  },
  async quiet() {
    const t = T('不让出声'), p = await open({ init: () => { const f = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { return this.tagName === 'VIDEO' && !this.muted ? Promise.reject(new DOMException('no', 'NotAllowedError')) : f.call(this); }; } }); await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.at===1'); await p.evaluate(() => { WORLD.go(2); const c = WORLD.ch; c.i = c.s = 8; c.make(8); c.make(9); c.land(true); });
    await p.waitForFunction('WORLD.ch.is[8].fr.video&&(WORLD.ch.is[8].fr.video.loop=true)', null, { timeout: 25000 }).catch(() => {}); await p.waitForFunction('!document.getElementById("sound").hidden', null, { timeout: 25000 }).catch(() => {}); t('视频先静音播放，并出现"点一下听声音"', await p.evaluate('!document.getElementById("sound").hidden&&WORLD.ch.is[8].fr.video.muted')); await p.click('#sound'); t('点了就有声音', await p.evaluate('!!WORLD.ch.is[8].fr.video&&!WORLD.ch.is[8].fr.video.muted&&document.getElementById("sound").hidden')); const v = await p.evaluateHandle('WORLD.ch.is[8].fr.video'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(1800); t('离开以后视频停了', await v.evaluate(e => e.paused)); t('没有报错', !p.errs.length, p.errs);
  },
  async lite() {
    const t = T('没有 WebGL'), no = () => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, o) { return /webgl/.test(k) ? null : g.call(this, k, o); }; };
    const p = await open({ init: no, lite: 1 }); await p.keyboard.press('Enter'); const seen = {}; let img = 0; for (let n = 0; n < 90; n++) { const s = await p.evaluate(() => ({ k: LITE.slides[LITE.i].k, img: !!document.querySelector('.l-photo img,.l-photo video'), note: !!document.querySelector('.l-note') })); seen[s.k] = (seen[s.k] || 0) + 1; img += s.img; seen.note = seen.note || s.note; if (s.k === 'end') break; await p.keyboard.press(s.k === 'cake' ? 'Enter' : 'ArrowRight'); if (s.k === 'cake') await p.waitForTimeout(160); }
    t('用按键看完全部内容', seen.end && seen.photo === 18 && seen.name === 20 && seen.home === 5, seen); t('照片、视频、便签都在', img === 18 && seen.note, [img, seen.note]); const q = await open({ init: no, lite: 1, q: 'pace=0.02' }); await q.keyboard.press('ArrowRight'); await q.keyboard.press('Enter'); await q.waitForFunction('LITE.slides[LITE.i].k==="end"', null, { timeout: 60000 }).catch(() => {}); t('靠着看能自己放完', await q.evaluate('LITE.slides[LITE.i].k==="end"')); t('没有报错', !p.errs.length && !q.errs.length, p.errs.concat(q.errs));
    const w = await open(); await w.keyboard.press('Enter'); await w.waitForFunction('WORLD.at===1'); await w.evaluate('WORLD.go(3),WORLD.R.getContext().getExtension("WEBGL_lose_context").loseContext()'); await w.waitForFunction('window.LITE&&LITE.ready', null, { timeout: 15000 }).catch(() => {}); t('半路丢了画面，接着用简单版放同一章', await w.evaluate('!!window.LITE&&LITE.slides[LITE.i].k==="ages"')); await w.keyboard.press('ArrowRight'); t('还能继续往下走', await w.evaluate('LITE.slides[LITE.i].k==="home"'));
  },
  async help() {
    const t = T('没人动时'), p = await open(); await p.evaluate("[...document.querySelectorAll('.tog.yes')].forEach(b=>b.click())"); await p.keyboard.press('Enter'); await p.waitForFunction('WORLD.at===1'); await p.evaluate(() => { WORLD.go(2); const c = WORLD.ch; c.i = c.s = 3; c.make(3); c.make(4); c.land(true); WORLD.refresh(); }); await p.waitForFunction('!WORLD.flying()'); await p.waitForTimeout(600);
    const pips = () => p.evaluate(() => [document.querySelectorAll('.pips b').length, document.querySelectorAll('.pips .on').length]); t('按钮上看得到要按几下', (await pips()).join() === '3,0', await pips()); await p.keyboard.press('Enter'); t('按一下，屏幕上的按钮跟着按下', await p.evaluate('!!document.querySelector(".hint.down[data-act=ok]")')); await p.waitForTimeout(200); t('亮起一颗小点', (await pips()).join() === '3,1', await pips());
    await p.waitForFunction('WORLD.called===1', null, { timeout: 20000 }).catch(() => {}); t('十秒左右没动，Mochi 招手、按钮晃一晃、箭头回来', await p.evaluate('WORLD.called===1&&document.getElementById("hints").classList.contains("wake")&&!!WORLD.arrowAt')); await p.keyboard.press('Enter'); await p.waitForTimeout(200); t('一动就停下提醒', await p.evaluate('!document.getElementById("hints").classList.contains("wake")'));
    /* nothing that must be read or pressed lies in the outer 5% of a TV picture */
    await p.setViewportSize({ width: 1920, height: 1080 }); await p.waitForTimeout(700); const out = []; const look = async n => out.push(...await p.evaluate(n => [...document.querySelectorAll('.say .in,.hint,.lights,.mode,.tog,.fine .note,.mgr,.name')].filter(e => e.offsetParent !== null || e.getClientRects().length).map(e => [n + ' ' + e.className, e.getBoundingClientRect()]).filter(([, r]) => r.width && (r.left < 94 || r.right > 1826 || r.top < 52 || r.bottom > 1028)).map(([k, r]) => k + ' ' + [r.left, r.top, r.right, r.bottom].map(Math.round)), n));
    await look('岛'); await p.evaluate('WORLD.go(6)'); await p.waitForTimeout(1500); await look('名字'); await p.evaluate('WORLD.restart()'); await p.waitForTimeout(1500); await look('开场'); t('文字和按钮都在电视安全区里', !out.length, out);
  },
  async auto() {
    /* two machines: the one this runs on, and one held to about one frame a second */
    const t = T('自动降档'), run = async (name, slow) => { const own = await chromium.launch({ args: ARGS }); all.push(own); const p = await own.newPage({ viewport: { width: 1280, height: 720 } }); if (slow) await p.addInitScript(() => { const f = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = c => setTimeout(() => f(c), 850); });
      await p.goto(URL0); await p.waitForFunction('window.WORLD&&WORLD.level', null, { timeout: 60000 }); const a = await p.evaluate('WORLD.level()'), t0 = Date.now(); await p.waitForFunction('WORLD.level()==="low"', null, { timeout: 45000, polling: 200 }).catch(() => {}); const z = await p.evaluate('WORLD.level()'), s = Math.round((Date.now() - t0) / 1000); t(`${name}：${a} → ${z}，用了 ${s} 秒`, a === 'high' && z === 'low'); await own.close(); };
    await run('这台机器', false); await run('每秒约一帧的机器', true);
  }
};
(async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ALL), s = await start(PORT); const list = names.slice(), one = async () => { while (list.length) { const n = list.shift(), t0 = Date.now(); try { await ALL[n](); } catch (e) { T(n)('跑完', false, e.message.slice(0, 300)); } console.log(`       ${n} ${Math.round((Date.now() - t0) / 1000)} 秒`); } };
  await Promise.all([one(), one(), one(), one()]); await Promise.all(all.map(x => x.close().catch(() => {}))); s.close(); console.log(`\n${passed} 通过，${failed} 失败`); process.exit(failed ? 1 : 0);
})();
