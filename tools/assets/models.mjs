// 开源模型编译器：多材质模型 → 单几何体 + 单图集 + 遮罩属性（粗糙/金属/车漆/类型），附多级 LOD，meshopt 压缩
// node models.mjs <资产缓存目录> <输出.glb>
import { createRequire } from 'module'; import fs from 'fs'; import path from 'path';
const [root, out, only] = process.argv.slice(2), req = createRequire(root + '/npm/x.js');
const { NodeIO, Document, getBounds } = req('@gltf-transform/core'), { ALL_EXTENSIONS, EXTTextureWebP, EXTMeshoptCompression, KHRMeshQuantization } = req('@gltf-transform/extensions'), { meshopt, unweld } = req('@gltf-transform/functions');
const { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } = req('meshoptimizer'), sharp = req('sharp');
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const cfg = (await import('./models.config.mjs')).default.filter((c) => !only || only.split(',').includes(c.id));
const find = (g) => { const d = path.join(root, path.dirname(g)), b = path.basename(g).split('*'); return path.join(d, fs.readdirSync(d).find((f) => f.startsWith(b[0]) && f.endsWith(b[1] || ''))); };
const srgb = (v) => Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055));
const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene(); doc.createExtension(EXTTextureWebP).setRequired(true);

for (const c of cfg) {
  const d = await io.read(find(c.src)), mats = new Map(), T = [];
  const cut = c.groundCut ? (n) => { const b = getBounds(n), s = b.max.map((v, i) => v - b.min[i]); return s; } : null;
  let total = null; if (cut) total = cut(d.getRoot().listScenes()[0]);
  const gather = (n) => {
    const m = n.getMesh(); if (m) {
      const W = n.getWorldMatrix(), s = cut && cut(n);
      const skip = (c.keep === 'bench' && !/bench|seat|arm|support/i.test(n.getName() + m.getName())) || (s && s.slice().sort((a, b) => b - a)[0] > Math.max(...total) * c.groundCut);
      if (!skip) for (const p of m.listPrimitives()) {
        if (p.getMode() !== 4) continue; const M = p.getMaterial(), nm = M ? M.getName() : ''; if (c.drop && c.drop.test(nm)) continue;
        T.push({ p, W, M, nm });
      }
    } n.listChildren().forEach(gather); };
  d.getRoot().listScenes()[0].listChildren().forEach(gather);
  // —— 图集布局
  for (const t of T) if (!mats.has(t.M)) mats.set(t.M, { M: t.M, nm: t.nm, tris: 0 });
  T.forEach((t) => { const i = t.p.getIndices(); mats.get(t.M).tris += (i ? i.getCount() : t.p.getAttribute('POSITION').getCount()) / 3; });
  const S = c.tex, tx = [...mats.values()].filter((m) => m.M && m.M.getBaseColorTexture() && m.M.getBaseColorTexture().getImage()), sw = [...mats.values()].filter((m) => !tx.includes(m));
  tx.sort((a, b) => b.tris - a.tris); const H = S - 16, cells = [];
  { // 四叉切分：第一张占大半，其余依次减半
    const n = tx.length; if (n === 1) cells.push([0, 0, S, H]); else if (n) { const k = Math.ceil(Math.sqrt(n)); if (n <= 5) { const a = Math.floor(H * .66); cells.push([0, 0, a, a]); const r = [[a, 0, S - a, Math.floor(a / 2)], [a, Math.floor(a / 2), S - a, a - Math.floor(a / 2)], [0, a, Math.floor(S / 2), H - a], [Math.floor(S / 2), a, S - Math.floor(S / 2), H - a]]; for (let i = 1; i < n; i++) cells.push(r[i - 1]); } else { const w = Math.floor(S / k), rows = Math.ceil(n / k), h = Math.floor(H / rows); for (let i = 0; i < n; i++) cells.push([i % k * w, Math.floor(i / k) * h, w, h]); } } }
  const atlas = Buffer.alloc(S * S * 4, 128), blit = (b, x, y, w, h) => { for (let j = 0; j < h; j++) b.copy(atlas, ((y + j) * S + x) * 4, j * w * 4, (j + 1) * w * 4); };
  for (let i = 0; i < tx.length; i++) { const m = tx[i], [x, y, w, h] = cells[i], f = m.M.getBaseColorFactor(); m.cell = [x + 1, y + 1, w - 2, h - 2]; const raw = await sharp(Buffer.from(m.M.getBaseColorTexture().getImage())).toColourspace('srgb').removeAlpha().resize(w, h, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer(), img = sharp(raw).toColourspace('srgb').linear([f[0] ** .4545, f[1] ** .4545, f[2] ** .4545], [0, 0, 0]); const px = await img.raw().toBuffer({ resolveWithObject: true }); blit(await paintMask(px, m.nm), x, y, w, h); }
  /* 车漆遮罩写入 alpha：与主色接近的像素 = 漆面（归一成亮度，供运行时换色），其余保持原色 */
  async function paintMask({ data, info }, nm) {
    const n = info.width * info.height, ch = info.channels, o = Buffer.alloc(n * 4, 255), P = c.paint && c.paint.test(nm); let D = null;
    if (P) { const h = new Map(); for (let i = 0; i < n; i++) { const k = (data[i * ch] >> 4) << 8 | (data[i * ch + 1] >> 4) << 4 | data[i * ch + 2] >> 4; h.set(k, (h.get(k) || 0) + 1); } const k = [...h].sort((a, b) => b[1] - a[1])[0][0]; D = [(k >> 8) * 16 + 8, (k >> 4 & 15) * 16 + 8, (k & 15) * 16 + 8]; }
    const L = (r, g, b) => .3 * r + .59 * g + .11 * b;
    for (let i = 0; i < n; i++) { const r = data[i * ch], g = data[i * ch + 1], b = data[i * ch + 2]; let a = 0; if (D) { const ld = L(...D) + 12, l = L(r, g, b) + 12, q = Math.hypot(r / l - D[0] / ld, g / l - D[1] / ld, b / l - D[2] / ld), z = Math.abs(l - ld) / Math.max(40, ld); a = Math.max(0, Math.min(1, 1.6 - q * 4 - z * 2.2)); const v = Math.min(255, 215 * l / ld); o[i * 4] = r + (v - r) * a; o[i * 4 + 1] = g + (v - g) * a; o[i * 4 + 2] = b + (v - b) * a; } else { o[i * 4] = r; o[i * 4 + 1] = g; o[i * 4 + 2] = b; } o[i * 4 + 3] = 128 + Math.round(a * 127); }   // 只用上半区间：alpha=0 会在浏览器解码时丢失颜色
    return o;
  }
  sw.forEach((m, i) => { const pt = c.paint && c.paint.test(m.nm), f = pt ? [.68, .68, .68, 1] : m.M ? m.M.getBaseColorFactor() : [.7, .7, .7, 1], x = i * 8 % S, y = H + 8 * Math.floor(i * 8 / S); m.cell = [x + 4, y + 4, 0, 0]; const px = Buffer.alloc(256); for (let q = 0; q < 64; q++) px.set([srgb(f[0]), srgb(f[1]), srgb(f[2]), pt ? 255 : 128], q * 4); blit(px, x, y, 8, 8); });
  // —— 几何合并
  const V = { p: [], n: [], u: [], m: [] };
  for (const { p, W, M, nm } of T) {
    unw(p); const P = p.getAttribute('POSITION'), N = p.getAttribute('NORMAL'), U = p.getAttribute('TEXCOORD_0'), I = p.getIndices(), n = I ? I.getCount() : P.getCount(), at = mats.get(M), g = (a, i) => a.getElement(i, []);
    const blend = M && M.getAlphaMode() === 'BLEND' && M.getBaseColorFactor()[3] < .95 || /glass|vitre|void_glass/i.test(nm) && !/rim|light/i.test(nm), lampM = c.lamp ? c.lamp.test(nm) : /light|lamp|optic|phare/i.test(nm) && !/interior/i.test(nm);
    const kind = lampM ? 160 : blend ? 255 : 0, paint = c.paint && nm && c.paint.test(nm) ? 255 : 0, ro = blend ? 12 : Math.round(255 * Math.max(.12, Math.min(1, paint ? .28 : (M ? M.getRoughnessFactor() : .7) * (M && M.getMetallicRoughnessTexture() ? .7 : 1)))), me = blend ? 0 : Math.round(255 * (M && !M.getMetallicRoughnessTexture() ? Math.min(.9, M.getMetallicFactor()) * (paint ? .3 : 1) : .05));
    const det = W[0] * (W[5] * W[10] - W[6] * W[9]) - W[4] * (W[1] * W[10] - W[2] * W[9]) + W[8] * (W[1] * W[6] - W[2] * W[5]);
    for (let t = 0; t < n; t += 3) {
      const id = [0, 1, 2].map((k) => (I ? I.getScalar(t + k) : t + k)); if (det < 0) id.reverse();
      const q = id.map((i) => { const a = g(P, i); return [W[0] * a[0] + W[4] * a[1] + W[8] * a[2] + W[12], W[1] * a[0] + W[5] * a[1] + W[9] * a[2] + W[13], W[2] * a[0] + W[6] * a[1] + W[10] * a[2] + W[14]]; });
      const e1 = q[1].map((v, i) => v - q[0][i]), e2 = q[2].map((v, i) => v - q[0][i]), fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      let uv = U && at.cell[2] ? id.map((i) => g(U, i)) : null; if (uv) { const fu = Math.floor(Math.min(...uv.map((u) => u[0])) + 1e-4), fv = Math.floor(Math.min(...uv.map((u) => u[1])) + 1e-4); uv = uv.map((u) => [Math.min(1, Math.max(0, u[0] - fu)), Math.min(1, Math.max(0, u[1] - fv))]); }
      id.forEach((i, k) => {
        let v = fn; if (N) { const a = g(N, i), s = det < 0 ? 1 : 1; v = [(W[0] * a[0] + W[4] * a[1] + W[8] * a[2]) * s, (W[1] * a[0] + W[5] * a[1] + W[9] * a[2]) * s, (W[2] * a[0] + W[6] * a[1] + W[10] * a[2]) * s]; }
        const l = Math.hypot(...v) || 1; V.p.push(...q[k]); V.n.push(v[0] / l, v[1] / l, v[2] / l);
        V.u.push((at.cell[0] + (uv ? uv[k][0] : 0) * at.cell[2]) / S, (at.cell[1] + (uv ? uv[k][1] : 0) * at.cell[3]) / S); V.m.push(ro, me, paint, kind);
      });
    }
  }
  function unw() {}
  // —— 归一：长轴 → z，落地，居中，按真实尺寸缩放
  const bb = () => { const a = [1e9, 1e9, 1e9], b = [-1e9, -1e9, -1e9]; for (let i = 0; i < V.p.length; i++) { a[i % 3] = Math.min(a[i % 3], V.p[i]); b[i % 3] = Math.max(b[i % 3], V.p[i]); } return [a, b]; };
  if (c.half) { const ax = /x/.test(c.half) ? 0 : 2, sg = c.half[0] === '-' ? -1 : 1, [a, b] = bb(), mid = (a[ax] + b[ax]) / 2, K = { p: [], n: [], u: [], m: [] }; for (let t = 0; t < V.p.length / 9; t++) if ((V.p[t * 9 + ax] + V.p[t * 9 + 3 + ax] + V.p[t * 9 + 6 + ax]) / 3 * sg > mid * sg) { K.p.push(...V.p.slice(t * 9, t * 9 + 9)); K.n.push(...V.n.slice(t * 9, t * 9 + 9)); K.u.push(...V.u.slice(t * 6, t * 6 + 6)); K.m.push(...V.m.slice(t * 12, t * 12 + 12)); } Object.assign(V, K); }
  let [a, b] = bb(); const alongX = !c.axis && !c.high && b[0] - a[0] > b[2] - a[2], yaw = ((c.yaw || 0) + (alongX ? 90 : 0)) * Math.PI / 180, cs = Math.cos(yaw), sn = Math.sin(yaw), rot = (A) => { for (let i = 0; i < A.length; i += 3) { const x = A[i], z = A[i + 2]; A[i] = x * cs - z * sn; A[i + 2] = x * sn + z * cs; } };
  rot(V.p); rot(V.n); [a, b] = bb(); const k = c.high ? c.high / (b[1] - a[1]) : c.len / (c.axis === 'x' ? b[0] - a[0] : b[2] - a[2]), ctr = [(a[0] + b[0]) / 2, a[1], (a[2] + b[2]) / 2]; for (let i = 0; i < V.p.length; i++) V.p[i] = (V.p[i] - ctr[i % 3]) * k;
  // —— 车轮范围内不上漆：由触地顶点推出轮位
  if (c.paint && !c.noWheel) { const hz = [], W = Math.max(...V.p.filter((_, i) => i % 3 === 0)); for (let i = 0; i < V.p.length; i += 3) if (V.p[i + 1] < .05 && Math.abs(V.p[i]) > W * .55) hz.push(V.p[i + 2]); for (const s of [-1, 1]) { const z = hz.filter((v) => v * s > 0); if (!z.length) continue; const cz = (Math.min(...z) + Math.max(...z)) / 2, r = c.wheel || .3; for (let t = 0; t < V.p.length / 9; t++) { let y = 0, q = 0; for (let k = 0; k < 3; k++) { y += V.p[t * 9 + k * 3 + 1] / 3; q += V.p[t * 9 + k * 3 + 2] / 3; } if (Math.hypot(y - r, q - cz) < r * .98) for (let k = 0; k < 3; k++) V.m[t * 12 + k * 4 + 2] = 0; } } }
  // —— 去重顶点 + LOD
  const map = new Map(), idx = [], F = { p: [], n: [], u: [], m: [] };
  for (let i = 0; i < V.p.length / 3; i++) { const key = [V.p[i * 3].toFixed(4), V.p[i * 3 + 1].toFixed(4), V.p[i * 3 + 2].toFixed(4), V.n[i * 3].toFixed(1), V.n[i * 3 + 1].toFixed(1), V.n[i * 3 + 2].toFixed(1), V.u[i * 2].toFixed(3), V.u[i * 2 + 1].toFixed(3), V.m[i * 4 + 2], V.m[i * 4 + 3]].join(); let j = map.get(key); if (j == null) { j = F.p.length / 3; map.set(key, j); F.p.push(...V.p.slice(i * 3, i * 3 + 3)); F.n.push(...V.n.slice(i * 3, i * 3 + 3)); F.u.push(V.u[i * 2], V.u[i * 2 + 1]); F.m.push(...V.m.slice(i * 4, i * 4 + 4)); } idx.push(j); }
  const tex = doc.createTexture(c.id).setMimeType('image/webp').setImage(new Uint8Array(await sharp(atlas, { raw: { width: S, height: S, channels: 4 } }).webp({ quality: 88, alphaQuality: 90, exact: true }).toBuffer())), mat = doc.createMaterial(c.id).setBaseColorTexture(tex).setRoughnessFactor(1).setMetallicFactor(0);
  const FP = new Float32Array(F.p), FA = new Float32Array(F.n.length / 3 * 6); for (let i = 0; i < FP.length / 3; i++) { FA.set([F.n[i * 3], F.n[i * 3 + 1], F.n[i * 3 + 2], F.u[i * 2], F.u[i * 2 + 1], F.m[i * 4 + 3] / 255], i * 6); }
  const got = []; c.tris.forEach((n, l) => {
    let I = new Uint32Array(idx); if (I.length / 3 > n) { I = MeshoptSimplifier.simplifyWithAttributes(I, FP, 3, FA, 6, [.3, .3, .3, l ? .6 : 2, l ? .6 : 2, .5], null, n * 3, l ? .12 : .02, l ? ['Permissive', 'Prune'] : ['Prune'])[0]; if (l && I.length / 3 > n * 1.6) I = MeshoptSimplifier.simplifySloppy(I, FP, 3, null, n * 3, .3)[0]; }
    const re = new Map(), O = { p: [], n: [], u: [], m: [] }, J = []; for (const i of I) { let j = re.get(i); if (j == null) { j = O.p.length / 3; re.set(i, j); O.p.push(...F.p.slice(i * 3, i * 3 + 3)); O.n.push(...F.n.slice(i * 3, i * 3 + 3)); O.u.push(...F.u.slice(i * 2, i * 2 + 2)); O.m.push(...F.m.slice(i * 4, i * 4 + 4)); } J.push(j); }
    const ac = (t, A) => doc.createAccessor().setType(t).setArray(A).setBuffer(buf), pr = doc.createPrimitive().setMaterial(mat).setIndices(ac('SCALAR', O.p.length / 3 < 65535 ? new Uint16Array(J) : new Uint32Array(J))).setAttribute('POSITION', ac('VEC3', new Float32Array(O.p))).setAttribute('NORMAL', ac('VEC3', new Float32Array(O.n))).setAttribute('TEXCOORD_0', ac('VEC2', new Float32Array(O.u))).setAttribute('_M', ac('VEC4', new Uint8Array(O.m)).setNormalized(true));
    scene.addChild(doc.createNode(`${c.id}#${l}`).setMesh(doc.createMesh(`${c.id}#${l}`).addPrimitive(pr))); got.push(J.length / 3); });
  console.log(c.id, 'src', idx.length / 3, 'lod', got.join('/'), 'size', b.map((v, i) => ((v - a[i]) * k).toFixed(2)).join('×'), 'mats', [...mats.values()].map((m) => m.nm + (m.M && c.paint && c.paint.test(m.nm) ? '®' : '')).join(',').slice(0, 90), 'tex', tex.getImage().length >> 10, 'KB');
}
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 14 }));
await io.write(out, doc); console.log('=>', out, fs.statSync(out).size >> 10, 'KB');
