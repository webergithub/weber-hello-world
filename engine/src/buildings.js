import * as THREE from 'three';
import { Builder } from './builder.js';
import { ST } from './facade.js';

const PLASTER = [[226, 214, 190], [214, 196, 164], [232, 224, 208], [205, 178, 142], [222, 196, 176], [196, 186, 172], [214, 170, 136], [230, 214, 176], [186, 178, 166], [208, 152, 124], [240, 234, 222], [178, 164, 148], [201, 190, 150], [170, 176, 176]];
const PNAME = ['米白', '黄', '白', '橙', '粉', '灰', '橙', '黄', '灰', '砖红', '白', '灰', '黄', '灰'];
const STONE = [[196, 182, 156], [184, 170, 148], [206, 196, 176], [172, 160, 142]];
const GLASS = [[150, 160, 168], [196, 196, 192], [120, 132, 140], [214, 208, 198]];
const PALACE = [[232, 210, 160], [226, 190, 160], [236, 226, 206], [214, 196, 170]];
const pal = (a, s) => a[s % a.length];
const area2 = (r) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a; };

export function decodeBuildings(pack) {
  const v = pack.view('bld'), out = [], n = pack.meta.sec.bld.count, { ox, oz } = pack.meta; let o = 0;
  for (let k = 0; k < n; k++) {
    const c = v.getUint8(o), b = { style: v.getUint8(o + 1), roof: v.getUint8(o + 2), seed: v.getUint8(o + 3), h: v.getUint16(o + 4, true) / 10, rgb: [v.getUint8(o + 6), v.getUint8(o + 7), v.getUint8(o + 8)], ring: [] }; o += 9;
    for (let i = 0; i < c; i++, o += 4) b.ring.push([ox + v.getInt16(o, true) / 10, oz + v.getInt16(o + 2, true) / 10]);
    let x = 0, z = 0; b.ring.forEach((p) => { x += p[0]; z += p[1]; }); b.x = x / c; b.z = z / c; b.A = Math.abs(area2(b.ring)) / 2;
    b.colorName = b.style === 2 ? '玻璃蓝' : b.style === 1 || b.style === 3 ? '米白' : b.style === 4 ? '黄' : PNAME[(b.seed * 5) % PLASTER.length]; out.push(b);
  }
  return out;
}

