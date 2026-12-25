#!/usr/bin/env python3
"""第二阶段：交通、道具、藏点、物资定稿，并打包成 assets/maps/istanbul.js + manifest.js
用法: python3 tools/bake-map-istanbul-game.py [缓存目录]   （先跑 bake-map-istanbul.py）"""
import sys, os, json, math, zlib, base64, hashlib, io, random, struct, pickle, heapq
import numpy as np
from shapely.geometry import box, Point, LineString, Polygon
from shapely.ops import linemerge, unary_union, substring
from shapely import STRtree, wkb
import shapely, pyarrow.parquet as pq
from PIL import Image
RAW = sys.argv[1] if len(sys.argv) > 1 else '/root/.cache/ctmap2'; DIST = os.environ.get('DIST', 'core'); MAIN = DIST == 'core'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'maps')
globals().update(pickle.load(open(f'{RAW}/stage1-{DIST}.pkl', 'rb'))); Z = np.load(f'{RAW}/stage1-{DIST}.npz')
dist, ok, coast, greenM, roadM, pedM = Z['dist'], Z['ok'], Z['coast'], Z['green'], Z['road'], Z['ped']
LON0, LAT0 = 28.9752, 41.0172; MX, MZ = 111320 * math.cos(math.radians(LAT0)), 111132; RES = .5
FULL = (28.925, 40.980, 29.145, 41.066); OX, OZ = (round((B['minX'] + B['maxX']) / 2), round((B['minZ'] + B['maxZ']) / 2))
P = lambda lon, lat: ((lon - LON0) * MX, -(lat - LAT0) * MZ)
core = box(B['minX'], B['minZ'], B['maxX'], B['maxZ']); inner = core.buffer(-12)
GH, GW = dist.shape; rnd = random.Random(20261225)
log = lambda *a: print(*a, file=sys.stderr); r1 = lambda v: round(float(v), 1)
def at(a, x, z): return a[min(GH - 1, max(0, int((z - B['minZ']) / RES))), min(GW - 1, max(0, int((x - B['minX']) / RES)))]
def reach(x, z, r=.8): return inner.contains(Point(x, z)) and at(ok, x, z) and at(dist, x, z) >= r
def nudge(x, z, r=1.0, R=8):
    if reach(x, z, r): return x, z
    for q in np.arange(.6, R + .01, .6):
        for a in range(0, 360, 20):
            X, Z_ = x + math.cos(math.radians(a)) * q, z + math.sin(math.radians(a)) * q
            if reach(X, Z_, r): return X, Z_
def lines(g):
    return [] if g.is_empty else [g] if g.geom_type == 'LineString' else [p for q in g.geoms for p in lines(q)] if hasattr(g, 'geoms') else []
def cum(l): return [[r1(a), r1(b)] for a, b in l.coords]
def load(n):
    o = []
    for r in pq.read_table(f'{RAW}/{n}.parquet').to_pylist():
        g = shapely.transform(wkb.loads(r['geometry']), lambda c: np.column_stack([(c[:, 0] - LON0) * MX, -(c[:, 1] - LAT0) * MZ]))
        if g.intersects(core): r['g'] = g; o.append(r)
    return o
INF, LA = load('infrastructure'), load('land')

# ================= 交通 =================
uniq = {}
for n, c, p in stopsRaw: uniq.setdefault((n, c), []).append(p)
def stop(name, cls='stop_position'):
    ps = [p for (n, c), v in uniq.items() if n == name and c == cls for p in v]; return Point(np.mean([p.x for p in ps]), np.mean([p.y for p in ps]))
def pickline(key, pad=0):
    l = max((q for r in rails[key] for q in lines(r.intersection(core.buffer(pad)))), key=lambda l: l.length); return l.simplify(.4)
transit = []
def rail(name, en, color, key, stops, kind='tram', under=False, line=None):
    l = line or pickline(key); st = []
    for n in stops:
        p = stop(n) if isinstance(n, str) else n[1]; nm = n if isinstance(n, str) else n[0]
        s = l.project(p); q = l.interpolate(s); st.append(dict(name=nm, s=r1(s), x=r1(q.x), z=r1(q.y)))
    st.sort(key=lambda s: s['s']); s0, s1 = max(0, st[0]['s'] - 45), min(l.length, st[-1]['s'] + 45)
    l2 = substring(l, s0, s1)
    for s in st: s['s'] = r1(s['s'] - s0)
    transit.append(dict(name=name, en=en, color=color, kind=kind, under=under, pts=cum(l2), stops=st, len=r1(l2.length)))
