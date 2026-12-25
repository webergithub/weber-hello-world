import * as THREE from 'three';
import { Builder } from './builder.js';
import { ST } from './facade.js';
import { deckProfile } from './terrain.js';
import { cap } from './buildings.js';
const M = ST.MOSQUE, LEAD = [138, 148, 156], WIN = 5.76;

export function minaret(B, x, y, z, h, r, balc, col) {
  B.box(x, y - 4, z, r * 2.9, h * .13 + 4, r * 2.9, col, ST.PLAIN);
  B.cyl(x, y + h * .13, z, r * 1.75, r, h * .07, 12, col, ST.PLAIN); const s0 = h * .20, s1 = h * .80;
  B.cyl(x, y + s0, z, r, r * .84, s1 - s0, 16, col, ST.PLAIN);
  for (let i = 0; i < balc; i++) { const by = y + s0 + (s1 - s0) * (balc === 1 ? .86 : .38 + .56 * i / (balc - 1)), R = r * 1.75; for (let k = 0; k < 4; k++) B.cyl(x, by - 1.5 + k * .37, z, r * (.98 + k * .19), r * (.98 + (k + 1) * .19), .37, 16, col, ST.PLAIN); B.cyl(x, by, z, R, R, .95, 16, [col[0] * 1.05, col[1] * 1.05, col[2] * 1.05], ST.PLAIN); B.cyl(x, by, z, R * .9, R * .9, .08, 16, col, ST.PLAIN, { cap: true }); }
  B.cyl(x, y + s1, z, r * .84, r * .80, h * .025, 16, col, ST.PLAIN); B.cyl(x, y + h * .825, z, r * 1.02, .06, h * .155, 16, LEAD, ST.LEAD); B.cyl(x, y + h * .978, z, .12, .05, h * .03, 6, [255, 210, 90], ST.GOLD); B.dome(x, y + h * .985, z, .26, .3, 8, 3, [255, 210, 90], { st: ST.GOLD });
}
const finial = (B, x, y, z, s) => { B.cyl(x, y - .1, z, .16 * s, .05 * s, 2.1 * s, 6, [255, 210, 90], ST.GOLD); B.dome(x, y + .45 * s, z, .36 * s, .4 * s, 8, 3, [255, 210, 90], { st: ST.GOLD }); };
function domeOn(B, x, y, z, r, o = {}) { const dh = o.dh != null ? o.dh : r * .3, c = o.col; if (dh) B.cyl(x, y, z, r * 1.04, r * 1.04, dh, o.seg || 24, c, r > 3.6 ? M : ST.PLAIN, { vmax: WIN, a0: o.a0, al: o.al, bays: o.bays || Math.round((o.al || 6.283) * r / 2.3), seed: 40 }); B.cyl(x, y + dh, z, r * 1.09, r * 1.02, r * .035 + .12, o.seg || 24, c, ST.PLAIN, { a0: o.a0, al: o.al }); B.dome(x, y + dh + .1, z, r, o.hy || r * .92, o.seg || 24, o.rings || 9, LEAD, { a0: o.a0, al: o.al }); if (o.fin) finial(B, x, y + dh + (o.hy || r * .92), z, o.fin); }

