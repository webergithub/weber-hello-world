/* 十岁啦 · 云朵世界 — the engine: one scene, one camera that flies, one set of rules for every way of playing.
   遥控器 remote: OK 摸一摸 touch · → 往前 on · ← 往回 back · ↓ 凑近看 look closer · ↑ / 返回 step out */
import * as THREE from 'three';
import { Q, setQuality, wind, clock } from './fur.js';
import { Bunny } from './actors.js';
import { Party, drift, pointer, flame, spot } from './props.js';
import { UI } from './ui.js';
import { Sound } from './sound.js';
import { Voice } from './voice.js';
import { loadAlbum, gate } from './album.js';
import { smooth, clamp, lerp } from './sdf.js';
import { loadTexture } from './photos.js';
import { Opening } from './ch-opening.js';
import { Gift } from './ch-gift.js';
import { Islands } from './ch-islands.js';
import { Ages } from './ch-ages.js';
import { Home } from './ch-home.js';
import { Cake } from './ch-cake.js';
import { Names, Finale } from './ch-names.js';

const T = window.TenUp, CFG = window.TENUP_CONFIG || {}, C3 = window.TENUP_3D || {}, P = new URLSearchParams(location.search);
const W = window.WORLD = { t: 0, name: { zh: '糖糖', en: 'Tina' }, photos: T.photos.map(p => Object.assign({ src: '', more: [], video: '', note: null }, p)), avatars: {}, music: T.music.defaults(), mode: null, lights: new Set(), camOn: false, Q, UI, Sound, Voice, THREE, calm: matchMedia('(prefers-reduced-motion:reduce)').matches };
const pace = +(P.get('pace') || C3.pace || 1);