/** 单栋：真实轮廓 + 立面 + 凸窗 + 坡屋顶/平屋顶 + 屋面设备 */
export function addBuilding(B, b, hf, detail) {
  B.m = null; let r = b.ring; if (area2(r) < 0) r = r.slice().reverse();   // 统一为正向，外法线 = (dz,-dx)
  let lo = 1e9, hi = -1e9; for (const p of r) { const y = hf.base(p[0], p[1]); lo = Math.min(lo, y); hi = Math.max(hi, y); }
  const y0 = lo - .6, y1 = hi + b.h, sd = b.seed / 256, st = b.style, col = st === 0 ? pal(PLASTER, b.seed * 5) : st === 1 || st === 3 ? pal(STONE, b.seed >> 2) : st === 2 ? pal(GLASS, b.seed >> 2) : pal(PALACE, b.seed), bay = st === 2 ? 3.2 : st === 4 ? 3.4 : st === 3 ? 5 : 2.4 + sd * .8, n = r.length;
  for (let i = 0; i < n; i++) {
    const p = r[i], q = r[(i + 1) % n], dx = q[0] - p[0], dz = q[1] - p[1], L = Math.hypot(dx, dz); if (L < .05) continue;
    const nx = dz / L, nz = -dx / L, u = L < 1.7 ? .001 : Math.max(1, Math.round(L / bay)), H = y1 - y0, base = hi - y0;       // v 从地面最高处起算，坡地下方多出的是基座
    const W = (L < 1.7 ? ST.PLAIN : st) + sd + (L < 1.7 ? 0 : Math.min(1, Math.max(.02, (L / u - 1.6) / 4.4)) * .45 / 256);   // 小数末位带上开间宽度，着色器据此算纵深
    B.quad([[p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]]], [nx, 0, nz], col, [[0, -base], [u, -base], [u, b.h], [0, b.h]], b.h, W);
    if (detail && st < 2 && L > 6 && b.h > 9 && ((b.seed * 13 + i * 57) & 255) < 92) {   // 伊斯坦布尔标志性的凸窗（cumba）
      const k = .34 + sd * .2, w = L * k, c = .5, dep = .75, a = [p[0] + dx * (c - k / 2), p[1] + dz * (c - k / 2)], e = [p[0] + dx * (c + k / 2), p[1] + dz * (c + k / 2)], by = hi + 3.7, ty = y1 - (b.roof ? .3 : 1.2), o = [nx * dep, nz * dep], ub = Math.max(1, Math.round(w / bay)), v0 = 3.7, v1 = ty - hi;
      B.quad([[a[0] + o[0], by, a[1] + o[1]], [e[0] + o[0], by, e[1] + o[1]], [e[0] + o[0], ty, e[1] + o[1]], [a[0] + o[0], ty, a[1] + o[1]]], [nx, 0, nz], col, [[0, v0], [ub, v0], [ub, v1], [0, v1]], b.h, st + sd + Math.min(1, Math.max(.02, (w / ub - 1.6) / 4.4)) * .45 / 256);
      const tx = dx / L, tz = dz / L; B.quad([[e[0], by, e[1]], [e[0] + o[0], by, e[1] + o[1]], [e[0] + o[0], ty, e[1] + o[1]], [e[0], ty, e[1]]], [tx, 0, tz], col, [[0, v0], [.3, v0], [.3, v1], [0, v1]], b.h, ST.PLAIN + sd);
      B.quad([[a[0], by, a[1]], [a[0] + o[0], by, a[1] + o[1]], [a[0] + o[0], ty, a[1] + o[1]], [a[0], ty, a[1]]], [-tx, 0, -tz], col, [[0, v0], [.3, v0], [.3, v1], [0, v1]], b.h, ST.PLAIN + sd);
      B.quad([[a[0], by, a[1]], [e[0], by, e[1]], [e[0] + o[0], by, e[1] + o[1]], [a[0] + o[0], by, a[1] + o[1]]], [0, -1, 0], [120, 104, 88], [[0, 0], [1, 0], [1, 1], [0, 1]], 0, ST.PLAIN);
      B.quad([[a[0], ty, a[1]], [e[0], ty, e[1]], [e[0] + o[0], ty, e[1] + o[1]], [a[0] + o[0], ty, a[1] + o[1]]], [0, 1, 0], [130, 110, 95], [[0, 0], [w, 0], [w, dep], [0, dep]], 0, ST.FLAT);
    }
  }
  const s = b.rgb, tile = [178 * .72 + s[0] * .34, 96 * .72 + s[1] * .30, 66 * .72 + s[2] * .30], flat = [92 + s[0] * .40, 88 + s[1] * .40, 82 + s[2] * .40];
  if (b.roof === 1 && n <= 14) {                                              // 四坡瓦顶
    const ov = .5, E = r.map((p, i) => { const a = r[(i + n - 1) % n], c = r[(i + 1) % n], n1 = nrm(a, p), n2 = nrm(p, c), m = [n1[0] + n2[0], n1[1] + n2[1]], l = Math.max(.55, (m[0] * m[0] + m[1] * m[1]) / 2); return [p[0] + m[0] / l * ov, y1 - .12, p[1] + m[1] / l * ov]; });
    const W = ST.TILE + sd, uv = (o, tx, tz) => (q) => [(q[0] - o[0]) * tx + (q[2] - o[2]) * tz, Math.hypot((q[0] - o[0]) * -tz + (q[2] - o[2]) * tx, q[1] - o[1])];
    const face = (P) => { const l = Math.hypot(P[1][0] - P[0][0], P[1][2] - P[0][2]) || 1; B.poly3(P, tile, W, uv(P[0], (P[1][0] - P[0][0]) / l, (P[1][2] - P[0][2]) / l)); };
    if (n === 4) {
      const L0 = Math.hypot(E[1][0] - E[0][0], E[1][2] - E[0][2]), L1 = Math.hypot(E[2][0] - E[1][0], E[2][2] - E[1][2]), k = L0 >= L1 ? 0 : 1, a = E[k], b1 = E[(k + 1) % 4], c = E[(k + 2) % 4], d = E[(k + 3) % 4], S = Math.min(L0, L1), Lg = Math.max(L0, L1), f = Math.min(.5, S / Lg * .5), rise = Math.min(4.2, S * .23);
      const m1 = [(a[0] + d[0]) / 2, 0, (a[2] + d[2]) / 2], m2 = [(b1[0] + c[0]) / 2, 0, (b1[2] + c[2]) / 2], g1 = [m1[0] + (m2[0] - m1[0]) * f, y1 + rise, m1[2] + (m2[2] - m1[2]) * f], g2 = [m2[0] + (m1[0] - m2[0]) * f, y1 + rise, m2[2] + (m1[2] - m2[2]) * f];
      face([a, b1, g2, g1]); face([c, d, g1, g2]); face([b1, c, g2]); face([d, a, g1]);
    } else {
      const inR = Math.sqrt(b.A / Math.PI), rise = Math.min(3.2, inR * .32), k = .42, I = E.map((p) => [b.x + (p[0] - b.x) * k, y1 + rise, b.z + (p[2] - b.z) * k]);
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; face([E[i], E[j], I[j], I[i]]); } cap(B, I.map((p) => [p[0], p[2]]), y1 + rise, tile, W);
    }
    if (detail && (b.seed & 1)) B.box(b.x + 1.2, y1, b.z + .8, .7, 3.4, .7, [150, 96, 74], ST.PLAIN);
  } else {
    cap(B, r, y1, b.roof === 2 ? tile : flat, (b.roof === 2 ? ST.TILE : ST.FLAT) + sd);
    if (b.roof !== 2) for (let i = 0; i < n; i++) {                              // 女儿墙
      const p = r[i], q = r[(i + 1) % n], N = nrm(p, q), L = Math.hypot(q[0] - p[0], q[1] - p[1]), t = .22, ph = .75, c2 = col.map((v) => v * .93);
      B.quad([[p[0], y1, p[1]], [q[0], y1, q[1]], [q[0], y1 + ph, q[1]], [p[0], y1 + ph, p[1]]], [N[0], 0, N[1]], c2, [[0, 0], [L / 2.6, 0], [L / 2.6, ph], [0, ph]], 9, ST.PLAIN + sd);
      if (detail) { B.quad([[p[0] - N[0] * t, y1, p[1] - N[1] * t], [q[0] - N[0] * t, y1, q[1] - N[1] * t], [q[0] - N[0] * t, y1 + ph, q[1] - N[1] * t], [p[0] - N[0] * t, y1 + ph, p[1] - N[1] * t]], [-N[0], 0, -N[1]], c2, [[0, 0], [L / 2.6, 0], [L / 2.6, ph], [0, ph]], 9, ST.PLAIN + sd);
        B.quad([[p[0], y1 + ph, p[1]], [q[0], y1 + ph, q[1]], [q[0] - N[0] * t, y1 + ph, q[1] - N[1] * t], [p[0] - N[0] * t, y1 + ph, p[1] - N[1] * t]], [0, 1, 0], [190, 184, 172], [[0, 0], [L, 0], [L, t], [0, t]], 0, ST.PLAIN); }
    }
    if (detail && b.roof === 0 && b.A > 70) { // 楼梯间、水箱、空调
      const s1 = Math.sqrt(b.A) * .14; B.box(b.x, y1, b.z, 2.6, 2.5, 3.2, col, ST.PLAIN); if (b.seed & 2) { B.cyl(b.x + s1 + 1.8, y1 + .5, b.z - s1, .75, .75, 1.6, 10, [214, 218, 220], ST.METAL, { cap: true, capStyle: ST.METAL }); } if (b.seed & 4) B.box(b.x - s1 - 1.6, y1, b.z + s1, 1.1, .9, .8, [196, 198, 196], ST.METAL);
    }
    if (b.roof === 2) { B.m = null; const st2 = 13; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; r.forEach((p) => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }); for (let x = x0 + 6; x < x1; x += st2) for (let z = z0 + 6; z < z1; z += st2) if (inside(r, x, z) && inside(r, x + 4, z) && inside(r, x - 4, z) && inside(r, x, z + 4) && inside(r, x, z - 4)) { B.cyl(x, y1, z, 3.5, 3.5, 1.1, 12, STONE[0], ST.PLAIN); B.dome(x, y1 + 1.1, z, 3.5, 2.5, 14, 5, [132, 142, 148]); } }
  }
}
function nrm(p, q) { const dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1; return [dz / l, -dx / l]; }
export function inside(r, x, z) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > z) !== (r[j][1] > z) && x < (r[j][0] - r[i][0]) * (z - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; }
export function cap(B, r, y, c, w) {
  const F = THREE.ShapeUtils.triangulateShape(r.map((p) => new THREE.Vector2(p[0], p[1])), []), o = r[0], k = r.map((p) => B.v(p[0], y, p[1], 0, 1, 0, c, p[0] - o[0], p[1] - o[1], 0, w)); F.forEach((f) => B.tri(k[f[0]], k[f[1]], k[f[2]]));
}

