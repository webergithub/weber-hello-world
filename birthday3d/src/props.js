/* Things in the world: clouds, islands, plush digits, frames' borders, confetti, arrows. */
import * as THREE from 'three';
import { mesh, blend, ball, egg, pill, box, rand, Spring, clamp } from './sdf.js';
import { plush, felt, Q } from './fur.js';
import { heartGeo, starGeo } from './actors.js';

export const PAL = ['#f2b8c6', '#b9d3e4', '#f3d9a0', '#c3dabb', '#d5c7e8'];
const memo = {};
const once = (k, f) => memo[k] || (memo[k] = f());

/* ---------- clouds ---------- */
export const puffGeo = n => once('puff' + n, () => {
  const r = rand(n * 77 + 5), p = [egg(0, 0, 0, 1.5, 0.55, 0.8)];
  for (let i = 0; i < 6; i++) p.push(ball((i / 5 - 0.5) * 2.3, 0.1 + r() * 0.35 * (1 - Math.abs(i / 5 - 0.5) * 1.6), (r() - 0.5) * 0.7, 0.42 + r() * 0.35 * (1.2 - Math.abs(i / 5 - 0.5) * 1.5)));
  return mesh(blend(0.3, ...p), [-2.3, -1, -1.5, 2.3, 1.4, 1.5], 0.14 * Q.grid);
});
export function drift(n, spread, seed, tint = '#fffaf3') {
  const r = rand(seed), g = new THREE.Group();
  for (let v = 0; v < 3; v++) {
    const c = Math.ceil(n / 3), m = new THREE.InstancedMesh(puffGeo(v), felt(tint, { rimAmt: 0.6, glow: 0.34 }), c), o = new THREE.Object3D();
    for (let i = 0; i < c; i++) { const p = spread(r); o.position.set(p[0], p[1], p[2]); o.scale.setScalar(p[3]); o.rotation.y = r() * 6; o.updateMatrix(); m.setMatrixAt(i, o.matrix); }
    m.frustumCulled = false; g.add(m);
  }
  return g;
}
export const islandGeo = n => once('isl' + n, () => {
  const r = rand(n * 31 + 9), p = [box(0, -0.95, 0, 3.7, 0.95, 2.5, 0.85)];
  for (let i = 0; i < 13; i++) { const a = i / 13 * 6.283 + r() * 0.3, s = 0.62 + r() * 0.5; p.push(ball(Math.cos(a) * 3.65, -0.8 - r() * 0.35, Math.sin(a) * 2.45, s)); }
  for (let i = 0; i < 5; i++) p.push(ball((r() - 0.5) * 3.6, -1.9 - r() * 0.5, (r() - 0.5) * 2, 0.8 + r() * 0.35));
  return mesh(blend(0.45, ...p), [-5.2, -3.5, -4, 5.2, 0.5, 4], 0.2 * Q.grid);
});
export function island(n, tint) {
  const base = new THREE.Color('#fffaf4').lerp(new THREE.Color(tint), 0.5).multiplyScalar(0.86);
  return plush(islandGeo(n % 3), { color: base, soft: true, len: 0.2, density: 13, rimAmt: 0.5, cast: false, dentR: 0.9 });
}

/* small flowers and pom-poms round the edge, so the ground is worth looking at */
let gp, gc; export function garden(n, rx = 3.55, rz = 2.4) {
  gp = gp || new THREE.SphereGeometry(1, 10, 7); gc = gc || new THREE.MeshLambertMaterial(); const r = rand(n * 53 + 3), N = 16, m = new THREE.InstancedMesh(gp, gc, N * 6), o = new THREE.Object3D(), c = new THREE.Color(); let k = 0;
  for (let i = 0; i < N; i++) { const a = i / N * 6.283 + r() * 0.25, f = 0.86 + r() * 0.1, x = Math.cos(a) * rx * f, z = Math.sin(a) * rz * f, s = 0.055 + r() * 0.045, y = 0.03, col = PAL[(i + n) % 5]; for (let j = 0; j < 6; j++) { const b = j / 5 * 6.283; o.position.set(x + (j < 5 ? Math.cos(b) * s * 1.25 : 0), y + (j < 5 ? s * 0.5 : s * 0.75), z + (j < 5 ? Math.sin(b) * s * 1.25 : 0)); o.scale.set(s, s * 0.6, s); o.updateMatrix(); m.setMatrixAt(k, o.matrix); m.setColorAt(k++, c.set(j < 5 ? col : '#f6cf78').multiplyScalar(0.95)); } }
  m.receiveShadow = true; m.computeBoundingSphere(); m.raycast = () => {}; return m;
}