/* ---------- scene ---------- */
const canvas = document.getElementById('gl');
const tv = /Tizen|SMART-TV|SmartTV|Web0S|BRAVIA|AFT[A-Z]|Android TV|GoogleTV/i.test(navigator.userAgent), phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
let level = P.get('q') || (C3.quality && C3.quality !== 'auto' ? C3.quality : tv ? 'low' : phone ? 'mid' : 'high'); const fixed = !!P.get('q') || (C3.quality && C3.quality !== 'auto');
if (!/^(high|mid|low)$/.test(level)) level = 'mid'; setQuality(level);
const R = W.R = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const scene = W.scene = new THREE.Scene(), camera = W.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 260);
scene.background = new THREE.Color('#f6ede3'); scene.fog = new THREE.Fog('#f7ebdf', 26, 105);
const hemi = new THREE.HemisphereLight('#fff7ec', '#f0cfc0', 2.35), sun = new THREE.DirectionalLight('#ffeed8', 1.9); scene.add(hemi, sun, sun.target); W.sun = sun; W.hemi = hemi;
Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 40 }); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.05; sun.shadow.radius = 5;
/* the sky: cream near the horizon, a breath of peach and blue higher up */
const sky = new THREE.Mesh(new THREE.SphereGeometry(200, 24, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { warm: { value: 0 } }, vertexShader: 'varying vec3 d;void main(){d=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: 'varying vec3 d;uniform float warm;void main(){float h=normalize(d).y;vec3 c=mix(vec3(.976,.938,.892),vec3(.986,.930,.884),smoothstep(-.02,.24,h));c=mix(c,vec3(.845,.895,.925),smoothstep(.2,.75,h));c=mix(c,vec3(.965,.905,.86),smoothstep(.0,-.5,h));c=mix(c,vec3(.99,.84,.72),warm*(1.-smoothstep(-.1,.5,h))*.6);gl_FragColor=vec4(c,1.);}' }));
scene.add(sky); W.sky = sky;
function applyQuality() {
  R.setPixelRatio(Math.min(devicePixelRatio || 1, Q.dpr)); R.shadowMap.enabled = Q.shadow > 0; R.shadowMap.type = THREE.PCFSoftShadowMap; sun.castShadow = Q.shadow > 0;
  if (Q.shadow) { sun.shadow.mapSize.set(Q.shadow, Q.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
  scene.traverse(n => { if (n.material) [].concat(n.material).forEach(m => { m.needsUpdate = true; }); }); size();
}
function size() { const w = innerWidth, h = innerHeight; R.setSize(w, h, false); camera.aspect = w / h; W.tall = clamp((1.5 - camera.aspect) / 1); camera.fov = lerp(42, 58, W.tall); camera.updateProjectionMatrix(); W.fit = Math.max(1, 0.576 / (Math.tan(camera.fov * Math.PI / 360) * camera.aspect)); UI.size(); }
addEventListener('resize', size);

/* ---------- camera ---------- */
const cam = { p: new THREE.Vector3(0, 2, 12), l: new THREE.Vector3(0, 1, 0), tp: new THREE.Vector3(), tl: new THREE.Vector3(), k: 3.2, f: null }, par = { x: 0, y: 0, tx: 0, ty: 0 };
const V = (x, y, z) => new THREE.Vector3(x, y, z);
/* settle on a view; used every frame when the view itself moves */
W.view = (p, l, k) => { cam.tp.copy(p); cam.tl.copy(l); if (k) cam.k = k; };
W.jump = () => { cam.p.copy(cam.tp); cam.l.copy(cam.tl); cam.f = null; };
/* fly there along an arc; with reduced motion: a soft fade instead */
W.fly = (p, l, dur = 2.2, lift = 3) => {
  W.view(p, l, 3.2);
  if (W.calm) { UI.$('#veil').classList.add('blink'); setTimeout(() => { W.jump(); UI.$('#veil').classList.remove('blink'); }, 250); return; }
  cam.f = { p: cam.p.clone(), l: cam.l.clone(), t: 0, dur, lift }; Sound.fly();
};
W.flying = () => !!cam.f && cam.f.t < cam.f.dur * 0.8;
const pp = V(), ll = V(), side = V();
function moveCamera(dt) {
  if (cam.f) {
    const f = cam.f; f.t += dt; const k = smooth(f.t / f.dur), a = Math.sin(k * Math.PI) * f.lift; cam.p.lerpVectors(f.p, cam.tp, k); cam.p.y += a; cam.l.lerpVectors(f.l, cam.tl, smooth(f.t / f.dur * 1.12)); cam.l.y += a * 0.35; if (f.t >= f.dur) cam.f = null;
  } else { const k = 1 - Math.exp(-dt * cam.k); cam.p.lerp(cam.tp, k); cam.l.lerp(cam.tl, k); }
  const m = 1 - Math.exp(-dt * 4); par.x += (par.tx - par.x) * m; par.y += (par.ty - par.y) * m;
  pp.copy(cam.p).sub(cam.l).multiplyScalar(W.fit); const dist = pp.length(); pp.add(cam.l); side.set(1, 0, 0).applyQuaternion(camera.quaternion); const calm = W.calm ? 0 : 1;
  pp.addScaledVector(side, par.x * dist * 0.11 * calm + Math.sin(W.t * 0.35) * 0.08 * calm); pp.y += par.y * dist * 0.06 * calm + Math.sin(W.t * 0.5) * 0.05 * calm;
  camera.position.copy(pp); ll.copy(cam.l); ll.y += W.tall * dist * -0.02; camera.lookAt(ll);
  sky.position.copy(camera.position); sun.target.position.copy(cam.l); sun.position.copy(cam.l).add(side.set(6.5, 12, 8)); wind.value.x = wind.value.x * 0.9;
}
/* where a point of the world is on the screen, in pixels */
W.onScreen = v => { const q = v.clone().project(camera); return [(q.x + 1) / 2 * innerWidth, (1 - q.y) / 2 * innerHeight]; };

/* ---------- the family ---------- */
W.mochi = new Bunny('mochi'); W.dad = new Bunny('dad', { scale: 1.32 }); W.mom = new Bunny('mom', { scale: 1.2 }); W.family = [W.mochi, W.dad, W.mom];
W.family.forEach(b => { scene.add(b.root); b.root.visible = false; }); W.mochi.root.visible = true; W.family.forEach(b => { b.sh = spot(0.75); b.root.add(b.sh); });
W.party = new Party(scene); W.arrow = pointer(); scene.add(W.arrow); W.arrowAt = null;
scene.add(drift(level === 'low' ? 24 : 54, r => [(r() - 0.5) * 150, -14 - r() * 16 + 0, 20 - r() * 300, 2.6 + r() * 3.6], 4), drift(level === 'low' ? 15 : 36, r => { const s = r() > 0.5 ? 1 : -1; return [s * (24 + r() * 50), r() * 46, 10 - r() * 290, 1.4 + r() * 2.4]; }, 11));
W.setFaces = () => { const a = W.avatars; [['mochi', a.girl], ['dad', a.dad], ['mom', a.mom]].forEach(([k, s]) => { if (!s) { W[k].face(null); return; } loadTexture(s, 384).then(r => { const q = r.a; if (q > 1) { r.t.repeat.set(1 / q, 1); r.t.offset.x = (1 - 1 / q) / 2; } else { r.t.repeat.set(1, q); r.t.offset.y = (1 - q) * 0.7; } W[k].face(r.t); }).catch(() => W[k].face(null)); }); };
W.setFaces();
/* the little fire she wins on an island flies up to the row of lights */
const fires = [];
W.award = (n, from) => { if (W.lights.has(n)) return; const f = flame(1.2); f.position.copy(from); scene.add(f); fires.push({ f, n, t: 0, from: from.clone() }); };
function moveFires(dt) {
  for (let i = fires.length; i--;) {
    const q = fires[i]; q.t += dt; const a = Math.min(1, q.t / 0.7), b = smooth((q.t - 1.0) / 0.8);
    ll.set(-0.55, 0.72, 0.5).unproject(camera).sub(camera.position).normalize().multiplyScalar(4).add(camera.position); q.f.position.copy(q.from); q.f.position.y += smooth(a) * 1.3 + Math.sin(q.t * 5) * 0.06; q.f.position.lerp(ll, b); q.f.rotation.y = q.t * 4; q.f.scale.setScalar(1.2 * (0.2 + smooth(a) * 0.8) * (1 - b * 0.6));
    if (q.t > 1.8) { scene.remove(q.f); fires.splice(i, 1); W.lights.add(q.n); UI.lights(W.lights, true); Sound.bell(84, 0.22); }
  }
}

/* ---------- chapters ---------- */
const ORDER = [Opening, Gift, Islands, Ages, Home, Cake, Names, Finale], made = [];
W.at = -1; W.ch = null;
const get = i => made[i] || (made[i] = new ORDER[i](W));
W.go = (i, back) => {
  if (i < 0 || i >= ORDER.length || i === W.at) return; const old = W.ch, from = W.at; if (old) { old.leave && old.leave(); old.goneAt = W.t; }
  W.arrowAt = null; UI.stage(''); UI.sound(false); W.at = i; W.ch = get(i); W.ch.group && (W.ch.group.visible = true); W.autoT = null; W.ch.enter(back, from); W.refresh(); tune();
};
W.chapter = name => { const i = ORDER.findIndex(c => c === { Islands }[name]); return get(i); };
W.next = () => W.go(W.at + 1); W.prev = () => W.go(W.at - 1, true);
W.restart = () => { W.lights.clear(); UI.lights(W.lights, false); W.endGame(); W.go(0); };
W.refresh = () => { const c = W.ch; if (!c) return; UI.hints(W.mode || c.isOpening ? (c.hints ? c.hints() : []) : []); UI.cues(W.camOn && c.cues ? c.cues() : []); if (W.camOn) window.TenUpSense.arm((c.cues ? c.cues() : []).map(q => q[0])); const code = c.code2 ? c.code2() : c.code; UI.tag(code[0], code[1], code[2]); const w = Voice.on && c.words ? c.words()[0] : null; UI.talk(w && w[0] ? [`说："${w[0]}"`, `Say “${w[1]}”`] : null); };
function tune() { const c = W.ch, m = W.music; if (!W.mode) { T.music.stop(); return; } T.music.volume(m.volume * 0.8); T.music.play(c.party ? (m.cake || m.album) : m.album); }
W.tune = tune;

/* ---------- what she does ---------- */
/* everything ends up here: ok left right up down back, plus the gestures */
W.act = (a, v) => {
  Sound.wake(); const c = W.ch; if (!c) return; W.idle = 0; UI.press(a); if (W.mode === 'watch') W.autoT = null;
  if (a === 'cue') { gesture(v); return; }
  if (a === 'sound') { UI.sound(false); W.unmute && W.unmute(); return; }
  if (c.act && c.act(a, v)) { W.refresh(); return; }
  if (a === 'right') W.next(); else if ((a === 'left' || a === 'back') && W.at > 0) W.prev();
};
function joy(k) { const m = W.mochi, at = m.root.position.clone(); at.y += 2; if (k === 'heart') { W.party.burst('heart', at, 26); m.happy(1); Sound.chord(67, [0, 4, 9]); } else if (k === 'smile') { W.party.burst('ball', at, 30); W.party.burst('star', at, 14); m.happy(1.4); Sound.chord(65); } else if (k === 'arms') { W.family.forEach(b => b.happy(1.2)); W.party.burst('star', at, 26); Sound.chord(69); } else if (k === 'cry') { W.party.burst('drop', at, 10, { up: 0.2, power: 1.6 }); W.family.forEach(b => { b.hugS.to = 1; b.sad = 0.6; }); Sound.warm(); UI.toast('不哭不哭，抱一个', 'There, there — come here'); setTimeout(() => { W.family.forEach(b => { b.hugS.to = 0; b.sad = 0; }); W.party.burst('heart', at, 16); }, 1700); } }
W.joy = joy;
function gesture(id, dir) {
  W.idle = 0;
  const c = W.ch; if (W.mode === 'watch') W.autoT = null; UI.cueProgress(id, 100); setTimeout(() => UI.cueProgress(id, 0), 900);
  if (c.gesture && c.gesture(id, dir)) { W.refresh(); return; }
  if (id === 'swipe') W.act(dir === 'prev' ? 'left' : 'right'); else if (id === 'palms') W.act('down'); else if (id === 'fist') W.act('up'); else joy(id);
}
W.gesture = gesture;
/* a word she said. Each chapter lists [zh prompt, en prompt, pattern, what it does]; the first one is shown to her */
const COMMON = [[/下一|往前|前进|走吧|next|go on/i, 'right'], [/回去|上一|往回|back/i, 'left'], [/打开|看看|凑近|open|look/i, 'down']];
let wordCool = 0;
function heard(text, by) {
  W.idle = 0;
  if (!W.mode || !W.ch || W.flying()) return; const c = W.ch, list = c.words ? c.words() : [];
  if (by === 'word' && W.t < wordCool) return;
  for (const w of list) if (w[2] && w[2].test(text)) { wordCool = W.t + 1.1; w[3](text, 1); return; }
  if (/mochi|莫奇|摸奇|麻糬|兔子|兔兔|你好|hello|hi\b/i.test(text)) { wordCool = W.t + 1.5; W.mochi.hi(); Sound.squeak(); return; }
  for (const [re, a] of COMMON) if (re.test(text)) { wordCool = W.t + 1.6; W.act(a); return; }
}
W.heard = heard;
const ears = {
  word: t => heard(t, 'word'),
  /* sound without words still plays the level: being heard is enough */
  shout: lv => { const c = W.ch; if (!W.mode || !c || W.flying()) return; W.mochi.earS.kick(3); const l = c.words ? c.words() : []; if (l[0] && l[0][3] && l[0][4] !== 'strict') setTimeout(() => { if (W.t >= wordCool && W.ch === c) { wordCool = W.t + 0.5; l[0][3]('', lv); } }, Voice.words ? 700 : 0); },
  blow: dt => { const c = W.ch; if (W.mode && c && c.blow && !W.flying()) c.blow(dt, 1); }, state: () => W.refresh()
};

/* keys: remote and keyboard */
const KEYS = { 37: 'left', 39: 'right', 38: 'up', 40: 'down', 13: 'ok', 32: 'ok', 10009: 'back', 461: 'back', 27: 'back', 8: 'back', 4: 'back' }, SIM = ['smile', 'cry', 'swipe', 'heart', 'palms', 'fist', 'arms', 'blow']; let rep = 0;
addEventListener('keydown', e => {
  const k = e.keyCode, a = KEYS[k];
  if (a) { e.preventDefault(); if (e.repeat) { if (a !== 'ok' || performance.now() - rep < 230) return; } rep = performance.now(); W.act(a); }
  else if (k === 77) { Sound.muted = T.music.mute(); UI.toast(Sound.muted ? '声音关了' : '声音开了', Sound.muted ? 'Sound off' : 'Sound on'); }
  else if (k === 70) { const d = document, el = d.documentElement; try { if (d.fullscreenElement) d.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen(); } catch (x) {} }
  else if (k >= 49 && k <= 56 && W.mode === 'interactive') { Sound.wake(); gesture(SIM[k - 49], 'next'); }
});
/* mouse and touch: touch a thing, or drag the world */
const ray = new THREE.Raycaster(), nd = new THREE.Vector2(); let press = null;
const pick = (x, y) => { nd.set(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2); ray.setFromCamera(nd, camera); const list = (W.ch && W.ch.hot ? W.ch.hot() : []).concat(...W.family.filter(b => b.root.visible).map(b => b.hot)).filter(m => { for (let n = m; n; n = n.parent) if (!n.visible) return false; return true; }); return ray.intersectObjects(list, false)[0]; };
W.pick = pick; W.hand = new THREE.Vector3(0, 2, 10); W.handOn = 0;
canvas.addEventListener('pointerdown', e => {
  if (press) return; Sound.wake(); W.idle = 0; if (W.mode === 'watch') W.autoT = null; const h = pick(e.clientX, e.clientY); press = { x: e.clientX, y: e.clientY, h, id: e.pointerId, drag: false, t: performance.now() }; try { canvas.setPointerCapture(e.pointerId); } catch (x) {}
  const b = h && h.object.userData.bunny; if (b) { b.poke(h.object, h.point); Sound.boop(); press.bunny = b; } else if (h && h.object.userData.frame) h.object.userData.frame.poke(e.clientX > innerWidth / 2 ? 1 : -1);
  if (W.ch && W.ch.down) W.ch.down(h, e);
});
canvas.addEventListener('pointermove', e => {
  const x = e.clientX / innerWidth * 2 - 1, y = 1 - e.clientY / innerHeight * 2; if (!W.camOn) { par.tx = x * 0.8; par.ty = y * 0.7; } W.hand.set(x, y, 0.5).unproject(camera); const d = W.hand.sub(camera.position).normalize(); W.hand.copy(d).multiplyScalar(6.2).add(camera.position); W.handOn = 3;
  if (!press || press.id !== e.pointerId) return; const dx = e.clientX - press.x, dy = e.clientY - press.y; if (!press.drag && Math.hypot(dx, dy) > 14) press.drag = true;
  if (press.drag && W.ch) { if (W.ch.drag && W.ch.drag(dx / innerWidth, dy / innerHeight, 'move', press, e)) return; }
});
const lift = e => {
  if (!press || press.id !== e.pointerId) return; const p = press, dx = e.clientX - p.x, dy = e.clientY - p.y; press = null; if (!W.ch) return;
  if (p.drag) { if (W.ch.drag && W.ch.drag(dx / innerWidth, dy / innerHeight, 'end', p, e)) return; if (!W.mode) return; if (Math.abs(dx) > innerWidth * 0.08 && Math.abs(dx) > Math.abs(dy)) W.act(dx < 0 ? 'right' : 'left'); return; }
  if (W.ch.tap) W.ch.tap(p.h, p); W.refresh();
};
canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', () => { press = null; });

/* ---------- camera gestures and the microphone ---------- */
const S = window.TenUpSense, box = document.getElementById('cam'), video = box.querySelector('video');
if (S) {
  /* the recognizer already sees her face and hands; let the world see them too: it turns with her head, Mochi watches her hand */
  const score = S.score; S.score = (fr, hr) => {
    try { const f = fr && fr.faceLandmarks && fr.faceLandmarks[0]; if (f) { par.tx = clamp((0.5 - f[1].x) * 3, -1, 1); par.ty = clamp((0.45 - f[1].y) * 2.4, -1, 1); } const h = hr && hr.landmarks && hr.landmarks[0]; if (h) { W.hand.set((0.5 - h[9].x) * 2, (0.5 - h[9].y) * 2, 0.5).unproject(camera).sub(camera.position).normalize().multiplyScalar(6.2).add(camera.position); W.handOn = 1; } } catch (e) {}
    const r = score(fr, hr); W.scores = r; return r;
  };
}
W.startGame = (mode, o = {}) => {
  W.mode = mode; Sound.wake(); W.lights.clear();
  if (mode === 'interactive' && o.camera && S) {
    box.hidden = false; const cfg = Object.assign({}, CFG.camera); if (P.get('local')) cfg.local = true;
    S.start({ video, config: cfg, cpu: !!P.get('cpu'), onProgress: UI.cueProgress, onFire: gesture, onScores: s => { if (s.blow > cfg.thresholds.blow && W.ch.blow) W.ch.blow(cfg.intervalMs / 1000, 0.8); } }).then(() => { W.camOn = true; W.refresh(); })
      .catch(e => { console.warn('camera:', e && e.message); box.hidden = true; W.camOn = false; UI.toast('没有摄像头也能玩，按键和手指都行', 'No camera? Keys and fingers work too'); W.refresh(); });
  }
  if (mode === 'interactive' && o.voice) Voice.start(ears, C3.voice || 'auto').then(W.refresh).catch(e => { console.warn('microphone:', e && e.message); W.refresh(); });
  try { if (o.full && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); } catch (e) {}
  W.next();
};
W.endGame = () => { W.mode = null; if (S) S.stop(); Voice.stop(); W.camOn = false; box.hidden = true; UI.talk(null); };

/* ---------- the clock ---------- */
let last = 0, fps = { n: 0, t: 0, slow: 0, age: 0 }, frame = 0; W.fps = 0; W.level = () => Q.level;
function tick(now) {
  requestAnimationFrame(tick); const gap = Math.max(0, (now - last) / 1000 || 0.016), real = Math.min(1, gap); last = now; const dt = Math.min(real, 0.1); W.t += dt; clock.value = W.t; frame++;
  const c = W.ch; if (!c) return;
  /* watch mode: the chapter says what comes next and how long to look first */
  if (W.mode === 'watch' && c.auto && !W.flying() && !W.hold) { if (W.autoT == null) W.autoT = c.auto(true) * pace; else if ((W.autoT -= real) <= 0) { W.autoT = null; const i = W.at; c.auto(false); W.refresh(); if (W.at === i && W.autoT == null) W.autoT = c.auto(true) * pace; } }
  W.handOn = Math.max(0, W.handOn - dt); c.step(dt, W.t); made.forEach(m => { if (m !== c && m.group && m.group.visible) { if (W.t - (m.goneAt || 0) > 3 && !(m.near && m.near(c))) m.group.visible = false; else if (m.rest) m.rest(dt, W.t); } });
  W.family.forEach(b => { if (!b.root.visible) return; b.sh.visible = !Q.shadow; b.sh.material.opacity = 1 - clamp(b.y.v * 0.6); if (!b.busy) b.look.copy(W.handOn > 0 ? W.hand : camera.position); b.step(dt, W.t); });
  moveFires(dt); W.party.step(dt); const a = W.arrowAt; W.arrow.visible = !!a && !W.flying() && W.mode !== 'watch'; if (a) { W.arrow.position.copy(a); W.arrow.position.y += Math.abs(Math.sin(W.t * 3.4)) * 0.28; W.arrow.rotation.y = Math.sin(W.t * 1.7) * 0.5; }
  /* left alone for a while: Mochi waves and the next button wiggles; three times at most, then she waits */
  const alone = W.mode === 'interactive' && !W.flying() && !W.busyVideo; W.idle = alone ? (W.idle || 0) + real : 0; UI.nudge(W.idle > 7); if (W.idle < 1) W.called = 0; else if (W.idle > 9 + W.called * 14 && W.called < 3) { W.called++; if (W.mochi.root.visible) { W.mochi.hi(2); W.mochi.hop(0.5); } if (!Voice.on) Sound.squeak(); /* the microphone would hear it */ }
  if (Voice.on) { Voice.step(dt); UI.meter(Voice.level); }
  moveCamera(dt); R.render(scene, camera);
  fps.n++; fps.t += gap; if (!document.hidden) fps.age += gap; if (fps.t > 1.5) { W.fps = fps.n / fps.t; fps.n = fps.t = 0; if (P.get('fps')) document.title = W.fps.toFixed(0) + ' fps ' + Q.level; if (!fixed && !document.hidden && fps.age > 3) { /* by the clock, not by frames: the slower the machine, the sooner it needs help */ fps.slow = W.fps < (tv ? 27 : 38) ? fps.slow + 1 : 0; if (fps.slow >= 2) { fps.slow = 0; if (W.fps < 10 && Q.level !== 'low') { setQuality('low'); applyQuality(); } else if (Q.level === 'high') { setQuality('mid'); applyQuality(); } else if (Q.level === 'mid') { setQuality('low'); applyQuality(); } else if (Q.dpr > 0.5) { Q.dpr -= 0.15; size(); R.setPixelRatio(Math.min(devicePixelRatio || 1, Q.dpr)); } } } }
}
document.addEventListener('visibilitychange', () => { last = performance.now(); });
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); setTimeout(() => { if (R.getContext().isContextLost()) { S && S.stop(); Voice.stop(); T.music.stop(); W.dead = true; document.getElementById('gl').hidden = true; window.TENUP3D_LITE && window.TENUP3D_LITE(); } }, 2500); });

function album() { return loadAlbum().then(a => { W.photos = a.photos; W.name = a.name; W.avatars = a.avatars; W.music = a.music; W.setFaces(); made.forEach(m => m.album && m.album()); if (W.ch && W.ch.isOpening) W.ch.words0(); W.refresh(); }).catch(e => console.warn('album:', e)); }
UI.init(W.act); applyQuality();
const fontsReady = document.fonts && document.fonts.load ? Promise.race([Promise.all([document.fonts.load('40px "ZCOOL KuaiLe"', '糖'), document.fonts.load('40px Fredoka', 'T')]), new Promise(r => setTimeout(r, 2500))]) : Promise.resolve();
gate().then(() => T.cloud.init()).then(on => { if (on) T.cloud.onChange(remote => { if (remote && !W.busyVideo) album(); }); return Promise.all([album(), fontsReady]); }).then(() => {
  W.go(0); W.jump(); requestAnimationFrame(n => { last = n; tick(n); setTimeout(() => { UI.$('#veil').classList.add('off'); W.ready = true; }, 350); });
  /* build what comes next while she is still looking at this */
  const ahead = i => { if (i < ORDER.length) setTimeout(() => { if (!made[i]) { get(i); if (W.at !== i) made[i].group.visible = false; } ahead(i + 1); }, 700); }; ahead(1);
  const m = P.get('mode'); if (m === 'watch' || m === 'interactive') setTimeout(() => W.startGame(m, { camera: m === 'interactive', voice: m === 'interactive' }), 600);
}).catch(e => { console.error(e); window.TENUP3D_LITE && window.TENUP3D_LITE(); });
export { W };