if MAIN:
    rail('T1 有轨电车', 'T1 Tram', '#1f4e9e', 'T1', ['Beyazıt - Kapalı Çarşı', 'Çemberlitaş', 'Sultanahmet', 'Gülhane', 'Sirkeci', 'Eminönü', 'Karaköy', 'Tophane', 'Fındıklı - MSÜ'])
    rail('T2 怀旧电车', 'T2 Nostalgic Tram', '#b3261e', 'T2', ['Tünel', 'Odakule'], 'nostalgic')
    rail('T5 金角湾电车', 'T5 Tram', '#7a4fa3', 'T5', [('Eminönü', Point(-435, -116)), 'Küçükpazar', 'Cibali'])
    m2 = pickline('M2'); rail('M2 地铁', 'M2 Metro', '#00a650', 'M2', [('Haliç', Point(-721, -604)), ('Şişhane', Point(-208, -1231))], 'metro', True)
    fl = linemerge([LineString([(-97, -630), (-102, -1239)])]); rail('F2 隧道缆车', 'F2 Tünel', '#8a6d3b', 'F2', [('Karaköy', Point(-97, -640)), ('Beyoğlu', Point(-102, -1230))], 'metro', True, fl)

seaOK = lambda l: all(at(coast, *l.interpolate(s).coords[0]) < -6 for s in np.arange(40, l.length - 40, 10) if inner.contains(l.interpolate(s)))
def pier(x, z):   # 码头：水边可站立点 + 船停靠点
    c = None
    for q in range(0, 90, 2):
        for a in range(0, 360, 10):
            X, Y = x + math.cos(math.radians(a)) * q, z + math.sin(math.radians(a)) * q
            if inner.contains(Point(X, Y)) and at(coast, X, Y) < -7: c = (X, Y); break
        if c: break
    l = min(((math.hypot(X - c[0], Y - c[1]), X, Y) for X in np.arange(c[0] - 45, c[0] + 45, 1.5) for Y in np.arange(c[1] - 45, c[1] + 45, 1.5) if reach(X, Y, 1.6)), default=None)
    return c, (l[1], l[2])
def ferry(name, en, a, via, b, an, bn):
    (ca, la), (cb, lb) = pier(*a), pier(*b); l = LineString([ca, *via, cb]); 
    c = [np.array(p) for p in l.coords]                       # Chaikin 平滑
    for _ in range(3): c = [c[0]] + [q for i in range(len(c) - 1) for q in (c[i] * .75 + c[i + 1] * .25, c[i] * .25 + c[i + 1] * .75)] + [c[-1]]
    l = LineString(c); log(en, 'water ok', seaOK(l), round(l.length))
    transit.append(dict(name=name, en=en, color='#e8f0f5', kind='ferry', under=False, pts=cum(l), len=r1(l.length),
        stops=[dict(name=an, s=0, x=r1(ca[0]), z=r1(ca[1]), lx=r1(la[0]), lz=r1(la[1])), dict(name=bn, s=r1(l.length), x=r1(cb[0]), z=r1(cb[1]), lx=r1(lb[0]), lz=r1(lb[1]))]))
if MAIN:
    ferry('埃米诺努–卡拉柯伊 渡轮', 'Eminönü–Karaköy Ferry', (30, -45), [(220, -170), (420, -330), (380, -470)], (150, -445), 'Eminönü', 'Karaköy')
    ferry('金角湾渡轮', 'Golden Horn Ferry', (-405, -185), [(-430, -330), (-640, -620), (-860, -830), (-900, -1100)], (-760, -1445), 'Eminönü Haliç', 'Kasımpaşa')

# 道路图（公交与车流沿真实道路寻路）
G = {}
def key(p): return (round(p[0], 0), round(p[1], 0))
for pts, cl in roadGeo:
    k = {'primary': 1, 'secondary': 1, 'tertiary': 1.1, 'trunk': 1}.get(cl, 1.9)
    for a, b in zip(pts, pts[1:]):
        d = math.dist(a, b); A, C = key(a), key(b)
        if A != C: G.setdefault(A, []).append((C, d * k, d)); G.setdefault(C, []).append((A, d * k, d))
