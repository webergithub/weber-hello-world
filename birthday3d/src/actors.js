/* The bunnies. All original: a round-cheeked plush rabbit in three sizes and colours.
   Each one looks around, blinks, hops, waves, dents when poked, and wears a round patch on the tummy with a photo. */
import * as THREE from 'three';
import { mesh, blend, ball, egg, pill, Spring, clamp, lerp, rand } from './sdf.js';
import { plush, felt, Q, clock } from './fur.js';

const C = h => new THREE.Color(h);
export const PINK = '#f7b3c6', BLUE = '#b3cbe2', CREAM = '#f7e2c6', WHITE = '#fff8f0', INK = '#3d2f2a';
const geos = {}, mixc = (a, b, k) => { k = clamp(k); return k <= 0 ? a : k >= 1 ? b : a.clone().lerp(b, k); };
function parts(key, coat) {
  if (geos[key]) return geos[key];
  const col = C(coat), white = C(WHITE), g = Q.grid;
  const body = blend(0.16, egg(0, 0.56, 0, 0.5, 0.54, 0.45), egg(-0.27, 0.12, 0.2, 0.2, 0.14, 0.3), egg(0.27, 0.12, 0.2, 0.2, 0.14, 0.3), ball(0, 0.42, -0.5, 0.17));
  const head = blend(0.14, egg(0, 0, 0, 0.6, 0.5, 0.52), ball(-0.3, -0.14, 0.22, 0.25), ball(0.3, -0.14, 0.22, 0.25), egg(0, -0.12, 0.42, 0.2, 0.14, 0.16));
  const ear = blend(0.05, egg(0, 0.42, 0, 0.17, 0.5, 0.1)), arm = pill(0, 0, 0, 0, -0.4, 0.04, 0.135, 0.165);
  return geos[key] = {
    body: mesh(body, [-0.75, -0.1, -0.85, 0.75, 1.3, 0.75], 0.05 * g, (x, y, z) => z < -0.42 || (y < 0.2 && z > 0.42) ? white : z > 0.2 ? mixc(col, white, (1 - Math.hypot(x / 0.36, (y - 0.56) / 0.4)) * 6) : col),
    head: mesh(head, [-0.8, -0.7, -0.75, 0.8, 0.7, 0.8], 0.05 * g, (x, y, z) => z > 0.3 ? mixc(col, white, (1.15 - Math.hypot(x / 0.23, (y + 0.13) / 0.16)) * 4) : col),
    ear: mesh(ear, [-0.3, -0.2, -0.25, 0.3, 1.05, 0.25], 0.04 * g, (x, y, z) => z > 0.045 && true ? mixc(col, white, (1 - Math.hypot(x / 0.1, (y - 0.44) / 0.34)) * 5) : col),
    arm: mesh(arm, [-0.3, -0.7, -0.3, 0.3, 0.25, 0.35], 0.045 * g, (x, y) => y < -0.42 ? white : col)
  };
}
const eyeGeo = new THREE.SphereGeometry(0.062, 16, 12), dotGeo = new THREE.SphereGeometry(0.019, 8, 6), noseGeo = new THREE.SphereGeometry(0.055, 14, 10);
const arc = (r, a, tube) => { const g = new THREE.TorusGeometry(r, tube, 6, 14, a); g.rotateZ(-Math.PI / 2 - a / 2); return g; };
const smileGeo = arc(0.055, 2.6, 0.012), lashGeo = arc(0.058, 2.2, 0.014), openGeo = new THREE.SphereGeometry(0.06, 14, 10);