export function mosque(B, m, hf) {
  let { w, d, a } = m; if (d > w) { a += Math.PI / 2; [w, d] = [d, w]; }
  if (m.kind !== 'sofia' && Math.cos(a) * .476 + Math.sin(a) * .88 < 0) a += Math.PI;                                       // 局部 +x 指向礼拜朝向（东南 151°）
  const y = hf.base(m.x, m.z) + .1, hs = Math.round(Math.abs(m.x * 3 + m.z * 7)) % 5, col = m.kind === 'sofia' ? [208, 158, 132] : m.zh ? [206, 202, 192] : [[214, 206, 188], [198, 190, 174], [222, 218, 208], [206, 194, 168], [190, 184, 172]][hs];
  B.frame(m.x, y, m.z, a); if (m.kind === 'sofia') return sofia(B, m, w, d, col);
  const D = m.dome, R = D / 2, T = m.top;
  if (D < 12.5) {                                                                                                                  // 社区清真寺
    const hy = R * .92, dh = R * .32, yc = Math.max(5, T - hy - dh), por = Math.min(5, w * .22), bx = w - por; 
    B.box(por / 2, -3, 0, bx, yc * .82 + 3, d, col, M, { v0: -3, topColor: LEAD, seed: 20 }); B.box(por / 2, yc * .82, 0, D * 1.12, yc * .18, D * 1.12, col, ST.PLAIN, { topColor: LEAD }); domeOn(B, por / 2, yc, 0, R, { col, dh, fin: 1, seg: 28 });
    B.box(-bx / 2, -3, 0, por, yc * .55 + 3, d, col, M, { v0: -3, topColor: LEAD, seed: 60 }); const n = Math.max(2, Math.round(d / 5)); for (let i = 0; i < n; i++) domeOn(B, -bx / 2, yc * .55, (i + .5) / n * d - d / 2, Math.min(por, d / n) * .44, { col, seg: 14, rings: 5, dh: .25 });
    for (let i = 0; i < Math.max(1, m.n); i++) minaret(B, -bx / 2 + por * .2, 0, (i ? -1 : 1) * (d / 2 + 1.1), m.mh, 1.05, 1, col); return;
  }
  const S = m.court ? Math.min(d, w * .56) : Math.min(w, d * 1.15), hx = w / 2 - S / 2, hz = d, dh = D * .15, hy = R * .94, yc = T - hy - dh, yh = yc - R * .92, yw = Math.min(yh - 1.2, yc * .56), c2 = col;
  // 礼拜殿：外廊 → 主体 → 中央方座 → 半穹顶 → 主穹顶，逐级抬升
  B.box(hx, -4, 0, S, yw + 4, hz, c2, M, { v0: -4, topColor: LEAD, seed: 20 }); B.box(hx, yw, 0, S * .985, .7, hz * .985, c2, ST.PLAIN, { topColor: LEAD });
  B.box(hx, yw, 0, D * 1.1, yc - yw, D * 1.1, c2, M, { topColor: LEAD, seed: 30 });
  for (let k = 0; k < 4; k++) { const an = k * Math.PI / 2, cs = Math.round(Math.cos(an)), sn = Math.round(Math.sin(an)), r = R * .93, px = hx + cs * D * .55, pz = sn * D * .55;
    B.cyl(px, yw, pz, r * 1.05, r * 1.05, yh - yw, 26, c2, M, { a0: an - Math.PI / 2, al: Math.PI, vmax: WIN * Math.max(1, Math.round((yh - yw) / 5.2)), seed: 50 }); domeOn(B, px, yh, pz, r, { col: c2, dh: r * .22, hy: r * .80, a0: an - Math.PI / 2, al: Math.PI, seg: 26, rings: 8 });
    const lim = cs ? S / 2 : hz / 2; for (const t of [-1, 0, 1]) { const q = an + t * 1.02, er = Math.min(r * .42, Math.max(2, (lim - D * .55) * .55)), ex = px + Math.cos(q) * r * .86, ez = pz + Math.sin(q) * r * .86; if (Math.abs(ex - hx) + er > S / 2 + 1 || Math.abs(ez) + er > hz / 2 + 1) continue; domeOn(B, ex, yw + .6, ez, er, { col: c2, dh: er * .5, seg: 18, rings: 6 }); } }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const tx = hx + sx * D * .575, tz = sz * D * .575; B.cyl(tx, yw, tz, D * .085, D * .078, yc - yw + D * .09, 8, c2, ST.PLAIN); B.dome(tx, yc + D * .09, tz, D * .086, D * .10, 14, 5, LEAD); finial(B, tx, yc + D * .19, tz, .6);
    const qx = hx + sx * (S / 2 + D * .55) / 2 * .98, qz = sz * (hz / 2 + D * .55) / 2 * .98, qr = Math.min(S / 2 - D * .55, hz / 2 - D * .55) * .46; if (qr > 1.6) domeOn(B, qx, yw + .6, qz, qr, { col: c2, dh: qr * .5, seg: 20, rings: 7, fin: .6 });
  }
  domeOn(B, hx, yc, 0, R, { col: c2, dh, hy, seg: 48, rings: 14, fin: 2.2, bays: Math.max(20, Math.round(D * 1.2)) }); for (let k = 0; k < 16; k++) { const q = k / 16 * 6.283 + .2; B.box(hx + Math.cos(q) * R * 1.09, yc, Math.sin(q) * R * 1.09, .9, dh * .9, .9, c2, ST.PLAIN, { topColor: LEAD }); }
  for (const sz of [-1, 1]) { const gh = yw * .52, gd = Math.min(5, hz * .08); B.box(hx, -4, sz * (hz / 2 + gd / 2), S * .82, gh + 4, gd, c2, M, { v0: -4, topColor: LEAD, seed: 70 }); }
  // 庭院：一圈连拱小穹顶回廊 + 中央净手亭
  if (m.court) {
    const L = w - S, cx = -w / 2 + L / 2, ph = yw * .55, pd = Math.min(7, L * .16), n1 = Math.round(L / pd), n2 = Math.round(d / pd), o = { v0: -4, topColor: LEAD, seed: 90 };
    B.box(cx, -4, d / 2 - pd / 2, L, ph + 4, pd, c2, M, o); B.box(cx, -4, -d / 2 + pd / 2, L, ph + 4, pd, c2, M, o); B.box(-w / 2 + pd / 2, -4, 0, pd, ph + 4, d, c2, M, o); B.box(-w / 2 + L - pd / 2, -4, 0, pd, ph + 5.5, d, c2, M, o);
    for (let i = 0; i < n1; i++) for (const s of [-1, 1]) domeOn(B, -w / 2 + (i + .5) * L / n1, ph, s * (d / 2 - pd / 2), pd * .42, { col: c2, dh: .5, seg: 16, rings: 6 });
    for (let i = 1; i < n2 - 1; i++) { const z = (i + .5) * d / n2 - d / 2; domeOn(B, -w / 2 + pd / 2, ph, z, pd * .42, { col: c2, dh: .5, seg: 16, rings: 6 }); domeOn(B, -w / 2 + L - pd / 2, ph + 1.5, z, pd * .42, { col: c2, dh: .5, seg: 16, rings: 6 }); }
    B.quad([[-w / 2 + pd, .12, -d / 2 + pd], [-w / 2 + L - pd, .12, -d / 2 + pd], [-w / 2 + L - pd, .12, d / 2 - pd], [-w / 2 + pd, .12, d / 2 - pd]], [0, 1, 0], [226, 220, 208], [[0, 0], [L, 0], [L, d], [0, d]], 0, ST.FLAT);
    B.cyl(cx, 0, 0, 3.4, 3.4, 4.6, 6, c2, M, { vmax: WIN }); B.dome(cx, 4.7, 0, 3.7, 2.8, 18, 6, LEAD); B.box(-w / 2 + .6, -4, 0, 3.2, ph + 8, 6.5, c2, M, { v0: -4, topColor: LEAD }); domeOn(B, -w / 2 + .6, ph + 4, 0, 2.2, { col: c2, dh: .5, seg: 14, rings: 5, fin: .5 });
  }
  const mr = Math.max(1.3, m.mh * .031), q = [[w / 2 - S, 1], [w / 2 - S, -1], [w / 2, 1], [w / 2, -1], [-w / 2, 1], [-w / 2, -1]]; let L6 = m.n === 6 ? q : m.n === 4 ? (m.court && /leyman/.test(m.en || '') ? [q[0], q[1], q[4], q[5]] : q.slice(0, 4)) : q.slice(0, m.n);
  L6.forEach(([mx, s], i) => { const small = (m.n === 6 && i >= 4) || (m.n === 4 && /leyman/.test(m.en || '') && i >= 2); minaret(B, mx + (mx === w / 2 ? -mr : 0), 0, s * (d / 2 + mr * .9), small ? m.mh * .82 : m.mh, mr, small ? 2 : m.n === 1 ? 1 : 3, c2); });
}
function sofia(B, m, w, d, col) {
  const R = 15.6, T = 55.6, dh = 4.6, hy = 14.2, yc = T - hy - dh, stone = [214, 190, 168], o = { v0: -4, topColor: LEAD, seed: 30 }; w = Math.min(w, 86); d = Math.min(d, 74);
  B.box(0, -4, 0, w, 19, d, col, M, o); B.box(0, 15, 0, w * .92, 7, d * .62, col, M, { topColor: LEAD, seed: 40 }); B.box(0, 14, 0, 35, yc - 14, 35, col, M, { topColor: LEAD, seed: 50 });
  for (const s of [-1, 1]) { // 南北四座巨型扶壁
    for (const t of [-1, 1]) { B.box(t * 14.5, 0, s * (d / 2 - 9), 8.5, 33, 19, col, ST.PLAIN, { topColor: LEAD }); B.box(t * 14.5, 33, s * (d / 2 - 14), 7.6, 5, 9, col, ST.PLAIN, { topColor: LEAD }); B.dome(t * 14.5, 38, s * (d / 2 - 14), 2.9, 2.7, 14, 5, LEAD); }
    B.cyl(0, 22, s * 17.3, 13.4, 13.4, .1, 24, col, ST.PLAIN);
    const a0 = s > 0 ? -Math.PI / 2 : Math.PI / 2; B.cyl(s * 17, 14, 0, R * 1.03, R * 1.03, yc - R * .95 - 14 + 2, 30, col, M, { a0, al: Math.PI, vmax: WIN, seed: 60 }); domeOn(B, s * 17, yc - R * .95 + 2, 0, R, { col, dh: 2.6, hy: R * .74, a0, al: Math.PI, seg: 34, rings: 9 });
    for (const t of [-1, 1]) domeOn(B, s * 29, 21, t * 11, 6.2, { col, dh: 2, seg: 20, rings: 7 });
  }
  domeOn(B, 0, yc, 0, R, { col: stone, dh, hy, seg: 52, rings: 14, fin: 2.6, bays: 40 }); for (let k = 0; k < 40; k += 2) { const q = k / 40 * 6.283; B.box(Math.cos(q) * R * 1.07, yc, Math.sin(q) * R * 1.07, .9, dh * .9, .9, stone, ST.PLAIN, { topColor: LEAD }); }
  B.box(-w / 2 - 4, -4, 0, 9, 14, d * .86, col, M, o); const mc = [218, 208, 192]; [[-1, 1, 2.6, mc], [-1, -1, 2.6, mc], [1, 1, 2.0, [186, 112, 86]], [1, -1, 2.1, mc]].forEach(([a, b, r, c]) => minaret(B, a * (w / 2 + 1), 0, b * (d / 2 + 1), 60, r, 1, c));
  for (const [x, z, r] of [[-20, 52, 5.5], [2, 55, 6.5], [22, 52, 5]]) { B.cyl(x, -4, z, r * 1.1, r * 1.1, 12, 8, [208, 200, 186], M, { v0: -4 }); domeOn(B, x, 8, z, r, { col: stone, dh: 1, seg: 20, rings: 7, fin: .7 }); }
}
export function galata(B, x, z, hf) {
  B.frame(x, hf.base(x, z), z); const c = [196, 178, 150], c2 = [206, 192, 168]; B.cyl(0, -4, 0, 10.4, 10.2, 5.4, 40, c, ST.PLAIN, { cap: true, capStyle: ST.FLAT }); B.cyl(0, 1.4, 0, 8.4, 8.0, 34, 48, c, ST.TOWER, { bays: 14, seed: 20 });
  B.cyl(0, 35.4, 0, 8.5, 8.5, .9, 48, c2, ST.PLAIN); B.cyl(0, 36.3, 0, 7.9, 7.9, 6, 48, c, M, { vmax: WIN, bays: 14, seed: 30 }); B.cyl(0, 42.3, 0, 8.1, 9.5, 1, 48, c2, ST.PLAIN); B.cyl(0, 43.3, 0, 9.5, 9.5, .12, 48, c2, ST.PLAIN, { cap: true }); for (let i = 0; i < 48; i++) { const a = i / 48 * 6.283; B.box(Math.cos(a) * 9.3, 43.4, Math.sin(a) * 9.3, .09, 1.1, .09, [60, 60, 62], ST.METAL); } B.cyl(0, 44.4, 0, 9.36, 9.36, .09, 48, [60, 60, 62], ST.METAL);
  B.cyl(0, 43.3, 0, 7.3, 7.3, 5.6, 48, c, M, { vmax: WIN, bays: 12, seed: 40 }); B.cyl(0, 48.9, 0, 7.9, 7.9, .5, 48, c2, ST.PLAIN); B.cyl(0, 49.4, 0, 8.3, .4, 12.6, 48, [116, 126, 134], ST.LEAD, { bays: 40 }); finial(B, 0, 61.8, 0, 2.2);
}
function obelisks(B, l, hf) {
  B.frame(l.p[0], hf.base(...l.p), l.p[1], .28);
  if (l.type === 'obelisk') { B.box(0, -2, 0, 4.4, 2.6, 4.4, [190, 184, 172]); B.box(0, .6, 0, 3.1, 3.0, 3.1, [214, 208, 194]); for (const s of [-1, 1]) for (const t of [-1, 1]) B.box(s * .95, 3.6, t * .95, .5, .5, .5, [90, 76, 52], ST.METAL); B.cyl(0, 4.1, 0, 1.65, 1.15, 17.6, 4, [196, 146, 128], ST.PLAIN, { a0: Math.PI / 4 }); B.cyl(0, 21.7, 0, 1.15, .02, 1.7, 4, [196, 146, 128], ST.PLAIN, { a0: Math.PI / 4 }); }
  if (l.type === 'walled') { B.box(0, -2, 0, 4.6, 4, 4.6, [180, 172, 158]); B.cyl(0, 2, 0, 2.1, 1.15, 30, 4, [186, 172, 148], ST.STONE + 0, { a0: Math.PI / 4, bays: 4, v0: 0, vmax: .3 }); }
  if (l.type === 'serpent') { B.cyl(0, -2, 0, 1.6, 1.6, 2.4, 16, [170, 164, 150], ST.PLAIN, { cap: true }); B.cyl(0, .4, 0, .5, .36, 5.4, 12, [84, 104, 88], ST.METAL); }
  if (l.type === 'fountain') { B.cyl(0, -2, 0, 6.4, 6.4, 3, 8, [220, 216, 206], ST.PLAIN, { cap: true, capStyle: ST.FLAT }); for (let i = 0; i < 8; i++) { const a = i / 8 * 6.283; B.cyl(Math.cos(a) * 4.7, 1, Math.sin(a) * 4.7, .32, .28, 4, 12, [64, 92, 84], ST.METAL); } B.cyl(0, 5, 0, 5.3, 5.4, 1.3, 8, [224, 220, 210], ST.PLAIN, { cap: true }); B.dome(0, 6.3, 0, 4.7, 3.7, 32, 9, [92, 142, 128]); finial(B, 0, 10, 0, 1); }
}
/** 可通行桥：桥面、人行道、护栏、桥墩；加拉塔大桥下层有餐厅带 */
function bridge(B, b, hf, idx) {
  const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], L = Math.hypot(dx, dz), a = Math.atan2(dz, dx), hw = b.w / 2, n = Math.ceil(L / 6), y = (s) => deckProfile(b, s / L, hf) + .06; B.frame(b.a[0], 0, b.a[1], a);
  for (let i = 0; i < n; i++) {
    const s0 = i * L / n, s1 = (i + 1) * L / n, y0 = y(s0), y1 = y(s1), q = (z0, z1, dy, c, st, N) => B.quad([[s0, y0 + dy, z0], [s1, y1 + dy, z0], [s1, y1 + dy, z1], [s0, y0 + dy, z1]], N, c, [[z0, s0], [z0, s1], [z1, s1], [z1, s0]], hw, st);
    q(-hw, hw, 0, [255, 255, 255], ST.DECK, [0, 1, 0]); q(-hw, hw, -1.1, [120, 116, 108], ST.PLAIN, [0, -1, 0]);
    for (const s of [-1, 1]) { const z = s * hw, f = (yb, yt, c, st) => B.quad([[s0, y0 + yb, z], [s1, y1 + yb, z], [s1, y1 + yt, z], [s0, y0 + yt, z]], [0, 0, s], c, [[s0 / 2.6, 0], [s1 / 2.6, 0], [s1 / 2.6, 1], [s0 / 2.6, 1]], 9, st); f(-1.1, .1, [176, 170, 158], ST.PLAIN); const rl = (h, t) => { B.quad([[s0, y0 + h, z], [s1, y1 + h, z], [s1, y1 + h + t, z], [s0, y0 + h + t, z]], [0, 0, s], [58, 74, 86], [[0, 0], [1, 0], [1, 1], [0, 1]], 9, ST.METAL); B.quad([[s0, y0 + h, z], [s1, y1 + h, z], [s1, y1 + h + t, z], [s0, y0 + h + t, z]], [0, 0, -s], [58, 74, 86], [[0, 0], [1, 0], [1, 1], [0, 1]], 9, ST.METAL); }; rl(1.05, .09); rl(.6, .04); rl(.3, .04); for (let k = 0; k < 3; k++) { const sx = s0 + (k + .5) * (s1 - s0) / 3; B.box(sx, y(sx), z, .08, 1.1, .08, [58, 74, 86], ST.METAL); } }
    if (i % 5 === 2 && y0 > 3.2) { B.box((s0 + s1) / 2, -3, 0, 3, y0 + 1.8, b.w * .82, [156, 150, 138]); }
    if (idx === 0 && y0 > 5 && Math.abs((s0 + s1) / 2 - L / 2) > 45) for (const s of [-1, 1]) { B.box((s0 + s1) / 2, 1.5, s * (hw - 4), s1 - s0, y0 - 3.4, 6, [214, 206, 190], ST.HOUSE, { v0: 0, H: 12, seed: [1, 7, 13, 24, 30][i % 5], bay: 1.6, top: false }); B.box((s0 + s1) / 2, 1.1, s * (hw - 3), s1 - s0, .4, 8, [150, 146, 138], ST.PLAIN); }
  }
  if (idx === 0) for (const s of [-1, 1]) for (const t of [-1, 1]) { const x = L / 2 + s * 40, z = t * (hw - 1.4); B.box(x, 0, z, 6, y(x) + 9, 5, [70, 110, 128], ST.GLASS, { seed: 50, topColor: [90, 100, 106] }); }
}
function walls(B, meta, hf) {
  B.m = null; const c = [188, 172, 146];
  for (const w of meta.walls) for (let i = 0; i + 1 < w.length; i++) { const [p, q] = [w[i], w[i + 1]], L = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(L / 6)); for (let k = 0; k < n; k++) { const s = L / n, u = (k + .5) / n, x = p[0] + (q[0] - p[0]) * u, z = p[1] + (q[1] - p[1]) * u, y = hf.base(x, z), a = Math.atan2(q[1] - p[1], q[0] - p[0]); B.frame(x, y, z, a); B.box(0, -2, 0, s + .5, 10.4, 2.0, c, ST.STONE, { v0: 900, bay: 2.6 }); for (let j = 0; j < 3; j++) B.box((j - 1) * s / 3, 8.4, .7, s / 6, 1.2, .55, c); } }
  for (const t of meta.towers) { B.frame(t[0], hf.base(...t), t[1], .3); B.box(0, -3, 0, 6.6, 16, 6.6, c, ST.TOWER, { v0: -3 }); for (let k = 0; k < 12; k++) { const s = Math.floor(k / 4) % 3 - 1; void s; const e = [[-2.8, 3], [-.9, 3], [.9, 3], [2.8, 3], [-2.8, -3], [-.9, -3], [.9, -3], [2.8, -3], [3, -1], [3, 1], [-3, -1], [-3, 1]][k]; B.box(e[0], 13, e[1], .9, 1.2, .9, c); } }
}
function maiden(B, p) { B.frame(p[0], 0, p[1], .4); B.cyl(0, -6, 0, 24, 22, 8, 20, [168, 160, 146], ST.PLAIN, { cap: true, capStyle: ST.FLAT }); B.box(-4, 2, 0, 22, 8, 17, [228, 218, 198], ST.PALACE, { seed: 90, topColor: [168, 100, 76], topStyle: ST.TILE }); B.box(7, 2, 0, 8.5, 17, 8.5, [234, 226, 208], M, { seed: 20 }); B.box(7, 19, 0, 10, .6, 10, [214, 206, 190]); B.cyl(7, 19.6, 0, 3.4, 3.2, 5, 8, [234, 226, 208], M, { vmax: WIN }); B.dome(7, 24.6, 0, 3.9, 3.6, 18, 7, LEAD); B.cyl(7, 28, 0, .15, .05, 9, 6, [220, 220, 220], ST.METAL); }
function bosphorus(B, l, hf) {
  const [ax, az] = l.p, [bx, bz] = l.q, L0 = Math.hypot(bx - ax, bz - az), a = Math.atan2(bz - az, bx - ax), L = 1074, H = 64, T = 165, s = [176, 186, 194], ap = 250; B.frame((ax + bx) / 2, 0, (az + bz) / 2, a); void L0; void hf;
  for (const e of [-1, 1]) { for (const t of [-1, 1]) B.cyl(e * L / 2, -4, t * 14.5, 3.7, 2.9, T + 4, 4, s, ST.METAL, { a0: Math.PI / 4 }); for (const y of [H - 5, 108, T - 6]) B.box(e * L / 2, y, 0, 4.4, 5, 29, s, ST.METAL); }
  B.box(0, H - 3, 0, L + ap * 2, 3, 28, [150, 158, 164], ST.METAL, { bottom: true, topColor: [70, 71, 74] }); for (const t of [-1, 1]) B.box(0, H, t * 13.6, L + ap * 2, 1.1, .5, [200, 206, 210], ST.METAL); B.box(0, H, 0, L + ap * 2, .9, .7, [200, 206, 210], ST.METAL);
  for (let i = 0; i <= 5; i++) for (const e of [-1, 1]) B.box(e * (L / 2 + 40 + i * 40), 0, 0, 3, H - 3, 20, [184, 182, 176]);
  const N = 72, cy = (u) => H + 5 + (T - H - 6) * u * u; for (const t of [-1, 1]) { const z = t * 14; for (let i = 0; i < N; i++) { const u0 = i / N * 2 - 1, u1 = (i + 1) / N * 2 - 1; seg(B, [u0 * L / 2, cy(u0), z], [u1 * L / 2, cy(u1), z], .42, s); B.box((u0 + u1) / 2 * L / 2, H, z, .16, Math.max(.5, cy((u0 + u1) / 2) - H), .16, s, ST.METAL, { top: false }); } for (const e of [-1, 1]) seg(B, [e * L / 2, T - 1, z], [e * (L / 2 + ap), H, z], .42, s); }
}
function seg(B, p, q, r, c) { const n = 5, dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy), ux = -dy / l, uy = dx / l; let e0 = null; for (let k = 0; k <= n; k++) { const a = k / n * 6.283, cs = Math.cos(a), sn = Math.sin(a), nx = ux * cs, ny = uy * cs, e = [B.v(p[0] + nx * r, p[1] + ny * r, p[2] + sn * r, nx, ny, sn, c, 0, 0, 0, ST.METAL), B.v(q[0] + nx * r, q[1] + ny * r, q[2] + sn * r, nx, ny, sn, c, 0, 0, 0, ST.METAL)]; if (e0) { B.tri(e0[0], e[0], e[1]); B.tri(e0[0], e[1], e0[1]); } e0 = e; } }
function dolmabahce(B, l) { B.frame(l.p[0], 0, l.p[1], -.62); const c = [236, 228, 210]; B.box(0, -2, 0, 285, 4, 34, [206, 200, 188]); B.box(-85, 2, -2, 110, 14, 26, c, ST.PALACE, { seed: 80, topColor: LEAD, topStyle: ST.LEAD }); B.box(85, 2, -2, 110, 14, 26, c, ST.PALACE, { seed: 80, topColor: LEAD, topStyle: ST.LEAD }); B.box(0, 2, -4, 58, 26, 40, c, ST.PALACE, { seed: 80, topColor: LEAD, topStyle: ST.LEAD }); B.box(0, 28, -4, 40, 6, 28, c, ST.PLAIN, { topColor: LEAD, topStyle: ST.LEAD }); }
/** 轨道：道床 + 钢轨 */
function rails(B, meta, hf, bridges) {
  B.m = null; for (const t of meta.transit) { if (t.under || !/tram|nostalgic/.test(t.kind)) continue; const P = resample(t.pts, 5), tracks = t.kind === 'tram' ? [-1.65, 1.65] : [0];
    for (let i = 0; i + 1 < P.length; i++) { const [p, q] = [P[i], P[i + 1]], dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l, nz = dx / l, st = (o0, o1, h, c, s) => { const c4 = [[p, o0], [q, o0], [q, o1], [p, o1]].map(([r, o]) => { const x = r[0] + nx * o, z = r[1] + nz * o; return [x, ground(x, z, hf, bridges) + h, z]; }); B.quad(c4, [0, 1, 0], c, [[0, 0], [l, 0], [l, o1 - o0], [0, o1 - o0]], 0, s); };
      for (const k of tracks) { st(k - 1.25, k + 1.25, .035, [150, 146, 138], ST.FLAT); for (const r of [-.72, .72]) st(k + r - .05, k + r + .05, .06, [130, 132, 136], ST.METAL); } } }
}
export const ground = (x, z, hf, bridges) => { for (const b of bridges || []) { const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], L = Math.hypot(dx, dz), s = ((x - b.a[0]) * dx + (z - b.a[1]) * dz) / L, t = Math.abs((-(x - b.a[0]) * dz + (z - b.a[1]) * dx) / L); if (s > -1 && s < L + 1 && t < b.w / 2 + 1) return deckProfile(b, s / L, hf) + .06; } return hf.base(x, z); };
export function resample(pts, st) { const o = [pts[0]]; for (let i = 0; i + 1 < pts.length; i++) { const p = pts[i], q = pts[i + 1], n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / st)); for (let k = 1; k <= n; k++) o.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]); } return o; }

