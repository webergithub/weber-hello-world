"""Poly Haven（CC0）实拍材质 → 两张竖排图：颜色(归一亮度) / 法线xy+粗糙度。python3 surfaces.py <缓存目录>"""
import sys, os, json, io, urllib.request, numpy as np
from PIL import Image
from concurrent.futures import ThreadPoolExecutor
root = sys.argv[1]; os.makedirs(root + '/surf', exist_ok=True); N = 512
L = ['white_plaster_rough_01', 'sandstone_blocks_05', 'clay_roof_tiles_02', 'asphalt_04', 'granite_tile_04', 'leafy_grass', 'concrete_pavers_02', 'brick_wall_10']
def get(u): return urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'asset-fetch'}), timeout=60).read()
def one(k):
    o = []
    J = None
    for m in ('diff', 'nor', 'rough'):
        f = f'{root}/surf/{k}_{m}.jpg'
        if not os.path.exists(f):
            J = J or json.loads(get('https://api.polyhaven.com/files/' + k)); key = {'diff': ['Diffuse', 'diffuse', 'col_01', 'Color'], 'nor': ['nor_gl'], 'rough': ['Rough', 'rough']}[m]; q = next(J[x] for x in key if x in J); open(f, 'wb').write(get(q['1k']['jpg']['url']))
        o.append(np.asarray(Image.open(f).convert('RGB').resize((N, N), Image.LANCZOS)).astype(np.float32))
    return o
with ThreadPoolExecutor(8) as p: R = list(p.map(one, L))
a = np.concatenate([r[0] for r in R]); b = np.concatenate([np.dstack([r[1][..., 0], r[1][..., 1], r[2][..., 0]]) for r in R]); mean = [[round(float(((r[0][..., c] / 255) ** 2.2).mean()), 4) for c in range(3)] for r in R]
Image.fromarray(a.astype('u1')).save(root + '/out/surf_c.webp', quality=82); Image.fromarray(b.astype('u1')).save(root + '/out/surf_n.webp', quality=84); json.dump(mean, open(root + '/out/surf.json', 'w'))
print(mean, [os.path.getsize(root + f'/out/surf_{x}.webp') >> 10 for x in 'cn'])
w = Image.new('RGB', (8 * 160, 160)); [w.paste(Image.fromarray(r[0].astype('u1')).resize((160, 160)), (i * 160, 0)) for i, r in enumerate(R)]; w.save(root + '/surf/sheet.jpg')
