/* CityTwin · 拟真人物：放样曲面身体 + 肘/膝关节步态。原点在双脚，面朝 +Z，身高约 1.76m */
window.CTHuman = function (R, getCam) {
  'use strict';
  /* 写实人物（Microsoft Rocketbox 蒙皮模型 + 动作捕捉）；资源未就绪时退回下面的程序化人物 */
  const E = window.CTEngine, ids = () => (E ? Object.keys(E.assets.people).sort() : []);
  function real(p, phase) {
    const L = ids(); if (!L.length) return null;
    const id = p.id && L.includes(p.id) ? p.id : L[Math.floor(phase * 1e4) % L.length], P = E.makePerson(id); if (!P) return null;
    const grp = new THREE.Group(), head = new THREE.Group(); grp.add(P.obj);
    grp.userData.human = { P, head, real: true, phase, last: null, id };
    return grp;
  }
  let cache = new Map(), mat = null;
  const reset = () => { cache = new Map(); mat = null; };
  /** 放样：rings = [y, rx, rz, cz, cx]，椭圆截面沿 y 连成光滑曲面 */
  function loft(o, rings, color, n = 16, warp) {
    const c = new THREE.Color(color), b = o.p.length / 3;
    rings.forEach(([y, rx, rz, cz = 0, cx = 0]) => {
      for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2, v = [cx + Math.cos(a) * rx, y, cz + Math.sin(a) * rz];
        if (warp) warp(v, a);
        o.p.push(...v); o.c.push(c.r, c.g, c.b);
      }
    });
    for (let j = 0; j + 1 < rings.length; j++) for (let i = 0; i < n; i++) {
      const p = b + j * n + i, q = b + j * n + (i + 1) % n, up = rings[j + 1][0] > rings[j][0];
      if (up) o.i.push(p, p + n, q, q, p + n, q + n); else o.i.push(p, q, p + n, q, q + n, p + n);
    }
    for (const [j, top] of [[0, rings[0][0] > rings[rings.length - 1][0]], [rings.length - 1, rings[0][0] < rings[rings.length - 1][0]]]) {
      const r = rings[j], m = o.p.length / 3; o.p.push(r[4] || 0, r[0], r[3] || 0); o.c.push(c.r, c.g, c.b);
      for (let i = 0; i < n; i++) { const p = b + j * n + i, q = b + j * n + (i + 1) % n; if (top) o.i.push(m, q, p); else o.i.push(m, p, q); }
    }
  }
  const ball = (o, x, y, z, rx, ry, rz, color, n = 10) => { const k = 6, r = []; for (let j = 0; j <= k; j++) { const a = -Math.PI / 2 + Math.PI * j / k; r.push([y + Math.sin(a) * ry, Math.max(1e-4, Math.cos(a)) * rx, Math.max(1e-4, Math.cos(a)) * rz, z, x]); } loft(o, r, color, n); };
  function build(f) {
    const o = { p: [], c: [], i: [] }; f(o);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(o.c, 3)); g.setIndex(o.i); g.computeVertexNormals();
    return g;
  }
  const shade = (hex, k) => ((Math.min(255, (hex >> 16 & 255) * k) << 16) | (Math.min(255, (hex >> 8 & 255) * k) << 8) | Math.min(255, (hex & 255) * k));

  function parts(p) {
    const key = [p.skin, p.shirt, p.pants, p.hair].join();
    if (cache.has(key)) return cache.get(key);
    const v = (p.shirt * 7 + p.hair * 3 + p.pants) >>> 0, long = v % 3 !== 0, longHair = v % 4 === 1, jacket = v % 5 < 2, sleeve = long ? p.shirt : p.skin, shoe = [0x2a2c31, 0xd8d8d4, 0x5a4030][v % 3], lip = shade(p.skin, 0.78);
    const g = {
      torso: build((o) => {
        loft(o, [[0.885, .162, .112], [0.93, .170, .117], [1.0, .166, .114], [1.08, .152, .103], [1.17, .156, .104, .002], [1.27, .176, .114, .006], [1.36, .190, .117, .004], [1.42, .186, .108], [1.462, .150, .090, -.004], [1.492, .088, .072, -.004], [1.512, .064, .064]], p.shirt, 20);
        loft(o, [[0.875, .158, .108], [0.935, .164, .112]], shade(p.pants, 0.8), 18);
        loft(o, [[1.47, .058, .058, -.002], [1.53, .050, .053], [1.585, .050, .054, .004]], p.skin, 14);
        loft(o, [[1.488, .072, .070, -.004], [1.525, .066, .066, -.004], [1.53, .058, .060, -.004]], shade(p.shirt, 1.18), 16);
        if (jacket) { loft(o, [[0.90, .010, .006, .116], [1.10, .010, .006, .108], [1.30, .010, .006, .121], [1.44, .010, .006, .098]], shade(p.shirt, 0.55), 6); for (const s of [-1, 1]) loft(o, [[0.99, .042, .006, .110, s * .085], [1.06, .042, .006, .101, s * .085]], shade(p.shirt, 0.78), 8); }
      }),
      head: build((o) => {
        loft(o, [[1.548, .026, .034, .026], [1.560, .046, .056, .024], [1.585, .061, .074, .016], [1.62, .070, .087, .008], [1.665, .0755, .095, .002], [1.71, .0765, .097, -.002], [1.75, .071, .091, -.006], [1.782, .052, .068, -.009], [1.798, .024, .034, -.010]], p.skin, 20);
        loft(o, longHair ? [[1.50, .070, .040, -.070], [1.58, .088, .066, -.048], [1.66, .088, .100, -.010], [1.72, .087, .105, -.008], [1.765, .078, .096, -.010], [1.800, .052, .068, -.012], [1.815, .020, .028, -.012]] : [[1.625, .076, .080, -.022], [1.665, .083, .100, -.010], [1.72, .084, .103, -.008], [1.765, .076, .095, -.010], [1.798, .052, .068, -.012], [1.813, .020, .028, -.012]], p.hair, 20,
          (q, a) => { const f = Math.max(0, Math.sin(a)); if (q[1] < 1.76) { q[1] = Math.min(1.768, q[1] + f * (longHair ? .20 : .12)); if (f > .3) q[2] -= f * .003; } });
        ball(o, 0, 1.655, .098, .0125, .022, .017, p.skin, 8); ball(o, 0, 1.643, .106, .016, .010, .011, shade(p.skin, 0.97), 8);
        for (const s of [-1, 1]) { ball(o, s * .0785, 1.665, -.006, .010, .026, .017, shade(p.skin, 0.94), 8); ball(o, s * .031, 1.683, .0845, .0135, .0085, .008, 0xf4f1ea, 8); ball(o, s * .031, 1.683, .0905, .0062, .0066, .0045, 0x2a2018, 8); ball(o, s * .032, 1.703, .0885, .018, .0038, .006, shade(p.hair, 0.8), 8); }
        ball(o, 0, 1.612, .0885, .023, .0055, .008, lip, 8);
      }),
      upper: build((o) => loft(o, [[.030, .034, .036], [.012, .050, .052], [-.05, .054, .054], [-.16, .048, .048], [-.285, .041, .042]], p.shirt, 14)),
      fore: build((o) => { loft(o, [[.02, .036, .036], [-.01, .041, .041], [-.09, .041, .042], [-.225, .030, .032]], sleeve, 12); if (long) loft(o, [[-.215, .035, .037], [-.24, .034, .036]], shade(p.shirt, 0.82), 12); loft(o, [[-.22, .024, .027], [-.255, .024, .030, .002], [-.30, .021, .041, .004], [-.345, .018, .038, .006], [-.385, .013, .026, .010], [-.40, .006, .012, .010]], p.skin, 12); ball(o, 0, -.295, .043, .010, .030, .012, p.skin, 8); }),
      thigh: build((o) => loft(o, [[.05, .060, .072], [.0, .082, .092], [-.10, .083, .090], [-.25, .070, .076], [-.40, .059, .064, .004], [-.44, .054, .058, .004]], p.pants, 16)),
      shin: build((o) => { loft(o, [[.03, .050, .054, .004], [-.02, .058, .062, .004], [-.12, .057, .064, -.008], [-.26, .050, .054, -.006], [-.385, .050, .058]], p.pants, 14); loft(o, [[-.36, .038, .042], [-.40, .040, .050, .004], [-.43, .046, .085, .030], [-.455, .049, .125, .048], [-.470, .048, .130, .050]], shoe, 16); loft(o, [[-.466, .051, .134, .050], [-.488, .050, .132, .050]], shoe === 0xd8d8d4 ? 0xf0f0ee : 0x17181a, 16); }),
    };
    cache.set(key, g); return g;
  }
  function make(p) {
    const phase = R(0, Math.PI * 2), rp = real(p, phase); if (rp) return rp;
    mat = mat || new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, side: THREE.DoubleSide });
    const G = parts(p), grp = new THREE.Group(), bob = new THREE.Group(), mesh = (g) => { const m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = true; return m; };
    grp.add(bob);
    const torso = mesh(G.torso), head = new THREE.Group(); bob.add(torso, head); head.add(mesh(G.head));
    const limb = (x, y, a, b, len) => { const r = new THREE.Group(), j = new THREE.Group(); r.position.set(x, y, 0); r.add(mesh(a), j); j.position.y = -len; j.add(mesh(b)); bob.add(r); r.userData.j = j; return r; };
    const armL = limb(-0.205, 1.425, G.upper, G.fore, .285), armR = limb(0.205, 1.425, G.upper, G.fore, .285), legL = limb(-0.088, 0.915, G.thigh, G.shin, .425), legR = limb(0.088, 0.915, G.thigh, G.shin, .425);
    grp.userData.human = { bob, armL, armR, legL, legR, torso, head, phase };
    return grp;
  }
  /** speed01: 0 站立（呼吸、重心微移）→ 1 奔跑 */
  function animate(h, time, k, pose) {
    if (!h) return;
    if (h.real) { const dt = h.last == null ? .016 : Math.min(.1, Math.max(0, time - h.last)); h.last = time; E.animatePerson(h.P, dt, k, pose, getCam && getCam()); return; }
    const J = (l) => l.userData.j.rotation, ph = h.phase;
    if (k < 0.02) {
      const b = Math.sin(time * 1.5 + ph);
      h.bob.position.y = 0; h.torso.rotation.set(0, 0, 0); h.torso.scale.z = 1 + b * .008;
      h.armL.rotation.set(b * .03, 0, -.07); h.armR.rotation.set(-b * .03, 0, .07); J(h.armL).x = J(h.armR).x = -.16;
      h.legL.rotation.set(0, 0, -.025); h.legR.rotation.set(0, 0, .025); J(h.legL).x = J(h.legR).x = .02;
      h.head.rotation.y = Math.sin(time * .5 + ph) * .16; return;
    }
    const f = time * (5 + 5.5 * k) + ph, sw = .34 + .42 * k, s = Math.sin(f), c = Math.cos(f);
    h.legL.rotation.x = s * sw - .10 * k; h.legR.rotation.x = -s * sw - .10 * k;
    J(h.legL).x = .10 + Math.max(0, -c) * (.65 + .95 * k); J(h.legR).x = .10 + Math.max(0, c) * (.65 + .95 * k);
    h.armL.rotation.set(-s * sw * .85, 0, -.09); h.armR.rotation.set(s * sw * .85, 0, .09);
    J(h.armL).x = J(h.armR).x = -(.22 + 1.15 * k * k);
    h.bob.position.y = Math.abs(c) * .04 * (.4 + k) - .02;
    h.torso.rotation.x = .03 + .13 * k * k; h.torso.rotation.y = s * .07; h.head.rotation.y = 0; h.torso.scale.z = 1;
  }
  return { make, animate, reset, ids };
};
