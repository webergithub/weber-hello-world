#!/usr/bin/env python3
"""伊斯坦布尔 1:1 统一地图资源烘焙器

真实开放数据 -> assets/maps/istanbul.js（所有客户端、服务端共用的唯一一份地图）
  Overture Maps  建筑轮廓 / 路网 / 水域 / 绿地 / 轨道 / 树木 / 城墙
  Copernicus DEM 30m 地形      Sentinel-2 L2A 10m 真彩影像（地表与屋顶底色）

用法: bash tools/bake-map-istanbul.sh   （两个区块、两个阶段一次跑完）
      DIST=core|umraniye python3 tools/bake-map-istanbul.py [缓存目录]      缓存里缺的原始数据由 tools/fetch-istanbul.sh 下载
坐标: 1 单位 = 1 米, +x 东, +z 南, 原点 (LON0, LAT0)
"""
import sys, json, math, zlib, base64, hashlib, io, os, random
import numpy as np, cv2
import pyarrow.parquet as pq
from shapely import wkb, STRtree
from shapely.geometry import box, Point, LineString, Polygon, MultiPolygon
from shapely.ops import unary_union, linemerge
import shapely, pickle
from scipy import ndimage
from PIL import Image

RAW = sys.argv[1] if len(sys.argv) > 1 else '/root/.cache/ctmap2'
DIST = os.environ.get('DIST', 'core')              # core=历史半岛+贝伊奥卢（可玩） umraniye=亚洲岸于姆拉尼耶
OUT = os.path.join(os.path.dirname(__file__), '..', 'assets', 'maps')
LON0, LAT0 = 28.9752, 41.0172
MX, MZ = 111320 * math.cos(math.radians(LAT0)), 111132
FULL = (28.925, 40.980, 29.145, 41.066)          # 远景范围
RECT = dict(core=(28.9600, 41.0025, 28.9905, 41.0320), umraniye=(29.0895, 41.0165, 29.1125, 41.0345))
CORE = RECT[DIST]
def P(lon, lat): return ((lon - LON0) * MX, -(lat - LAT0) * MZ)
def proj(g): return shapely.transform(g, lambda c: np.column_stack([(c[:, 0] - LON0) * MX, -(c[:, 1] - LAT0) * MZ]))
x0, z1 = P(CORE[0], CORE[1]); x1, z0 = P(CORE[2], CORE[3])
B = dict(minX=round(x0), maxX=round(x1), minZ=round(z0), maxZ=round(z1))
core = box(B['minX'], B['minZ'], B['maxX'], B['maxZ'])
corePad = core.buffer(40)
rnd = random.Random(20261225)
OTHERS = [box(*P(r[0], r[3]), *P(r[2], r[1])) for k, r in RECT.items() if k != DIST]
log = lambda *a: print(*a, file=sys.stderr)

def load(name):
    out = []
    for r in pq.read_table(f'{RAW}/{name}.parquet').to_pylist():
        g = wkb.loads(r['geometry'])
        if name in ('water', 'land', 'land_use'): g = shapely.make_valid(shapely.clip_by_rect(g, FULL[0] - .001, FULL[1] - .001, FULL[2] + .001, FULL[3] + .001))   # 海域多边形横跨整个马尔马拉海，先裁剪
        r['g'] = proj(g); r['nm'] = (r.get('names') or {}).get('primary') if r.get('names') else None
        out.append(r)
    return out
def polys(g):
    if g.is_empty: return []
    if g.geom_type == 'Polygon': return [g]
    if hasattr(g, 'geoms'): return [p for q in g.geoms for p in polys(q)]
    return []
def lines(g):
    if g.is_empty: return []
    if g.geom_type == 'LineString': return [g]
    if hasattr(g, 'geoms'): return [p for q in g.geoms for p in lines(q)]
    return []
r1 = lambda v: round(float(v), 1)

