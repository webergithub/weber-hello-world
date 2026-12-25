import * as THREE from 'three';
import { ST } from './facade.js';
const hex = (c) => (typeof c === 'number' ? [(c >> 16) & 255, (c >> 8) & 255, c & 255] : c);

/** 网格构建器：把任意多的图元合并成一次绘制 */
export class Builder {
  constructor() { this.p = []; this.n = []; this.c = []; this.f = []; this.i = []; this.m = null; }
  frame(x, y, z, a = 0) { const c = Math.cos(a), s = Math.sin(a); this.m = [x, y, z, c, s]; return this; }
  v(x, y, z, nx, ny, nz, c, u, v, H, w) {
    const m = this.m; if (m) { const X = x * m[3] - z * m[4], Z = x * m[4] + z * m[3], NX = nx * m[3] - nz * m[4], NZ = nx * m[4] + nz * m[3]; x = X + m[0]; y += m[1]; z = Z + m[2]; nx = NX; nz = NZ; }
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.c.push(c[0], c[1], c[2]); this.f.push(u, v, H, w); return this.p.length / 3 - 1;
  }
  tri(a, b, c) { // 按法线自动修正绕序
    const p = this.p, n = this.n, ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2], vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const d = (uy * vz - uz * vy) * (n[a * 3] + n[b * 3] + n[c * 3]) + (uz * vx - ux * vz) * (n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1]) + (ux * vy - uy * vx) * (n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2]);
    if (d >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
  quad(P, N, c, UV, H, w) { const a = P.map((q, k) => this.v(q[0], q[1], q[2], N[0], N[1], N[2], c, UV[k][0], UV[k][1], H, w)); this.tri(a[0], a[1], a[2]); this.tri(a[0], a[2], a[3]); }
  poly3(P, c, w, uvf) { // 任意平面多边形（扇形）
    const a = P[0], b = P[1], d = P[2], n = [(b[1] - a[1]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[1] - a[1]), (b[2] - a[2]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[2] - a[2]), (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0])];
    let l = Math.hypot(...n) || 1; if (n[1] < 0) l = -l; const N = n.map((q) => q / l), k = P.map((q) => { const t = uvf(q); return this.v(q[0], q[1], q[2], N[0], N[1], N[2], c, t[0], t[1], 0, w); });
    for (let i = 1; i < k.length - 1; i++) this.tri(k[0], k[i], k[i + 1]);
  }
  /** 立方体；style 画四壁，顶面默认平屋顶。u 以开间计 */
  box(cx, y0, cz, w, h, d, c, st = ST.PLAIN, o = {}) {
    c = hex(c); const sd = (o.seed || 0) / 256, W = st + sd, x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2, y1 = y0 + h, b = o.bay || 2.6, un = (L) => (st === ST.PLAIN || st === ST.METAL ? L / 2.6 : Math.max(1, Math.round(L / b))), vb = o.v0 || 0;
    const uw = un(w), ud = un(d), H = vb + h, HH = o.H || H;
    this.quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], c, [[0, vb], [uw, vb], [uw, H], [0, H]], HH, W);
    this.quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], c, [[0, vb], [uw, vb], [uw, H], [0, H]], HH, W);
    this.quad([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], c, [[0, vb], [ud, vb], [ud, H], [0, H]], HH, W);
    this.quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], c, [[0, vb], [ud, vb], [ud, H], [0, H]], HH, W);
    if (o.top !== false) { const t = o.topStyle != null ? o.topStyle : st === ST.METAL ? ST.METAL : st === ST.LAMP ? ST.LAMP : ST.FLAT; this.quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], hex(o.topColor != null ? o.topColor : c), [[0, 0], [w, 0], [w, d], [0, d]], 0, t + sd); }
    if (o.bottom) this.quad([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], c, [[0, 0], [w, 0], [w, d], [0, d]], 0, ST.PLAIN + sd);
  }
  cyl(cx, y0, cz, r0, r1, h, seg, c, st = ST.PLAIN, o = {}) {
    c = hex(c); const W = st + (o.seed || 0) / 256, bays = o.bays || Math.max(1, Math.round(2 * Math.PI * Math.max(r0, r1) / 2.6)), sl = (r0 - r1) / h, nl = Math.hypot(1, sl), vb = o.v0 || 0, vt = o.vmax || vb + h, a0 = o.a0 || 0, al = o.al || Math.PI * 2; let q = null;
    for (let k = 0; k <= seg; k++) { const a = a0 + al * k / seg, cs = Math.cos(a), sn = Math.sin(a), u = bays * k / seg; const e = [this.v(cx + cs * r0, y0, cz + sn * r0, cs / nl, sl / nl, sn / nl, c, u, vb, vt, W), this.v(cx + cs * r1, y0 + h, cz + sn * r1, cs / nl, sl / nl, sn / nl, c, u, vt, vt, W)]; if (q) { this.tri(q[0], e[0], e[1]); this.tri(q[0], e[1], q[1]); } q = e; }
    if (o.cap) { const m = this.v(cx, y0 + h, cz, 0, 1, 0, c, 0, 0, 0, (o.capStyle != null ? o.capStyle : ST.PLAIN)); let p = null; for (let k = 0; k <= seg; k++) { const a = a0 + al * k / seg, e = this.v(cx + Math.cos(a) * r1, y0 + h, cz + Math.sin(a) * r1, 0, 1, 0, c, Math.cos(a) * r1, Math.sin(a) * r1, 0, (o.capStyle != null ? o.capStyle : ST.PLAIN)); if (p != null) this.tri(m, p, e); p = e; } }
  }
  dome(cx, y0, cz, r, hy, seg, rings, c, o = {}) {
    c = hex(c); const W = (o.st != null ? o.st : ST.LEAD) + (o.seed || 0) / 256, a0 = o.a0 || 0, al = o.al || Math.PI * 2, ribs = o.ribs || Math.round(seg * al / 6.283), G = [];
    for (let j = 0; j <= rings; j++) { const p = j / rings * Math.PI / 2, y = Math.sin(p) * hy, q = Math.cos(p) * r, row = []; for (let k = 0; k <= seg; k++) { const a = a0 + al * k / seg, cs = Math.cos(a), sn = Math.sin(a); const nx = Math.cos(p) * cs / r, ny = Math.sin(p) / hy, nz = Math.cos(p) * sn / r, l = Math.hypot(nx, ny, nz); row.push(this.v(cx + cs * q, y0 + y, cz + sn * q, nx / l, ny / l, nz / l, c, ribs * k / seg, y, hy, W)); } G.push(row); }
    for (let j = 0; j < rings; j++) for (let k = 0; k < seg; k++) { this.tri(G[j][k], G[j][k + 1], G[j + 1][k + 1]); if (j < rings - 1) this.tri(G[j][k], G[j + 1][k + 1], G[j + 1][k]); }
  }
  geometry() {
    if (!this.i.length) return null; const g = new THREE.BufferGeometry(), N = this.p.length / 3, n8 = new Int8Array(N * 4), c8 = new Uint8Array(N * 4);
    for (let i = 0; i < N; i++) { n8[i * 4] = this.n[i * 3] * 127; n8[i * 4 + 1] = this.n[i * 3 + 1] * 127; n8[i * 4 + 2] = this.n[i * 3 + 2] * 127; c8[i * 4] = this.c[i * 3]; c8[i * 4 + 1] = this.c[i * 3 + 1]; c8[i * 4 + 2] = this.c[i * 3 + 2]; }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3)); g.setAttribute('normal', new THREE.BufferAttribute(n8, 4, true)); g.setAttribute('aC', new THREE.BufferAttribute(c8, 4, true)); g.setAttribute('aF', new THREE.BufferAttribute(new Float32Array(this.f), 4));
    g.setIndex(N > 65535 ? new THREE.BufferAttribute(new Uint32Array(this.i), 1) : new THREE.BufferAttribute(new Uint16Array(this.i), 1)); g.computeBoundingSphere(); this.p = this.n = this.c = this.f = this.i = null; return g;
  }
}
