// 地形：玩法逻辑始终在平面 (x,z) 上运算，起伏在顶点着色器里统一叠加。
// 这样人物、车辆、道具、光柱……所有对象自动贴地，游戏代码不用关心高度。
// 静态地图网格已把高度烘进顶点（材质 defines.CT_BAKED），只需减去参考高度。
import * as THREE from 'three';

export const T = {
  ctH: { value: null }, ctR: { value: new THREE.Vector4(0, 0, 1, 0) }, ctN: { value: new THREE.Vector2(1, 1) }, ctB: { value: 0 },
  ctTime: { value: 0 }, ctNight: { value: 0 }, ctWet: { value: 0 }, ctWind: { value: 1 },
  ctTC: { value: null }, ctTN: { value: null }, ctTM: { value: Array.from({ length: 8 }, () => new THREE.Vector3(.2, .2, .2)) }, ctTK: { value: 0 },   // 实拍材质数组：颜色 / 法线+粗糙
};
for (const k of ['ctTC', 'ctTN']) { const t = T[k].value = new THREE.DataArrayTexture(new Uint8Array([128, 128, 200, 255]), 1, 1, 1); t.needsUpdate = true; }
T.ctH.value = new THREE.DataTexture(new Float32Array(1), 1, 1, THREE.RedFormat, THREE.FloatType); T.ctH.value.needsUpdate = true;

const C = THREE.ShaderChunk;
C.clipping_planes_pars_vertex += `
#define CT_T
uniform highp sampler2D ctH; uniform vec4 ctR; uniform vec2 ctN; uniform float ctB; uniform float ctTime; uniform float ctWind;
float ctTerrain(vec2 p){
  if (ctR.w < .5) return 0.;
  vec2 g = clamp((p - ctR.xy) / ctR.z, vec2(0.), ctN - 1.001), i = floor(g), f = g - i; ivec2 q = ivec2(i);
  float a = texelFetch(ctH, q, 0).r, b = texelFetch(ctH, q + ivec2(1,0), 0).r, c = texelFetch(ctH, q + ivec2(0,1), 0).r, d = texelFetch(ctH, q + ivec2(1,1), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec4 ctLift(vec4 w){
#ifdef CT_BAKED
  /* 静态地图：高度已在顶点里，整组平移由 CPU 完成（保证视锥剔除正确） */
#else
  if (ctR.w > .5) w.y += ctTerrain(w.xz) - ctB;
#endif
  return w;
}
`;
C.project_vertex = C.project_vertex.replace('mvPosition = modelViewMatrix * mvPosition;', '\n#ifdef CT_T\nmvPosition = viewMatrix * ctLift(modelMatrix * mvPosition);\n#else\nmvPosition = modelViewMatrix * mvPosition;\n#endif\n');
C.worldpos_vertex = C.worldpos_vertex.replace('worldPosition = modelMatrix * worldPosition;', '\n#ifdef CT_T\nworldPosition = ctLift(modelMatrix * worldPosition);\n#else\nworldPosition = modelMatrix * worldPosition;\n#endif\n');
THREE.ShaderLib.sprite.vertexShader = THREE.ShaderLib.sprite.vertexShader.replace('vec4 mvPosition = modelViewMatrix[ 3 ];', 'vec4 mvPosition = viewMatrix * ctLift(modelMatrix[ 3 ]);');

export function bindTerrain(shader) { for (const k in T) if (!shader.uniforms[k]) shader.uniforms[k] = T[k]; }
THREE.Material.prototype.onBeforeCompile = bindTerrain;

/** 高度场：基础 20 m 网格（Catmull-Rom）+ 区块 2.5 m 精细网格（含桥面） */
export class HeightField {
  constructor(pack) {
    const m = pack.meta, lo = pack.grid('h_lo'), hi = pack.grid('h_hi');
    this.x0 = m.hx; this.z0 = m.hz; this.s = m.hs; this.w = lo.w; this.h = lo.h;
    this.a = new Float32Array(lo.w * lo.h);
    for (let i = 0; i < this.a.length; i++) this.a[i] = (lo.a[i] | (hi.a[i] << 8)) / 100;
    this.fine = null;
  }
  base(x, z) {
    const { a, w, h } = this, u = (x - this.x0) / this.s, v = (z - this.z0) / this.s;
    const i = Math.min(w - 3, Math.max(1, Math.floor(u))), j = Math.min(h - 3, Math.max(1, Math.floor(v)));
    const f = Math.min(1, Math.max(0, u - i)), g = Math.min(1, Math.max(0, v - j));
    const cr = (p0, p1, p2, p3, t) => p1 + .5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
    const row = (o) => cr(a[o + i - 1], a[o + i], a[o + i + 1], a[o + i + 2], f);
    return Math.max(0, cr(row((j - 1) * w), row(j * w), row((j + 1) * w), row((j + 2) * w), g));
  }
  setFine(d) { this.fine = d; T.ctH.value = d.tex; T.ctR.value.set(d.x0, d.z0, d.s, 1); T.ctN.value.set(d.w, d.h); }
  /** 对象所在处的地面高度（与着色器一致） */
  at(x, z) {
    const d = this.fine; if (!d) return this.base(x, z);
    const u = Math.min(d.w - 1.001, Math.max(0, (x - d.x0) / d.s)), v = Math.min(d.h - 1.001, Math.max(0, (z - d.z0) / d.s));
    const i = u | 0, j = v | 0, f = u - i, g = v - j, a = d.a, o = j * d.w + i;
    return (a[o] * (1 - f) + a[o + 1] * f) * (1 - g) + (a[o + d.w] * (1 - f) + a[o + d.w + 1] * f) * g;
  }
}
export function makeFine(hf, dist) {
  const B = dist.meta.bounds, s = 2.5, w = Math.ceil((B.maxX - B.minX) / s) + 1, h = Math.ceil((B.maxZ - B.minZ) / s) + 1, a = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = B.minX + i * s, z = B.minZ + j * s;
    const br = deckAt(dist.meta.bridges, x, z, 2.6, hf);
    a[j * w + i] = br != null ? br : dist.coast(x, z) > -2.6 ? hf.base(x, z) : 0;
  }
  const tex = new THREE.DataTexture(a, w, h, THREE.RedFormat, THREE.FloatType); tex.needsUpdate = true;
  return { x0: B.minX, z0: B.minZ, s, w, h, a, tex };
}
/** 桥面高度：两端接岸，中段抬升 */
export function deckAt(bridges, x, z, pad, hf) {
  for (const b of bridges || []) {
    const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
    const s = (x - b.a[0]) * ux + (z - b.a[1]) * uz, t = Math.abs(-(x - b.a[0]) * uz + (z - b.a[1]) * ux);
    if (s > -pad && s < L + pad && t < b.w / 2 + pad) return deckProfile(b, s / L, hf);
  }
  return null;
}
export function deckProfile(b, k, hf) {
  k = Math.min(1, Math.max(0, k));
  const h0 = hf.base(b.a[0], b.a[1]), h1 = hf.base(b.b[0], b.b[1]), e = Math.min(1, Math.min(k, 1 - k) / .16), sm = e * e * (3 - 2 * e);
  return (h0 + (h1 - h0) * k) * (1 - sm) + b.h * sm;
}