export class Bunny {
  constructor(who = 'mochi', o = {}) {
    const coat = o.coat || { mochi: PINK, dad: BLUE, mom: CREAM }[who], P = parts(coat, coat), fur = { vertexColors: true, len: 0.075, density: 24 };
    this.who = who; this.seed = Math.random() * 9;
    const root = this.root = new THREE.Group(), rig = this.rig = new THREE.Group(); root.add(rig); root.userData.bunny = this;
    this.body = plush(P.body, fur); rig.add(this.body);
    this.neck = new THREE.Group(); this.neck.position.set(0, 1.32, 0.04); rig.add(this.neck);
    this.head = plush(P.head, fur); this.neck.add(this.head);
    this.ears = [-1, 1].map(s => { const e = plush(P.ear, Object.assign({}, fur, { len: 0.06 })); e.position.set(s * 0.25, 0.38, -0.03); this.neck.add(e); e.side = s; return e; });
    this.arms = [-1, 1].map(s => { const a = plush(P.arm, Object.assign({}, fur, { len: 0.06 })); a.position.set(s * 0.43, 0.86, 0.08); rig.add(a); a.side = s; return a; });
    const ink = new THREE.MeshLambertMaterial({ color: INK }), shine = new THREE.MeshBasicMaterial({ color: '#ffffff' }), nose = felt(who === 'mochi' ? '#c25a78' : '#a5645c');
    this.eyes = [-1, 1].map(s => {
      const e = new THREE.Group(), b = new THREE.Mesh(eyeGeo, ink), h = new THREE.Mesh(dotGeo, shine), l = new THREE.Mesh(lashGeo, ink);
      h.position.set(0.02, 0.026, 0.052); b.add(h); l.visible = false; l.rotation.z = Math.PI; l.position.z = 0.03; e.add(b, l); e.position.set(s * 0.235, 0.05, 0.505); e.rotation.y = s * 0.3; e.open = b; e.shut = l; this.neck.add(e); return e;
    });
    const n = new THREE.Mesh(noseGeo, nose); n.scale.set(1.15, 0.8, 0.7); n.position.set(0, -0.03, 0.61); this.neck.add(n);
    this.smile = new THREE.Group(); [-1, 1].forEach(s => { const m = new THREE.Mesh(smileGeo, ink); m.position.set(s * 0.05, -0.1, 0.6); this.smile.add(m); }); this.neck.add(this.smile);
    this.mouth = new THREE.Mesh(openGeo, felt('#a8415f')); this.mouth.scale.set(0.9, 1, 0.5); this.mouth.position.set(0, -0.16, 0.57); this.mouth.visible = false; this.neck.add(this.mouth);
    const blush = new THREE.MeshBasicMaterial({ color: '#f58ea6', transparent: true, opacity: 0.4, depthWrite: false, map: softDot() });
    [-1, 1].forEach(s => { const m = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.22), blush); m.position.set(s * 0.37, -0.1, 0.56); m.rotation.y = s * 0.55; this.neck.add(m); });
    this.patch = new THREE.Group(); this.patch.position.set(0, 0.6, 0.5); this.patch.rotation.x = -0.08; rig.add(this.patch);
    if (who === 'dad') this.wear(bow('#d9694f'), 0, 0.93, 0.6);
    if (who === 'mom') { const f = flower(); f.position.set(0.36, 0.42, 0.2); f.rotation.set(-0.3, 0.5, 0); this.neck.add(f); }
    this.look = new THREE.Vector3(0, 0, 1); this.lookNow = new THREE.Vector2(); this.y = new Spring(0, 170, 12); this.sq = new Spring(0, 260, 11); this.dentS = new Spring(0, 240, 9); this.earS = new Spring(0, 90, 6); this.wave = 0; this.cheer = 0; this.open = 0; this.shutFor = 0; this.blinkAt = 2; this.sad = 0; this.hugS = new Spring(0, 60, 11); this.dance = 0;
    this.hot = [this.body.skin, this.head.skin, this.ears[0].skin, this.ears[1].skin];
    this.hot.forEach(m => { m.userData.bunny = this; });
    if (o.scale) root.scale.setScalar(o.scale);
  }
  wear(m, x, y, z) { m.position.set(x, y, z); this.rig.add(m); }
  /* the round photo on the tummy; without a photo, a stitched heart */
  face(tex) {
    this.patch.clear();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.034, 8, 32), felt(this.who === 'dad' ? '#6f8bab' : this.who === 'mom' ? '#d99b7b' : '#d4708d'));
    if (tex) { const d = new THREE.Mesh(new THREE.CircleGeometry(0.235, 32), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })); this.patch.add(d, ring); ring.position.z = 0.004; }
    else { const h = new THREE.Mesh(heartGeo(), felt('#e8899f')); h.scale.setScalar(0.15); h.position.z = 0.0; this.patch.add(h); }
  }
  poke(mesh, point, power = 1) {
    const holder = mesh ? mesh.parent : this.head, p = point ? holder.worldToLocal(point.clone()) : new THREE.Vector3(0, 0.25, 0.4);
    this.dentOf = holder; holder.dent(p, 0); this.dentS.v = 0.17 * power; this.dentS.s = 1.2 * power; this.sq.kick(-1.6 * power); this.earS.kick(5 * power); this.shutFor = 0.35; this.open = Math.max(this.open, 0.4);
  }
  hop(p = 1) { this.y.kick(4.6 * p); this.sq.kick(2.4 * p); this.earS.kick(-4 * p); }
  happy(sec = 1.4) { this.cheer = Math.max(this.cheer, sec); this.open = Math.max(this.open, sec); this.hop(1); }
  hi(sec = 1.6) { this.wave = sec; this.open = Math.max(this.open, 0.7); }
  step(dt, t) {
    const s = this.seed;
    /* head follows what it looks at (a world point) */
    const l = this.neck.parent.worldToLocal(TMP.copy(this.look)); l.sub(this.neck.position);
    const yaw = clamp(Math.atan2(l.x, Math.max(0.01, l.z)), -0.9, 0.9), pit = clamp(-Math.atan2(l.y, Math.hypot(l.x, l.z)), -0.5, 0.5), k = 1 - Math.exp(-dt * 7);
    this.lookNow.x += (yaw - this.lookNow.x) * k; this.lookNow.y += (pit - this.lookNow.y) * k;
    this.neck.rotation.set(this.lookNow.y + this.sad * 0.3, this.lookNow.x, Math.sin(t * 0.9 + s) * 0.035 + Math.sin(t * 7) * 0.12 * this.dance);
    this.y.step(dt); if (this.y.v < 0) { this.sq.kick(this.y.s * 0.45); this.y.v = 0; this.y.s = Math.abs(this.y.s) > 1 ? -this.y.s * 0.25 : 0; }
    this.sq.step(dt); this.earS.step(dt); this.dentS.step(dt); this.hugS.step(dt);
    const q = clamp(this.sq.v, -0.3, 0.3), br = Math.sin(t * 2 + s) * 0.012;
    this.rig.position.y = this.y.v; this.rig.scale.set(1 - q * 0.5 - br, 1 + q + br, 1 - q * 0.5 - br); this.rig.rotation.z = Math.sin(t * 7) * 0.09 * this.dance;
    if (this.dentOf) this.dentOf.dent(null, this.dentS.v);
    this.cheer = Math.max(0, this.cheer - dt); this.wave = Math.max(0, this.wave - dt); this.open = Math.max(0, this.open - dt); this.shutFor = Math.max(0, this.shutFor - dt);
    if (this.cheer > 0 && this.y.v <= 0.001 && Math.abs(this.y.s) < 0.6) this.hop(0.8);
    this.ears.forEach(e => { e.rotation.z = -e.side * (0.16 + this.sad * 0.7) + Math.sin(t * 1.4 + s + e.side) * 0.03; e.rotation.x = -0.08 - this.earS.v * 0.35 + clamp(this.y.s * 0.05, -0.5, 0.5); });
    const up = clamp(this.cheer * 3), hug = clamp(this.hugS.v, 0, 1.2);
    this.arms.forEach(a => {
      const w = a.side > 0 ? clamp(this.wave * 3) : 0, r = Math.max(up, w);
      a.rotation.z = a.side * lerp(0.42, 2.5 + Math.sin(t * 13) * 0.28 * (w || up), r) * (1 - hug) + a.side * 0.75 * hug; a.rotation.x = -0.15 - hug * 1.25;
    });
    if (t > this.blinkAt) { this.shutFor = 0.13; this.blinkAt = t + 2 + Math.random() * 3.5; }
    const shut = this.shutFor > 0 || this.cheer > 0.2 || hug > 0.6; this.eyes.forEach(e => { e.open.visible = !shut; e.shut.visible = shut; });
    this.mouth.visible = this.open > 0; this.smile.visible = !this.mouth.visible; this.mouth.scale.y = 0.8 + Math.abs(Math.sin(t * 9)) * 0.4;
  }
}
const TMP = new THREE.Vector3();

