/* D02 礼物: a present comes down from the sky; she pulls the ribbon, lifts the lid, and a very small Mochi jumps out into Mom and Dad's arms. */
import * as THREE from 'three';
import { island, soften, blob, egg, blend, ball, pill, Spring, glowMat, PAL } from './props.js';
import { plush, felt } from './fur.js';
import { smooth, clamp } from './sdf.js';
import { UI } from './ui.js';
import { Sound } from './sound.js';

const AT = new THREE.Vector3(17, 2, -22);
export class Gift {
  constructor(W) {
    this.W = W; this.code = ['D02', '礼物', 'The gift']; const g = this.group = new THREE.Group(); g.position.copy(AT); W.scene.add(g);
    this.isle = island(1, '#f3d9a0'); g.add(this.isle);
    const b = this.box = new THREE.Group(); g.add(b); const pink = '#f0b3c2', rib = this.rib = '#fff3e2';
    const base = this.base = plush(soften(0.95, 0.72, 0.95, 0.16), { color: pink, len: 0.05, density: 30 }); base.position.y = 0.74; b.add(base);
    const band = felt('#c9607f'), v1 = new THREE.Mesh(soften(0.17, 0.74, 1.0, 0.03), band), v2 = new THREE.Mesh(soften(1.0, 0.74, 0.17, 0.03), band); v1.position.y = v2.position.y = 0.74; b.add(v1, v2);
    const lid = this.lid = new THREE.Group(); lid.position.y = 1.52; b.add(lid); const top = plush(soften(1.08, 0.2, 1.08, 0.14), { color: '#f7c9d3', len: 0.05, density: 30 }); lid.add(top); const t1 = new THREE.Mesh(soften(0.18, 0.22, 1.12, 0.03), band), t2 = new THREE.Mesh(soften(1.12, 0.22, 0.18, 0.03), band); lid.add(t1, t2); this.bands = [v1, v2, t1, t2];
    /* the bow: two loops that shrink and two tails that grow while she pulls */
    const loopG = new THREE.TorusGeometry(0.34, 0.1, 10, 24); this.loops = [-1, 1].map(s => { const m = new THREE.Mesh(loopG, band); m.position.set(s * 0.32, 0.42, 0); m.rotation.set(0, 0.35 * s, s * -0.35); m.scale.set(1, 0.62, 1.3); m.castShadow = true; lid.add(m); return m; });
    this.knot = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), band); this.knot.position.y = 0.32; lid.add(this.knot);
    this.tail = new THREE.Group(); this.tail.position.set(0.1, 0.3, 0.3); lid.add(this.tail); this.beads = Array.from({ length: 12 }, () => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), band); m.castShadow = true; this.tail.add(m); return m; });
    this.grip = new THREE.Mesh(new THREE.SphereGeometry(0.19, 16, 12), felt('#f0cf8a')); this.grip.castShadow = true; this.tail.add(this.grip);
    /* balloons that bring it down */
    this.bal = new THREE.Group(); b.add(this.bal); const bg = blob('bal', blend(0.1, egg(0, 0, 0, 0.42, 0.5, 0.42), ball(0, -0.52, 0, 0.05)), [-0.6, -0.75, -0.6, 0.6, 0.65, 0.6], 0.07);
    this.bals = PAL.map((c, i) => { const m = plush(bg, { color: c, len: 0.05, density: 26 }), a = i / 5 * 6.28; m.position.set(Math.cos(a) * 0.75, 3.7 + (i % 2) * 0.6, Math.sin(a) * 0.6); this.bal.add(m); const l = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1, 5), felt('#b89a86')); const d = m.position.clone().add(new THREE.Vector3(0, -0.5, 0)), e = new THREE.Vector3(0, 1.9, 0); l.position.copy(d).add(e).multiplyScalar(0.5); l.scale.y = d.distanceTo(e); l.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().sub(e).normalize()); this.bal.add(l); return m; });
    this.glow = new THREE.Sprite(glowMat('#ffe2a0', 0)); this.glow.scale.setScalar(7); this.glow.position.y = 1.7; b.add(this.glow);
    this.rays = new THREE.Group(); this.rays.position.y = 1.4; b.add(this.rays); const rg = new THREE.ConeGeometry(0.5, 4.6, 14, 10, true); rg.translate(0, 2.3, 0); rg.rotateX(Math.PI); rg.translate(0, 4.6, 0); fade(rg); for (let i = 0; i < 7; i++) { const m = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: '#ffdf9a', vertexColors: true, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })); m.rotation.z = (i - 3) * 0.26; this.rays.add(m); }
    [this.grip, top.skin, base.skin].concat(this.beads, this.loops).forEach(m => { m.userData.gift = true; }); this.hots = [this.grip, top.skin, base.skin].concat(this.beads, this.loops);
    this.pull = new Spring(0, 160, 18); this.lift = new Spring(0, 90, 11); this.shake = new Spring(0, 300, 7);
  }
  enter(back) {
    const W = this.W; this.stage = 0; this.pull.set(0); this.lift.set(0); this.fall = W.calm ? 1 : 0; this.t0 = W.t; this.pulls = 0; this.lifts = 0; this.flew = 0; this.landed = false; this.lid.position.set(0, 1.52, 0); this.lid.rotation.set(0, 0, 0); this.lid.visible = true; this.bal.visible = true; this.bal.position.set(0, 0, 0); this.bands.forEach(m => { m.visible = true; }); this.knot.visible = true; this.tail.visible = true; this.loops.forEach(l => { l.visible = true; });
    [[W.dad, -2.45], [W.mom, 2.4]].forEach(([b, x]) => { b.root.visible = true; b.root.position.copy(AT).add(new THREE.Vector3(x, 0, 0.35)); b.root.rotation.y = x > 0 ? -0.35 : 0.35; b.busy = true; b.hugS.to = 0; b.dance = 0; b.root.scale.setScalar(b === W.dad ? 1.28 : 1.16); });
    W.mochi.root.visible = false; W.mochi.busy = true; W.mochi.root.rotation.set(0, 0, 0);
    UI.say('猜猜，里面是谁？', 'Guess who is inside?', { sub: ['十年前的今天，天上飘来一份礼物', 'Ten years ago today, a gift came down from the sky'] });
    W.fly(AT.clone().add(new THREE.Vector3(0, 2.0, 10.2)), AT.clone().add(new THREE.Vector3(0, 2.6, 0)), 2.8, 4);
  }
  hints() { return this.stage === 0 ? [['ok', 'OK', '拉丝带', 'Pull the ribbon', 1, [Math.floor(this.pulls), 3]]] : this.stage === 1 ? [['ok', 'OK', '掀盖子', 'Lift the lid', 1, [Math.floor(this.lifts), 3]]] : [['ok', 'OK', '抱一抱', 'Hug'], ['right', '→', '出发', 'Let’s go', 1]]; }
  cues() { return this.stage === 2 ? [['heart', '比个心', 'Heart hands'], ['swipe', '向左挥手', 'Swipe left']] : [['smile', '笑一笑', 'Smile'], ['swipe', '挥手拉开', 'Swipe to pull']]; }
  words() { return this.stage === 0 ? [['拉！', 'Pull!', /拉|开|pull|open/i, () => this.tug(1)]] : this.stage === 1 ? [['打开！', 'Open!', /开|open/i, () => this.tug(1)]] : [['出发！', 'Let’s go!', /出发|走|go/i, () => this.W.next(), 'strict']]; }
  gesture(id) { if (this.stage < 2 && (id === 'swipe' || id === 'smile' || id === 'arms')) { this.tug(1.5); return true; } if (id === 'heart') { this.hug(); return true; } return false; }
  act(a) {
    if (a === 'ok') { if (this.stage < 2) this.tug(1); else this.hug(); return true; }
    if (a === 'right' && this.stage < 2) { this.tug(1); return true; } if (a === 'down' || a === 'up') { if (this.stage < 2) this.tug(1); return true; } return false;
  }
  tug(k) {
    if (this.fall < 0.9) { this.fall = Math.max(this.fall, 0.55); this.bals.forEach(b => b.dent(new THREE.Vector3(0, 0.2, 0.3), 0.1)); Sound.boop(); return; }
    if (this.stage === 0) { this.pulls = Math.min(3, this.pulls + k); this.pull.to = this.pulls / 3; this.shake.kick(5); Sound.pluck(3 + this.pulls * 2); Sound.rip(this.pulls); this.W.dad.hop(0.5); if (this.pulls >= 3) this.untie(); }
    else if (this.stage === 1) { this.lifts = Math.min(3, this.lifts + k); this.lift.to = this.lifts / 3 * 0.9; this.lift.kick(2); this.shake.kick(7); Sound.pluck(6 + this.lifts * 2); this.W.mom.hop(0.5); if (this.lifts >= 3) this.open(); }
  }
  untie() { this.stage = 1; this.pulls = 3; this.pull.to = 1; const at = AT.clone().add(new THREE.Vector3(0, 2.2, 0)); this.W.party.burst('star', at, 16); Sound.chord(64, [0, 4, 7]); UI.say('里面好像有声音……', 'Something is moving inside…'); setTimeout(() => { this.bands.forEach(m => { m.visible = false; }); this.knot.visible = this.tail.visible = false; this.loops.forEach(l => { l.visible = false; }); }, 380); this.W.refresh(); }
  open() {
    const W = this.W; this.stage = 2; this.openT = W.t; this.lid.vel = new THREE.Vector3(2.6, 7.5, -2.2); const m = W.mochi; m.root.visible = true; m.root.scale.setScalar(0.62); const at = AT.clone().add(new THREE.Vector3(0, 2.4, 0.2)); W.party.burst('heart', at, 34, { power: 4.4 }); W.party.burst('star', at, 26, { power: 5 }); W.party.burst('ball', at, 30, { power: 5 }); Sound.pop(); Sound.chord(60, [0, 4, 7, 12, 16, 19]); m.happy(2.4); W.dad.happy(2); W.mom.happy(2);
    const n = W.name; UI.say('是你呀！', 'It’s you!', { hero: true, sub: ['你是上天送给爸爸妈妈的礼物', 'You are heaven’s gift to Mom and Dad'] }); W.refresh();
  }
  hug() { const W = this.W; W.family.forEach(b => { b.hugS.to = 1; b.hop(0.5); }); W.party.burst('heart', AT.clone().add(new THREE.Vector3(0, 2.6, 0.8)), 18, { power: 2 }); Sound.warm(); clearTimeout(this.ht); this.ht = setTimeout(() => W.family.forEach(b => { b.hugS.to = 0; }), 1500); this.hugged = W.t; }
  hot() { return this.hots; }
  tap(h, p) { if (h && h.object.userData.gift && this.stage < 2) this.tug(1); else if (p && p.bunny && this.stage === 2) this.hug(); }
  /* dragging pulls the ribbon as far as her finger goes */
  drag(dx, dy, ph) {
    if (this.stage === 2) return false; if (this.fall < 0.9) return true; const d = Math.hypot(dx, dy) * 2.6;
    if (this.stage === 0) { const base = this.pulls / 3; if (ph === 'move') { const v = clamp(base + d); if (v - (this.tick || 0) > 0.12) { this.tick = v; Sound.pluck(3 + Math.floor(v * 6)); Sound.rip(v); } this.pull.to = v; if (v >= 1) { this.tick = 0; this.untie(); this.eat = true; } } else { this.eat = false; this.tick = 0; this.pulls = Math.max(this.pulls, Math.round(this.pull.to * 3)); this.pull.to = this.pulls / 3; } }
    else if (this.stage === 1 && !this.eat) { const up = clamp(Math.max(-dy, Math.abs(dx) * 0.6) * 2.6 + this.lifts / 3); if (ph === 'move') { this.lift.to = up * 0.9; if (up >= 1) this.open(); } else { this.lifts = Math.max(this.lifts, Math.round(up * 3) - (up < 1 ? 0 : 1)); this.lift.to = this.lifts / 3 * 0.9; } }
    else if (ph === 'end') this.eat = false;
    return true;
  }
  auto(ask) { if (ask) return this.fall < 1 ? 1.2 : this.stage < 2 ? 1.1 : this.hugged ? 3.4 : 3.2; if (this.stage < 2) this.tug(1); else if (!this.hugged) this.hug(); else this.W.next(); }
  step(dt, t) {
    const W = this.W; if (this.fall < 1) { this.fall = Math.min(1, this.fall + dt / 4.2); if (this.fall >= 1) { this.shake.kick(9); Sound.puff(); W.dad.happy(0.5); W.mom.happy(0.5); this.isle.dent(new THREE.Vector3(0, 0, 0), 0.4); this.press = 1; } }
    if (this.press > 0) { this.press -= dt * 1.6; this.isle.dent(null, Math.max(0, this.press) * 0.35); }
    const f = 1 - smooth(this.fall), y = f * 8.2; this.box.position.set(Math.sin(t * 0.9) * f * 1.4, y, 0); this.box.rotation.z = Math.sin(t * 0.9 + 1) * 0.12 * f + this.shake.step(dt) * 0.03;
    if (this.fall >= 1 && this.bal.visible) { this.flew += dt; this.bal.position.set(Math.sin(this.flew) * 0.6, this.flew * this.flew * 1.5, -this.flew * 0.6); if (this.flew > 3.4) this.bal.visible = false; }
    const p = this.pull.step(dt), q = clamp(p, 0, 1.1); this.loops.forEach(l => { const k = Math.max(0.02, 1 - q); l.scale.set(k, 0.62 * k, 1.3 * Math.max(0.3, k)); }); this.knot.scale.setScalar(1 - q * 0.5);
    const L = 0.75 + q * 1.5; this.beads.forEach((b, i) => { const s = (i + 1) / 12 * L; b.position.set(s * 0.42 + Math.sin(t * 2 + i * 0.5) * 0.02 * i, 0.12 - s * s * 0.42 + Math.min(0, 0.6 - s) * 0.25, 0.2 + Math.min(s, 0.95) * 0.95); }); const e = this.beads[11].position; this.grip.position.copy(e).add(TMP.set(0.05, -0.16, 0.03));
    const li = this.lift.step(dt); if (this.lid.vel) { if (this.lid.visible) { this.lid.vel.y -= 9 * dt; this.lid.position.addScaledVector(this.lid.vel, dt); this.lid.rotation.x -= dt * 3; this.lid.rotation.z -= dt * 2.4; if (this.lid.position.y < -9) { this.lid.visible = false; this.lid.vel = null; } } } else if (this.stage < 2) { this.lid.position.y = 1.52 + li * 0.75 + (this.stage === 1 ? Math.max(0, Math.sin(t * 9)) * 0.05 : 0); this.lid.rotation.z = li * 0.28 + (this.stage === 1 ? Math.sin(t * 9) * 0.02 : 0); }
    const lit = this.stage === 2 ? Math.max(0.35, 1 - (t - this.openT) * 0.25) : this.stage === 1 ? 0.25 + li * 0.5 : 0; this.glow.material.opacity = lit * 0.9; this.rays.children.forEach((r, i) => { r.material.opacity = (this.stage === 2 ? lit : li * 0.5) * 0.34 * (0.7 + Math.sin(t * 2 + i) * 0.3); }); this.rays.rotation.y = Math.sin(t * 0.4) * 0.3;
    if (this.stage === 2) { const k = clamp((t - this.openT) / 1.15), m = W.mochi.root.position; m.set(AT.x, AT.y + 0.75 + Math.sin(k * Math.PI) * 2.9 - k * 0.72, AT.z + 0.1 + k * 1.75); if (k >= 1 && !this.landed) { this.landed = true; W.mochi.sq.kick(-2.5); Sound.boop(); } }
    const eye = this.stage === 2 ? W.mochi.root.position : TMP.copy(AT).add(this.box.position); W.dad.look.set(eye.x, eye.y + 1.1, eye.z + 1.2); W.mom.look.copy(W.dad.look); W.mochi.look.copy(W.camera.position); [W.dad, W.mom].forEach(b => { if (this.fall < 0.98) { b.cheer = 0; b.wave = 0; b.hugS.to = 0.55; } else if (this.stage < 2 && b.hugS.to === 0.55) b.hugS.to = 0; });
    const arrowOn = this.fall >= 1 && this.stage < 2; W.arrowAt = arrowOn ? (this.arrow = this.arrow || new THREE.Vector3()) : null; if (arrowOn) { if (this.stage === 0) this.grip.getWorldPosition(this.arrow).add(TMP.set(0, 0.35, 0.1)); else this.arrow.copy(AT).add(TMP.set(0, 2.2 + li, 0.4)); }
    if (this.fall > 0.55 && !this.low) { this.low = true; W.view(AT.clone().add(TMP.set(0, 1.9, 9.6)), AT.clone().add(TMP2.set(0, 2.1, 0)), 1.6); } if (this.fall < 0.3) this.low = false;
  }
  rest(dt, t) { }
  leave() { const W = this.W; this.hugged = 0; this.lid.vel = null; clearTimeout(this.ht); W.family.forEach(b => { b.hugS.to = 0; b.busy = false; }); }
}
/* light that thins out towards its end */
function fade(g) { const p = g.attributes.position, c = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { const k = 1 - Math.min(1, p.getY(i) / 4.4); c.fill(k * k + (k > 0.9 ? 0 : 0), i * 3, i * 3 + 3); } g.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
const TMP = new THREE.Vector3(), TMP2 = new THREE.Vector3();