/** 远景 5.9 万栋：实例化盒子，与近景共用立面材质 */
export function backdrop(pack, hf, mat, group) {
  const v = pack.view('back'), n = pack.meta.sec.back.count, cells = new Map(), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), U = new THREE.Vector3(0, 1, 0);
  for (let i = 0, o = 0; i < n; i++, o += 13) {
    const x = v.getInt16(o, true) / 2, z = v.getInt16(o + 2, true) / 2, w = v.getUint16(o + 4, true) / 10, d = v.getUint16(o + 6, true) / 10, a = v.getUint8(o + 8) / 255 * Math.PI, h = v.getUint8(o + 9), s = [v.getUint8(o + 10), v.getUint8(o + 11), v.getUint8(o + 12)], hip = h < 17 && w * d < 420 && (i * 7) % 10 < 6, k = Math.floor(x / 1800) + '|' + Math.floor(z / 1800) + (hip ? 'h' : 'f');
    let c = cells.get(k); if (!c) cells.set(k, c = { hip, m: [], i: [] }); const y = hf.base(x, z) - 1.5, sd = (i * 97) % 256, st = h > 30 ? 2 : 0, col = st ? pal(GLASS, sd) : pal(PLASTER, sd * 5);
    M.compose(new THREE.Vector3(x, y, z), Q.setFromAxisAngle(U, -a), new THREE.Vector3(Math.max(4, w), h + 1.5, Math.max(4, d))); c.m.push(...M.elements); c.i.push(col[0] / 255, col[1] / 255, col[2] / 255, st + sd / 256); void s;
  }
  const mk = (hip) => { const B = new Builder(), c = [255, 255, 255], q = (P, N, z) => B.quad(P, N, c, [[0, 0], [1, 0], [1, 1], [0, 1]], z, 0);
    q([[-.5, 0, .5], [.5, 0, .5], [.5, 1, .5], [-.5, 1, .5]], [0, 0, 1], 0); q([[.5, 0, -.5], [-.5, 0, -.5], [-.5, 1, -.5], [.5, 1, -.5]], [0, 0, -1], 0); q([[.5, 0, .5], [.5, 0, -.5], [.5, 1, -.5], [.5, 1, .5]], [1, 0, 0], 1); q([[-.5, 0, -.5], [-.5, 0, .5], [-.5, 1, .5], [-.5, 1, -.5]], [-1, 0, 0], 1);
    if (hip) { const e = .54, f = (P, N, z) => { const k2 = P.map((p, i) => B.v(p[0], p[1], p[2], N[0], N[1], N[2], c, [0, 1, .8, .2][i], i < 2 ? 0 : 1, z, ST.TILE)); B.tri(k2[0], k2[1], k2[2]); if (P[3]) B.tri(k2[0], k2[2], k2[3]); }; f([[-e, 1, e], [e, 1, e], [.22, 1.22, 0], [-.22, 1.22, 0]], [0, .8, .6], 0); f([[e, 1, -e], [-e, 1, -e], [-.22, 1.22, 0], [.22, 1.22, 0]], [0, .8, -.6], 0); f([[e, 1, e], [e, 1, -e], [.22, 1.22, 0]], [.6, .8, 0], 1); f([[-e, 1, -e], [-e, 1, e], [-.22, 1.22, 0]], [-.6, .8, 0], 1); } else B.quad([[-.5, 1, .5], [.5, 1, .5], [.5, 1, -.5], [-.5, 1, -.5]], [0, 1, 0], c, [[0, 0], [1, 0], [1, 1], [0, 1]], 0, ST.FLAT);
    const g = B.geometry(); g.deleteAttribute('aC'); return g; };
  const G = { true: mk(true), false: mk(false) };
  cells.forEach((c) => { const g = G[c.hip].clone(), cnt = c.m.length / 16; g.setAttribute('aI', new THREE.InstancedBufferAttribute(new Float32Array(c.i), 4)); const me = new THREE.InstancedMesh(g, mat, cnt); me.instanceMatrix.array.set(c.m); me.computeBoundingSphere(); group.add(me); });
}