let dot; export function softDot() {
  if (dot) return dot; const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, '#fff'); g.addColorStop(0.5, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); return dot = new THREE.CanvasTexture(c);
}
let hg; export function heartGeo() {
  if (hg) return hg; const s = new THREE.Shape(); s.moveTo(0, -1); s.bezierCurveTo(-1.6, 0.1, -1.1, 1.15, -0.5, 1.1); s.bezierCurveTo(-0.2, 1.1, 0, 0.85, 0, 0.6); s.bezierCurveTo(0, 0.85, 0.2, 1.1, 0.5, 1.1); s.bezierCurveTo(1.1, 1.15, 1.6, 0.1, 0, -1);
  hg = new THREE.ExtrudeGeometry(s, { depth: 0.35, bevelEnabled: true, bevelThickness: 0.28, bevelSize: 0.22, bevelSegments: 5, curveSegments: 14 }); hg.translate(0, 0, -0.17); return hg;
}
let sg; export function starGeo() {
  if (sg) return sg; const s = new THREE.Shape(), p = []; for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.5 : 1, a = Math.PI / 2 + i * Math.PI / 5; p.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r)); } s.setFromPoints(p); 
  sg = new THREE.ExtrudeGeometry(s, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.2, bevelSize: 0.16, bevelSegments: 4 }); sg.translate(0, 0, -0.11); return sg;
}
export function bow(color) {
  const g = new THREE.Group(), m = felt(color); [-1, 1].forEach(s => { const w = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), m); w.scale.set(1.15, 0.8, 0.5); w.position.x = s * 0.13; w.rotation.z = s * 0.25; w.castShadow = true; g.add(w); });
  const k = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 10), m); k.position.z = 0.04; g.add(k); return g;
}
export function flower(c = '#f0a9bb', mid = '#f0cf8a') {
  const g = new THREE.Group(), m = felt(c), p = new THREE.SphereGeometry(0.075, 12, 10); for (let i = 0; i < 5; i++) { const b = new THREE.Mesh(p, m); b.position.set(Math.cos(i * 1.2566) * 0.09, Math.sin(i * 1.2566) * 0.09, 0); b.scale.z = 0.5; g.add(b); } const k = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), felt(mid)); k.position.z = 0.03; g.add(k); return g;
}
export { rand };
