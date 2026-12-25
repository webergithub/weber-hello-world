// 开源高精度资产（tools/assets 编译）：车辆 / 街具 / 树 / 人物。
// 静态物件按“每个实例”选 LOD：近处上万三角形，远处几十个，三角形预算花在看得见的地方。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { bindTerrain, T } from './terrain.js';

export const M = { models: {}, trees: {}, people: {}, anims: {}, portraits: {}, ready: false };
const bytes = (s) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), done = new Set();

/** 载入 window.CT_ASSETS 中尚未解析的包（可重复调用，后到的人物包随到随用） */
export async function loadAssets(A) {
  const job = async (k) => {
    if (done.has(k) || !A[k]) return; done.add(k);
    if (k === 'portraits') { M.portraits = A[k]; return; }
    if (k === 'surf') return surfaces(A[k]);
    const g = await loader.parseAsync(bytes(A[k]), ''); A[k] = 1; g.scene.updateMatrixWorld(true);
    if (/^anims_/.test(k)) { M.anims[k.slice(6)] = Object.fromEntries(g.animations.map((a) => [a.name, a])); return; }
    if (k === 'vehicles' || k === 'props') { g.scene.traverse((o) => { if (!o.isMesh) return; const [, id, l] = /^(.*?)#?(\d)$/.exec(o.userData.name || o.name); (M.models[id] ||= { lod: [], tex: o.material.map }).lod[+l] = plain(o); o.material.map.anisotropy = 8; }); return; }
    if (k === 'nature') { g.scene.traverse((o) => { if (!o.isMesh) return; const [, id, l] = /(plane|cypress|stone|olive)#?(\d)/.exec(o.parent.name + o.name), leaf = /^leaf/.test(o.material.name), t = (M.trees[id] ||= []); (t[+l] ||= {})[leaf ? 'leaf' : 'bark'] = plain(o); (t[+l])[leaf ? 'leafMap' : 'barkMat'] = leaf ? o.material.map : o.material; o.material.map.anisotropy = 4; }); return; }
    M.people[k] = person(g);
  };
  await Promise.all(Object.keys(A).map(job)); M.ready = !!(M.models.hatch && M.trees.plane);
}
/** 实拍材质（Poly Haven CC0）→ 纹理数组 */
async function surfaces(s) {
  const N = 512, dec = async (b) => { const bm = await createImageBitmap(new Blob([bytes(b)], { type: 'image/webp' }), { colorSpaceConversion: 'none' }), c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const [a, b] = await Promise.all([dec(s.c), dec(s.n)]), mk = (im, srgb) => { const t = new THREE.DataArrayTexture(new Uint8Array(im.data.buffer), N, N, im.height / N); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t; };
  T.ctTC.value = mk(a, true); T.ctTN.value = mk(b, false); s.mean.forEach((m, i) => T.ctTM.value[i].set(...m)); T.ctTK.value = 1;
}
/** 解量化：写回真实坐标，供实例化直接使用 */
function plain(o) {
  const s = o.geometry, g = new THREE.BufferGeometry(), n = s.attributes.position.count, P = new Float32Array(n * 3), N = new Float32Array(n * 3), v = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
  for (let i = 0; i < n; i++) { v.fromBufferAttribute(s.attributes.position, i).applyMatrix4(o.matrixWorld).toArray(P, i * 3); v.fromBufferAttribute(s.attributes.normal, i).applyMatrix3(nm).normalize().toArray(N, i * 3); }
  g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  const uv = s.attributes.uv, U = new Float32Array(n * 2); for (let i = 0; i < n; i++) { U[i * 2] = uv.getX(i); U[i * 2 + 1] = uv.getY(i); } g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  if (s.attributes._m) { const m = s.attributes._m, A = new Uint8Array(n * 4); for (let i = 0; i < n; i++) { A[i * 4] = m.getX(i) * 255; A[i * 4 + 1] = m.getY(i) * 255; A[i * 4 + 2] = m.getZ(i) * 255; A[i * 4 + 3] = m.getW(i) * 255; } g.setAttribute('aM', new THREE.BufferAttribute(A, 4, true)); }
  g.setIndex(s.index); g.computeBoundingSphere(); g.boundingSphere.radius += 60; return g;   // 动态物体的高度在着色器里叠加，包围球放宽以免误剔除
}

/* ---------- 车辆与街具材质：单图集 + 遮罩（粗糙/金属/车漆/类型） ---------- */
export function modelMaterial(id, baked, color, lampK = 0) {
  const m = new THREE.MeshStandardMaterial({ map: M.models[id].tex, color: color || 0xffffff }); m.side = THREE.DoubleSide; m.shadowSide = THREE.DoubleSide; if (baked) m.defines = { ...m.defines, CT_BAKED: '' };
  const lk = { value: lampK }; m.userData.lamp = lk;
  m.onBeforeCompile = (s) => {
    bindTerrain(s); s.uniforms.lampK = lk;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aM; varying vec4 vM;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvM = aM;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vM; uniform float lampK, ctNight, ctWet; float isGlass, isLamp;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4(1.); isGlass = step(.8, vM.w); isLamp = step(.4, vM.w) - isGlass;')
      .replace('#include <map_fragment>', `vec4 tx = texture2D(map, vMapUv); vec3 paint = diffuse;
#ifdef USE_INSTANCING_COLOR
 paint *= vColor.rgb;
#endif
#ifdef USE_COLOR_ALPHA
 paint *= vColor.rgb;
#endif
 float pa = clamp(tx.a * 2. - 1., 0., 1.) * vM.z; diffuseColor.rgb = mix(tx.rgb * mix(vec3(1.), paint, pa), vec3(.018, .022, .026), isGlass);`)
      .replace('#include <color_fragment>', '').replace('#include <roughnessmap_fragment>', 'float roughnessFactor = max(.05, mix(vM.x, vM.x * .6, ctWet));').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vM.y;')
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n normal = normalize(vNormal) * (dot(vNormal, vViewPosition) < 0. ? -1. : 1.); nonPerturbedNormal = normal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += (tx.rgb * .7 + vec3(.45, .34, .18)) * isLamp * lampK * (.12 + ctNight * 3.2);');
  }; m.customProgramCacheKey = () => 'ct-model'; return m;
}
const depthBaked = () => { const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide }); d.defines = { ...d.defines, CT_BAKED: '' }; d.onBeforeCompile = bindTerrain; return d; };

/* ---------- 逐实例 LOD ---------- */
const fr = new THREE.Frustum(), pm = new THREE.Matrix4(), sp = new THREE.Sphere();
export class Scatter {
  /** levels: [{ parts:[{geo,mat,depth,shadow}], far }]；items: [x,y,z,rot,scale,colorHex?] */
  constructor(group, items, levels, r = 3, near = 45) {
    this.n = items.length; this.r = r; this.near = near; this.lv = levels; this.pos = new Float32Array(this.n * 4); this.mx = new Float32Array(this.n * 16); this.col = items[0] && items[0][5] != null ? new Float32Array(this.n * 3) : null;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), U = new THREE.Vector3(0, 1, 0), c = new THREE.Color(); items.forEach((p, i) => { const s = p[4] || 1; m.compose(new THREE.Vector3(p[0], p[1], p[2]), q.setFromAxisAngle(U, p[3] || 0), new THREE.Vector3(s, s, s)); this.mx.set(m.elements, i * 16); this.pos.set([p[0], p[1], p[2], s], i * 4); if (this.col) { c.set(p[5]); this.col.set([c.r, c.g, c.b], i * 3); } });
    for (const l of levels) { l.cap = 32; l.im = l.parts.map((p) => this.mesh(group, p, l.cap)); } this.group = group;
  }
  mesh(group, p, cap) { const me = new THREE.InstancedMesh(p.geo, p.mat, Math.min(this.n, cap) || 1); me.count = 0; me.frustumCulled = false; me.castShadow = p.shadow !== false; me.receiveShadow = true; if (p.depth) me.customDepthMaterial = p.depth; if (this.col) me.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(me.instanceMatrix.count * 3), 3); me.userData.p = p; group.add(me); return me; }
  update(cp, k, baseY) {
    const { pos, mx, col, lv, r } = this, L = lv.length, idx = this.idx || (this.idx = lv.map(() => [])); for (const a of idx) a.length = 0; const max = lv[L - 1].far * (lv[L - 1].fixed ? 1 : k), m2 = max * max;
    for (let i = 0; i < this.n; i++) {
      const x = pos[i * 4] - cp.x, y = pos[i * 4 + 1] - baseY - cp.y, z = pos[i * 4 + 2] - cp.z, d2 = x * x + y * y + z * z; if (d2 > m2) continue; const d = Math.sqrt(d2);
      if (d > this.near) { sp.center.set(pos[i * 4], pos[i * 4 + 1] - baseY + r * .6, pos[i * 4 + 2]); sp.radius = r * pos[i * 4 + 3]; if (!fr.intersectsSphere(sp)) continue; }
      for (let l = 0; l < L; l++) if (d < lv[l].far * (lv[l].fixed ? 1 : k)) { idx[l].push(i); break; }
    }
    for (let l = 0; l < L; l++) {
      const a = idx[l], e = lv[l]; if (a.length > e.cap) { e.cap = Math.min(this.n, Math.ceil(a.length * 1.5)); e.im = e.im.map((o) => { this.group.remove(o); const q = this.mesh(this.group, o.userData.p, e.cap); o.dispose(); return q; }); }
      const A = e.im[0].instanceMatrix.array, C = col && e.im[0].instanceColor.array; for (let j = 0; j < a.length; j++) { const i = a[j]; A.set(mx.subarray(i * 16, i * 16 + 16), j * 16); if (C) C.set(col.subarray(i * 3, i * 3 + 3), j * 3); }
      e.im.forEach((o, q) => { if (q) { o.instanceMatrix.array.set(A.subarray(0, a.length * 16)); if (C) o.instanceColor.array.set(C.subarray(0, a.length * 3)); } o.count = a.length; o.visible = a.length > 0; if (!a.length) return; o.instanceMatrix.clearUpdateRanges(); o.instanceMatrix.addUpdateRange(0, a.length * 16); o.instanceMatrix.needsUpdate = true; if (C) { o.instanceColor.clearUpdateRanges(); o.instanceColor.addUpdateRange(0, a.length * 3); o.instanceColor.needsUpdate = true; } });
    }
  }
}
export function setFrustum(cam) { cam.updateMatrixWorld(); fr.setFromProjectionMatrix(pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); }

const DIST = { car: [26, 80, 420], prop: [14, 45, 170], lamp: [18, 60, 620] };
/** 批量摆放模型；items: [x,z,rot,scale,color] */
export function scatter(world, group, id, items, gnd, kind = 'prop', lampK = 0) {
  const d = M.models[id]; if (!items.length || !d) return; const mat = modelMaterial(id, true, null, lampK), dep = world.assetDepth ||= depthBaked(), D = DIST[kind], n = d.lod.length;
  const colored = items[0][4] != null; world.scatters.push(new Scatter(group, items.map((p) => [p[0], p[5] != null ? p[5] : gnd(p[0], p[1]), p[1], p[2], p[3], colored ? p[4] : undefined]), d.lod.map((geo, l) => ({ parts: [{ geo, mat, depth: dep, shadow: l < 2 }], far: l === n - 1 ? D[2] : D[l] })), kind === 'car' ? 4 : 2.5, 40));
}

/* ---------- 树：ez-tree 近景 + 卡片远景 ---------- */
const TK = ['plane', 'cypress', 'stone', 'olive'], TH = [11.5, 13, 12, 6.4], TINT = [[.95, 1.0, .72], [.50, .62, .42], [.62, .74, .46], [.98, 1.02, .86]];
const sway = (s) => { bindTerrain(s); s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n#ifdef USE_INSTANCING\n vec3 ip=instanceMatrix[3].xyz; float sw=sin(ctTime*1.3+ip.x*.3+position.y*.4)*.5+sin(ctTime*2.7+position.x*2.+ip.z)*.25; transformed.xz+=vec2(sw,sw*.6)*.045*ctWind*max(0.,position.y-2.)*.3;\n#endif`); };
const MIP = '#include <map_fragment>\n { vec2 q1=dFdx(vMapUv)*512.,q2=dFdy(vMapUv)*512.; diffuseColor.a*=1.+max(0.,.5*log2(max(dot(q1,q1),dot(q2,q2))))*.28; }\n';
/** 叶片：球状法线 + 由内到外的遮蔽，树冠才有体积感 */
function crown(g, kind) {
  g.computeBoundingBox(); const b = g.boundingBox, cy = (b.min.y * .62 + b.max.y * .38), rx = (b.max.x - b.min.x) / 2, ry = (b.max.y - b.min.y) / 2, my = (b.min.y + b.max.y) / 2, P = g.attributes.position, N = g.attributes.normal, C = new Float32Array(P.count * 3), t = TINT[kind];
  for (let i = 0; i < P.count; i += 4) { let x = 0, y = 0, z = 0; for (let k = 0; k < 4 && i + k < P.count; k++) { x += P.getX(i + k) / 4; y += P.getY(i + k) / 4; z += P.getZ(i + k) / 4; } const q = Math.hypot(x / rx, (y - my) / ry, z / rx), ao = Math.min(1, .46 + .50 * q * q + .12 * (y - my) / ry), v = (.86 + .28 * Math.abs(Math.sin(i * 12.9898) * 43758.5453 % 1)) * ao, w = 1 + .12 * Math.sin(i * 3.1); for (let k = 0; k < 4 && i + k < P.count; k++) { const nx = P.getX(i + k), ny = P.getY(i + k) - cy, nz = P.getZ(i + k), l = Math.hypot(nx, ny, nz) || 1; N.setXYZ(i + k, nx / l, ny / l * .9 + .25, nz / l); C.set([t[0] * v * w, t[1] * v, t[2] * v], (i + k) * 3); } }
  g.setAttribute('color', new THREE.BufferAttribute(C, 3)); return g;
}
let TM = null;
function treeKit(cards) {
  if (TM) return TM; const bd = depthBaked();
  TM = TK.map((id, k) => {
    const t = M.trees[id], lm = new THREE.MeshStandardMaterial({ map: t[0].leafMap, alphaTest: .4, side: THREE.DoubleSide, vertexColors: true, roughness: .72, envMapIntensity: .8 }); lm.defines = { ...lm.defines, CT_BAKED: '' };
    lm.onBeforeCompile = (s) => { sway(s); s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', MIP).replace('#include <alphatest_fragment>', '#include <alphatest_fragment>\n if (dot(vViewPosition,vViewPosition) < 2.6) discard;').replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n normal = normalize(vNormal);').replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.directDiffuse += diffuseColor.rgb*vec3(1.1,1.2,.45)*pow(clamp(dot(-directLight.direction, normalize(vViewPosition))*.5+.5,0.,1.),3.)*.42*directLight.color*RECIPROCAL_PI; reflectedLight.indirectSpecular *= .10; reflectedLight.directSpecular *= .22; reflectedLight.indirectDiffuse *= 1.25;'); }; lm.customProgramCacheKey = () => 'ct-leaf3';
    const ld = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: t[0].leafMap, alphaTest: .4, side: THREE.DoubleSide }); ld.defines = { ...ld.defines, CT_BAKED: '' }; ld.onBeforeCompile = (s) => { sway(s); s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', MIP); }; ld.customProgramCacheKey = () => 'ct-leafd2';
    const bm = t[0].barkMat; bm.roughness = .95; bm.metalness = 0; bm.map.wrapS = bm.map.wrapT = THREE.RepeatWrapping; if (bm.normalMap) bm.normalMap.wrapS = bm.normalMap.wrapT = THREE.RepeatWrapping; bm.color.set(k === 3 ? 0xa9a196 : k === 2 ? 0xa8a49c : 0xb9b3a8); bm.defines = { ...bm.defines, CT_BAKED: '' }; bm.needsUpdate = true;
    const L = t.map((e, l) => ({ far: [20, 58, 120][l], parts: [{ geo: crown(e.leaf, k), mat: lm, depth: ld }, { geo: e.bark, mat: bm, depth: bd, shadow: l < 2 }] })); const far = cards(k, TH[k]); L.push({ far: 5200, fixed: 1, parts: [{ geo: crown(far.leaf, k), mat: lm, depth: ld, shadow: true }, { geo: far.trunk, mat: bm, depth: bd, shadow: false }] }); return L;
  }); return TM;
}
export function plantTrees(world, group, list, hf, cards) {
  const K = treeKit(cards), by = [[], [], [], []]; list.forEach(([x, z, k, s], i) => by[k].push([x, hf.base(x, z) - .05, z, i * 2.4, s * (.9 + (i % 7) * .035)]));
  by.forEach((a, k) => { if (a.length) world.scatters.push(new Scatter(group, a, K[k].map((l) => ({ ...l })), 7, 60)); });
}

/* ---------- 会动的车（非烘焙，高度由着色器叠加） ---------- */
const dynM = new Map();
export function vehicle(id, color = 0xffffff, lampK = .8) {
  const key = id + color + lampK; if (!dynM.has(key)) dynM.set(key, modelMaterial(id, false, color, lampK)); const o = new THREE.LOD(); M.models[id].lod.forEach((g, l) => { const me = new THREE.Mesh(g, dynM.get(key)); me.castShadow = me.receiveShadow = true; o.addLevel(me, [0, 30, 90][l]); }); return o;
}

/* ---------- 人物：Rocketbox 蒙皮 + 动捕混合 ---------- */
function person(g) {
  g.scene.traverse((o) => { if (!o.isMesh) return; o.castShadow = o.receiveShadow = true; o.frustumCulled = false; const m = o.material; m.metalness = 0; m.roughness = /head/.test(m.name) ? .62 : .82; if (m.map) m.map.anisotropy = 4; if (/opacity/.test(m.name)) { m.transparent = false; m.alphaTest = .32; m.side = THREE.DoubleSide; m.depthWrite = true; } }); return g.scene;
}
const V = new THREE.Vector3();
export function makePerson(id) {
  const src = M.people[id]; if (!src) return null; const o = cloneSkinned(src), A = M.anims[/^Female/.test(id) ? 'f' : 'm'], mx = new THREE.AnimationMixer(o), act = {}, l0 = [], l1 = [];
  o.traverse((n) => { if (!n.isMesh) return; let p = n; while (p && !/^lod\d/.test(p.name)) p = p.parent; (p && p.name.startsWith('lod1') ? l1 : l0).push(n); }); l1.forEach((n) => { n.visible = false; });
  for (const k in A) { const a = act[k] = mx.clipAction(A[k]); a.play(); a.weight = k === 'idle' ? 1 : 0; a.enabled = true; a.time = Math.random() * A[k].duration; }
  return { obj: o, mx, act, l0, l1, w: { idle: 1 }, acc: Math.random() * .1, far: false };
}
/** k: 0 站 → 1 跑；pose: 'sit' | 'crouch' 覆盖 */
export function animatePerson(h, dt, k, pose, cam) {
  const ride = pose === 'ride'; if (ride) pose = 'sit'; if (pose !== 'sit' && pose !== 'crouch') pose = null;
  let d = 0; if (cam) { h.obj.getWorldPosition(V); d = Math.hypot(V.x - cam.position.x, V.z - cam.position.z); const far = d > 32; if (far !== h.far) { h.far = far; h.l0.forEach((n) => { n.visible = !far; }); h.l1.forEach((n) => { n.visible = far; n.castShadow = d < 60; }); } h.obj.visible = d < 260; if (d > 260) return; }
  const run = pose ? 0 : THREE.MathUtils.smoothstep(k, .52, .8), walk = pose ? 0 : THREE.MathUtils.smoothstep(k, .01, .12) * (1 - run), t = { run, walk, idle: pose ? 0 : 1 - run - walk, sit: pose === 'sit' ? 1 : 0, crouch: pose === 'crouch' ? 1 : 0 }, e = Math.min(1, dt * 9);
  for (const n in h.act) { const w = h.w[n] = (h.w[n] || 0) + ((t[n] || 0) - (h.w[n] || 0)) * e; h.act[n].setEffectiveWeight(w < .002 ? 0 : w); } h.act.walk.timeScale = .75 + k * .9; h.act.run.timeScale = .7 + k * .45;
  h.acc += dt; const step = d < 25 ? 0 : d < 70 ? 1 / 24 : 1 / 10; if (h.acc >= step) { h.mx.update(h.acc); if (ride) rideBike(h, h.acc, k); else if (h.riding) { h.riding = false; h.obj.position.set(0, 0, 0); } h.acc = 0; }
}
/* ---------- 骑车：臀落车座、手握车把、脚踩踏板（两骨 IK） ---------- */
const A_ = new THREE.Vector3(), B_ = new THREE.Vector3(), C_ = new THREE.Vector3(), T_ = new THREE.Vector3(), D_ = new THREE.Vector3(), P_ = new THREE.Vector3(), Q1 = new THREE.Quaternion(), Q2 = new THREE.Quaternion(), Q3 = new THREE.Quaternion();
function swing(b, from, to) { Q1.setFromUnitVectors(from.normalize(), to.normalize()); b.getWorldQuaternion(Q2); b.parent.getWorldQuaternion(Q3); b.quaternion.copy(Q3.invert().multiply(Q1).multiply(Q2)); b.updateMatrixWorld(true); }
function ik(a, b, c, t, pole) {
  a.getWorldPosition(A_); b.getWorldPosition(B_); c.getWorldPosition(C_); const l1 = A_.distanceTo(B_), l2 = B_.distanceTo(C_); D_.copy(t).sub(A_); const d = Math.min(D_.length(), (l1 + l2) * .995); D_.normalize();
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d), y = Math.sqrt(Math.max(0, l1 * l1 - x * x)); P_.copy(pole).addScaledVector(D_, -pole.dot(D_)).normalize(); const e = D_.clone().multiplyScalar(x).addScaledVector(P_, y);
  swing(a, B_.sub(A_), e); b.getWorldPosition(B_); c.getWorldPosition(C_); swing(b, C_.sub(B_), t.clone().sub(B_));
}
const RIDE = { hip: [0, .97, -.27], bar: [.25, .985, .26], ped: [.11, .36, .02], r: .165 };
function rideBike(h, dt, k) {
  const g = h.obj.parent; if (!g) return; if (!h.bn) { const b = h.bn = {}; h.obj.traverse((o) => { if (o.isBone) b[o.name.replace(/^Bip01[ _]?/, '').replace(/[ _]/g, '')] = o; }); } const b = h.bn; if (!b.Pelvis || !b.LThigh) return; h.riding = true; h.ped = (h.ped || 0) + dt * k * 7;
  g.updateWorldMatrix(true, true); b.Pelvis.getWorldPosition(A_); g.worldToLocal(A_); h.obj.position.x += RIDE.hip[0] - A_.x; h.obj.position.y += RIDE.hip[1] - A_.y; h.obj.position.z += RIDE.hip[2] - A_.z; h.obj.updateMatrixWorld(true);
  g.getWorldQuaternion(Q3); const fw = new THREE.Vector3(0, 0, 1).applyQuaternion(Q3), up = new THREE.Vector3(0, 1, 0), rt = new THREE.Vector3(1, 0, 0).applyQuaternion(Q3), nk = b.Neck, sp = b.Spine; if (nk && sp) { sp.getWorldPosition(A_); nk.getWorldPosition(B_); swing(sp, B_.sub(A_), up.clone().multiplyScalar(.90).addScaledVector(fw, .44)); if (b.Head) { b.Head.getWorldQuaternion(Q2); Q1.setFromAxisAngle(rt, -.35); b.Head.parent.getWorldQuaternion(Q3); b.Head.quaternion.copy(Q3.invert().multiply(Q1).multiply(Q2)); } }
  for (const [n, s] of [['L', 1], ['R', -1]]) {
    T_.set(RIDE.bar[0] * s, RIDE.bar[1], RIDE.bar[2]); g.localToWorld(T_); ik(b[n + 'UpperArm'], b[n + 'Forearm'], b[n + 'Hand'], T_.clone(), rt.clone().multiplyScalar(s * .8).addScaledVector(up, -.6));
    const a = h.ped + (s > 0 ? 0 : Math.PI); T_.set(RIDE.ped[0] * s, RIDE.ped[1] + .10 + Math.sin(a) * RIDE.r, RIDE.ped[2] - .06 + Math.cos(a) * RIDE.r); g.localToWorld(T_); ik(b[n + 'Thigh'], b[n + 'Calf'], b[n + 'Foot'], T_.clone(), fw.clone().addScaledVector(up, .3));
  }
}
void T;
