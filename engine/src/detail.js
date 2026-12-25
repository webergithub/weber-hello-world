// 近景细部：镜头附近的建筑按需长出真实几何（窗台、窗套、铁艺阳台、空调外机、雨篷招牌、檐口、落水管、卫星锅），草地长出草叶。
// 与立面着色器共用同一套开间/楼层网格与随机数，因此几何与窗洞严丝合缝。
import * as THREE from 'three';
import { Builder } from './builder.js';
import { ST, FACADE_FH, FACADE_WIN } from './facade.js';
import { bindTerrain } from './terrain.js';

const fr = (x) => x - Math.floor(x);
/** 与 GLSL h12 等价 */
const h12 = (x, y) => { let a = fr(x * .1031), b = fr(y * .1031), c = fr(x * .1031); const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33); a += d; b += d; c += d; return fr((a + b) * c); };
const WORDS = ['MARKET', 'KEBAP', 'ECZANE', 'CAFE', 'BÜFE', 'LOKANTA', 'BERBER', 'FIRIN', 'KUYUMCU', 'ÇAY EVİ', 'BAKLAVA', 'HALI', 'OTEL', 'PİDE', 'KİTAP', 'ÇİÇEK', 'TERZİ', 'BALIK', 'KASAP', 'MANAV', 'TURŞU', 'KAHVE', 'OPTİK', 'DÖNER'];
const PAL = [['#8f1d1d', '#fff3d6'], ['#0f3d2e', '#f5e7b8'], ['#14335f', '#ffffff'], ['#f0e6d2', '#7a1f1f'], ['#23262b', '#ffcf5a'], ['#5a2d12', '#ffe9c4'], ['#0b6b6b', '#ffffff'], ['#e9ecef', '#14335f']];
let signMat = null;
function signs() {
  if (signMat) return signMat; const c = document.createElement('canvas'); c.width = 1024; c.height = 1024; const g = c.getContext('2d');
  WORDS.forEach((w, i) => { const x = (i % 3) * 341, y = Math.floor(i / 3) * 128, [b, f] = PAL[(i * 5 + 1) % 8]; g.fillStyle = b; g.fillRect(x, y, 341, 128); g.strokeStyle = f; g.globalAlpha = .55; g.lineWidth = 4; g.strokeRect(x + 9, y + 9, 323, 110); g.globalAlpha = 1; g.fillStyle = f; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `${i % 2 ? '700' : '600'} 62px ${i % 3 ? 'Georgia, serif' : 'Arial, sans-serif'}`; g.fillText(w, x + 170, y + 68, 290); });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; signMat = new THREE.MeshStandardMaterial({ map: t, roughness: .55, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 1, side: THREE.DoubleSide }); signMat.defines = { ...signMat.defines, CT_BAKED: '' };
  signMat.onBeforeCompile = (s) => { bindTerrain(s); s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform float ctNight;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= .03 + ctNight * 1.1;'); }; signMat.customProgramCacheKey = () => 'ct-sign'; return signMat;
}

export class FacadeDetail {
  constructor(world, d, group) { Object.assign(this, { world, d, group, cells: new Map(), S: 48, by: null }); }
  index() { this.by = new Map(); this.d.buildings.forEach((b) => { const k = Math.floor(b.x / this.S) + '|' + Math.floor(b.z / this.S); (this.by.get(k) || this.by.set(k, []).get(k)).push(b); }); }
  update(cp, R) {
    if (!this.by) this.index(); const S = this.S, ci = Math.floor(cp.x / S), cj = Math.floor(cp.z / S), n = Math.ceil(R / S); let made = 0;
    const low = cp.y < 90; if (R && low) { const want = []; for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) { const k = (ci + i) + '|' + (cj + j), dd = Math.hypot((ci + i + .5) * S - cp.x, (cj + j + .5) * S - cp.z); if (dd < R + S * .5 && this.by.has(k) && !this.cells.has(k)) want.push([dd, k]); } want.sort((a, b) => a[0] - b[0]); const t0 = performance.now(); for (const [, k] of want) { if (made && performance.now() - t0 > 7) break; this.build(k); made++; } }
    for (const [k, c] of this.cells) { const [i, j] = k.split('|').map(Number), dd = Math.hypot((i + .5) * S - cp.x, (j + .5) * S - cp.z), on = R && low && dd < R + S * .7; for (const m of c) m.visible = on; if (dd > R + S * 4) { for (const m of c) { m.removeFromParent(); m.geometry.dispose(); } this.cells.delete(k); } }
  }
  build(k) {
    const B = new Builder(), SG = { p: [], n: [], u: [], i: [] }; for (const b of this.by.get(k)) this.house(B, SG, b); const out = [];
    if (B.i.length) { const m = new THREE.Mesh(B.geometry(), this.world.mat); m.castShadow = m.receiveShadow = true; m.customDepthMaterial = this.world.depth; this.group.add(m); out.push(m); }
    if (SG.i.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(SG.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(SG.n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(SG.u, 2)); g.setIndex(SG.i); const m = new THREE.Mesh(g, signs()); m.receiveShadow = true; this.group.add(m); out.push(m); }
    this.cells.set(k, out);
  }
  house(B, SG, b) {
    const st = b.style; if (st > 4 || st === 2) return; const hf = this.world.hf; let r = b.ring, A = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; A += p[0] * q[1] - q[0] * p[1]; } if (A < 0) r = r.slice().reverse();
    let hi = -1e9; for (const p of r) hi = Math.max(hi, hf.base(p[0], p[1])); const sd = b.seed, s1 = sd / 256, bay = st === 4 ? 3.4 : st === 3 ? 5 : 2.4 + s1 * .8, fh = FACADE_FH[st], [ww, wh] = FACADE_WIN[st], H = b.h, gf = st < 2.5 && H > 6 ? 3.7 : 0, y1 = hi + H, nF = Math.floor((H - .5 - gf) / fh), rnd = (a, c) => h12(a * 1.31 + sd, c * 2.17 + sd * .7);
    const trim = st === 0 ? (s1 > .5 ? [226, 220, 208] : [204, 196, 182]) : [216, 204, 180], iron = [30, 32, 34], shop = fr(sd * .173) < .62, bal = st === 0 && rnd(3, 1) < .5, awC = [[150, 34, 30], [30, 84, 60], [34, 66, 118], [196, 150, 60], [222, 214, 196]][Math.floor(rnd(9, 9) * 5)];
    for (let i = 0; i < r.length; i++) {
      const p = r[i], q = r[(i + 1) % r.length], dx = q[0] - p[0], dz = q[1] - p[1], L = Math.hypot(dx, dz); if (L < 1.7) continue; const tx = dx / L, tz = dz / L, u = Math.max(1, Math.round(L / bay)), bw = L / u, cumba = st < 2 && L > 6 && H > 9 && ((sd * 13 + i * 57) & 255) < 92, ck = .34 + s1 * .2;
      // 墙面局部坐标：x 沿墙，+z 朝外
      const nx = dz / L, nz = -dx / L, ang = Math.atan2(tz, tx), F = () => B.frame(p[0], hi, p[1], ang), out = Math.sign(-tz * nx + tx * nz) || 1, bx = (x, y, z, w, h, d, c, s = ST.PLAIN, o) => { F(); B.box(x, y, out * z, w, h, d, c, s, o); };
      // 檐口 + 腰线
      const ledge = (y, a, h, c) => { bx(L / 2, y, a / 2, L + a, h, a, c); }; ledge(H - .42, .26, .16, trim); ledge(H - .60, .14, .18, trim); if (st === 0 && nF > 1 && sd & 1) for (let f = 1; f <= Math.min(nF, 8); f++) ledge(gf + f * fh - .06, .07, .13, trim); if (gf) ledge(gf - .12, .16, .22, trim);
      if (i % 2 === 0) { F(); B.cyl(.18, .1, out * .1, .055, .055, H - .5, 6, [150, 150, 146], ST.METAL); }
      for (let f = 0; f < nF && f < 9; f++) for (let c = 0; c < u; c++) {
        if (h12(c * 1.7 + sd * 3.1 + 9, f * 1.7 + sd * 3.1 + 9) >= .93 && st < 1.5) continue; const x = (c + .5) * bw, y = gf + f * fh + fh / 2 + (st === 3 ? -.6 : 0), hw = ww * bw, inC = cumba && Math.abs(x - L / 2) < L * ck / 2 + .3; if (inC || y + wh > H - .6) continue; const rr = rnd(c + i * 17, f + 40);
        bx(x, y - wh - .09, .08, hw * 2 + .26, .09, .17, trim);                                                                 // 窗台
        if (st < 2) { const o = .05, t = .11; bx(x - hw - t / 2, y - wh, o / 2, t, wh * 2, o, trim); bx(x + hw + t / 2, y - wh, o / 2, t, wh * 2, o, trim); bx(x, y + wh, .05, hw * 2 + .34, .13, .1, trim); if (st === 1 || sd % 5 === 0) bx(x, y + wh + .13, .08, hw * 2 + .46, .07, .16, trim); }
        if (bal && f > 0 && (c + (sd >> 2)) % 3 === 0 && L > 5) this.balcony(bx, x, gf + f * fh + .02, Math.min(bw * .96, 2.7), .95, iron, trim, rr);
        else if (st === 0 && rr < .10) { bx(x + hw * .2, y - wh - .72, .2, .82, .56, .3, [214, 214, 208], ST.METAL); F(); fan(B, x + hw * .2 - .12, y - wh - .44, out * .36, out); bx(x + hw * .2, y - wh - .78, .2, .7, .05, .3, iron, ST.METAL); }
        else if (st === 0 && rr > .93) { bx(x, y - wh + .02, .12, hw * 2, .16, .18, [150, 84, 56]); for (let q = 0; q < 6; q++) { F(); B.dome(x - hw * .8 + q * hw * .32, y - wh + .14, out * .12, .12, .17, 6, 3, q % 2 ? [54, 96, 40] : [170, 40, 60], ST.PLAIN); } }   // 花箱
      }
      const step = (x, w, y0) => { const px = p[0] + tx * x, pz = p[1] + tz * x, gy = hf.base(px + nx * .7, pz + nz * .7) - hi, n = Math.min(9, Math.max(1, Math.round((y0 - gy) / .17))); for (let s = 0; s < n; s++) { const t = y0 - s * (y0 - gy) / n; bx(x, gy - .5, (s + 1) * .15, w, t - gy + .5, (s + 1) * .30, [158, 152, 142]); } };
      if (gf && !shop) for (let g = 0; g < Math.floor(u / 2); g++) if (h12(g * 3.7 + sd, sd * 1.3) <= .34) {   // 入户门：石套、门扇线脚、气窗、台阶、门灯
        const x = (g * 2 + 1) * bw, w = bw * .52, dc = [[74, 44, 28], [38, 58, 48], [52, 32, 30], [40, 46, 58]][sd & 3]; bx(x - w / 2 - .1, 0, .07, .2, 2.5, .14, trim); bx(x + w / 2 + .1, 0, .07, .2, 2.5, .14, trim); bx(x, 2.42, .09, w + .56, .2, .2, trim); bx(x, 2.62, .14, w + .7, .07, .3, trim);
        for (const s of [-1, 1]) { const c = x + s * w * .25; bx(c, .02, .02, w * .47, 2.1, .05, dc); for (const [y, h] of [[.18, .62], [.92, 1.05]]) { bx(c, y, .05, w * .34, h, .03, dc.map((v) => v * 1.35)); bx(c, y + .06, .065, w * .27, h - .12, .02, dc.map((v) => v * .8)); } } bx(x + .06, 1.02, .08, .03, .22, .05, [190, 160, 90], ST.METAL); bx(x, 2.14, .03, w, .26, .04, [120, 132, 138], ST.METAL); bx(x + w / 2 + .3, 2.0, .1, .12, .24, .14, [255, 214, 150], ST.LAMP); step(x, w + .5, .02);
      }
      if (gf && shop) for (let g = 0; g < Math.floor(u / 2); g++) {
        const x = (g * 2 + 1) * bw, w = bw * 1.84, k = rnd(g + i * 11, 77), px = p[0] + tx * x, pz = p[1] + tz * x; if (this.d.splat.road(px + nx * 1.2, pz + nz * 1.2) > .2) { /* 临车行道仍可开店 */ }
        bx(x, 2.86, .09, w, .56, .16, [34, 34, 36], ST.METAL); this.sign(SG, p, tx, tz, nx, nz, x, w, hi + 2.9, .185, Math.floor(rnd(g + i * 5, 31) * WORDS.length));
        for (const s of [-1, 1]) bx(x + s * w / 2, 0, .05, .12, 2.86, .1, [44, 44, 46], ST.METAL); bx(x, 0, .1, w, .14, .22, [120, 116, 108]); step(x, Math.min(w, 2.4), .02);
        if (k < .62) this.awning(B, F, out, x, 2.8, w, 1.25, awC); if (k > .78) for (let q = 0; q < 3; q++) { bx(x - w * .3 + q * .62, 0, .62, .56, .42, .46, [150, 112, 66]); for (let e = 0; e < 6; e++) { F(); B.dome(x - w * .3 + q * .62 - .18 + (e % 3) * .18, .40, out * (.5 + (e > 2 ? .2 : 0)), .1, .13, 6, 3, [[206, 60, 36], [232, 168, 40], [108, 150, 48]][q], ST.PLAIN); } }   // 门前果蔬
      }
    }
    if (st === 0 && b.roof === 0 && b.A > 60) for (let q = 0; q < 2 + (sd & 1); q++) { const e = r[(sd + q * 2) % r.length], x = b.x + (e[0] - b.x) * .62, z = b.z + (e[1] - b.z) * .62; B.frame(x, y1 + .1, z, 2.2); B.cyl(0, 0, 0, .03, .03, .9, 5, iron, ST.METAL); dish(B, .9); }
    B.m = null;
  }
  balcony(bx, x, y, w, d, iron, c, rr) {
    bx(x, y - .16, d / 2, w, .16, d, c); bx(x, y - .24, d / 2 - .06, w * .94, .08, d - .12, c); const h = 1.02; bx(x, y + h, d - .03, w, .05, .05, iron, ST.METAL); bx(x, y + .1, d - .03, w, .03, .03, iron, ST.METAL);
    for (const s of [-1, 1]) { bx(x + s * (w / 2 - .02), y + h, d / 2, .05, .05, d, iron, ST.METAL); for (let k = 0; k < 5; k++) bx(x + s * (w / 2 - .02), y, .12 + k * (d - .15) / 4, .02, h, .02, iron, ST.METAL); } const n = Math.round(w / .15); for (let k = 0; k <= n; k++) bx(x - w / 2 + k * w / n, y, d - .03, .018, h, .018, iron, ST.METAL);
    if (rr > .55) for (let k = 0; k < 3; k++) { bx(x - w * .3 + k * w * .3, y, d * .72, .26, .24, .26, [156, 86, 56]); bx(x - w * .3 + k * w * .3, y + .22, d * .72, .34, .34, .34, [52, 88, 38]); } else if (rr > .3) { bx(x, y + 1.55, d * .5, w * .9, .012, .012, iron, ST.METAL); for (let k = 0; k < 5; k++) bx(x - w * .36 + k * w * .18, y + 1.0, d * .5, w * .13, .56, .015, [[232, 232, 228], [90, 130, 170], [196, 74, 60], [226, 206, 150], [70, 74, 82]][(k + Math.floor(rr * 40)) % 5]); }   // 花盆 / 晾晒衣物
  }
  awning(B, F, out, x, y, w, d, c) {
    F(); const n = Math.max(4, Math.round(w / .42)), wh = [236, 230, 216], dr = .55; for (let i = 0; i < n; i++) { const a = x - w / 2 + i * w / n, e = a + w / n, k = i % 2 ? wh : c; B.quad([[a, y, out * .12], [e, y, out * .12], [e, y - dr, out * d], [a, y - dr, out * d]], [0, .9, out * .4], k, [[0, 0], [.2, 0], [.2, .4], [0, .4]], 9, ST.PLAIN); B.quad([[a, y - .02, out * .12], [e, y - .02, out * .12], [e, y - dr - .02, out * d], [a, y - dr - .02, out * d]], [0, -.9, -out * .4], k.map((v) => v * .6), [[0, 0], [.2, 0], [.2, .4], [0, .4]], 9, ST.PLAIN); B.quad([[a, y - dr, out * d], [e, y - dr, out * d], [e, y - dr - .2, out * d], [(a + e) / 2, y - dr - .27, out * d]], [0, 0, out], k, [[0, 0], [.2, 0], [.2, .1], [0, .1]], 9, ST.PLAIN); }
  }
  sign(S, p, tx, tz, nx, nz, x, w, y, o, i) {
    const a = Math.min(w, 3.4) / 2, u0 = (i % 3) * 341 / 1024, v1 = 1 - Math.floor(i / 3) * .125, h = .48, k = S.p.length / 3, flip = tx * nz - tz * nx > 0 ? 1 : -1; for (const [e, f] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { S.p.push(p[0] + tx * (x + e * a) + nx * o, y + f * h, p[1] + tz * (x + e * a) + nz * o); S.n.push(nx, 0, nz); S.u.push(u0 + ((e * flip + 1) / 2) * .333, v1 - .125 + f * .125); } S.i.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
}
function fan(B, x, y, z, s) { const n = 14, m = B.v(x, y, z, 0, 0, s, [70, 72, 74], 0, 0, 0, ST.METAL); let p = null; for (let k = 0; k <= n; k++) { const a = k / n * 6.283, q = B.v(x + Math.cos(a) * .21, y + Math.sin(a) * .21, z, 0, 0, s, [120, 122, 122], 0, 0, 0, ST.METAL); if (p != null) B.tri(m, p, q); p = q; } }
function dish(B, y) { const n = 14, R = 4; let P = null; for (let j = 0; j <= R; j++) { const row = [], r = j / R * .42; for (let k = 0; k <= n; k++) { const a = k / n * 6.283, X = Math.cos(a) * r, Y = Math.sin(a) * r, Z = r * r * .7; row.push(B.v(X, y + Y * .82 + Z * .57, .12 + Z * .82 - Y * .57, -X * .8, .5, .8, [222, 222, 218], 0, 0, 0, ST.PLAIN)); } if (P) for (let k = 0; k < n; k++) { B.tri(P[k], row[k], row[k + 1]); B.tri(P[k], row[k + 1], P[k + 1]); } P = row; } }

/** 草叶：镜头周围滚动生成，随风摆动 */
export class GrassField {
  constructor(d, hf, group) { Object.assign(this, { d, hf, group, me: null, x: 1e9, z: 1e9 }); }
  make() {
    const P = [], N = [], C = [], I = [], r = ((s) => () => ((s = (s * 16807) % 2147483647) / 2147483647))(91); for (let i = 0; i < 9; i++) { const a = r() * 6.283, x = (r() - .5) * .34, z = (r() - .5) * .34, h = .06 + r() * .10, w = .011 + r() * .008, bx = Math.cos(a) * w, bz = Math.sin(a) * w, lx = (r() - .5) * .16, lz = (r() - .5) * .16, k = P.length / 3; for (const [e, f] of [[-1, 0], [1, 0], [-.7, .55], [.7, .55], [0, 1]]) { P.push(x + bx * e + lx * f * f, h * f, z + bz * e + lz * f * f); N.push(lx * .4, 1, lz * .4); const t = .42 + .75 * f, g = .85 + r() * .3; C.push(.215 * t * g, .245 * t, .085 * t); } I.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, k + 2, k + 3, k + 4); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3)); g.setIndex(I);
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, side: THREE.DoubleSide }); m.defines = { ...m.defines, CT_BAKED: '' }; m.onBeforeCompile = (s) => { bindTerrain(s); s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n { vec3 ip = instanceMatrix[3].xyz; float w = sin(ctTime*1.9+ip.x*.7+ip.z*.4)*.6+sin(ctTime*4.1+ip.x*2.3)*.3; transformed.xz += vec2(w, w*.5)*position.y*.22; }'); s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n normal = normalize(vNormal);'); }; m.customProgramCacheKey = () => 'ct-grass';
    this.me = new THREE.InstancedMesh(g, m, 14000); this.me.count = 0; this.me.frustumCulled = false; this.me.receiveShadow = true; this.group.add(this.me);
  }
  update(cp, R) {
    if (!R || cp.y > 60) { if (this.me) this.me.visible = false; return; } if (!this.me) this.make(); this.me.visible = true; if (Math.hypot(cp.x - this.x, cp.z - this.z) < 2.5) return; this.x = cp.x; this.z = cp.z;
    const S = .42, s = this.d.splat, B = this.d.meta.bounds, A = this.me.instanceMatrix.array; let n = 0; const i0 = Math.floor((cp.x - R) / S), i1 = Math.floor((cp.x + R) / S), j0 = Math.floor((cp.z - R) / S), j1 = Math.floor((cp.z + R) / S);
    for (let i = i0; i <= i1 && n < 14000; i++) for (let j = j0; j <= j1 && n < 14000; j++) { const h = h12(i & 1023, j & 1023), h2 = h12((i + 71) & 1023, (j + 13) & 1023), x = (i + h) * S, z = (j + h2) * S, d = Math.hypot(x - cp.x, z - cp.z); if (d > R || x < B.minX || x > B.maxX || z < B.minZ || z > B.maxZ || s.green(x, z) < .25 || s.road(x, z) > -.3 || s.ped(x, z) > -.1 || s.coast(x, z) < 1.5) continue; const k = (.65 + h * .8) * Math.min(1, (R - d) / 5), a = h2 * 6.283, c = Math.cos(a) * k, q = Math.sin(a) * k, o = n * 16; A[o] = c; A[o + 1] = 0; A[o + 2] = -q; A[o + 3] = 0; A[o + 4] = 0; A[o + 5] = k; A[o + 6] = 0; A[o + 7] = 0; A[o + 8] = q; A[o + 9] = 0; A[o + 10] = c; A[o + 11] = 0; A[o + 12] = x; A[o + 13] = this.hf.base(x, z); A[o + 14] = z; A[o + 15] = 1; n++; }
    this.me.count = n; this.me.instanceMatrix.needsUpdate = true;
  }
}