/* ---------- plush digits ---------- */
const arcP = (cx, cy, rx, ry, a0, a1, n = 9) => Array.from({ length: n }, (_, i) => { const a = (a0 + (a1 - a0) * i / (n - 1)) * Math.PI / 180; return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]; });
const STROKES = {
  0: [arcP(0, 0.5, 0.27, 0.4, 0, 360, 15)], 1: [[[-0.16, 0.74], [0.04, 0.9], [0.04, 0.1]]], 2: [arcP(0, 0.66, 0.26, 0.24, 160, -30).concat([[-0.25, 0.1], [0.28, 0.1]])],
  3: [arcP(-0.03, 0.7, 0.24, 0.2, 150, -90), arcP(-0.03, 0.3, 0.27, 0.21, 90, -150)], 4: [[[0.1, 0.1], [0.1, 0.9], [-0.28, 0.34], [0.3, 0.34]]],
  5: [[[0.24, 0.9], [-0.2, 0.9], [-0.23, 0.55]].concat(arcP(-0.02, 0.35, 0.27, 0.25, 125, -145))], 6: [arcP(0.02, 0.33, 0.25, 0.23, 0, 360, 13), [[-0.22, 0.38], [-0.12, 0.7], [0.12, 0.92]]],
  7: [[[-0.27, 0.9], [0.27, 0.9], [-0.06, 0.1]]], 8: [arcP(0, 0.7, 0.2, 0.19, 0, 360, 13), arcP(0, 0.3, 0.26, 0.21, 0, 360, 13)], 9: [arcP(-0.02, 0.67, 0.25, 0.23, 0, 360, 13), [[0.22, 0.62], [0.12, 0.3], [-0.12, 0.08]]]
};
const digitGeo = d => once('d' + d, () => {
  const p = []; STROKES[d].forEach(s => { for (let i = 0; i + 1 < s.length; i++) p.push(pill(s[i][0], s[i][1], 0, s[i + 1][0], s[i + 1][1], 0, 0.115)); });
  return mesh(blend(0.05, ...p), [-0.5, -0.1, -0.22, 0.5, 1.12, 0.22], 0.045 * Q.grid);
});
export function digits(n, color, size = 1.6) {
  const g = new THREE.Group(), s = String(n), hot = [];
  s.split('').forEach((d, i) => { const m = plush(digitGeo(d), { color, len: 0.04, density: 34 }); m.position.x = (i - (s.length - 1) / 2) * 0.66; g.add(m); hot.push(m.skin); });
  g.scale.setScalar(size); g.hot = hot; return g;
}

/* ---------- photo borders: a furry rounded ring ---------- */
export const ringGeo = (w, h, r = 0.17) => once('ring' + w.toFixed(2) + h.toFixed(2) + r, () => {
  const p = [], c = 0.32; [[w / 2 - c, h / 2 - c, 0], [-w / 2 + c, h / 2 - c, 90], [-w / 2 + c, -h / 2 + c, 180], [w / 2 - c, -h / 2 + c, 270]].forEach(q => { for (let i = 0; i <= 6; i++) { const a = (q[2] + i * 15) * Math.PI / 180; p.push(new THREE.Vector3(q[0] + Math.cos(a) * c, q[1] + Math.sin(a) * c, 0)); } });
  const path = new THREE.CurvePath(); for (let i = 0; i < p.length; i++) path.add(new THREE.LineCurve3(p[i], p[(i + 1) % p.length]));
  path.computeFrenetFrames = THREE.Curve.prototype.computeFrenetFrames;
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path.getSpacedPoints(90).slice(0, 90), true), 130, r, 10, true);
});
export const cardGeo = (w, h, c = 0.28) => once('card' + w.toFixed(2) + h.toFixed(2) + c, () => {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2; s.moveTo(x + c, y); s.lineTo(-x - c, y); s.quadraticCurveTo(-x, y, -x, y + c); s.lineTo(-x, -y - c); s.quadraticCurveTo(-x, -y, -x - c, -y); s.lineTo(x + c, -y); s.quadraticCurveTo(x, -y, x, -y - c); s.lineTo(x, y + c); s.quadraticCurveTo(x, y, x + c, y);
  const g = new THREE.ShapeGeometry(s, 8), p = g.attributes.position, u = g.attributes.uv; for (let i = 0; i < p.count; i++) u.setXY(i, p.getX(i) / w + 0.5, p.getY(i) / h + 0.5); return g;
});
export const soften = (a, b, c, r) => once('box' + [a, b, c, r].join(), () => mesh(box(0, 0, 0, a, b, c, r), [-a - 0.1, -b - 0.1, -c - 0.1, a + 0.1, b + 0.1, c + 0.1], Math.max(0.05, Math.max(a, b, c) / 13) * Q.grid));
export const blob = (key, f, b, step, color) => once(key, () => mesh(f, b, step * Q.grid, color));
export { mesh, blend, ball, egg, pill, box };

/* ---------- a soft round shadow, for when real shadows are off ---------- */
let shTex; export function spot(r = 1) {
  if (!shTex) { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(120,80,60,.42)'); g.addColorStop(1, 'rgba(120,80,60,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); shTex = new THREE.CanvasTexture(c); }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: shTex, transparent: true, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.scale.setScalar(r); m.position.y = 0.09; m.renderOrder = 1; return m;
}