# ---------- 栅格工具 ----------
RES = 0.5                                       # 内部分辨率
GW, GH = int((B['maxX'] - B['minX']) / RES), int((B['maxZ'] - B['minZ']) / RES)
def ring_px(c): return np.round((np.array(c)[:, :2] - (B['minX'], B['minZ'])) / RES * 16).astype(np.int32)
def raster(geoms):
    m = np.zeros((GH, GW), np.uint8)
    for g in geoms:
        for p in polys(g):
            cv2.fillPoly(m, [ring_px(p.exterior.coords)], 1, cv2.LINE_8, 4)
            for h in p.interiors: cv2.fillPoly(m, [ring_px(h.coords)], 0, cv2.LINE_8, 4)
    return m
def sdf(m):                                      # >0 在内部
    a = cv2.distanceTransform(m, cv2.DIST_L2, 5) * RES
    b = cv2.distanceTransform(1 - m, cv2.DIST_L2, 5) * RES
    return np.where(m > 0, a - RES / 2, -(b - RES / 2)).astype(np.float32)
def at(arr, x, z):
    i = min(GW - 1, max(0, int((x - B['minX']) / RES))); j = min(GH - 1, max(0, int((z - B['minZ']) / RES)))
    return arr[j, i]

# ---------- 水域 ----------
W = load('water')
sea = unary_union([p for r in W for p in polys(r['g'].buffer(0)) if r['subtype'] in ('ocean', 'physical', 'water', 'human_made') and p.area > 4000])
seaCore = sea.intersection(corePad)
waterM = raster([seaCore]); coast = -sdf(waterM)   # 陆地为正
log('sea km2', round(sea.area / 1e6, 1))

# ---------- 地形 ----------
dem = np.load(f'{RAW}/dem.npy').astype(np.float32)
dem = np.maximum(dem, 0)
g0 = ndimage.grey_opening(dem, size=(3, 3)); ground = ndimage.gaussian_filter(np.minimum(dem, g0 * .75 + dem * .25), 1.1)
fx0, fz1 = P(FULL[0], FULL[1]); fx1, fz0 = P(FULL[2], FULL[3])
HS = 20.0
HX, HZ = math.floor(fx0 / HS) * HS, math.floor(fz0 / HS) * HS
HW, HH = int((fx1 - HX) / HS), int((fz1 - HZ) / HS)
gx, gz = np.meshgrid(HX + np.arange(HW) * HS, HZ + np.arange(HH) * HS)
u = (gx - fx0) / (fx1 - fx0) * dem.shape[1] - .5; v = (gz - fz0) / (fz1 - fz0) * dem.shape[0] - .5
H = ndimage.map_coordinates(ground, [v, u], order=3, mode='nearest')
fw = np.zeros((HH, HW), np.uint8)
def fr(c): return np.round((np.array(c)[:, :2] - (HX, HZ)) / HS * 16).astype(np.int32)
for p in polys(sea):
    cv2.fillPoly(fw, [fr(p.exterior.coords)], 1, cv2.LINE_8, 4)
    for h in p.interiors: cv2.fillPoly(fw, [fr(h.coords)], 0, cv2.LINE_8, 4)
dl = cv2.distanceTransform(1 - fw, cv2.DIST_L2, 5) * HS
H = np.where(fw > 0, 0, np.minimum(H, 1.6 + dl * .22)); H = np.maximum(H, np.where(fw > 0, 0, 1.6))
H = np.where((fw > 0), 1.6, H)                   # 岸线附近插值保持码头高度，海面另画
def height(x, z):
    a, b = (x - HX) / HS, (z - HZ) / HS; i, j = int(a), int(b); a -= i; b -= j
    i = min(max(i, 0), HW - 2); j = min(max(j, 0), HH - 2)
    return (H[j, i] * (1 - a) + H[j, i + 1] * a) * (1 - b) + (H[j + 1, i] * (1 - a) + H[j + 1, i + 1] * a) * b
log('height', H.shape, H.max())

