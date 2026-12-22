/* D03 十一座岛 + D04 这一年: one island for each year, a small game on each, and that year's photos on a merry-go-round above it. */
import * as THREE from 'three';
import { island, garden, digits, PAL, Spring, puffGeo } from './props.js';
import { plush } from './fur.js';
import { Frame, Note } from './photos.js';
import { makeToy } from './toys.js';
import { smooth, clamp, lerp } from './sdf.js';
import { UI } from './ui.js';
import { Sound } from './sound.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
export const spotOf = i => V(8 + Math.sin(i * 1.12) * 7.5, 4 + i * 1.75, -50 - i * 15.5);
const LEVEL = [['抱抱小宝宝', 'Hello, baby'], ['走到妈妈怀里', 'Walk to Mom'], ['翻开大绘本', 'The pop-up book'], ['搭高高的积木', 'Stack the blocks'], ['给云朵涂颜色', 'Paint the cloud'], ['骑上三轮车', 'Ride the tricycle'], ['敲响上学铃', 'Ring the school bell'], ['摇摇小乳牙', 'The wobbly tooth'], ['吹起热气球', 'Blow up the balloon'], ['上台唱首歌', 'Sing on stage'], ['大声说出来', 'Shout it out']];
const T = window.TenUp, SC = new THREE.Vector3();
export class Islands {
  constructor(W) {
    this.W = W; const g = this.group = new THREE.Group(); W.scene.add(g); this.i = 0; this.s = 0; this.is = [];
    for (let i = 0; i < 11; i++) {
      const q = { i, n: 0, done: false, g: new THREE.Group() }; q.g.position.copy(spotOf(i)); g.add(q.g); q.isle = island(i, PAL[i % 5]); q.g.add(q.isle, garden(i));
      if (i < 10) { q.dig = digits(i, PAL[(i + 2) % 5], 1.7); q.dig.position.set(i === 1 ? 4.1 : i === 9 || i === 6 ? 3.95 : 3.6, 0, -1.25); q.dig.rotation.y = -0.3; q.g.add(q.dig); } this.is.push(q);
    }
    this.ride = plush(puffGeo(0), { color: '#fffaf3', soft: true, len: 0.16, density: 14 }); this.ride.scale.setScalar(0.42); g.add(this.ride); this.ride.visible = false; this.album();
    this.make(0); this.make(1);
  }
  get code() { return this.year ? ['D04', '这一年', 'That year'] : ['D03-' + this.i, this.i + ' 岁的岛', 'Island ' + this.i]; }
  album() { this.is.forEach(q => { const p = this.W.photos[q.i]; if (q.fr && q.p && JSON.stringify([q.p.src, q.p.video, q.p.note]) === JSON.stringify([p.src, p.video, p.note])) { q.p = q.fr.p = p; return; } q.p = p; if (q.fr) { q.g.remove(q.fr.root); q.fr.free(); q.fr = null; } if (q.note) { q.g.remove(q.note.root); q.note.free(); q.note = null; } }); }
  make(i) {
    const q = this.is[i]; if (!q) return; if (!q.toy) q.toy = makeToy(i, q.c = { W: this.W, g: q.g, mochi: this.W.mochi, isle: q.isle });
    if (!q.fr) { const f = q.fr = new Frame(q.p, 2.95, PAL[(i + 3) % 5]); f.root.position.set(-1.75, 2.02, -0.75); f.root.rotation.y = 0.1; q.g.add(f.root); if (T.hasNote(q.p.note)) { q.note = new Note(q.p.note); q.note.root.position.set(-4.35, 1.15, 0.25); q.note.root.rotation.set(-0.05, 0.28, 0.06); q.g.add(q.note.root); } }
  }
  pose(s) {
    const a = clamp(Math.floor(s), 0, 10), b = Math.min(10, a + 1), f = clamp(s - a), k = smooth(f), arc = Math.sin(f * Math.PI), A = spotOf(a), B = spotOf(b); const p = A.clone().lerp(B, k), l = p.clone(); p.y += 2.35 + arc * 3.6; p.z += 9.1; p.x += arc * (a % 2 ? -2.5 : 2.5); l.y += 2.0 + arc * 1.2; const nt = this.is[Math.round(s)] && this.is[Math.round(s)].note ? -0.5 : 0; l.x += -0.05 + nt; p.x += nt; return [p, l];
  }
  enter(back) {
    const W = this.W; W.dad.root.visible = W.mom.root.visible = false; this.i = back ? 10 : 0; this.s = this.i; this.tw = null; this.year = null; if (!back) this.is.forEach(q => { if (q.done || q.n) { q.n = 0; q.done = false; } }); this.make(this.i); this.make(this.i + 1);
    const [p, l] = this.pose(this.s); W.fly(p, l, 2.8, 4); W.mochi.root.visible = true; UI.lights(W.lights, true); this.land(true); this.rest(0, W.t);
  }
  /* she has arrived (or is about to) on island i */
  land(first) {
    const W = this.W, q = this.is[this.i], p = q.p, a = q.i; W.mochi.dance = 0; W.mochi.hugS.to = 0; this.step2 = 0; this.toured = false; q.fr.show(); if (q.note && !first) { q.note.t = 0; q.note.done = false; }
    UI.say(p.zh, p.en, { sub: [`你 ${a} 岁 · 爸爸也 ${a} 岁 · 妈妈 ${a + 1} 岁`, `You ${a} · Dad ${a} too · Mom ${a + 1}`] });
    setTimeout(() => { if (W.ch === this && this.i === a && !this.year) { UI.level(a ? `第 ${a} 关` : '出生啦', a ? 'Level ' + a : 'Hello, world', LEVEL[a]); Sound.bell(Sound.note(a + 4), 0.22); } }, first ? 1900 : 1250);
    this.playAt = W.t + (first ? 3.2 : 2.1); W.refresh();
  }
  to(i) {
    const W = this.W; if (i < 0) { W.prev(); return; } if (i > 10) { W.next(); return; } if (i === this.i && Math.abs(this.s - i) < 0.01) return; const q = this.is[this.i]; q.fr && q.fr.stop(); this.release(); this.make(i); this.make(i + 1); if (i !== this.i) { this.i = i; this.land(); Sound.hop(); }
    this.tw = { s: this.s, t: 0, d: W.calm ? 0.01 : 0.35 + Math.min(1.75, Math.abs(i - this.s) * 1.75) };
  }
  release() { this.W.hold = false; this.W.unmute = null; this.W.busyVideo = false; UI.sound(false); }
  video(fr) {
    const W = this.W; if (!fr.p.video || fr.video) return; const ok = fr.play({ end: () => { this.release(); }, fail: () => { this.release(); UI.toast('这段视频在这台设备上放不了', 'This video cannot play here'); }, quiet: on => { W.unmute = on; UI.sound(true); } }); if (ok) { W.hold = W.mode === 'watch'; W.busyVideo = true; }
  }
  /* one touch of this island's game */
  play(text, power) {
    const W = this.W, q = this.is[this.i], y = q.toy; if (W.flying() || (this.tw && this.tw.t < this.tw.d * 0.75)) { W.mochi.hop(0.5); Sound.boop(); return; }
    q.n++; y.hit((q.n - 1) % y.need + 1, text || '', power || 1); if (q.n === y.need && !q.done) { q.done = true; const at = q.g.position.clone().add(V(2.2, 1.9, 1.2)); setTimeout(() => { if (W.ch !== this) { if (q.i) W.lights.add(q.i); return; } W.party.burst('star', at, 20); W.mochi.happy(1.5); Sound.chord(60 + q.i, [0, 4, 7, 12]); if (q.i) { W.award(q.i, at); UI.toast('得到一颗小火苗！', 'You won a little flame!'); } W.refresh(); }, 900); }
    W.refresh();
  }
  hints() {
    if (this.year) return [['left', '←', '转', 'Turn'], ['right', '→', '转', 'Turn'], ['up', '↑', '回到岛上', 'Back', 1]]; const q = this.is[this.i], ok = q.toy.ok, h = [['left', '←', '回去', 'Back']]; if (q.p.more.length) h.push(['down', '↓', '看这一年', 'This year']); h.push(['ok', 'OK', ok[0], ok[1], q.done ? 0 : 1, q.done ? null : [q.n, q.toy.need]]); h.push(['right', '→', q.i === 10 ? '往前走' : '下一座岛', q.i === 10 ? 'Go on' : 'Next island', q.done ? 1 : 0]); return h;
  }
  cues() { return this.year ? [['swipe', '向左挥手', 'Swipe left'], ['fist', '握个拳', 'Make a fist']] : [['arms', '举高手', 'Arms up'], ['swipe', '向左挥手', 'Swipe left'], ...(this.is[this.i].p.more.length ? [['palms', '张开双手', 'Both palms']] : []), ['heart', '比个心', 'Heart hands'], ['smile', '笑一笑', 'Smile'], ['cry', '装哭脸', 'Sad face'], ...(this.is[this.i].toy.blow ? [['blow', '吹口气', 'Blow']] : [])].slice(0, 6); }
  words() { if (this.year) return []; const w = this.is[this.i].toy.words; return [[w[0], w[1], w[2], (t, p) => { if (!this.is[this.i].done || t) this.play(t, p); }]]; }
  gesture(id) { if (this.year) return false; const q = this.is[this.i]; if (id === 'arms' || (id === 'blow' && q.toy.blow) || (id === 'smile' && !q.done)) { this.play(); return true; } return false; }
  blow(dt) { const q = this.is[this.i]; if (this.year || !q.toy.blow || q.done) return; this.air = (this.air || 0) + dt; if (this.air > 0.35) { this.air = 0; this.play(); } }
  act(a) {
    if (this.year) { if (a === 'left' || a === 'right') this.turn(a === 'right' ? 1 : -1); else if (a === 'ok') this.turn(1); else if (a === 'up' || a === 'back') this.leaveYear(); return true; }
    if (a === 'ok') this.play(); else if (a === 'right') this.to(this.i + 1); else if (a === 'left' || a === 'back') this.to(this.i - 1); else if (a === 'down') this.openYear(); else if (a === 'up') { this.W.mochi.hi(); Sound.squeak(); } return true;
  }
  hot() { if (this.year) return [].concat(...this.ring.map(f => f.hot)); const q = this.is[this.i]; return q.toy.hot.concat(q.fr.hot, q.dig ? q.dig.hot : [], q.isle.skin); }
  tap(h, p) {
    if (!h) return; const f = h.object.userData.frame; if (this.year) { if (f) { const k = this.ring.indexOf(f); if (k !== this.k) this.goTurn(k); } return; }
    const q = this.is[this.i]; if (p && p.bunny) { if (q.toy.hot.includes(h.object) || (p.bunny === this.W.mochi && !q.done)) this.play(); return; } if (f) { if (q.p.more.length) this.openYear(); else this.W.party.burst('heart', h.point, 8, { power: 1.6 }); return; } if (q.toy.hot.includes(h.object)) { this.play(); return; } if (h.object === q.isle.skin) { this.poof = 1; q.isle.dent(q.isle.worldToLocal(h.point.clone()), 0.35); Sound.puff(); this.W.party.burst('ball', h.point, 6, { colors: ['#fffaf4'], power: 1.4 }); return; } Sound.boop(); this.dj = 1;
  }
  drag(dx, dy, ph) {
    if (this.year) { if (ph === 'move') this.off = dx * 2.6; else { const n = Math.round(-this.off * 0.9 + (Math.abs(dx) > 0.06 ? -Math.sign(dx) * 0.3 : 0)); this.off = 0; if (n) this.turn(n); } return true; }
    if (Math.abs(dy) > Math.abs(dx) * 1.4) { if (ph === 'end' && dy < -0.12) this.openYear(); return true; } if (ph === 'move') { if (this.tw) this.tw = null; if (this.grab == null) this.grab = this.s; this.s = clamp(this.grab - dx * 0.75, -0.12, 10.12); this.make(Math.min(10, Math.ceil(this.s))); } else { const g = this.grab == null ? this.i : this.grab; this.grab = null; const base = this.i, d = this.s - g, t = d > 0.07 ? base + 1 : d < -0.07 ? base - 1 : base; this.to(t); } return true;
  }
  /* ---------- the year's photos: a merry-go-round in the sky above the island ---------- */
  openYear() {
    const W = this.W, q = this.is[this.i], list = T.yearPhotos(q.p); if (list.length < 2) { UI.toast('这一年只有一张照片', 'Just one photo for this year'); q.fr.poke(); return; } if (this.tw && this.tw.t < this.tw.d) return; q.fr.stop(); this.release(); this.year = list; this.k = 0; this.off = 0; this.ang = new Spring(0, 60, 11); this.rad = Math.max(3.3, list.length * 0.78);
    const g = this.yg = new THREE.Group(), c = spotOf(this.i).add(V(0, 9.5, -1)); g.position.copy(c); this.group.add(g); this.wheel = new THREE.Group(); g.add(this.wheel); const base = this.ybase = island(this.i + 1, PAL[(this.i + 1) % 5]); base.scale.set(0.5 + this.rad * 0.09, 0.6, 0.6 + this.rad * 0.12); base.position.y = -1.75; g.add(base);
    this.ring = list.map((p, i) => { const f = new Frame(p, 2.7, PAL[(i + this.i) % 5]), a = i / list.length * 6.2832; f.root.position.set(Math.sin(a) * this.rad, 0.15, Math.cos(a) * this.rad); f.hold = new THREE.Group(); f.hold.position.copy(f.root.position); f.hold.rotation.y = a; f.root.position.set(0, 0, 0); f.hold.add(f.root); this.wheel.add(f.hold); f.hold.scale.setScalar(0.01); f.in = new Spring(0, 80, 10); f.show(); return f; });
    W.fly(c.clone().add(V(0, 0.75, this.rad + 7.0)), c.clone().add(V(0, 0.55, 0)), 1.8, 0.5); W.mochi.happy(0.6); Sound.chord(65); this.front(); W.refresh();
  }
  front() {
    const p = this.year[this.k], W = this.W, a = this.is[this.i].i; UI.say(p.zh, p.en, { sub: [`${a} 岁这一年 · ${this.k + 1} / ${this.year.length}`, `The year you were ${a} · ${this.k + 1} of ${this.year.length}`] }); this.ring.forEach((f, i) => { if (i !== this.k) f.stop(); }); this.release(); if (this.ynote) { this.yg.remove(this.ynote.root); this.ynote.free(); this.ynote = null; }
    if (T.hasNote(p.note)) { this.ynote = new Note(p.note); this.ynote.root.position.set(3.25, -0.15, this.rad + 0.3); this.ynote.root.rotation.set(0, -0.25, -0.05); this.yg.add(this.ynote.root); } clearTimeout(this.vt); this.vt = setTimeout(() => { if (this.year && W.ch === this) this.video(this.ring[this.k]); }, 900);
  }
  goTurn(k) { const n = this.year.length; let d = k - this.k; if (d > n / 2) d -= n; if (d < -n / 2) d += n; this.turn(d); }
  turn(d) { const n = this.year.length; this.k = ((this.k + d) % n + n) % n; this.ang.to -= d * 6.2832 / n; Sound.pluck(this.k + 4); Sound.rip(0.2); this.ring[this.k].pop.kick(1.2); this.front(); }
  leaveYear(quiet) { if (!this.year) return; const W = this.W; clearTimeout(this.vt); this.ring.forEach(f => f.free()); this.release(); if (this.ynote) this.ynote.free(); this.ynote = null; this.group.remove(this.yg); this.year = null; this.ring = null; this.toured = true; if (quiet) return; const [p, l] = this.pose(this.s), q = this.is[this.i], a = q.i; W.fly(p, l, 1.6, 0.4); UI.say(q.p.zh, q.p.en, { sub: [`你 ${a} 岁 · 爸爸也 ${a} 岁 · 妈妈 ${a + 1} 岁`, `You ${a} · Dad ${a} too · Mom ${a + 1}`] }); Sound.hop(); W.refresh(); }
  auto(ask) {
    const q = this.is[this.i], ms = ((window.TENUP_CONFIG || {}).watch || {}).photoMs || 4500; if (this.year) { if (ask) return ms / 1000 * 0.85; if (this.k < this.year.length - 1) this.turn(1); else this.leaveYear(); return; }
    if (ask) return this.tw ? 2.4 : !q.done ? (q.n ? 1.05 : 1.6) : ms / 1000; if (!q.done) this.play(); else if (q.p.more.length && !this.toured) this.openYear(); else this.to(this.i + 1);
  }
  step(dt, t) {
    const W = this.W; if (this.tw) { const w = this.tw; w.t += dt; const k = clamp(w.t / w.d); this.s = lerp(w.s, this.i, k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2); if (k >= 1) { this.tw = null; this.s = this.i; W.mochi.sq.kick(-2); this.poof = 1; this.is[this.i].isle.dent(V(1.15, 0, 1.2), 0.3); Sound.boop(); } }
    if (!this.year && !W.flying()) { const [p, l] = this.pose(this.s); W.view(p, l, 14); } this.rest(dt, t); const q = this.is[this.i]; if (this.poof > 0) { this.poof -= dt * 3; q.isle.dent(null, Math.max(0, this.poof) * 0.3); }
    if (this.year) { this.ang.step(dt); this.wheel.rotation.y = this.ang.v + this.off; this.ring.forEach((f, i) => { f.hold.scale.setScalar(Math.max(0.01, f.in.step(dt))); f.in.to = 1; f.step(dt); f.hold.rotation.y = -this.wheel.rotation.y + Math.sin(i / this.ring.length * 6.2832 + this.wheel.rotation.y) * 0.55; f.hold.position.y = 0.15 + Math.sin(t * 1.3 + i * 1.7) * 0.09; }); this.ynote && this.ynote.step(dt); this.ybase.rotation.y = this.wheel.rotation.y * 0; }
    else if (!this.tw && t > this.playAt && !q.fr.video && q.fr.p.video && !q.seen) { q.seen = true; this.video(q.fr); } if (this.tw) q.seen = false;
    const ar = !this.year && !this.tw && !q.done && (q.n === 0 || W.idle > 7); W.arrowAt = ar ? (this.ap = this.ap || V()) : null; if (ar) { const m = q.toy.hot[0]; m.geometry.boundingBox || m.geometry.computeBoundingBox(); m.getWorldPosition(this.ap); this.ap.y = clamp(this.ap.y + m.geometry.boundingBox.max.y * m.getWorldScale(SC).y + 0.2, q.g.position.y + 1.2, q.g.position.y + 3.1); this.ap.z += 0.4; }
  }
  rest(dt, t) {
    const W = this.W, near = W.ch === this, s = this.s; this.is.forEach(q => { const d = Math.abs(q.i - s); q.isle.fur.visible = d < 1.7 && q.isle.fur.geometry.instanceCount > 0; q.g.visible = q.i > s - 0.98 || !near; if (!this.wide) q.g.scale.setScalar(near ? clamp((q.i - s + 0.98) / 0.3, 0.02, 1) : 1); /* the one she left shrinks away, so it never stands in front of the camera */ q.g.position.y = spotOf(q.i).y + Math.sin(t * 0.5 + q.i) * 0.07 * (q.i === this.i ? 0 : 1); if (q.dig) { q.dig.visible = q.i > s - 0.8 || !near; if (q.i === this.i) { this.dj = Math.max(0, (this.dj || 0) - dt * 2); q.dig.scale.set(1.7, 1.7 * (1 + Math.sin(this.dj * 9) * this.dj * 0.25), 1.7); } } if (q.fr) { if (near && d < 1.3 && !(this.year && q.i !== this.i)) q.fr.show(); else if ((d > 1.6 || !near) && !this.wide) q.fr.hide(); if (d < 1.2) { q.fr.step(dt); q.note && d < 0.4 && q.note.step(dt); } } if (q.toy && d < 1.2) q.toy.step(dt, t); });
    if (!near) return; const m = W.mochi, a = clamp(Math.floor(s), 0, 10), b = Math.min(10, a + 1), f = clamp(s - a), spot = i => { const y = this.is[i].toy, p = (y && y.at && y.at()) || (y && y.spot) || V(1.0, 0, 1.35); return p.clone().add(this.is[i].g.position); }, y = this.is[this.i].toy; m.root.position.copy(spot(a)).lerp(spot(b), smooth(f)); m.root.position.y += Math.sin(f * Math.PI) * 3.0; m.root.scale.setScalar(0.52 + s * 0.052); const go = f > 0.03 && f < 0.97; this.ride.visible = go; this.ride.position.copy(m.root.position); this.ride.position.y -= 0.16; const face = !go && y.face ? y.face() : go ? 2.7 * Math.sin(f * Math.PI) : -0.12; m.root.rotation.y += (face - m.root.rotation.y) * Math.min(1, dt * 7); m.root.rotation.z = !go && y.tilt ? y.tilt() * 0.12 : 0;
    if (this.year) { m.root.position.copy(this.yg.position).add(V(0, -1.72, 0.2)); m.root.scale.setScalar(1.0); m.root.rotation.y = 0; }
  }
  near(c) { return c.isFinale; }
  /* seen from far away at the end: every island with its photo, in small textures */
  panorama(on) { this.wide = on; this.is.forEach(q => { q.g.scale.setScalar(on ? 1.75 : 1); if (on) { this.make(q.i); q.fr.show(512); q.fr.root.rotation.y = 1.0; q.fr.root.position.x = -0.6; if (q.toy) q.g.updateMatrixWorld(); } else { q.fr.hide(); q.fr.root.rotation.y = 0.1; q.fr.root.position.x = -1.75; } }); }
  leave() { this.leaveYear(true); const q = this.is[this.i]; q.fr && q.fr.stop(); this.release(); UI.lights(this.W.lights, false); this.W.mochi.root.rotation.set(0, 0, 0); this.W.mochi.dance = 0; this.ride.visible = false; }
}