/* ---------- confetti, hearts, stars: one pool, reused ---------- */
export class Party {
  constructor(scene) {
    const N = 90, mk = (g, s) => { const m = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ emissive: '#8a6a58', emissiveIntensity: 0.35 }), N); m.frustumCulled = false; m.count = N; m.userData.s = s; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m); return { m, i: 0, p: Array.from({ length: N }, () => ({ life: 0 })) }; };
    this.kinds = { heart: mk(heartGeo(), 0.09), star: mk(starGeo(), 0.1), ball: mk(new THREE.SphereGeometry(1, 10, 8), 0.085), drop: mk(new THREE.SphereGeometry(1, 8, 6), 0.05) };
    this.o = new THREE.Object3D(); this.c = new THREE.Color();
    for (const k in this.kinds) for (let i = 0; i < N; i++) this.kinds[k].m.setColorAt(i, this.c.set('#fff'));
    this.step(0);
  }
  burst(kind, at, n = 24, o = {}) {
    const K = this.kinds[kind], cols = o.colors || (kind === 'heart' ? ['#ee8fa8', '#f5b9c6', '#d96a88'] : kind === 'drop' ? ['#a8c8dc'] : ['#f2a9bb', '#9fc6de', '#f2cc7c', '#aed3a4', '#c4b0e4']), pow = o.power || 3.2;
    for (let j = 0; j < n; j++) {
      const p = K.p[K.i], a = Math.random() * 6.283, u = Math.random(), up = o.up == null ? 0.9 : o.up;
      p.x = at.x + (Math.random() - 0.5) * (o.wide || 0.3); p.y = at.y + (Math.random() - 0.5) * 0.3; p.z = at.z + (Math.random() - 0.5) * 0.3;
      p.vx = Math.cos(a) * pow * (0.25 + u * 0.75); p.vz = Math.sin(a) * pow * (0.25 + u * 0.75) * 0.7; p.vy = (up + (Math.random() - 0.4) * 0.9) * pow; p.life = p.max = (o.life || 1.9) * (0.7 + Math.random() * 0.6); p.g = o.g == null ? 3.2 : o.g; p.r = Math.random() * 6; p.w = (Math.random() - 0.5) * 8; p.s = (o.size || 1) * (0.7 + Math.random() * 0.7);
      K.m.setColorAt(K.i, this.c.set(cols[j % cols.length])); K.i = (K.i + 1) % K.p.length;
    }
    K.m.instanceColor.needsUpdate = true;
  }
  step(dt) {
    for (const k in this.kinds) {
      const K = this.kinds[k]; let any = false;
      K.p.forEach((p, i) => {
        if (p.life > 0) { any = true; p.life -= dt; const f = Math.exp(-dt * 1.4); p.vx *= f; p.vz *= f; p.vy = p.vy * f - p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.r += p.w * dt; }
        const s = p.life > 0 ? K.m.userData.s * p.s * Math.min(1, p.life * 2.5, (p.max - p.life) * 9 + 0.2) : 0;
        this.o.position.set(p.x || 0, p.y || 0, p.z || 0); this.o.rotation.set(p.r * 0.6 || 0, p.r || 0, p.r * 0.4 || 0); this.o.scale.setScalar(s); this.o.updateMatrix(); K.m.setMatrixAt(i, this.o.matrix);
      });
      K.m.visible = any; if (any) K.m.instanceMatrix.needsUpdate = true;
    }
  }
}
/* a chubby arrow that points down at the thing to touch */
export function pointer() {
  const g = new THREE.Group(), geo = blob('arrow', blend(0.07, pill(0, 0.55, 0, 0, 0.12, 0, 0.1), pill(-0.22, 0.24, 0, 0, 0, 0, 0.1), pill(0.22, 0.24, 0, 0, 0, 0, 0.1)), [-0.45, -0.2, -0.2, 0.45, 0.8, 0.2], 0.05);
  const m = plush(geo, { color: '#e2708f', len: 0.03, density: 40, glow: 0.15 }); g.add(m); m.position.y = 0.1; g.visible = false; return g;
}
/* a small flame: her candle light */
export function flame(s = 1) {
  const g = new THREE.Group(), geo = once('flame', () => { const p = [[0, -0.02], [0.1, 0.02], [0.17, 0.12], [0.17, 0.24], [0.1, 0.38], [0.035, 0.52], [0, 0.6]].map(q => new THREE.Vector2(q[0], q[1])); return new THREE.LatheGeometry(new THREE.SplineCurve(p).getPoints(18), 18); });
  const out = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#ffb84f', transparent: true, opacity: 0.93 })), inn = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#fff0bd' })); inn.scale.setScalar(0.55); inn.position.y = 0.03; inn.renderOrder = 2; 
  const halo = new THREE.Sprite(glowMat('#ffd48a', 0.75)); halo.scale.setScalar(1.3); halo.position.y = 0.25; g.add(halo, inn, out); g.scale.setScalar(s); g.halo = halo; return g;
}
let gt; export function glowMat(color, opacity = 0.7) {
  if (!gt) { const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,.5)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, 128, 128); gt = new THREE.CanvasTexture(c); }
  return new THREE.SpriteMaterial({ map: gt, color, transparent: true, opacity, depthWrite: false, fog: false });
}
export { Spring, clamp };