nodes = list(G); tree = STRtree([Point(n) for n in nodes])
for i, n in enumerate(nodes):
    for j in tree.query(Point(n).buffer(4)):
        if j != i: d = math.dist(n, nodes[j]); G[n].append((nodes[j], d * 1.5 + 2, d))
def route(*pp):
    out = []
    for a, b in zip(pp, pp[1:]):
        s, t = nodes[tree.nearest(Point(a))], nodes[tree.nearest(Point(b))]; D = {s: 0}; prev = {}; q = [(0, s)]
        while q:
            d, u = heapq.heappop(q)
            if u == t: break
            if d > D[u]: continue
            for v, w, _ in G[u]:
                if d + w < D.get(v, 1e9): D[v] = d + w; prev[v] = u; heapq.heappush(q, (d + w, v))
        if t not in D: log('NO ROUTE', a, b); continue
        path = [t]
        while path[-1] != s: path.append(prev[path[-1]])
        out += path[::-1]
    l = LineString([p for i, p in enumerate(out) if i == 0 or p != out[i - 1]]).simplify(1.2); return l
def bus(name, en, color, *pp):
    l = route(*pp); n = max(2, round(l.length / 330)); st = []
    for i in range(n + 1):
        s = l.length * i / n; q = l.interpolate(s); w = nudge(q.x, q.y, 1.4, 14)
        if w: st.append(dict(name=f'{en.split()[0]} · {i + 1}', s=r1(s), x=r1(q.x), z=r1(q.y), lx=r1(w[0]), lz=r1(w[1])))
    transit.append(dict(name=name, en=en, color=color, kind='bus', under=False, pts=cum(l), stops=st, len=r1(l.length)))
if MAIN:
    bus('99A 路', '99A Bus', '#c0281c', (-150, 40), (-560, -180), (-1000, -300))
    bus('26 路', '26 Bus', '#1f7a4d', (20, -600), (420, -1050), (1150, -1560))
    bus('BN1 路', 'BN1 Bus', '#c0281c', (300, 180), (750, 700), (700, 1420), (-400, 1560))
    loops = [route((-600, -160), (-170, 20), (240, 160), (-170, 30), (-600, -170), (-1000, -320), (-600, -160)),
             route((0, -590), (520, -1130), (1180, -1580), (520, -1120), (0, -600), (-420, -700), (0, -590)),
             route((300, 200), (820, 600), (720, 1400), (-300, 1560), (-1100, 1560), (-300, 1570), (720, 1410), (820, 610), (300, 200)),
             route((-1000, 700), (-700, 760), (-340, 980), (-700, 1200), (-1000, 1000), (-1000, 700)),
             route((-300, -1250), (-420, -1500), (-150, -1500), (-300, -1250))]
else:
    X, Y = P(29.0974, 41.0259)
    loops = [route((X - 500, Y + 100), (X, Y), (X + 1000, Y + 180), (X, Y + 8), (X - 500, Y + 110)), route((X - 300, Y - 600), (X + 500, Y - 500), (X + 900, Y + 500), (X + 100, Y + 700), (X - 300, Y - 600))]
log('loops', [round(l.length) for l in loops]); loops = [cum(l) for l in loops if l.length > 250]

# ================= 地标 =================
def near(x, z, R=30, r=1.2):
    return nudge(x, z, r, R)