# 远景海岸 SDF（10 m 格，±60 m）
FR = 10.0; FWN, FHN = int((fx1 - fx0) / FR), int((fz1 - fz0) / FR)
fm = np.zeros((FHN * 2, FWN * 2), np.uint8)
def fr2(c): return np.round((np.array(c)[:, :2] - (fx0, fz0)) / (FR / 2) * 16).astype(np.int32)
for p in polys(sea):
    cv2.fillPoly(fm, [fr2(p.exterior.coords)], 1, cv2.LINE_8, 4)
    for h in p.interiors: cv2.fillPoly(fm, [fr2(h.coords)], 0, cv2.LINE_8, 4)
fs_ = (np.where(fm > 0, -cv2.distanceTransform(fm, cv2.DIST_L2, 5) + .5, cv2.distanceTransform(1 - fm, cv2.DIST_L2, 5) - .5) * (FR / 2)).astype(np.float32)
fcoast = np.clip(np.round(128 + cv2.blur(fs_, (2, 2))[1::2, 1::2] * 2), 0, 255).astype(np.uint8)

# ---------- 路网 ----------
S = load('segment')
WID = dict(trunk=13, primary=10, secondary=9, tertiary=7.5, unclassified=6, residential=5.5, living_street=5, service=4, unknown=4,
           pedestrian=6, footway=2.6, steps=3, cycleway=2.5, path=2, motorway=14)