export function districtLandmarks(meta, hf, add) {
  let B = new Builder(); const flush = (x, z) => { const g = B.geometry(); if (g) add(g, x, z); B = new Builder(); };
  for (const m of meta.mosques) { mosque(B, m, hf); if (m.zh || B.i.length > 120000) flush(m.x, m.z); } flush();
  for (const l of meta.landmarks) { if (l.type === 'galata') galata(B, l.p[0], l.p[1], hf); else obelisks(B, l, hf); } flush();
  (meta.bridges || []).forEach((b, i) => { bridge(B, b, hf, i); flush(); }); walls(B, meta, hf); flush(); rails(B, meta, hf, meta.bridges); flush();
  for (const l of meta.far || []) { if (l.type === 'maiden') maiden(B, l.p); if (l.type === 'bosphorus') bosphorus(B, l, hf); if (l.type === 'dolmabahce') dolmabahce(B, l); flush(); }
  for (const f of meta.farMosques || []) { const D = Math.min(18, Math.min(f[2], f[3]) * .6); if (D < 5) continue; mosque(B, { x: f[0], z: f[1], w: f[2], d: f[3], a: f[4], dome: Math.min(D, 12.4), top: 7 + D * .95, n: D > 12 ? 2 : 1, mh: 18 + D * 1.3 }, hf); if (B.i.length > 200000) flush(); } flush();
}
void THREE; void cap;
