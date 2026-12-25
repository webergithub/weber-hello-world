/* CityTwin · 真实地图城市适配层
 * 把统一地图资源（assets/maps）+ 引擎（lib/ct-engine.js）接到游戏规则上：藏点、碰撞、交通、物资、小地图底图。
 * 玩法始终在平面坐标 (x, z) 上运算，地形起伏由引擎在着色器里叠加，两者互不干扰。 */
window.CTMapCity = function (X) {
  'use strict';
  const E = window.CTEngine;
  const FILES = { istanbul: ['istanbul'], umraniye: ['istanbul', 'istanbul-umraniye'] };
  const INFO = { istanbul: { play: 'istanbul', zh: '伊斯坦布尔', en: 'Istanbul' }, umraniye: { play: 'istanbul-umraniye', zh: '于姆拉尼耶', en: 'Umraniye' } };
  let world = null, worldKey = null, loading = null, loadingKey = null;

  const V = ((document.currentScript || {}).src || '').split('?')[1], ver = V ? '?' + V : '';   // 部署时写入的版本号
  const script = (src) => new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = () => { s.remove(); no(new Error('load failed: ' + src)); };
    document.head.appendChild(s);
  });
  const autoQuality = () => {
    const q = localStorage.getItem('ct_quality');
    if (q === 'low' || q === 'medium' || q === 'high') return q;
    return /Android|iPhone|iPad|Mobile/.test(navigator.userAgent) || (navigator.hardwareConcurrency || 8) <= 4 ? 'medium' : 'high';
  };
  const pixelRatio = (q) => Math.min(window.devicePixelRatio || 1, { low: 1, medium: 1.25, high: 1.75 }[q]);

  /** 写实资产（人物/车辆/街具/树/实拍材质）。任一包失败只影响观感，不影响开局 */
  const got = {};
  async function assets(names, onp) {
    if (!window.CT_ASSET_MANIFEST) await script('assets/models/manifest.js' + ver);
    let n = 0;
    await Promise.all(names.map((k) => got[k] || (got[k] = (async () => {
      const m = window.CT_ASSET_MANIFEST[k]; await script('assets/models/' + m.file + (location.protocol === 'file:' ? '' : '?v=' + m.v));
    })().catch((e) => { delete got[k]; throw e; })).then(() => { if (onp) onp(++n / names.length); })));
    await E.loadAssets(window.CT_ASSETS);
  }
  const more = () => setTimeout(() => assets(['people2']).then(() => X.onPeople && X.onPeople(), () => {}), 1500);

  /** 下载资源并建好世界（可反复调用，同城复用） */
  function preload(key, onProgress) {
    if (worldKey === key) return Promise.resolve();
    if (loadingKey === key) return loading;
    loadingKey = key;
    loading = (loading || Promise.resolve()).catch(() => {}).then(async () => {
      if (worldKey === key) return;
      if (!window.CITY_MAP_MANIFEST) await script('assets/maps/manifest.js' + ver);
      for (const f of FILES[key]) {
        const m = window.CITY_MAP_MANIFEST[f];
        if (!(window.CITY_MAPS && window.CITY_MAPS[f])) await script('assets/maps/' + m.file + (location.protocol === 'file:' ? '' : '?v=' + m.v));
      }
      if (onProgress) onProgress(0.2);
      await assets(['surfaces', 'vehicles', 'props', 'nature', 'people'], onProgress && ((p) => onProgress(0.2 + p * 0.25))).then(more, (e) => console.warn('assets', e));
      if (onProgress) onProgress(0.45);
      if (world) { world.dispose(); world = null; worldKey = null; }
      const q = autoQuality(), w = new E.MapWorld(X.renderer, new THREE.Scene(), X.camera, q);
      THREE.ColorManagement.enabled = true;
      await w.load(window.CITY_MAPS, [INFO[key].play], onProgress && ((p) => onProgress(0.45 + p * 0.55)), INFO[key].play);
      world = w; worldKey = key;
    }).finally(() => { if (loadingKey === key) loadingKey = null; });
    return loading;
  }

  /* ---------- 平面几何 ---------- */
  function polyPush(ring, x, z, r) {            // 圆 vs 多边形：返回推出后的坐标或 null
    let inside = false, bd = 1e9, bx = 0, bz = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, az] = ring[j], [cx, cz] = ring[i];
      if ((cz > z) !== (az > z) && x < (ax - cx) * (z - cz) / (az - cz) + cx) inside = !inside;
      const s = X.distToSeg(x, z, ax, az, cx, cz);
      if (s.d < bd) { bd = s.d; bx = s.px; bz = s.pz; }
    }
    if (!inside && bd >= r) return null;
    let dx = inside ? bx - x : x - bx, dz = inside ? bz - z : z - bz;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    return [bx + dx * r, bz + dz * r];
  }
  const rectRing = (x, z, w, d, a) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
    const px = u * w / 2, pz = v * d / 2, c = Math.cos(a), s = Math.sin(a);
    return [x + px * c - pz * s, z + px * s + pz * c];
  });
  const circleRing = (x, z, r, n = 12) => Array.from({ length: n }, (_, i) => [x + Math.cos(i / n * 6.2832) * r, z + Math.sin(i / n * 6.2832) * r]);

  function generate(key, scene) {
    const { t, tSpot, R, pick, rng, shuffle, LANG, buildPath, pathPoint, dist2d } = X;
    const w = world, d = w.play, m = d.meta, info = INFO[key], B = m.bounds, g = new THREE.Group();
    w.attach(scene);
    const cx = (B.minX + B.maxX) / 2, cz = (B.minZ + B.maxZ) / 2;
    const nm = (zh, en) => (LANG === 'zh' ? zh : en);

    const city = {
      kind: 'real', map: w, cityKey: key, name: info.zh, bounds: B, cx, cz, group: g, version: d.pack.v,
      buildings: d.buildings, aabbs: [], circles: [], trees: [], spots: [], bikeStations: [],
      stations: [], railLines: [], vehicles: [], cars: [], npcs: [], transitStops: [], doors: [], shops: [], walkers: [], loot: [], driveCars: [],
      pond: null, fountain: null, tower: null, clouds: [], bridgeCorridors: [],
      streets: m.streets, trafficStreets: m.streets.filter((s) => s.major), parks: m.parks,
      landmarks: m.landmarks.filter((l) => l.zh),
      orbitR: 900, orbitH: 330, flyMul: 1.7, radarScale: 3.6, taxiPerM: 0.055, taxiStreets: m.streets.filter((s) => s.car),
      spawn: { ...m.spawn, yaw: key === 'istanbul' ? 3.35 : m.spawn.yaw }, bannedExtra: [], poiVisited: new Set(), airdrop: { state: 'wait', timer: R(50, 80) }, credit: m.credit,
    };

    /* ---- 碰撞体：真实轮廓 ---- */
    const poly = (ring) => {
      let x1 = 1e9, x2 = -1e9, z1 = 1e9, z2 = -1e9;
      ring.forEach(([x, z]) => { x1 = Math.min(x1, x); x2 = Math.max(x2, x); z1 = Math.min(z1, z); z2 = Math.max(z2, z); });
      city.aabbs.push({ x1, x2, z1, z2, poly: ring });
    };
    d.buildings.forEach((b) => poly(b.ring));
    m.mosques.forEach((q) => poly(rectRing(q.x, q.z, q.w + 0.4, q.d + 0.4, q.a)));
    m.towers.forEach((q) => poly(circleRing(q[0], q[1], 4)));
    m.walls.forEach((l) => { for (let i = 0; i + 1 < l.length; i++) { const [p, q] = [l[i], l[i + 1]]; poly(rectRing((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, Math.hypot(q[0] - p[0], q[1] - p[1]) + 0.4, 2.2, Math.atan2(q[1] - p[1], q[0] - p[0]))); } });
    m.landmarks.forEach((l) => { const r = { galata: 10.4, obelisk: 2.3, walled: 2.4, serpent: 1.4, fountain: 6 }[l.type]; if (r) poly(circleRing(l.p[0], l.p[1], r)); });
    d.trees = d.trees || w.trees(d);
    d.trees.forEach(([x, z, k, s]) => { city.circles.push({ x, z, r: 0.32 * s }); city.trees.push({ x, z, park: true }); });
    (d.parked || []).forEach(([x, z, a]) => { for (const s of [-1.1, 1.1]) city.circles.push({ x: x + Math.sin(a) * s, z: z + Math.cos(a) * s, r: 0.85 }); });
    { const cell = 12, h = new Map(); city.circles.forEach((c) => { const k = Math.floor(c.x / cell) + '|' + Math.floor(c.z / cell); (h.get(k) || h.set(k, []).get(k)).push(c); });
      city.circlesNear = (x, z) => { const o = [], i = Math.floor(x / cell), j = Math.floor(z / cell); for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) { const l = h.get((i + a) + '|' + (j + b)); if (l) o.push(...l); } return o; }; }

    /* ---- 海岸：除桥面外不可入水 ---- */
    const cd = d.cd || (d.cd = d.pack.grid('cd'));
    city.waterDist = (x, z) => cd.a[X.clamp(Math.floor((z - B.minZ) / m.cdRes), 0, cd.h - 1) * cd.w + X.clamp(Math.floor((x - B.minX) / m.cdRes), 0, cd.w - 1)];
    city.keepAshore = (x, z, r) => {
      const c = d.splat.coast(x, z);
      if (c > r) return [x, z];
      for (const b of m.bridges) {
        const dx = b.b[0] - b.a[0], dz = b.b[1] - b.a[1], L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L, s = (x - b.a[0]) * ux + (z - b.a[1]) * uz;
        let q = -(x - b.a[0]) * uz + (z - b.a[1]) * ux; const lim = b.w / 2 - 0.45;
        if (s > -2 && s < L + 2 && Math.abs(q) < b.w / 2 + 3) { q = X.clamp(q, -lim, lim); return [b.a[0] + ux * s - uz * q, b.a[1] + uz * s + ux * q]; }
      }
      const e = 1.5, gx = d.splat.coast(x + e, z) - d.splat.coast(x - e, z), gz = d.splat.coast(x, z + e) - d.splat.coast(x, z - e), l = Math.hypot(gx, gz);
      if (l < 0.05) return city.ashore(x, z);
      return [x + gx / l * (r - c), z + gz / l * (r - c)];
    };
    const free = (x, z, r = 1) => d.splat.coast(x, z) > 2 && !X.nearbyAabbs(city, x, z).some((b) => x > b.x1 - r && x < b.x2 + r && z > b.z1 - r && z < b.z2 + r && polyPush(b.poly || [[b.x1, b.z1], [b.x2, b.z1], [b.x2, b.z2], [b.x1, b.z2]], x, z, r));
    city.ashore = (x, z) => { for (let q = 0; q < 400; q += 3) for (let a = 0; a < 6.28; a += Math.max(0.2, 4 / (q + 1))) { const X1 = x + Math.cos(a) * q, Z1 = z + Math.sin(a) * q; if (X1 > B.minX && X1 < B.maxX && Z1 > B.minZ && Z1 < B.maxZ && d.splat.coast(X1, Z1) > 3) return [X1, Z1]; } return [m.spawn.x, m.spawn.z]; };
    city.polyPush = polyPush;

    /* ---- 道具（坐标全部来自资源包） ---- */
    const G3 = w.geos || (w.geos = {}), geo = (k, f) => G3[k] || (G3[k] = f());
    const put = (gm, x, z, a = 0) => { const o = new THREE.Mesh(gm, w.dyn); o.position.set(x, 0, z); o.rotation.y = a; o.castShadow = o.receiveShadow = true; g.add(o); return o; };
    const hi = E.assets.ready;                 // 写实街具由引擎批量摆放，这里只补碰撞
    const veh = (id, color, x = 0, z = 0, a = 0) => { const o = E.vehicle(id, color); o.position.set(x, 0, z); o.rotation.y = a; g.add(o); return o; };
    m.props.forEach(([k, x, z, a, half]) => { if (!hi || k === 'kiosk') put(geo(k, () => E.propGeo(k)), x, z, a); city.aabbs.push({ x1: x - half[0], x2: x + half[0], z1: z - half[1], z2: z + half[1] }); });
    m.bikes.forEach(([x, z]) => { if (!hi) put(geo('rack', () => E.propGeo('rack')), x, z + 0.8); city.bikeStations.push({ x, z }); });
    m.doors.forEach(([x, z]) => X.addDoor(city, g, x, z, 0));
    m.shops.forEach(([x, z]) => X.addShop(city, g, x, z, 0, false));
    m.spots.forEach(([x, z, prop]) => city.spots.push({ x, z, prop, label: tSpot(prop) }));
    const mk = m.landmarks.find((l) => l.en === 'Spice Bazaar'); city.market = mk ? { x: mk.p[0], z: mk.p[1] } : { x: m.shops[0][0], z: m.shops[0][1] };

    X.buildCollisionHash(city);

    /* ---- 公共交通：真实线位 ---- */
    const RAIL = { tram: 1, nostalgic: 1, metro: 1 };
    m.transit.forEach((ln) => {
      const path = buildPath(ln.pts), name = nm(ln.name, ln.en), rail = RAIL[ln.kind];
      const stops = ln.stops.map((s) => ({ s: s.s, x: s.x, z: s.z, lx: s.lx, lz: s.lz, name: s.name }));
      if (rail) city.railLines.push({ name, color: ln.color, pts: ln.pts, path, under: ln.under });
      stops.forEach((s) => {
        const p = pathPoint(path, s.s);
        if (rail) {
          const off = ln.kind === 'tram' ? 4.6 : ln.under ? 0 : 3, sx = s.x - p.dz * off, sz = s.z + p.dx * off;
          if (!city.stations.some((q) => q.name === s.name)) { city.stations.push({ id: ln.en + s.name, x: s.x, z: s.z, name: s.name }); const lb = X.makeTextSprite((ln.under ? 'Ⓜ ' : '🚋 ') + s.name); lb.position.set(sx, 6.2, sz); g.add(lb); }
          put(geo(ln.under ? 'metro' : 'stop', () => E.propGeo(ln.under ? 'metro' : 'stop')), sx, sz, Math.atan2(p.dx, p.dz));
          city.transitStops.push({ x: sx, z: sz, kind: 'train', waiters: [], respawn: R(2, 14) });
        } else {
          if (!hi || ln.kind === 'ferry') put(geo(ln.kind === 'ferry' ? 'pier' : 'stop', () => E.propGeo(ln.kind === 'ferry' ? 'pier' : 'stop')), s.lx, s.lz, Math.atan2(s.x - s.lx, s.z - s.lz));
          city.transitStops.push({ x: s.lx, z: s.lz, kind: ln.kind, waiters: [], respawn: R(4, 20) });
          if (ln.kind === 'ferry') { const lb = X.makeTextSprite('⛴ ' + s.name); lb.position.set(s.lx, 5.4, s.lz); g.add(lb); }
        }
      });
      const n = ln.kind === 'tram' ? (path.total > 2500 ? 4 : 2) : ln.kind === 'bus' ? 2 : 1, rgb = [1, 3, 5].map((i) => parseInt(ln.color.slice(i, i + 2), 16));
      for (let i = 0; i < n; i++) {
        const v = { kind: rail ? 'train' : ln.kind, line: name, color: ln.color, path, loop: false, stops, s: path.total * (i + 0.3) / n, dir: i % 2 ? -1 : 1, speed: 0, state: 'run', dwell: 0, curStop: null, riding: false, under: ln.under, yawOff: 0,
          cost: rail ? X.COST.train : ln.kind === 'bus' ? X.COST.bus : 2, maxSpeed: { tram: 16, nostalgic: 8, metro: 24, bus: 13, ferry: 11 }[ln.kind], accel: { tram: 4, nostalgic: 3, metro: 5, bus: 4, ferry: 1.6 }[ln.kind] };
        const mesh = new THREE.Group(); g.add(mesh); v.mesh = mesh;
        const part = (k, f, parent) => { const o = new THREE.Mesh(geo(k, f), w.dyn); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; (parent || mesh).add(o); return o; };
        if (ln.kind === 'tram' || ln.kind === 'metro') { v.cars = []; v.gap = hi ? 15.4 : 6.55; v.lane = ln.kind === 'tram' ? 1.65 : 0; if (hi) for (let c = 0; c < 2; c++) { const o = E.vehicle('tram', ln.color); mesh.add(o); v.cars.push(o); } else for (let c = 0; c < 5; c++) v.cars.push(part(`tram${ln.color}${c === 0 ? 1 : c === 4 ? -1 : 0}`, () => E.tramGeo(c === 0 ? 1 : c === 4 ? -1 : 0, rgb))); }
        else if (ln.kind === 'nostalgic') { if (hi) { const o = E.vehicle('nostalgic'); mesh.add(o); v.cars = [o]; } else v.cars = [part('nost', () => E.tramGeo(0, rgb, true))]; v.gap = 0; }
        else if (ln.kind === 'bus') { v.lane = 2.2; if (hi) mesh.add(E.vehicle('bus', ln.color)); else part('bus' + ln.color, () => E.busGeo(rgb)); }
        else { const o = part('ferry', E.ferryGeo); o.material = w.mat; v.onWater = true; }
        if (ln.under) mesh.visible = false;
        if (ln.kind === 'ferry') { v.state = 'dwell'; v.dwell = 6; v.s = 0; v.dir = 1; v.curStop = stops[0]; }
        city.vehicles.push(v);
      }
    });

    /* ---- 车流 / 可驾驶车辆 ---- */
    const cols = [[236, 236, 234], [28, 30, 33], [130, 134, 138], [150, 28, 26], [34, 62, 108], [250, 192, 24], [188, 192, 196]];
    const KIND = [['hatch', 0xe6e6e3], ['sedan', 0x1d1f22], ['compact', 0x868b90], ['punto', 0x8c1a1c], ['suv', 0x24416c], ['sedan', 0xf2b300], ['van', 0xe6e6e3]], DRIVE = [['punto', 0xc4241c], ['mini', 0x1c6fc4], ['suv', 0xf0f0ec]];
    const flow = (i) => (hi ? veh(...KIND[i]) : put(carG(i), 0, 0));
    const carG = (i) => geo('car' + i, () => E.carGeo(cols[i], i === 5 ? { taxi: 1 } : {}));
    m.loops.forEach((pts) => { const path = buildPath(pts), n = Math.max(2, Math.round(path.total / 230)); for (let i = 0; i < n; i++) city.cars.push({ mesh: flow(Math.floor(rng() * 7)), path, s: path.total * i / n, dir: 1, speed: R(8, 13), loop: true }); });
    m.cars.forEach(([x, z, a], i) => { const mesh = hi ? veh(...DRIVE[i % 3], x, z, a) : put(geo('drive' + (i % 3), () => E.carGeo([[214, 44, 36], [28, 110, 196], [240, 240, 236]][i % 3], { h: 1.36 })), x, z, a); city.driveCars.push({ mesh, x, z, h: a, speed: 0, driving: false }); });

    /* ---- 行人 ---- */
    const near = m.streets.filter((s) => s.len !== 0 && s.pts.length > 1 && !s.major);
    for (let i = 0; i < (w.qname === 'low' ? 14 : 34); i++) {
      const s = near[(i * 7) % Math.min(near.length, 150)], path = buildPath(s.pts), mesh = X.makeHuman(X.makeHumanPalette());
      mesh.scale.setScalar(R(0.92, 1.03)); scene.add(mesh);
      city.walkers.push({ mesh, path, s: R(0.1, 0.9) * path.total, dir: i % 3 === 0 ? -1 : 1, off: (s.car ? s.w / 2 + 1.2 : R(0, s.w / 3)) * (i % 2 ? 1 : -1), sp: R(1.1, 1.6) });
    }

    /* ---- 物资与空投（候选点来自资源包，种类与数量由 seed 决定） ---- */
    shuffle(m.loot.slice()).slice(0, 26).forEach(([x, z], i) => X.addLoot(city, x, z, i));
    city.drops = m.drops;
    X.computeAttrs(city);
    city.bannedExtra = X.RULES.cityBannedWords({ stations: m.transit.flatMap((l) => l.stops).map((s) => ({ name: s.name })), banned: ['istanbul', '伊斯坦布尔', 'umraniye', 'ümraniye', '于姆拉尼耶', 'galata', 'eminönü', 'eminonu', 'karaköy', 'karakoy', 'bosphorus', '博斯普鲁斯', 'golden horn', '金角湾', ...city.landmarks.flatMap((l) => [l.zh, l.en.toLowerCase()]), ...[...new Set(m.streets.map((s) => s.name.toLowerCase()))].filter((s) => s.length > 5)] });
    scene.add(g);
    city.baseMap = makeBaseMap(d);
    return city;
  }

  /** 小地图底图：直接由地图资源的距离场画出，海岸、路网与 3D 世界完全一致 */
  function makeBaseMap(d) {
    if (d.baseMap) return d.baseMap;
    const s = d.splat, im = s.tex.image, k = 1, W = Math.floor(s.w / k), H = Math.floor(s.h / k), c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d'), o = g.createImageData(W, H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const p = (j * k * s.w + i * k) * 4, q = (j * W + i) * 4, a = im.data;
      const col = a[p + 3] < 128 ? [38, 84, 128] : a[p] > 126 ? [112, 122, 134] : a[p + 1] > 128 ? [84, 90, 98] : a[p + 2] > 128 ? [52, 98, 66] : [44, 51, 60];
      o.data[q] = col[0]; o.data[q + 1] = col[1]; o.data[q + 2] = col[2]; o.data[q + 3] = 255;
    }
    g.putImageData(o, 0, 0);
    g.fillStyle = '#5a646f'; g.strokeStyle = '#8d97a3';
    const B = s.B, sc = 1 / (s.res * k);
    d.buildings.forEach((b) => { if (b.A < 60) return; g.beginPath(); b.ring.forEach((p, i) => (i ? g.lineTo((p[0] - B.minX) * sc, (p[1] - B.minZ) * sc) : g.moveTo((p[0] - B.minX) * sc, (p[1] - B.minZ) * sc))); g.fill(); });
    d.meta.bridges.forEach((b) => { g.lineWidth = b.w * sc; g.beginPath(); g.moveTo((b.a[0] - B.minX) * sc, (b.a[1] - B.minZ) * sc); g.lineTo((b.b[0] - B.minX) * sc, (b.b[1] - B.minZ) * sc); g.stroke(); });
    return (d.baseMap = c);
  }

  return { assets, has: (k) => !!INFO[k], info: INFO, preload, generate, ready: (k) => worldKey === k, autoQuality, pixelRatio, get world() { return world; } };
};