CAR = ('trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'unknown')
def flag(r, k): return any(k in (f.get('values') or []) for f in (r.get('road_flags') or []) + (r.get('rail_flags') or []))
roads, ped, byname, decks = [], [], {}, []
for r in S:
    if r['subtype'] != 'road' or not r['g'].intersects(corePad) or flag(r, 'is_tunnel') or flag(r, 'is_indoor') or r['class'] not in WID: continue
    w = WID[r['class']]
    if r['nm'] and 'İstiklal' in r['nm']: w = 13
    r['w'] = w; g = r['g']
    (roads if r['class'] in CAR else ped).append(r)
    if flag(r, 'is_bridge') and r['class'] in ('primary', 'secondary', 'trunk') and g.intersection(sea).length > 25: decks.append(r)
    if r['class'] in CAR and r['class'] != 'service' or r['class'] == 'pedestrian':
        byname.setdefault((r['nm'] or '', r['class']), []).append(g)
log('roads', len(roads), 'ped', len(ped), 'decks', [(d['nm'], round(d['g'].length)) for d in decks])

LU = load('land_use'); LA = load('land'); INF = load('infrastructure')
plaza = [r['g'] for r in LU if r['class'] in ('pedestrian', 'plaza') and r['g'].intersects(corePad)]
green = [r['g'] for r in LU if r['class'] in ('grass', 'park', 'garden', 'flowerbed', 'cemetery', 'grave_yard', 'playground', 'nature_reserve') and r['g'].intersects(corePad)]
green += [r['g'] for r in LA if r['subtype'] in ('forest', 'grass', 'shrub') and r['g'].intersects(corePad)]
greenU = unary_union([g.buffer(0) for g in green])

# ---------- 桥（可步行桥面） ----------
bridgeSpec = []
allDeck = unary_union([d['g'].buffer(d['w'] / 2 + 1) for d in decks]) if decks else Polygon()
groups = polys(allDeck.buffer(14).buffer(-14))
for p in groups:
    m = p.minimum_rotated_rectangle; c = list(m.exterior.coords); e = [LineString(c[i:i + 2]) for i in range(4)]
    e.sort(key=lambda s: -s.length); a, b = e[0], e[1]
    if a.length < 120: continue
    ends = [Point((np.array(e[2].coords[0]) + np.array(e[2].coords[1])) / 2), Point((np.array(e[3].coords[0]) + np.array(e[3].coords[1])) / 2)]
    ax = LineString([ends[0], ends[1]]); w = max(12, p.area / a.length)
    span = ax.intersection(sea); span = max(lines(span), key=lambda s: s.length) if lines(span) else ax
    q = list(span.coords); d = np.array(q[-1]) - np.array(q[0]); L = np.hypot(*d); d = d / L
    s0, s1 = np.array(q[0]) - d * 16, np.array(q[-1]) + d * 16
    bridgeSpec.append(dict(a=[r1(s0[0]), r1(s0[1])], b=[r1(s1[0]), r1(s1[1])], w=r1(min(w, 44)), h=6.0, len=r1(L)))
log('bridges', bridgeSpec)
deckPoly = [LineString([b['a'], b['b']]).buffer(b['w'] / 2, cap_style=2) for b in bridgeSpec]

# ---------- 建筑 ----------
s2 = np.load(f'{RAW}/s2.npy')
def sat(x, z, k=0):
    lon, lat = x / MX + LON0, -z / MZ + LAT0
    i = int((lon - FULL[0]) / (FULL[2] - FULL[0]) * s2.shape[2]); j = int((FULL[3] - lat) / (FULL[3] - FULL[1]) * s2.shape[1])
    i = min(max(i, 1), s2.shape[2] - 2); j = min(max(j, 1), s2.shape[1] - 2)
    return s2[:, j, i].astype(int)
BL = [r for r in load('building') if not r.get('is_underground')]
FAMOUS = {   # 名称片段: (类型, 主穹顶直径, 穹顶顶高, 宣礼塔数, 塔高, 显示名zh, en)
  'Ayasofya': ('sofia', 31, 55.6, 4, 60, '圣索菲亚', 'Hagia Sophia'),
  'Sultanahmet Camii': ('mosque', 23.5, 43, 6, 64, '蓝色清真寺', 'Blue Mosque'),
  'Süleymaniye Camii': ('mosque', 27.5, 53, 4, 72, '苏莱曼尼耶清真寺', 'Süleymaniye Mosque'),
  'Yeni Camii': ('mosque', 17.5, 36, 2, 52, '新清真寺', 'New Mosque'),
  'Beyazıt Camii': ('mosque', 17, 34, 2, 46, '贝亚泽特清真寺', 'Beyazıt Mosque'),
  'Nuruosmaniye Cam': ('mosque', 25, 43, 2, 50, '努鲁奥斯玛尼耶清真寺', 'Nuruosmaniye Mosque'),
  'Rüstem Paşa Camii': ('mosque', 15, 24, 1, 38, '鲁斯坦帕夏清真寺', 'Rüstem Pasha Mosque'),
  'Kılıç Ali Paşa Cam': ('mosque', 13, 25, 1, 38, None, None), 'Nusretiye Cam': ('mosque', 11, 30, 2, 46, None, None),
}
def hsh(r, k=0): return int(hashlib.md5((r['id'] + str(k)).encode()).hexdigest()[:8], 16) / 2 ** 32
buildings, back, mosques, solids, landmarks, farMosques = [], [], [], [], [], []
galata = Point(*P(28.97414, 41.02562))
for r in BL:
    ps = polys(r['g'].buffer(0))
    if not ps: continue
    g = max(ps, key=lambda p: p.area); A = g.area; c = g.centroid
    inCore = g.intersects(core.buffer(25))
    far = max(abs(c.x) - 1300, abs(c.y) - 1650, 0)
    if A < (12 if inCore else 55 + min(far, 6000) * .03): continue
    if not inCore and any(o.intersects(g) for o in OTHERS): continue
    if not inCore and DIST != 'core': continue
    south = DIST == 'core' and c.y > -330 and c.x < 1100   # 历史半岛
    fl = r['num_floors']; h = r['height']
    if h is None:
        if fl: h = fl * 3.2 + 1.2
        else:
            q = hsh(r)
            if r['class'] in ('roof', 'garage', 'garages', 'shed', 'hut', 'kiosk'): n = 1
            elif A < 40: n = 1 + int(q * 2)
            elif south: n = 3 + int(q * 3) if A < 900 else 2 + int(q * 3)
            else: n = 4 + int(q * 3.4) if A < 1200 else 3 + int(q * 4)
            if not inCore and not south and c.x > 0 and c.y < -1700: n += int(q * 4)
            if DIST == 'umraniye' and A > 260 and hsh(r, 5) < .10: n = 9 + int(q * 7)
            if not inCore and c.x > 7000 and A > 350 and hsh(r, 5) < .16: n = 10 + int(q * 14)
            h = n * 3.2 + .8 + hsh(r, 1) * 1.2
    h = min(max(h, 2.6), 220 if not inCore else 70)
    rgb = sat(c.x, c.y)
    if not inCore:
        if r['class'] == 'mosque' and A > 130:
            rc = g.minimum_rotated_rectangle; k = list(rc.exterior.coords); e1 = np.subtract(k[1], k[0]); e2 = np.subtract(k[2], k[1])
            farMosques.append([round(rc.centroid.x), round(rc.centroid.y), r1(np.hypot(*e1)), r1(np.hypot(*e2)), round(math.atan2(e1[1], e1[0]), 2)]); continue
        rc = g.minimum_rotated_rectangle; k = list(rc.exterior.coords)
        e1 = np.subtract(k[1], k[0]); e2 = np.subtract(k[2], k[1]); f = math.sqrt(min(1, A / max(1, rc.area)))
        back.append((rc.centroid.x, rc.centroid.y, np.hypot(*e1) * f, np.hypot(*e2) * f, math.atan2(e1[1], e1[0]), h, rgb)); continue
    nm = r['nm'] or ''
    if g.distance(galata) < 3 and A < 900: landmarks.append(('galata', galata.x, galata.y, '加拉塔塔', 'Galata Tower')); solids.append(galata.buffer(9)); continue
    fam = next((v for k, v in FAMOUS.items() if k in nm), None)
    if fam and any(m.get('zh') == fam[5] and fam[5] for m in mosques): fam = None
    if r['class'] == 'mosque' or fam:
        rc = g.minimum_rotated_rectangle; k = list(rc.exterior.coords); e1 = np.subtract(k[1], k[0]); e2 = np.subtract(k[2], k[1])
        d1, d2 = float(np.hypot(*e1)), float(np.hypot(*e2)); ang = math.atan2(e1[1], e1[0])
        if min(d1, d2) < 5: pass
        else:
            D = min(d1, d2)
            t = fam or ('mosque', min(16, D * .62), 0, 2 if A > 1500 else 1, 0, None, None)
            m = dict(x=r1(rc.centroid.x), z=r1(rc.centroid.y), w=r1(d1), d=r1(d2), a=round(ang, 3), kind=t[0], dome=r1(min(t[1], D * .8)),
                     top=r1(t[2] or 6 + min(16, D * .62) * .95), n=t[3], mh=r1(t[4] or 18 + D * .7))
            if max(d1, d2) / D > 1.45 and A > 1500:                    # 庭院 + 礼拜殿：朝拜方向（东南）一端是礼拜殿
                ax = e1 if d1 > d2 else e2; ax = ax / np.hypot(*ax); m['court'] = 1; m['qx'] = 1 if ax[0] * .485 + ax[1] * .875 > 0 else -1
            if t[5]: m['zh'], m['en'] = t[5], t[6]; landmarks.append((t[0], m['x'], m['z'], t[5], t[6]))
            mosques.append(m); solids.append(g.buffer(.2)); continue
    # 轮廓简化
    s = g.simplify(.35 if A < 3000 else .6, preserve_topology=True)
    ring = list(s.exterior.coords)[:-1]
    if len(ring) < 3 or len(ring) > 120: s = g.simplify(1.5); ring = list(s.exterior.coords)[:-1]
    if len(ring) < 3 or len(ring) > 250: continue
    if Polygon(ring).exterior.is_ccw: ring = ring[::-1]
    style = 0                                              # 0 抹灰民居 1 石砌历史 2 现代玻璃/办公 3 市集/单层 4 宫殿/公共
    if 'Kapalı' in nm or 'Çarşı' in nm and A > 3000: style, h = 3, 8.5
    elif 'Topkap' in nm or r['subtype'] in ('civic', 'education', 'transportation') and A > 500: style = 4
    elif h > 27 or r['class'] in ('office',): style = 2
    elif south and hsh(r, 2) < .3 or A > 1400: style = 1
    roof = 1 if (len(ring) <= 12 and A < 1500 and style != 2 and h < 24 and hsh(r, 3) < (.8 if south else .62)) or style in (4,) and len(ring) <= 14 else 0
    if style == 3: roof = 2
    buildings.append((ring, h, style, roof, rgb, int(hsh(r, 4) * 255))); solids.append(Polygon(ring))
log('core bld', len(buildings), 'mosques', len(mosques), 'backdrop', len(back))

bldM = raster(solids)

# 城墙与塔楼
walls = []
for r in INF:
    if r['subtype'] == 'barrier' and r['class'] in ('wall', 'city_wall', 'retaining_wall') and r['g'].geom_type == 'LineString' and r['g'].intersects(core):
        g = r['g'].simplify(1)
        if g.length > 45: walls.append(g)
defT = [polys(r['g'])[0].centroid for r in INF if r['subtype'] == 'tower' and r['class'] == 'defensive' and polys(r['g']) and r['g'].intersects(core)]
gulhane = P(28.9812, 41.0125)
keep = [w for w in walls if any(w.distance(t) < 25 for t in defT)]
log('walls', len(walls), 'fortress', len(keep), 'towers', len(defT))
# 城墙被路网打断处留门洞
fort = unary_union(keep).buffer(12) if keep else Polygon()
roadU = unary_union([r['g'].buffer(r['w'] / 2 + 1.5) for r in roads + ped if r['g'].intersects(fort) or any(r['g'].distance(t) < 8 for t in defT)])
wallSeg = [s for w in keep for s in lines(w.difference(roadU)) if s.length > 6]
wallSolid = [s.buffer(1.1, cap_style=2) for s in wallSeg] + [t.buffer(3.6) for t in defT if not roadU.contains(t)]
towers = [t for t in defT if not roadU.contains(t)]

# ---------- 可行走掩码与连通域 ----------
walkM = ((waterM == 0) | ((raster(deckPoly) > 0 if deckPoly else False))).astype(np.uint8)
blockM = ((bldM > 0) | (raster(wallSolid) > 0)).astype(np.uint8)
free = ((walkM > 0) & (blockM == 0)).astype(np.uint8)
dist = cv2.distanceTransform(free, cv2.DIST_L2, 5) * RES
passable = (dist > .75).astype(np.uint8)
nlab, lab = cv2.connectedComponents(passable, connectivity=4)
spawn = P(28.9722, 41.01745) if DIST == 'core' else P(29.0974, 41.0259)   # 埃米诺努广场 / Çarşı 站
sj, si = int((spawn[1] - B['minZ']) / RES), int((spawn[0] - B['minX']) / RES)
near = [(abs(a) + abs(b), sj + a, si + b) for a in range(-60, 61, 2) for b in range(-60, 61, 2) if dist[sj + a, si + b] > (3 if DIST == 'core' else 1.5)]
_, sj, si = min(near); spawn = (si * RES + B['minX'], sj * RES + B['minZ']); L0 = lab[sj, si]
log('reachable share of free', round(float((lab == L0).sum() / free.sum()), 3))
def reach(x, z, r=.8): return core.contains(Point(x, z)) and at(lab, x, z) == L0 and at(dist, x, z) >= r
def nudge(x, z, r=1.0, R=6):
    best = None
    for a in range(0, 360, 15):
        for q in (0, .7, 1.4, 2.2, 3, 4.5, R):
            X, Z = x + math.cos(math.radians(a)) * q, z + math.sin(math.radians(a)) * q
            if reach(X, Z, r) and (best is None or q < best[0]): best = (q, X, Z)
    return best and (best[1], best[2])

# ---------- 地表分层 SDF（1.5 m） ----------
roadM = raster([r['g'].buffer(r['w'] / 2, cap_style=1) for r in roads])
pedM = raster([r['g'].buffer(r['w'] / 2) for r in ped] + plaza)
greenM = raster([greenU])
greenM[roadM > 0] = 0; greenM[pedM > 0] = 0
SR = 3
def pack(a): a = cv2.blur(a, (SR, SR))[SR // 2::SR, SR // 2::SR]; return np.clip(np.round(128 + a * 10), 0, 255).astype(np.uint8)
layers = [pack(sdf(roadM)), pack(sdf(pedM)), pack(sdf(greenM)), pack(coast)]
SW, SH = layers[0].shape[1], layers[0].shape[0]
def delta(a):
    a = a.astype(np.int16); d = a.copy(); d[1:] -= a[:-1]; e = d.copy(); e[:, 1:] -= d[:, :-1]; return (e & 255).astype(np.uint8)
log('splat', SW, SH)
# 到水面的粗距离（8 m 格，0~255 m）
cd = np.clip(cv2.distanceTransform(1 - waterM, cv2.DIST_L2, 5) * RES, 0, 255)[8::16, 8::16].astype(np.uint8)

# ---------- 街道（供车流、行人、路灯、出租车吸附） ----------
streets = []
for (nm, cl), gs in byname.items():
    m = linemerge(gs) if len(gs) > 1 else gs[0]
    for l in lines(m.intersection(core.buffer(-6))):
        l = l.difference(seaCore.difference(unary_union(deckPoly))) if deckPoly else l
        for q in lines(l):
            if q.length < 45: continue
            q = q.simplify(.6); streets.append(dict(name=nm, w=13 if 'İstiklal' in nm else WID[cl], car=cl in CAR, major=cl in ('primary', 'secondary', 'tertiary', 'trunk'),
                                                   pts=[[r1(a), r1(b)] for a, b in q.coords], len=q.length))
streets.sort(key=lambda s: (-s['major'], -s['len']))
log('streets', len(streets), 'major', sum(s['major'] for s in streets), [(s['name'], round(s['len'])) for s in streets[:6]])

# ---------- 轨道 ----------
def track(pred, minlen=300):
    gs = [r['g'] for r in S if r['subtype'] == 'rail' and pred(r) and r['g'].intersects(core)]
    if not gs: return None
    m = linemerge(gs); ls = sorted(lines(m), key=lambda l: -l.length); return ls
rails = {}
if DIST == 'core':
  for key, pred in dict(T1=lambda r: r['nm'] and 'T1' in r['nm'], T2=lambda r: r['nm'] and r['nm'].startswith('T2'), T5=lambda r: r['nm'] and 'T5' in r['nm'],
                        M2=lambda r: r['nm'] and 'M2' in r['nm'], MR=lambda r: r['nm'] and 'Marmaray' in r['nm'], F2=lambda r: r['nm'] and 'F2' in r['nm']).items():
    rails[key] = track(pred)
stopsRaw = [(r['nm'], r['class'], r['g'].centroid) for r in INF if r['subtype'] == 'transit' and r['nm'] and r['g'].intersects(core)]
roadGeo = [(cum_, r['class']) for r in roads for cum_ in [list(r['g'].coords)]]
keepVars = 'fcoast farMosques roadGeo B H HX HZ HW HH HS SW SH cd buildings back mosques landmarks bridgeSpec streets rails stopsRaw wallSeg towers spawn solids green greenU'.split()
pickle.dump({k: globals()[k] for k in keepVars}, open(f'{RAW}/stage1-{DIST}.pkl', 'wb'))
np.savez(f'{RAW}/stage1-{DIST}.npz', dist=dist.astype(np.float16), ok=(lab == L0).astype(np.uint8), coast=coast.astype(np.float16), green=greenM, road=roadM, ped=pedM, **{f'L{i}': l for i, l in enumerate(layers)})
log('stage 1 ok → python3 tools/bake-map-istanbul-game.py')