LM = [dict(type=t, zh=zh, en=en, p=[r1(x), r1(z)]) for t, x, z, zh, en in landmarks]
if MAIN:
    def lm(t, lon, lat, zh, en, r=24): x, z = P(lon, lat); LM.append(dict(type=t, zh=zh, en=en, p=[r1(x), r1(z)], r=r))
    lm('obelisk', 28.97534, 41.00591, '狄奥多西方尖碑', 'Obelisk of Theodosius', 20); lm('serpent', 28.97512, 41.00563, None, None); lm('walled', 28.97487, 41.00520, None, None)
    lm('fountain', 28.97617, 41.00668, '德意志喷泉', 'German Fountain', 18)
    lm('poi', 28.9681, 41.0107, '大巴扎', 'Grand Bazaar', 130); lm('poi', 28.97055, 41.01655, '香料市场', 'Spice Bazaar', 60); lm('poi', 28.9771, 41.0153, '锡尔凯吉火车站', 'Sirkeci Station', 60)
    lm('poi', 28.97785, 41.0084, '地下水宫', 'Basilica Cistern', 40); lm('poi', 28.98265, 41.0119, '托普卡帕宫', 'Topkapı Palace', 60); lm('poi', 28.9812, 41.0131, '居尔哈内公园', 'Gülhane Park', 60)
    b = bridgeSpec[0]; LM.append(dict(type='poi', zh='加拉塔大桥', en='Galata Bridge', p=[r1((b['a'][0] + b['b'][0]) / 2), r1((b['a'][1] + b['b'][1]) / 2)], r=90)); lm('poi', 28.9757, 41.0302, '独立大街', 'İstiklal Avenue', 50)

sz = {m.get('zh'): max(m['w'], m['d']) / 2 + 26 for m in mosques if m.get('zh')}
for l in LM: l.setdefault('r', round(sz.get(l['zh'], 30)))
far = [dict(type='maiden', p=[r1(v) for v in P(29.00405, 41.02110)]), dict(type='bosphorus', p=[r1(v) for v in P(29.0290, 41.0463)], q=[r1(v) for v in P(29.0402, 41.0441)]),
       dict(type='dolmabahce', p=[r1(v) for v in P(29.0003, 41.0392)])]
if not MAIN: far = []
log('landmarks', [(l['en'], l['p'], l['r']) for l in LM])

# ================= 街道、路灯、单车、车辆 =================
used = []
def spaced(x, z, d, pool): 
    if any(math.hypot(x - a, z - b) < d for a, b in pool): return False
    pool.append((x, z)); return True
def along(s, step, off, start=None):
    l = LineString(s['pts']); q = start if start is not None else step / 2; i = 0
    while q < l.length:
        p, p2 = l.interpolate(q), l.interpolate(min(l.length, q + 1)); dx, dz = p2.x - p.x, p2.y - p.y; n = math.hypot(dx, dz) or 1; dx /= n; dz /= n
        sd = 1 if i % 2 else -1; o = (s['w'] / 2 + off) * sd; yield p.x - dz * o, p.y + dx * o, math.atan2(dx, dz), sd; q += step; i += 1
lamps, pool = [], []
for s in streets:
    if s['len'] < 60: continue
    for x, z, a, sd in along(s, 30 if s['major'] else 34, .7):
        if inner.contains(Point(x, z)) and at(dist, x, z) > .5 and at(coast, x, z) > 1 and at(roadM, x, z) == 0 and spaced(x, z, 17, pool): lamps.append([r1(x), r1(z), round(a + (math.pi / 2 if sd > 0 else -math.pi / 2), 2)])
    if len(lamps) > 1500: break
ps = [s for s in streets if not s['car']] + [s for s in streets if s['major']]
bikes, pool = [], []
for t in transit:
    for s in t['stops']:
        q = nudge(s.get('lx', s['x']) + 12, s.get('lz', s['z']) + 6, 2, 26)
        if q and at(roadM, *q) == 0 and spaced(*q, 170, pool): bikes.append([r1(q[0]), r1(q[1])])
for s in ps:
    for x, z, a, _ in along(s, 160, 2.2):
        if len(bikes) < 26 and reach(x, z, 1.8) and spaced(x, z, 330, pool): bikes.append([r1(x), r1(z)])
drive, pool = [], []
for s in streets:
    if s['car'] and s['w'] >= 5:
        for x, z, a, sd in along(s, 90, -1.1):
            if len(drive) < 14 and reach(x, z, 1.9) and at(coast, x, z) > 8 and spaced(x, z, 420, pool): drive.append([r1(x), r1(z), round(a, 2)])

