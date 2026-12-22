/* Soft shapes: describe a plush part as blended blobs, turn it into a smooth mesh (naive surface nets). */
import * as THREE from 'three';

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
export const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };

/* primitives: each answers a signed distance */
export const ball = (x, y, z, r) => (px, py, pz) => Math.hypot(px - x, py - y, pz - z) - r;
export const egg = (x, y, z, a, b, c) => (px, py, pz) => {
  const X = (px - x) / a, Y = (py - y) / b, Z = (pz - z) / c, k = Math.hypot(X, Y, Z), g = Math.hypot(X / a, Y / b, Z / c);
  return g < 1e-6 ? -Math.min(a, b, c) : k * (k - 1) / g;
};
export const pill = (x0, y0, z0, x1, y1, z1, r0, r1 = r0) => {
  const bx = x1 - x0, by = y1 - y0, bz = z1 - z0, bb = bx * bx + by * by + bz * bz || 1e-9;
  return (x, y, z) => { const ax = x - x0, ay = y - y0, az = z - z0, h = clamp((ax * bx + ay * by + az * bz) / bb); return Math.hypot(ax - bx * h, ay - by * h, az - bz * h) - lerp(r0, r1, h); };
};
export const box = (x, y, z, a, b, c, r) => (px, py, pz) => {
  const qx = Math.abs(px - x) - a + r, qy = Math.abs(py - y) - b + r, qz = Math.abs(pz - z) - c + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
};
/* blend them with softness k */
export const blend = (k, ...parts) => (x, y, z) => {
  let d = parts[0](x, y, z);
  for (let i = 1; i < parts.length; i++) { const e = parts[i](x, y, z), h = Math.max(k - Math.abs(d - e), 0) / k; d = Math.min(d, e) - h * h * k * 0.25; }
  return d;
};

/* f: distance; b: [x0,y0,z0,x1,y1,z1]; step: grid size; color(x,y,z) → THREE.Color or null */
export function mesh(f, b, step, color) {
  const nx = Math.ceil((b[3] - b[0]) / step) + 1, ny = Math.ceil((b[4] - b[1]) / step) + 1, nz = Math.ceil((b[5] - b[2]) / step) + 1;
  const V = new Float32Array(nx * ny * nz), I = new Int32Array(nx * ny * nz).fill(-1), at = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) V[at(i, j, k)] = f(b[0] + i * step, b[1] + j * step, b[2] + k * step);
  const pos = [], idx = [];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]], c = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let m = 0;
    for (let q = 0; q < 8; q++) { c[q] = V[at(i + (q & 1), j + (q >> 1 & 1), k + (q >> 2))]; if (c[q] < 0) m |= 1 << q; }
    if (m === 0 || m === 255) continue;
    let x = 0, y = 0, z = 0, n = 0;
    for (const [p, q] of E) if ((c[p] < 0) !== (c[q] < 0)) {
      const t = c[p] / (c[p] - c[q]);
      x += lerp(p & 1, q & 1, t); y += lerp(p >> 1 & 1, q >> 1 & 1, t); z += lerp(p >> 2, q >> 2, t); n++;
    }
    I[at(i, j, k)] = pos.length / 3;
    pos.push(b[0] + (i + x / n) * step, b[1] + (j + y / n) * step, b[2] + (k + z / n) * step);
  }
  const quad = (a, p, q, r, flip) => { if (a < 0 || p < 0 || q < 0 || r < 0) return; if (flip) idx.push(a, q, p, a, r, q); else idx.push(a, p, q, a, q, r); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s = V[at(i, j, k)] < 0;
    if (s !== V[at(i + 1, j, k)] < 0) quad(I[at(i, j - 1, k - 1)], I[at(i, j, k - 1)], I[at(i, j, k)], I[at(i, j - 1, k)], !s);
    if (s !== V[at(i, j + 1, k)] < 0) quad(I[at(i - 1, j, k - 1)], I[at(i - 1, j, k)], I[at(i, j, k)], I[at(i, j, k - 1)], !s);
    if (s !== V[at(i, j, k + 1)] < 0) quad(I[at(i - 1, j - 1, k)], I[at(i, j - 1, k)], I[at(i, j, k)], I[at(i - 1, j, k)], !s);
  }
  const N = new Float32Array(pos.length), C = color ? new Float32Array(pos.length) : null, e = step * 0.5;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    let a = f(x + e, y, z) - f(x - e, y, z), d = f(x, y + e, z) - f(x, y - e, z), g = f(x, y, z + e) - f(x, y, z - e), l = Math.hypot(a, d, g) || 1;
    N[i] = a / l; N[i + 1] = d / l; N[i + 2] = g / l;
    if (C) { const q = color(x, y, z); C[i] = q.r; C[i + 1] = q.g; C[i + 2] = q.b; }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  if (C) geo.setAttribute('color', new THREE.BufferAttribute(C, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere(); geo.computeBoundingBox();
  return geo;
}

/* a spring that settles where you point it: soft, never jumpy */
export class Spring {
  constructor(v = 0, k = 120, d = 14) { this.v = v; this.to = v; this.s = 0; this.k = k; this.d = d; }
  kick(a) { this.s += a; return this; }
  set(v) { this.v = this.to = v; this.s = 0; return this; }
  step(dt) { for (let n = Math.max(1, Math.ceil(dt / 0.012)), h = dt / n; n--;) { this.s += ((this.to - this.v) * this.k - this.s * this.d) * h; this.v += this.s * h; } return this.v; }
}
export const rand = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