# ================= 树 =================
solidT = STRtree(solids); trees, pool2 = [], {}
def tspace(x, z, d):
    c = 8; k = (int(x // c), int(z // c))
    for a in (-1, 0, 1):
        for b_ in (-1, 0, 1):
            if any(math.hypot(x - p, z - q) < d for p, q in pool2.get((k[0] + a, k[1] + b_), ())): return False
    pool2.setdefault(k, []).append((x, z)); return True
def tree_(x, z, kind, d=5.5):
    if not core.contains(Point(x, z)) or at(roadM, x, z) or at(coast, x, z) < 2 or at(dist, x, z) < 1.3 or not tspace(x, z, d): return
    trees.append([x, z, kind, rnd.uniform(.8, 1.35)])
for r in LA:
    if r['class'] == 'tree': tree_(r['g'].x, r['g'].y, 0, 3)
    elif r['class'] == 'tree_row':
        for l in lines(r['g'].intersection(core)):
            for q in np.arange(0, l.length, 7.5): p = l.interpolate(q); tree_(p.x, p.y, 0)
dens = {}
for g in green:
    a = g.intersection(core).area
    if a < 25: continue
    n = int(a / (62 if a > 15000 else 85)); x0, y0, x1, y1 = g.bounds
    for _ in range(n * 2):
        x, z = rnd.uniform(x0, x1), rnd.uniform(y0, y1)
        if g.contains(Point(x, z)) and at(greenM, x, z): q = rnd.random(); tree_(x, z, 0 if q < .62 else 1 if q < .78 else 2 if q < .92 else 3, 6.2)
for s in streets:
    if s['major'] and s['len'] > 150:
        for x, z, a, sd in along(s, 19, 2.0, 9): tree_(x, z, 0, 8)
log('trees', len(trees), 'lamps', len(lamps), 'bikes', len(bikes), 'drive', len(drive))

# ================= 道具与藏点 =================
props, spots, pool = [], [], []
sp0 = Point(spawn)
def spot(prop, x, z, r=.75, gap=34):
    if not reach(x, z, r) or Point(x, z).distance(sp0) < 45 or at(coast, x, z) < 1.5 or not spaced(x, z, gap, pool): return False
    spots.append([r1(x), r1(z), prop]); return True
def block(kind, x, z, rot, half): props.append([kind, r1(x), r1(z), round(rot, 2), half])
def cap(n, prop): return sum(s[2] == prop for s in spots) >= n
for l in [l for l in LM if l['type'] in ('obelisk', 'walled', 'fountain', 'galata')]:
    q = nudge(l['p'][0] + (11 if l['type'] == 'galata' else 3.4), l['p'][1] + 2.5, .8, 14); q and spot({'galata': 'tower', 'fountain': 'fountain'}.get(l['type'], 'column'), *q, gap=14)
for m in sorted([m for m in mosques if m.get('zh')], key=lambda m: -m['w']) + [m for m in mosques if not m.get('zh')]:
    if cap(11, 'abbey'): break
    c, s = math.cos(m['a']), math.sin(m['a'])
    for u, v in ((.5, .22), (-.5, -.2), (.2, .5), (-.2, -.5)):
        X = m['x'] + c * u * (m['w'] + 3.4) - s * v * (m['d'] + 3.4); Z_ = m['z'] + s * u * (m['w'] + 3.4) + c * v * (m['d'] + 3.4)
        if spot('abbey', X, Z_): break
for w in wallSeg:
    for q in np.arange(18, w.length, 46):
        p, p2 = w.interpolate(q), w.interpolate(min(w.length, q + 1)); dx, dz = p2.x - p.x, p2.y - p.y; n = math.hypot(dx, dz) or 1
        for sd in (1, -1):
            if not cap(9, 'castle') and spot('castle', p.x - dz / n * 2.1 * sd, p.y + dx / n * 2.1 * sd): break
for b_ in bridgeSpec:
    a, c = np.array(b_['a']), np.array(b_['b']); d = (c - a) / np.linalg.norm(c - a); nrm = np.array([-d[1], d[0]])
    for e, sg in ((a, -1), (c, 1)):
        for sd in (1, -1):
            q = nudge(*(e + d * sg * 6 + nrm * sd * (b_['w'] / 2 + 3)), .8, 16); q and spot('bridge', *q, gap=22)
benches = []
for r in INF:
    if r['class'] == 'bench' and r['g'].geom_type == 'Point':
        x, z = r['g'].x, r['g'].y
        if reach(x, z, 1.1) and at(roadM, x, z) == 0:
            g_ = [at(dist, x + math.cos(a) * 3, z + math.sin(a) * 3) for a in np.arange(0, 6.28, .785)]; a = .785 * int(np.argmin(g_)); rot = math.atan2(-math.cos(a), -math.sin(a))
            benches.append([r1(x), r1(z), round(rot, 2)])
            if not cap(12, 'bench'): spot('bench', x + math.cos(a) * .95, z + math.sin(a) * .95, .6)
rnd.shuffle(trees)
for x, z, k, s in trees:
    if cap(12, 'tree'): break
    if k in (0, 2): spot('tree', x + .95, z + .95, .7, 60)
qy = [(x, z) for s in ps for x, z, a, _ in along(s, 23, 3)]; rnd.shuffle(qy)
for x, z in qy:
    c = at(coast, x, z)
    if 3 < c < 14 and not cap(7, 'crate') and reach(x, z, 2.8) and at(roadM, x, z) == 0 and spot('crate', x, z + 1.75, .6, 70): block('crate', x, z, 0, [1.3, .9])
for x, z in qy:
    if not cap(9, 'booth') and reach(x, z, 3) and at(roadM, x, z) == 0 and spot('booth', x, z + 1.7, .6, 75): block('kiosk', x, z, 0, [1.15, 1.0])
al = [(x, z, a) for s in streets if s['w'] <= 5.5 and s['car'] for x, z, a, _ in along(s, 21, -1.0)]; rnd.shuffle(al)
for x, z, a in al:
    if cap(12, 'trash'): break
    if 1.0 < at(dist, x, z) < 2.0 and reach(x + math.sin(a) * 1.7, z + math.cos(a) * 1.7, .7) and spot('trash', x + math.sin(a) * 1.7, z + math.cos(a) * 1.7, .6, 80): block('dumpster', x, z, a, [.75, .75])
doors, shops = [], []
for x, z in qy:
    if len(doors) < 7 and reach(x, z, 3.4) and at(roadM, x, z) == 0 and spaced(x, z, 90, pool): doors.append([r1(x), r1(z)]); spots.append([r1(x), r1(z - .9), 'door'])
    elif len(shops) < 6 and reach(x, z, 6) and at(roadM, x, z) == 0 and spaced(x, z, 110, pool): shops.append([round(x), round(z)]); spots.append([round(x) - .6, round(z) - 1.95, 'indoor'])
from collections import Counter
log('spots', len(spots), Counter(s[2] for s in spots))
loot, pool = [], []
for x, z in qy:
    if len(loot) < 48 and reach(x, z, 1.4) and at(coast, x, z) > 2 and math.hypot(x - spawn[0], z - spawn[1]) > 40 and spaced(x, z, 110, pool): loot.append([r1(x), r1(z)])
drops, pool = [], []
for x, z in qy:
    if len(drops) < 16 and reach(x, z, 4) and spaced(x, z, 260, pool): drops.append([r1(x), r1(z)])
log('loot', len(loot), 'drops', len(drops), 'doors', len(doors), 'shops', len(shops), 'benches', len(benches))
parks = []
for g in sorted(green, key=lambda g: -g.intersection(core).area)[:14]:
    g = g.intersection(core); c = g.centroid; e = math.sqrt(g.area / math.pi); parks.append(dict(name='', p=[r1(c.x), r1(c.y)], rx=round(e), rz=round(e)))

# ================= 打包 =================
def delta(a):
    a = a.astype(np.int16); d = a.copy(); d[1:] -= a[:-1]; e = d.copy(); e[:, 1:] -= d[:, :-1]; return (e & 255).astype(np.uint8).tobytes()
sec, blob = {}, bytearray()
def put(name, b, **kw): 
    while len(blob) % 4: blob.append(0)
    sec[name] = dict(o=len(blob), n=len(b), **kw); blob.extend(b)
if MAIN: h16 = np.round(H * 100).astype(np.uint16); put('h_lo', delta(h16 & 255), w=HW, h=HH); put('h_hi', delta(h16 >> 8), w=HW, h=HH)
for i, n in enumerate(('road', 'ped', 'green', 'coast')): put(n, delta(Z[f'L{i}']), w=SW, h=SH)
put('cd', delta(cd), w=cd.shape[1], h=cd.shape[0])
bb = bytearray()
for ring, h, style, roof, rgb, seed in buildings:
    bb += struct.pack('<BBBBHBBB', len(ring), style, roof, seed, round(h * 10), *[int(min(255, v)) for v in rgb])
    for x, z in ring: bb += struct.pack('<hh', round((x - OX) * 10), round((z - OZ) * 10))
put('bld', bytes(bb), count=len(buildings))
kb = bytearray()
if not MAIN: back = []
for x, z, w, d, a, h, rgb in back: kb += struct.pack('<hhHHBBBBB', round(x * 2), round(z * 2), round(w * 10), round(d * 10), int(((a / math.pi) % 1) * 255), int(min(255, h)), *[int(min(255, v)) for v in rgb])
put('back', bytes(kb), count=len(back))
tb = bytearray()
for x, z, k, s in trees: tb += struct.pack('<hhBB', round((x - OX) * 10), round((z - OZ) * 10), k, round(s * 100))
put('tree', bytes(tb), count=len(trees))
if MAIN: img = np.load(f'{RAW}/s2.npy').transpose(1, 2, 0).astype(np.float32); img = np.clip(255 * (img / 255) ** .86, 0, 255).astype(np.uint8)
if MAIN: bio = io.BytesIO(); Image.fromarray(img).save(bio, 'JPEG', quality=86); put('sat', bio.getvalue()); put('fcoast', delta(fcoast), w=fcoast.shape[1], h=fcoast.shape[0])
fx0, fz1 = P(FULL[0], FULL[1]); fx1, fz0 = P(FULL[2], FULL[3])
meta = dict(ox=OX, oz=OZ, name='伊斯坦布尔', nameEn='Istanbul', scale=1, origin=[LON0, LAT0], bounds=B, full=dict(minX=r1(fx0), maxX=r1(fx1), minZ=r1(fz0), maxZ=r1(fz1)),
    hx=HX, hz=HZ, hs=HS, splatRes=1.5, cdRes=8, spawn=dict(x=r1(spawn[0]), z=r1(spawn[1]), yaw=.35),
    streets=[dict(name=s['name'], w=s['w'], car=s['car'], major=s['major'], pts=s['pts']) for s in streets], transit=transit, loops=loops,
    bridges=bridgeSpec, walls=[cum(w.simplify(.8)) for w in wallSeg], towers=[[r1(t.x), r1(t.y)] for t in towers], mosques=mosques, landmarks=LM, far=far, farMosques=farMosques,
    lamps=lamps, benches=benches, bikes=bikes, cars=drive, props=props, doors=doors, shops=shops, spots=spots, loot=loot, drops=drops, parks=parks, sec=sec,
    credit='Map data © OpenStreetMap contributors, Overture Maps Foundation · Copernicus DEM & Sentinel-2 © ESA')
raw = json.dumps(meta, ensure_ascii=False, separators=(',', ':'), sort_keys=True).encode()
co = zlib.compressobj(9, zlib.DEFLATED, -15); pk = co.compress(bytes(blob)) + co.flush()
v = hashlib.sha256(raw + pk).hexdigest()[:10]; os.makedirs(OUT, exist_ok=True)
NAME = 'istanbul' if MAIN else 'istanbul-' + DIST
js = 'window.CITY_MAPS=Object.assign(window.CITY_MAPS||{},{"%s":{v:"%s",meta:%s,bin:"%s"}});\n' % (NAME, v, raw.decode(), base64.b64encode(pk).decode())
open(f'{OUT}/{NAME}.js', 'w', encoding='utf-8').write(js)
mf = f'{OUT}/manifest.js'; cur = json.loads(open(mf, encoding='utf-8').read().split('MANIFEST=')[1].rstrip(';\n')) if os.path.exists(mf) else {}
cur[NAME] = {'v': v, 'file': NAME + '.js', 'bytes': len(js.encode())}
open(mf, 'w', encoding='utf-8').write('/* 统一地图资源清单：所有客户端与服务端按此版本下发，v 变化即强制更新 */\nwindow.CITY_MAP_MANIFEST=%s;\n' % json.dumps(cur, sort_keys=True))
log(NAME, v, 'js MB', round(len(js) / 1e6, 2), {k: x['n'] // 1024 for k, x in sec.items()}, 'packed KB', len(pk) // 1024)
